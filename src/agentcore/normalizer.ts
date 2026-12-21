/**
 * Stateful envelope normalizer core (SPEC §6.5): dialect routing,
 * legacy mapping, and translator-output coordination. Framing lives
 * in `normalizer-framing.ts`; terminal settlement in
 * `normalizer-terminal.ts`.
 *
 * @packageDocumentation
 */

import type { DocumentRegistryEntry } from "../core/documents.js";
import type { CanonicalEvent, TokenUsage } from "../core/events.js";
import { defaultGenerateId } from "../core/ids.js";
import type { RunOutcome } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import {
  createLegacyWireMapper,
  type CanonicalDraft,
  type LegacyWireMapper,
} from "./legacy-wire.js";
import type { FrameAction } from "./normalize-classify.js";
import type { TranslatorPump } from "./normalize-pump.js";
import {
  closeOpenBlocks,
  closeShorthand,
  closeShorthandText,
  closeStep,
  createNormalizerState,
  dropStep,
  emitShorthand,
  ensureRunStarted,
  ensureStep,
  stampDraft,
  stampEvent,
  type NormalizerState,
} from "./normalizer-framing.js";
import {
  emitTranslatorOutputs,
  finishNormalization,
  settlePumpError,
  trackOutcomeEvent,
  type TerminalOps,
} from "./normalizer-terminal.js";
import { createPump, resolveWarningSink } from "./normalizer-setup.js";
import type { NormalizeAgentCoreFramesOptions } from "./normalize.js";

export class Normalizer {
  private readonly state: NormalizerState;
  private readonly warn: (warning: AdapterWarning) => void;
  private readonly pump: TranslatorPump | undefined;
  private readonly signal: AbortSignal | undefined;
  private readonly documents: Readonly<Record<number, DocumentRegistryEntry>> | undefined;

  constructor(options?: NormalizeAgentCoreFramesOptions) {
    const generateId = options?.generateId ?? defaultGenerateId;
    this.state = createNormalizerState(options?.runId ?? generateId());
    this.warn = resolveWarningSink(options);
    this.signal = options?.signal;
    this.documents = options?.strands?.documents;
    this.pump = createPump(options, this.state.runId, this.warn);
  }

  get outcome(): RunOutcome | undefined {
    return this.state.outcome;
  }

  /**
   * Delivers a warning through the single warning sink.
   *
   * @param warning - The warning to deliver.
   */
  warning(warning: AdapterWarning): void {
    this.warn(warning);
  }

  private stampDraft(draft: CanonicalDraft): CanonicalEvent {
    return stampDraft(this.state, draft);
  }

  private trackOutcome(event: CanonicalEvent): void {
    trackOutcomeEvent(
      {
        outcome: () => this.state.outcome,
        setOutcome: (outcome) => {
          this.state.outcome = outcome;
        },
      },
      event,
    );
  }

  private hasOutcome(): boolean {
    return this.state.outcome !== undefined;
  }

  private emitCanonical(out: CanonicalEvent[], event: CanonicalEvent): void {
    closeShorthand(this.state, out);
    if (event.type === "run-started") {
      if (this.state.runStartedEmitted) {
        return;
      }
      this.state.runStartedEmitted = true;
    } else {
      ensureRunStarted(this.state, out);
    }
    // Canonical passthrough is re-stamped with this run's identity and
    // gapless sequence (RC-16): wire runId/sequence never leak into
    // the pipeline, where they would regress against local sequences.
    const stamped = stampEvent(this.state, event);
    out.push(stamped);
    this.trackOutcome(stamped);
  }

  private emitLegacyTerminal(
    out: CanonicalEvent[],
    terminal: NonNullable<ReturnType<LegacyWireMapper["push"]>["terminal"]>,
  ): void {
    if (terminal.kind === "finished") {
      closeStep(this.state, out, terminal.finishReason);
      const event = this.stampDraft({
        type: "run-finished",
        finishReason: terminal.finishReason,
        ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
      });
      out.push(event);
      this.trackOutcome(event);
      return;
    }
    // Aborted and error terminals carry no step-finished (F14/F33
    // framing: abort/error chunks without a finish-step).
    dropStep(this.state);
    if (terminal.kind === "aborted") {
      const event = this.stampDraft({
        type: "run-aborted",
        ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
      });
      out.push(event);
      this.trackOutcome(event);
      return;
    }
    const event = this.stampDraft({
      type: "run-error",
      error: terminal.error,
      ...(terminal.usage !== undefined ? { usage: terminal.usage } : {}),
    });
    out.push(event);
    this.trackOutcome(event);
  }

  private emitLegacy(out: CanonicalEvent[], event: FrameAction & { kind: "legacy" }): void {
    closeShorthand(this.state, out);
    ensureRunStarted(this.state, out);
    this.state.legacyMapper ??= createLegacyWireMapper({ documents: this.documents });
    const result = this.state.legacyMapper.push(event.event);
    for (const warning of result.warnings) {
      this.warn(warning);
    }
    if (result.drafts.length > 0) {
      ensureStep(this.state, out);
    }
    for (const draft of result.drafts) {
      out.push(this.stampDraft(draft));
    }
    if (result.terminal !== undefined) {
      this.emitLegacyTerminal(out, result.terminal);
    }
  }

