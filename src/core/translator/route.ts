/**
 * Event routing for the transition core: dispatches canonical events to
 * the text/reasoning, tool, and framing trackers by event group.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../events.js";
import { makeWarning } from "../warnings.js";
import {
  trackReasoningDelta,
  trackReasoningEnd,
  trackReasoningStart,
} from "./reasoning-tracker.js";
import type { ResolvedTranslatorOptions, TranslatorIntent, TranslatorState } from "./state.js";
import { closeAndFlushDeferred } from "./step-deferral.js";
import {
  trackRunAborted,
  trackRunError,
  trackRunFinished,
  trackRunStarted,
  trackStepFinished,
  trackStepStarted,
} from "./step-tracker.js";
import {
  trackTextDelta,
  trackTextEnd,
  trackTextStart,
  type TrackerResult,
} from "./text-tracker.js";
import { trackToolApprovalRequested, trackToolApprovalResponded } from "./tool-approval-tracker.js";
import { trackToolInputAvailable, trackToolInputError } from "./tool-input-available.js";
import { trackToolInputDelta, trackToolInputStart } from "./tool-input-tracker.js";
import { sanitizeToolPayload } from "./tool-sanitize.js";
import {
  trackToolOutputAvailable,
  trackToolOutputDenied,
  trackToolOutputError,
} from "./tool-output-tracker.js";
import { trackToolProgress } from "./tool-progress-tracker.js";

type TextReasoningEvent = Extract<
  CanonicalEvent,
  {
    type:
      | "text-start"
      | "text-delta"
      | "text-end"
      | "reasoning-start"
      | "reasoning-delta"
      | "reasoning-end";
  }
>;

type ToolEvent = Extract<
  CanonicalEvent,
  {
    type:
      | "tool-input-start"
      | "tool-input-delta"
      | "tool-input-available"
      | "tool-input-error"
      | "tool-output-available"
      | "tool-output-error"
      | "tool-output-denied"
      | "tool-approval-requested"
      | "tool-approval-responded"
      | "tool-progress";
  }
>;

type FramingEvent = Exclude<CanonicalEvent, TextReasoningEvent | ToolEvent>;

function isTextReasoningEvent(event: CanonicalEvent): event is TextReasoningEvent {
  return (
    event.type === "text-start" ||
    event.type === "text-delta" ||
    event.type === "text-end" ||
    event.type === "reasoning-start" ||
    event.type === "reasoning-delta" ||
    event.type === "reasoning-end"
  );
}

const TOOL_TYPES: ReadonlySet<CanonicalEvent["type"]> = new Set([
  "tool-input-start",
  "tool-input-delta",
  "tool-input-available",
  "tool-input-error",
  "tool-output-available",
  "tool-output-error",
  "tool-output-denied",
  "tool-approval-requested",
  "tool-approval-responded",
  "tool-progress",
]);

function isToolEvent(event: CanonicalEvent): event is ToolEvent {
  // Explicit set, never a prefix test: an unknown `tool-*` variant from
  // a newer dialect must fall through to the unknown-event warning,
  // not crash the exhaustive dispatch (QA2-D52).
  return TOOL_TYPES.has(event.type);
}

function routeTextReasoning(state: TranslatorState, event: TextReasoningEvent): TrackerResult {
  switch (event.type) {
    case "text-start":
      return trackTextStart(state, event);
    case "text-delta":
      return trackTextDelta(state, event);
    case "text-end":
      return trackTextEnd(state, event);
    case "reasoning-start":
      return trackReasoningStart(state, event);
    case "reasoning-delta":
      return trackReasoningDelta(state, event);
    case "reasoning-end":
      return trackReasoningEnd(state, event);
  }
}

/**
 * Syncs the current step's pending tool-call set from one emitted
 * intent (ADR-033): `tool-input-available` marks the call pending;
 * a settling output (final output-available, output-error,
 * output-denied, input-error) clears it. Progress and approval
 * requests never settle a call. Intent-driven sync covers every
 * tracker path uniformly, including synthesized availability
 * (approval framing, output-while-streaming finalization).
 */
function syncPendingToolCall(pending: Set<string>, intent: TranslatorIntent): void {
  if (intent.type === "tool-input-available") {
    pending.add(intent.toolCallId);
    return;
  }
  if (intent.type === "tool-output-available") {
    if (intent.preliminary !== true) {
      pending.delete(intent.toolCallId);
    }
    return;
  }
  if (
    intent.type === "tool-output-error" ||
    intent.type === "tool-output-denied" ||
    intent.type === "tool-input-error"
  ) {
    pending.delete(intent.toolCallId);
  }
}

