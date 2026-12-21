/**
 * Normalizer terminal settlement (SPEC §6.5): EOF finishing, translator
 * outcome synthesis, and pump-error handling. Split from
 * `normalizer.ts` for the module-size cap.
 *
 * EOF policy (ADR-042): a stream that ends without terminal evidence
 * settles `run-error`/`upstream-protocol` — never a blank success.
 * Terminal evidence is a canonical terminal, a dialect terminal
 * (translator outcome), a legacy `done`, or shorthand text (the
 * shorthand dialect completes at EOF by design, SPEC §6.5.1). An
 * aborted signal settles `run-aborted` ahead of every EOF rule
 * (ADR-039.4).
 *
 * @packageDocumentation
 */

import { isCausedByAbort } from "../core/abort.js";
import { UpstreamProtocolError, serializeError, toAdapterError } from "../core/errors.js";
import type { CanonicalEvent, TokenUsage } from "../core/events.js";
import type { RunOutcome } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import type { CanonicalDraft, LegacyWireMapper } from "./legacy-wire.js";
import type { TranslatorPump } from "./normalize-pump.js";

/** Operations terminal settlement needs from the normalizer. */
export type TerminalOps = {
  readonly signal: AbortSignal | undefined;
  outcome(): RunOutcome | undefined;
  pump(): TranslatorPump | undefined;
  legacyMapper(): LegacyWireMapper | undefined;
  stampDraft(draft: CanonicalDraft): CanonicalEvent;
  stamp(event: CanonicalEvent): CanonicalEvent;
  noteTranslatorStep(stepId: string): void;
  translatorStepClosed(stepId: string): boolean;
  clearTranslatorStep(stepId: string): void;
  markRunStarted(): void;
  runStarted(): boolean;
  ensureRunStarted(out: CanonicalEvent[]): void;
  ensureStep(out: CanonicalEvent[]): void;
  closeStep(out: CanonicalEvent[]): void;
  dropStep(): void;
  closeShorthand(out: CanonicalEvent[]): void;
  closeShorthandText(out: CanonicalEvent[]): void;
  closeLegacy(out: CanonicalEvent[]): TokenUsage | undefined;
  closeOpenBlocks(out: CanonicalEvent[]): void;
  shorthandTextEmitted(): boolean;
  warn(warning: AdapterWarning): void;
  trackOutcome(event: CanonicalEvent): void;
};

function emitAbortedTerminal(
  ops: TerminalOps,
  out: CanonicalEvent[],
  usage: TokenUsage | undefined,
): void {
  const event = ops.stampDraft({
    type: "run-aborted",
    ...(usage !== undefined ? { usage } : {}),
  });
  out.push(event);
  ops.trackOutcome(event);
}

function emitErrorTerminal(
  ops: TerminalOps,
  out: CanonicalEvent[],
  error: ReturnType<typeof serializeError>,
  usage: TokenUsage | undefined,
): void {
  const event = ops.stampDraft({
    type: "run-error",
    error,
    ...(usage !== undefined ? { usage } : {}),
  });
  out.push(event);
  ops.trackOutcome(event);
}

/**
 * Settles a translator pump error as run-aborted or run-error, closing
 * legacy blocks first so no block is left open across the terminal.
 *
 * @param ops - Normalizer operations.
 * @param out - Event sink.
 * @returns True when an error was settled.
 */
export function settlePumpError(ops: TerminalOps, out: CanonicalEvent[]): boolean {
  const error = ops.pump()?.error();
  if (error === undefined) {
    return false;
  }
  ops.ensureRunStarted(out);
  ops.closeShorthandText(out);
  const usage = ops.closeLegacy(out);
  ops.closeOpenBlocks(out);
  ops.dropStep();
  if (isCausedByAbort(error) || ops.signal?.aborted === true) {
    emitAbortedTerminal(ops, out, usage);
  } else {
    emitErrorTerminal(ops, out, serializeError(toAdapterError(error)), usage);
  }
  return true;
}

function emitTranslatorOutcome(ops: TerminalOps, out: CanonicalEvent[], outcome: RunOutcome): void {
  if (outcome.status === "completed") {
    const event = ops.stampDraft({
      type: "run-finished",
      finishReason: outcome.finishReason ?? "stop",
      ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
    });
    out.push(event);
    ops.trackOutcome(event);
    return;
  }
  if (outcome.status === "aborted") {
    emitAbortedTerminal(ops, out, outcome.usage);
    return;
  }
  emitErrorTerminal(
    ops,
    out,
    outcome.error ??
      serializeError(new UpstreamProtocolError("Strands translator settled with an error.")),
    outcome.usage,
  );
}

