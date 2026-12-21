/**
 * Tool approval tracking (SPEC §5.3): approval requests synthesize framing
 * only when the call input is carried; denials terminalize the call with a
 * synthesized denied output.
 *
 * @packageDocumentation
 */

import { ToolInputParseError } from "../errors.js";
import type { ToolApprovalRequestedEvent, ToolApprovalRespondedEvent } from "../events.js";
import type { AdapterWarning } from "../warnings.js";
import type {
  ResolvedTranslatorOptions,
  ToolCallState,
  TranslatorIntent,
  TranslatorState,
} from "./state.js";
import type { TrackerResult } from "./text-tracker.js";
import {
  afterTerminalWarning,
  ensureStreamingCall,
  inputErrorIntent,
  isTerminalStatus,
  lookupCall,
  resolveAtAvailable,
  withToolCall,
} from "./tool-common.js";
import { finalizeStreamingApproval } from "./tool-approval-finalize.js";
import { sanitizeToolPayload } from "./tool-sanitize.js";

function requestForNewCall(
  state: TranslatorState,
  spec: {
    readonly event: ToolApprovalRequestedEvent;
    readonly toolCallId: string;
    readonly options: ResolvedTranslatorOptions;
  },
): TrackerResult {
  const { event, toolCallId, options } = spec;
  const toolName = event.name ?? "unknown";
  const ensured = ensureStreamingCall(state, {
    base: event,
    toolCallId,
    toolName,
    providerExecuted: undefined,
    repairWarning: "repair-synthesized-start",
  });
  const sanitized = sanitizeToolPayload(event.input);
  if (!sanitized.ok) {
    const failed: ToolCallState = { ...ensured.call, status: "input-error" };
    return {
      state: withToolCall(ensured.state, ensured.resolvedId, failed, toolCallId),
      intents: [
        ...ensured.intents,
        inputErrorIntent({
          base: event,
          chunkId: ensured.resolvedId,
          toolName,
          inputText: "",
          error: new ToolInputParseError(
            `Tool input for call "${toolCallId}" is not JSON-serializable.`,
          ),
        }),
      ],
      warnings: [...ensured.warnings, ...sanitized.warnings],
      violation: false,
    };
  }
  const resolution = resolveAtAvailable(options, ensured.call, undefined, toolName);
  const intents: TranslatorIntent[] = [
    ...ensured.intents,
    {
      type: "tool-input-available",
      runId: event.runId,
      sequence: event.sequence,
      toolCallId: ensured.resolvedId,
      toolName: resolution.toolName,
      input: sanitized.value,
      providerExecuted: resolution.providerExecuted,
    },
  ];
  const updated: ToolCallState = {
    ...ensured.call,
    status: "approval-requested",
    toolName: resolution.toolName,
    input: sanitized.value,
    providerExecuted: resolution.providerExecuted,
    providerExecutedLocked: true,
  };
  intents.push({ ...event, toolCallId: ensured.resolvedId });
  return {
    state: withToolCall(ensured.state, ensured.resolvedId, updated, toolCallId),
    intents,
    warnings: [...ensured.warnings, ...sanitized.warnings, ...resolution.warnings],
    violation: false,
  };
}

