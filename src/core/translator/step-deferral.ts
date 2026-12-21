/**
 * ADR-033 UI step deferral helpers (ARCH-CONSULT-INTEGRATION §2).
 *
 * Canonical steps are model calls, so `step-finished(tool-calls)`
 * precedes tool execution canonically, but a UI step is a
 * message-part grouping whose `finish-step` follows the step's tool
 * outputs. The step tracker stores the finish when unsettled
 * input-available calls exist; these helpers build and flush the
 * stored finish. Split from `step-tracker.ts` for the module-size
 * cap; shares the step-content closure used at every step boundary.
 *
 * @packageDocumentation
 */

import type { CanonicalFinishReason } from "../events.js";
import type { DeferredStepFinish, TranslatorIntent, TranslatorState } from "./state.js";
import { closeAllBlocks, type TrackerResult } from "./text-tracker.js";
import { closeStreamingToolCalls } from "./tool-progress-tracker.js";

function mergeResults(first: TrackerResult, second: TrackerResult): TrackerResult {
  return {
    state: second.state,
    intents: [...first.intents, ...second.intents],
    warnings: [...first.warnings, ...second.warnings],
    violation: first.violation || second.violation,
  };
}

/**
 * Closes a step's contents at a step boundary: open text/reasoning
 * blocks first, then tool calls still streaming input.
 *
 * @param state - Current state.
 * @param base - runId/sequence stamped on synthesized intents.
 * @param abnormal - True for run-error/run-aborted termination.
 * @returns Tracker result with the closure intents.
 * @internal
 */
export function closeStepContents(
  state: TranslatorState,
  base: { readonly runId: string; readonly sequence: number },
  abnormal: boolean,
): TrackerResult {
  const blocks = closeAllBlocks(state, base, abnormal);
  const tools = closeStreamingToolCalls(blocks.state, base);
  return mergeResults(blocks, tools);
}

/**
 * Builds the intent for a deferred step finish (ADR-033): the stored
 * step id and usage are preserved; `finishReason` is the stored
 * tool-calls reason, or `"error"` when flushed by a run error. The
 * flushing event stamps runId/sequence so intent sequences stay
 * non-decreasing in emission order.
 *
 * @param deferred - The stored deferred finish.
 * @param base - runId/sequence of the flushing event.
 * @param finishReason - Reason carried by the flushed intent.
 * @returns The step-finished intent.
 * @internal
 */
export function deferredFinishIntent(
  deferred: DeferredStepFinish,
  base: { readonly runId: string; readonly sequence: number },
  finishReason: CanonicalFinishReason,
): TranslatorIntent {
  return {
    type: "step-finished",
    runId: base.runId,
    sequence: base.sequence,
    stepId: deferred.stepId,
    finishReason,
    ...(deferred.usage !== undefined ? { usage: deferred.usage } : {}),
  };
}

/**
 * Flushes a deferred step finish (ADR-033): step contents close first,
 * then the stored finish intent emits and the step closes. Callers
 * guarantee a deferral is pending and pass it explicitly.
 *
 * @param state - Current state (deferral pending).
 * @param base - runId/sequence of the flushing event.
 * @param deferred - The stored deferred finish.
 * @param finishReason - Reason carried by the flushed intent.
 * @returns Tracker result with the step closed and deferral cleared.
 * @internal
 */
export function closeAndFlushDeferred(
  state: TranslatorState,
  base: { readonly runId: string; readonly sequence: number },
  deferred: DeferredStepFinish,
  finishReason: CanonicalFinishReason,
): TrackerResult {
  const closed = closeStepContents(state, base, false);
  return {
    state: {
      ...closed.state,
      stepOpen: false,
      currentStepId: undefined,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents: [...closed.intents, deferredFinishIntent(deferred, base, finishReason)],
    warnings: closed.warnings,
    violation: false,
  };
}