/**
 * Finishes normalization at EOF: drains the translator pump, closes
 * shorthand/legacy blocks and the open step, and synthesizes the
 * terminal event when none arrived (ADR-042).
 *
 * @param ops - Normalizer operations.
 * @param out - Event sink.
 */
export async function finishNormalization(ops: TerminalOps, out: CanonicalEvent[]): Promise<void> {
  const pump = ops.pump();
  // An unfed pump is never started: a translator synthesizing a
  // terminal from zero frames is not terminal evidence (ADR-042).
  if (pump?.used() === true) {
    await pump.finish();
    emitTranslatorOutputs(ops, out);
    if (ops.outcome() === undefined) {
      settlePumpError(ops, out);
    }
  }
  if (ops.outcome() !== undefined) {
    return;
  }
  if (ops.signal?.aborted === true) {
    ops.ensureRunStarted(out);
    ops.closeShorthandText(out);
    const usage = ops.closeLegacy(out);
    ops.closeOpenBlocks(out);
    ops.dropStep();
    emitAbortedTerminal(ops, out, usage);
    return;
  }
  ops.closeShorthand(out);
  const usage = ops.closeLegacy(out);
  ops.closeOpenBlocks(out);
  ops.closeStep(out);
  ops.ensureRunStarted(out);
  const translatorOutcome = pump?.outcome();
  if (translatorOutcome !== undefined) {
    emitTranslatorOutcome(ops, out, translatorOutcome);
    return;
  }
  if (pump?.used() === true) {
    emitErrorTerminal(
      ops,
      out,
      serializeError(new UpstreamProtocolError("Strands stream ended without a terminal event.")),
      usage,
    );
    return;
  }
  if (ops.shorthandTextEmitted()) {
    const event = ops.stampDraft({ type: "run-finished", finishReason: "stop" });
    out.push(event);
    ops.trackOutcome(event);
    return;
  }
  emitErrorTerminal(
    ops,
    out,
    serializeError(new UpstreamProtocolError("AgentCore stream ended without a terminal event.")),
    usage,
  );
}

/**
 * Emits buffered translator outputs, restamped with the normalizer's
 * run identity and sequence, coordinating step closure with shorthand.
 *
 * @param ops - Normalizer operations.
 * @param out - Event sink.
 */
export function emitTranslatorOutputs(ops: TerminalOps, out: CanonicalEvent[]): void {
  const pump = ops.pump();
  if (pump === undefined) {
    return;
  }
  for (const event of pump.takeOutputs()) {
    if (event.type === "step-started") {
      ops.noteTranslatorStep(event.stepId);
    }
    if (event.type === "step-finished") {
      if (ops.translatorStepClosed(event.stepId)) {
        continue;
      }
      ops.clearTranslatorStep(event.stepId);
    }
    if (event.type === "run-started") {
      if (ops.runStarted()) {
        continue;
      }
      ops.markRunStarted();
    } else {
      ops.ensureRunStarted(out);
    }
    const stamped = ops.stamp(event);
    out.push(stamped);
    ops.trackOutcome(stamped);
  }
}

function outcomeFromEvent(event: CanonicalEvent): RunOutcome | undefined {
  if (event.type === "run-finished") {
    return {
      status: "completed",
      finishReason: event.finishReason,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  if (event.type === "run-error") {
    return {
      status: "error",
      error: event.error,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  if (event.type === "run-aborted") {
    return { status: "aborted", ...(event.usage !== undefined ? { usage: event.usage } : {}) };
  }
  return undefined;
}

/**
 * Records the run outcome from a terminal event (first terminal wins).
 *
 * @param ops - Outcome accessors.
 * @param event - The emitted event.
 */
export function trackOutcomeEvent(
  ops: {
    outcome(): RunOutcome | undefined;
    setOutcome(outcome: RunOutcome): void;
  },
  event: CanonicalEvent,
): void {
  const terminal = outcomeFromEvent(event);
  if (terminal !== undefined && ops.outcome() === undefined) {
    ops.setOutcome(terminal);
  }
}