  private async handleStrands(
    out: CanonicalEvent[],
    action: FrameAction & { kind: "strands" },
  ): Promise<void> {
    closeShorthand(this.state, out);
    if (this.pump === undefined) {
      ensureRunStarted(this.state, out);
      out.push(this.stampDraft({ type: "raw", dialect: "strands", payload: action.value }));
      return;
    }
    try {
      await this.pump.push(action.value);
    } catch {
      // A settled pump rejects the push with its stored error;
      // settlePumpError below converts it to the run terminal.
    }
    emitTranslatorOutputs(this.terminalOps(), out);
    settlePumpError(this.terminalOps(), out);
  }

  async handleAction(action: FrameAction, out: CanonicalEvent[]): Promise<void> {
    switch (action.kind) {
      case "ignore":
        return;
      case "shorthand":
        emitShorthand(this.state, out, action.text);
        return;
      case "canonical":
        this.emitCanonical(out, action.event);
        return;
      case "legacy":
        this.emitLegacy(out, action);
        return;
      case "strands":
        await this.handleStrands(out, action);
        return;
      case "raw":
        ensureRunStarted(this.state, out);
        out.push(this.stampDraft({ type: "raw", dialect: "agentcore", payload: action.payload }));
        return;
      case "error": {
        closeShorthandText(this.state, out);
        ensureRunStarted(this.state, out);
        closeOpenBlocks(this.state, out);
        dropStep(this.state);
        const event = this.stampDraft({ type: "run-error", error: action.error });
        out.push(event);
        this.trackOutcome(event);
        return;
      }
    }
  }

  /**
   * Closes the legacy mapper (block ends + held usage), delivering its
   * warnings through the single sink.
   */
  private closeLegacyBlocks(out: CanonicalEvent[]): TokenUsage | undefined {
    const mapper = this.state.legacyMapper;
    if (mapper === undefined) {
      return undefined;
    }
    const closed = mapper.close();
    for (const warning of closed.warnings) {
      this.warn(warning);
    }
    if (closed.drafts.length > 0) {
      ensureStep(this.state, out);
      for (const draft of closed.drafts) {
        out.push(this.stampDraft(draft));
      }
    }
    return closed.usage;
  }

  private terminalOps(): TerminalOps {
    return {
      signal: this.signal,
      outcome: () => this.state.outcome,
      pump: () => this.pump,
      legacyMapper: () => this.state.legacyMapper,
      stampDraft: (draft) => this.stampDraft(draft),
      ensureRunStarted: (out) => {
        ensureRunStarted(this.state, out);
      },
      ensureStep: (out) => {
        ensureStep(this.state, out);
      },
      closeStep: (out) => {
        closeStep(this.state, out);
      },
      dropStep: () => {
        dropStep(this.state);
      },
      closeShorthand: (out) => {
        closeShorthand(this.state, out);
      },
      closeShorthandText: (out) => {
        closeShorthandText(this.state, out);
      },
      closeLegacy: (out) => this.closeLegacyBlocks(out),
      closeOpenBlocks: (out) => {
        closeOpenBlocks(this.state, out);
      },
      shorthandTextEmitted: () => this.state.shorthandTextEmitted,
      warn: (warning) => {
        this.warn(warning);
      },
      stamp: (event) => stampEvent(this.state, event),
      noteTranslatorStep: (stepId) => {
        this.state.translatorStepId = stepId;
      },
      translatorStepClosed: (stepId) => this.state.closedTranslatorSteps.has(stepId),
      clearTranslatorStep: (stepId) => {
        if (this.state.translatorStepId === stepId) {
          this.state.translatorStepId = undefined;
        }
      },
      markRunStarted: () => {
        this.state.runStartedEmitted = true;
      },
      runStarted: () => this.state.runStartedEmitted,
      trackOutcome: (event) => {
        this.trackOutcome(event);
      },
    };
  }

  async finish(out: CanonicalEvent[]): Promise<void> {
    await finishNormalization(this.terminalOps(), out);
  }

  /**
   * Tears down the translator pump without EOF synthesis: for
   * return-unwind paths where the consumer abandoned the stream and
   * {@link Normalizer.finish} will never run. Closing the pump
   * returns the translator generator so its own cleanup runs
   * (bounded by the shared cleanup grace).
   */
  async teardown(): Promise<void> {
    await this.pump?.close();
  }

  /**
   * Settles an aborted run: drains the translator pump (its own abort
   * settlement closes dialect blocks), closes shorthand/legacy blocks,
   * and emits `run-aborted` when no terminal arrived (QA2-D27).
   */
  async settleAborted(out: CanonicalEvent[]): Promise<void> {
    if (this.hasOutcome()) {
      return;
    }
    if (this.pump?.used() === true) {
      await this.pump.finish();
      emitTranslatorOutputs(this.terminalOps(), out);
      if (this.hasOutcome()) {
        return;
      }
      settlePumpError(this.terminalOps(), out);
      if (this.hasOutcome()) {
        return;
      }
    }
    ensureRunStarted(this.state, out);
    closeShorthandText(this.state, out);
    const usage = this.closeLegacyBlocks(out);
    closeOpenBlocks(this.state, out);
    dropStep(this.state);
    const event = this.stampDraft({
      type: "run-aborted",
      ...(usage !== undefined ? { usage } : {}),
    });
    out.push(event);
    this.trackOutcome(event);
  }
}