/**
 * Applies ADR-033 deferral bookkeeping after a tool tracker step:
 * the pending set syncs from the emitted intents, and when a
 * deferral is pending and the last pending call settles, the stored
 * step finish flushes immediately after the settling output. While a
 * deferral is pending the step stays open, so outputs (including
 * tolerant unknown/settled ones) emit inside it and never synthesize
 * a step.
 */
function applyToolDeferral(result: TrackerResult, event: ToolEvent): TrackerResult {
  const pending = new Set(result.state.pendingToolCallIds);
  for (const intent of result.intents) {
    syncPendingToolCall(pending, intent);
  }
  const stateWithPending: TranslatorState = { ...result.state, pendingToolCallIds: pending };
  const deferred = result.state.deferredStepFinish;
  if (deferred === undefined || pending.size > 0) {
    return { ...result, state: stateWithPending };
  }
  const flushed = closeAndFlushDeferred(stateWithPending, event, deferred, deferred.finishReason);
  return {
    state: flushed.state,
    intents: [...result.intents, ...flushed.intents],
    warnings: [...result.warnings, ...flushed.warnings],
    violation: result.violation,
  };
}

function routeTool(
  state: TranslatorState,
  event: ToolEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  return applyToolDeferral(dispatchTool(state, event, options), event);
}

function dispatchTool(
  state: TranslatorState,
  event: ToolEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  switch (event.type) {
    case "tool-input-start":
      return trackToolInputStart(state, event, options);
    case "tool-input-delta":
      return trackToolInputDelta(state, event, options);
    case "tool-input-available":
      return trackToolInputAvailable(state, event, options);
    case "tool-input-error":
      return trackToolInputError(state, event, options);
    case "tool-output-available":
      return trackToolOutputAvailable(state, event, options);
    case "tool-output-error":
      return trackToolOutputError(state, event, options);
    case "tool-output-denied":
      return trackToolOutputDenied(state, event, options);
    case "tool-approval-requested":
      return trackToolApprovalRequested(state, event, options);
    case "tool-approval-responded":
      return trackToolApprovalResponded(state, event, options);
    case "tool-progress":
      return trackToolProgress(state, event);
  }
}

function routeDataEvent(
  state: TranslatorState,
  event: Extract<CanonicalEvent, { type: "data" }>,
): TrackerResult {
  // Data payloads sanitize like tool payloads (QA2-D40): circular
  // data drops with a warning instead of throwing at the edge.
  const sanitized = sanitizeToolPayload(event.data);
  if (!sanitized.ok) {
    return {
      state,
      intents: [],
      warnings: [
        ...sanitized.warnings,
        makeWarning(
          "json-lossy-conversion",
          `Data event "${event.name}" could not be serialized as JSON; dropped.`,
        ),
      ],
      violation: false,
    };
  }
  return {
    state,
    intents: [{ ...event, data: sanitized.value }],
    warnings: sanitized.warnings,
    violation: false,
  };
}

function routeFraming(state: TranslatorState, event: FramingEvent): TrackerResult {
  switch (event.type) {
    case "source":
    case "file":
    case "interrupt-requested":
    case "raw":
      return { state, intents: [event], warnings: [], violation: false };
    case "data":
      return routeDataEvent(state, event);
    case "step-started":
      return trackStepStarted(state, event);
    case "step-finished":
      return trackStepFinished(state, event);
    case "run-started":
      return trackRunStarted(state, event);
    case "run-finished":
      return trackRunFinished(state, event);
    case "run-error":
      return trackRunError(state, event);
    case "run-aborted":
      return trackRunAborted(state, event);
  }
}

const FRAMING_TYPES: ReadonlySet<CanonicalEvent["type"]> = new Set([
  "run-started",
  "run-finished",
  "run-error",
  "run-aborted",
  "step-started",
  "step-finished",
  "source",
  "file",
  "interrupt-requested",
  "data",
  "raw",
]);

function isFramingEvent(event: CanonicalEvent): event is FramingEvent {
  return FRAMING_TYPES.has(event.type);
}

/**
 * Routes one canonical event to its tracker group.
 *
 * @param state - Current state.
 * @param event - The event to route.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function routeContent(
  state: TranslatorState,
  event: CanonicalEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  if (isTextReasoningEvent(event)) {
    return routeTextReasoning(state, event);
  }
  if (isToolEvent(event)) {
    return routeTool(state, event, options);
  }
  if (isFramingEvent(event)) {
    return routeFraming(state, event);
  }
  const exhaustive: never = event;
  return {
    state,
    intents: [],
    warnings: [makeWarning("unknown-event", `Unhandled canonical event: ${String(exhaustive)}`)],
    violation: false,
  };
}
