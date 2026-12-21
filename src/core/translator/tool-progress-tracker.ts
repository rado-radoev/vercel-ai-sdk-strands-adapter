/**
 * Tool progress and step-boundary closure (SPEC §5.3). Split from
 * `tool-output-tracker.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import { ToolInputParseError } from "../errors.js";
import type { ToolProgressEvent } from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type { TranslatorIntent, TranslatorState } from "./state.js";
import type { TrackerResult } from "./text-tracker.js";
import { inputErrorIntent, lookupCall, withToolCall } from "./tool-common.js";
import { sanitizeToolPayload } from "./tool-sanitize.js";

/**
 * Handles a tool-progress event. Progress forwards only for calls whose
 * input is available or awaiting approval (QA2-D47); progress for
 * unknown, still-streaming, or settled calls drops as
 * `unattributed-tool-progress`. Unattributed progress (no toolCallId)
 * forwards. Unserializable progress data drops with a warning.
 *
 * @param state - Current state.
 * @param event - The progress event.
 * @returns Tracker result.
 * @internal
 */
export function trackToolProgress(state: TranslatorState, event: ToolProgressEvent): TrackerResult {
  const sanitized = sanitizeToolPayload(event.data);
  if (!sanitized.ok) {
    return {
      state,
      intents: [],
      warnings: [
        ...sanitized.warnings,
        makeWarning(
          "json-lossy-conversion",
          "Tool progress data could not be serialized as JSON; progress dropped.",
        ),
      ],
      violation: false,
    };
  }
  const forwardEvent: ToolProgressEvent = { ...event, data: sanitized.value };
  if (event.toolCallId === undefined) {
    return { state, intents: [forwardEvent], warnings: sanitized.warnings, violation: false };
  }
  const existing = lookupCall(state, event.toolCallId);
  if (
    existing === undefined ||
    (existing.call.status !== "input-available" && existing.call.status !== "approval-requested")
  ) {
    return {
      state,
      intents: [],
      warnings: [
        ...sanitized.warnings,
        makeWarning(
          "unattributed-tool-progress",
          `Tool progress for call "${event.toolCallId}" has no available input to attach to; dropped.`,
        ),
      ],
      violation: false,
    };
  }
  return {
    state,
    intents: [{ ...forwardEvent, toolCallId: existing.resolvedId }],
    warnings: sanitized.warnings,
    violation: false,
  };
}

/**
 * Closes tool calls still streaming input at a step boundary: each becomes
 * a tool-input error with an `incomplete-tool-call-dropped` warning.
 * Input-available calls are left open (client tools execute between
 * requests).
 *
 * @param state - Current state.
 * @param base - runId/sequence stamped on synthesized intents.
 * @returns Tracker result.
 * @internal
 */
export function closeStreamingToolCalls(
  state: TranslatorState,
  base: { readonly runId: string; readonly sequence: number },
): TrackerResult {
  const intents: TranslatorIntent[] = [];
  const warnings: AdapterWarning[] = [];
  let nextState = state;
  for (const [chunkId, call] of state.toolCalls) {
    if (call.status !== "input-streaming") {
      continue;
    }
    const error = new ToolInputParseError(
      `Tool call "${chunkId}" ended its step with incomplete input.`,
    );
    intents.push(
      inputErrorIntent({
        base,
        chunkId,
        toolName: call.toolName,
        inputText: call.inputText,
        error,
      }),
    );
    warnings.push(
      makeWarning(
        "incomplete-tool-call-dropped",
        `Tool call "${chunkId}" was still streaming input at the step boundary; dropped with an input error.`,
      ),
    );
    nextState = withToolCall(nextState, chunkId, { ...call, status: "input-error" }, chunkId);
  }
  return { state: nextState, intents, warnings, violation: false };
}
