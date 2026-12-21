/**
 * Approval finalization from streamed fragments (SPEC §5.3, QA2-D48):
 * a response arriving while input is still streaming first finalizes
 * the input from accumulated fragments; empty or unparseable fragments
 * drop the response with a warning. Split from
 * `tool-approval-tracker.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type { ToolApprovalRespondedEvent } from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type {
  ResolvedTranslatorOptions,
  ToolCallState,
  TranslatorIntent,
  TranslatorState,
} from "./state.js";
import type { TrackerResult } from "./text-tracker.js";
import { parseAccumulatedInput, resolveAtAvailable } from "./tool-common.js";

/**
 * Outcome of finalizing a streaming approval response.
 *
 * @internal
 */
export type FinalizedApproval =
  | { readonly kind: "dropped"; readonly result: TrackerResult }
  | {
      readonly kind: "finalized";
      readonly call: ToolCallState;
      readonly intent: TranslatorIntent;
      readonly warnings: readonly AdapterWarning[];
    };

/**
 * Finalizes a streaming call's input from accumulated fragments before
 * an approval response is applied (QA2-D48).
 *
 * @param spec - State, event, narrowed ids, call, and options.
 * @returns The finalized call plus intent, or a dropped result.
 * @internal
 */
export function finalizeStreamingApproval(spec: {
  readonly state: TranslatorState;
  readonly event: ToolApprovalRespondedEvent;
  /** The event's toolCallId, already narrowed by the caller. */
  readonly toolCallId: string;
  readonly resolvedId: string;
  readonly call: ToolCallState;
  readonly options: ResolvedTranslatorOptions;
}): FinalizedApproval {
  const { state, event, toolCallId, resolvedId, call, options } = spec;
  const parsed = parseAccumulatedInput(call.inputText);
  if (parsed.kind === "empty") {
    return {
      kind: "dropped",
      result: {
        state,
        intents: [],
        warnings: [
          makeWarning(
            "block-not-open",
            `Approval response for call "${toolCallId}" arrived before any input streamed; dropped.`,
          ),
        ],
        violation: true,
      },
    };
  }
  if (parsed.kind === "failed") {
    return {
      kind: "dropped",
      result: {
        state,
        intents: [],
        warnings: [
          makeWarning(
            "tool-input-unparseable",
            `Approval response for call "${toolCallId}" dropped: accumulated input could not be parsed.`,
          ),
        ],
        violation: true,
      },
    };
  }
  const resolution = resolveAtAvailable(options, call, undefined, call.toolName);
  return {
    kind: "finalized",
    call: {
      ...call,
      status: "input-available",
      input: parsed.value,
      inputText: "",
      providerExecuted: resolution.providerExecuted,
      providerExecutedLocked: true,
    },
    intent: {
      type: "tool-input-available",
      runId: event.runId,
      sequence: event.sequence,
      toolCallId: resolvedId,
      toolName: resolution.toolName,
      input: parsed.value,
      providerExecuted: resolution.providerExecuted,
    },
    warnings: resolution.warnings,
  };
}
