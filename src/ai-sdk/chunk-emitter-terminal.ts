/**
 * Terminal intent handlers for the chunk emitter (SPEC §5.6): run
 * framing close-out, usage/lifecycle data, masked errors, and the
 * abort + `finish{interrupted}` sequence. Split from
 * `chunk-emitter-handlers.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type { FinishReason } from "ai";

import { resolveAbortProvenance } from "../core/abort.js";
import type { TokenUsage } from "../core/events.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import type { JsonValue } from "../core/messages.js";
import {
  abortChunk,
  dataChunk,
  errorChunk,
  finishChunk,
  finishStepChunk,
  startStepChunk,
  type UiChunk,
} from "./chunk-builders.js";
import { lifecycle, type EmitterContext, type EmitterSink } from "./chunk-emitter-handlers.js";

/** Finish-reason normalizer shape (SPEC §5.6). */
export type FinishReasonNormalizer = (reason: string) => FinishReason;

function usageChunk(context: EmitterContext, usage: TokenUsage | undefined): UiChunk | undefined {
  if (!context.sendUsage || usage === undefined) {
    return undefined;
  }
  // fromEntries defines own properties, so a "__proto__" usage key
  // can never mutate the record's prototype (QA2-D11).
  const record: Record<string, JsonValue> = Object.fromEntries(
    Object.entries(usage).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );
  return dataChunk({ name: "strands-usage", data: record, id: undefined, transient: true });
}

function hasPendingClientToolCall(context: EmitterContext): boolean {
  for (const tool of context.state.tools.values()) {
    if (tool.providerExecuted === false && tool.inputAvailableEmitted && !tool.settled) {
      return true;
    }
  }
  return false;
}

/**
 * Handles terminal intents (`run-finished`, `run-error`, `run-aborted`).
 *
 * @param intent - A terminal intent.
 * @param context - Emitter context.
 * @param sink - Output sink.
 * @param normalizeFinishReason - Finish-reason normalizer.
 * @internal
 */
function emitRunFinished(
  intent: Extract<TranslatorIntent, { type: "run-finished" }>,
  context: EmitterContext,
  sink: EmitterSink,
  normalizeFinishReason: FinishReasonNormalizer,
): void {
  const { state } = context;
  {
    if (state.stepsEmitted === 0) {
      sink.outputs.push(startStepChunk(), finishStepChunk());
      state.stepsEmitted = 1;
    } else if (state.stepOpen) {
      state.stepOpen = false;
      sink.outputs.push(finishStepChunk());
    }
    const usage = usageChunk(context, intent.usage);
    if (usage !== undefined) {
      sink.outputs.push(usage);
    }
    if (context.sendLifecycleData) {
      sink.outputs.push(lifecycle({ event: "run-finished", finishReason: intent.finishReason }));
    }
    // ADR-032: the sync normalizer is subset-safe (interrupted -> other);
    // interrupted terminals use the capability-probed value instead.
    let finishReason =
      intent.finishReason === "interrupted"
        ? context.interruptedFinishReason
        : normalizeFinishReason(intent.finishReason);
    if (finishReason === "tool-calls" && !hasPendingClientToolCall(context)) {
      // No client call awaits execution: "tool-calls" would strand the
      // client waiting for a call that will never run; "other" is the
      // honest terminal (QA2-D48).
      finishReason = "other";
    }
    sink.outputs.push(finishChunk(finishReason, context.safeMessageMetadata(intent)));
  }
}

function emitRunError(
  intent: Extract<TranslatorIntent, { type: "run-error" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  const usage = usageChunk(context, intent.usage);
  if (usage !== undefined) {
    sink.outputs.push(usage);
  }
  if (context.sendLifecycleData) {
    sink.outputs.push(lifecycle({ event: "run-error" }));
  }
  sink.outputs.push(errorChunk(context.safeFormatError(intent)));
}

function emitRunAborted(
  intent: Extract<TranslatorIntent, { type: "run-aborted" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  const usage = usageChunk(context, intent.usage);
  if (usage !== undefined) {
    sink.outputs.push(usage);
  }
  if (context.sendLifecycleData) {
    sink.outputs.push(lifecycle({ event: "run-aborted" }));
  }
  // Abort provenance (QA2-D17): when the consumer's own signal caused
  // the abort, the client already knows — an abort chunk would be
  // noise. Server-initiated aborts emit it.
  if (resolveAbortProvenance(context.signal) === "server") {
    sink.outputs.push(abortChunk(intent.reason));
  }
  sink.outputs.push(
    finishChunk(context.interruptedFinishReason, context.safeMessageMetadata(intent)),
  );
}

/**
 * Handles terminal intents (`run-finished`, `run-error`, `run-aborted`).
 *
 * @param intent - A terminal intent.
 * @param context - Emitter context.
 * @param sink - Output sink.
 * @param normalizeFinishReason - Finish-reason normalizer.
 * @internal
 */
export function emitTerminalIntent(
  intent: Extract<TranslatorIntent, { type: "run-finished" | "run-error" | "run-aborted" }>,
  context: EmitterContext,
  sink: EmitterSink,
  normalizeFinishReason: FinishReasonNormalizer,
): void {
  if (intent.type === "run-finished") {
    emitRunFinished(intent, context, sink, normalizeFinishReason);
    return;
  }
  if (intent.type === "run-error") {
    emitRunError(intent, context, sink);
    return;
  }
  emitRunAborted(intent, context, sink);
}