/**
 * Handles a tool-approval-requested event: framing is synthesized only when
 * the event carries the call input (input is never invented).
 *
 * @param state - Current state.
 * @param event - The approval request event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolApprovalRequested(
  state: TranslatorState,
  event: ToolApprovalRequestedEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const toolCallId = event.toolCallId;
  if (toolCallId === undefined) {
    return { state, intents: [event], warnings: [], violation: false };
  }
  const existing = lookupCall(state, toolCallId);
  if (existing === undefined) {
    if (event.input === undefined) {
      return { state, intents: [event], warnings: [], violation: false };
    }
    return requestForNewCall(state, { event, toolCallId, options });
  }
  const { resolvedId, call } = existing;
  if (isTerminalStatus(call.status)) {
    return {
      state,
      intents: [],
      warnings: [afterTerminalWarning(toolCallId, event.type)],
      violation: true,
    };
  }
  const intents: TranslatorIntent[] = [];
  const warnings: AdapterWarning[] = [];
  let workingCall = call;
  if (call.status === "input-streaming" && event.input !== undefined) {
    const sanitized = sanitizeToolPayload(event.input);
    warnings.push(...sanitized.warnings);
    if (!sanitized.ok) {
      const failed: ToolCallState = { ...call, status: "input-error" };
      return {
        state: withToolCall(state, resolvedId, failed, toolCallId),
        intents: [
          inputErrorIntent({
            base: event,
            chunkId: resolvedId,
            toolName: call.toolName,
            inputText: call.inputText,
            error: new ToolInputParseError(
              `Tool input for call "${toolCallId}" is not JSON-serializable.`,
            ),
          }),
        ],
        warnings,
        violation: false,
      };
    }
    const resolution = resolveAtAvailable(options, call, undefined, event.name ?? call.toolName);
    warnings.push(...resolution.warnings);
    intents.push({
      type: "tool-input-available",
      runId: event.runId,
      sequence: event.sequence,
      toolCallId: resolvedId,
      toolName: resolution.toolName,
      input: sanitized.value,
      providerExecuted: resolution.providerExecuted,
    });
    workingCall = {
      ...call,
      toolName: resolution.toolName,
      input: sanitized.value,
      providerExecuted: resolution.providerExecuted,
      providerExecutedLocked: true,
    };
  }
  const updated: ToolCallState = { ...workingCall, status: "approval-requested" };
  intents.push({ ...event, toolCallId: resolvedId });
  return {
    state: withToolCall(state, resolvedId, updated, toolCallId),
    intents,
    warnings,
    violation: false,
  };
}

/**
 * Handles a tool-approval-responded event. A denial also emits a
 * synthesized tool-output-denied intent so the call reaches a terminal
 * state on the wire. A response while input is still streaming first
 * finalizes the input from accumulated fragments (QA2-D48): parseable
 * fragments emit `tool-input-available` before the response; empty or
 * unparseable fragments drop the response with a warning.
 *
 * @param state - Current state.
 * @param event - The approval response event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolApprovalResponded(
  state: TranslatorState,
  event: ToolApprovalRespondedEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const toolCallId = event.toolCallId;
  if (toolCallId === undefined) {
    return { state, intents: [event], warnings: [], violation: false };
  }
  const existing = lookupCall(state, toolCallId);
  if (existing === undefined) {
    return { state, intents: [event], warnings: [], violation: false };
  }
  const { resolvedId, call } = existing;
  if (isTerminalStatus(call.status)) {
    return {
      state,
      intents: [],
      warnings: [afterTerminalWarning(toolCallId, event.type)],
      violation: true,
    };
  }
  const intents: TranslatorIntent[] = [];
  const warnings: AdapterWarning[] = [];
  let workingCall = call;
  if (call.status === "input-streaming") {
    const finalized = finalizeStreamingApproval({
      state,
      event,
      toolCallId,
      resolvedId,
      call,
      options,
    });
    if (finalized.kind === "dropped") {
      return finalized.result;
    }
    intents.push(finalized.intent);
    warnings.push(...finalized.warnings);
    workingCall = finalized.call;
  }
  intents.push({ ...event, toolCallId: resolvedId });
  if (event.approved) {
    const updated: ToolCallState = { ...workingCall, status: "input-available" };
    return {
      state: withToolCall(state, resolvedId, updated, toolCallId),
      intents,
      warnings,
      violation: false,
    };
  }
  intents.push({
    type: "tool-output-denied",
    runId: event.runId,
    sequence: event.sequence,
    toolCallId: resolvedId,
    ...(event.reason !== undefined ? { reason: event.reason } : {}),
  });
  const updated: ToolCallState = { ...workingCall, status: "output-denied" };
  return {
    state: withToolCall(state, resolvedId, updated, toolCallId),
    intents,
    warnings,
    violation: false,
  };
}
