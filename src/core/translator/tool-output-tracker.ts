/**
 * Tool output tracking (SPEC §5.3): outputs, including
 * output-without-input repair. Progress and step-boundary closure
 * live in `tool-progress-tracker.ts`.
 *
 * @packageDocumentation
 */

import { ToolInputParseError } from "../errors.js";
import type {
  ToolOutputAvailableEvent,
  ToolOutputDeniedEvent,
  ToolOutputErrorEvent,
} from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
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
  parseAccumulatedInput,
  resolveAtAvailable,
  resolveProviderExecuted,
  withToolCall,
  type EnsuredCall,
} from "./tool-common.js";
import { sanitizeOutputContent } from "./tool-sanitize.js";

type OutputEvent = ToolOutputAvailableEvent | ToolOutputErrorEvent | ToolOutputDeniedEvent;

type PreparedOutput = {
  readonly state: TranslatorState;
  readonly resolvedId: string;
  readonly call: ToolCallState;
  readonly intents: readonly TranslatorIntent[];
  readonly warnings: readonly AdapterWarning[];
  readonly violation: boolean;
  readonly proceed: boolean;
};

function finalizeEmptyInput(ensured: EnsuredCall, event: OutputEvent): PreparedOutput {
  const { resolvedId, call } = ensured;
  // No fragments ever streamed: the output proceeds with an
  // accumulation-only empty input and no available intent (QA2-D48).
  const updated: ToolCallState = { ...call, status: "input-available", input: {} };
  return {
    state: withToolCall(ensured.state, resolvedId, updated, event.toolCallId),
    resolvedId,
    call: updated,
    intents: [],
    warnings: [
      makeWarning(
        "block-not-open",
        `Tool output for call "${event.toolCallId}" arrived while input was still streaming; no input fragments had streamed.`,
      ),
    ],
    violation: true,
    proceed: true,
  };
}

function finalizeUnparseableInput(ensured: EnsuredCall, event: OutputEvent): PreparedOutput {
  const { resolvedId, call } = ensured;
  const error = new ToolInputParseError(
    `Accumulated tool input for call "${event.toolCallId}" is not valid JSON.`,
  );
  const failed: ToolCallState = { ...call, status: "input-error" };
  return {
    state: withToolCall(ensured.state, resolvedId, failed, event.toolCallId),
    resolvedId,
    call: failed,
    intents: [
      inputErrorIntent({
        base: event,
        chunkId: resolvedId,
        toolName: call.toolName,
        inputText: call.inputText,
        error,
      }),
    ],
    warnings: [
      makeWarning(
        "tool-input-unparseable",
        `Tool output for call "${event.toolCallId}" dropped: accumulated input could not be parsed.`,
      ),
    ],
    violation: false,
    proceed: false,
  };
}

function finalizeStreamingInput(
  ensured: EnsuredCall,
  event: OutputEvent,
  options: ResolvedTranslatorOptions,
): PreparedOutput {
  const { resolvedId, call } = ensured;
  const parsed = parseAccumulatedInput(call.inputText);
  if (parsed.kind === "empty") {
    return finalizeEmptyInput(ensured, event);
  }
  if (parsed.kind === "failed") {
    return finalizeUnparseableInput(ensured, event);
  }
  const input = parsed.value;
  const eventToolName =
    event.type === "tool-output-available" ? (event.toolName ?? call.toolName) : call.toolName;
  const resolution = resolveAtAvailable(options, call, undefined, eventToolName);
  const availableIntent: TranslatorIntent = {
    type: "tool-input-available",
    runId: event.runId,
    sequence: event.sequence,
    toolCallId: resolvedId,
    toolName: resolution.toolName,
    input,
    providerExecuted: resolution.providerExecuted,
  };
  const updated: ToolCallState = {
    ...call,
    status: "input-available",
    toolName: resolution.toolName,
    input,
    inputText: "",
    providerExecuted: resolution.providerExecuted,
    providerExecutedLocked: true,
  };
  return {
    state: withToolCall(ensured.state, resolvedId, updated, event.toolCallId),
    resolvedId,
    call: updated,
    intents: [availableIntent],
    warnings: [
      makeWarning(
        "block-not-open",
        `Tool output for call "${event.toolCallId}" arrived while input was still streaming; input finalized from accumulated fragments.`,
      ),
      ...resolution.warnings,
    ],
    violation: true,
    proceed: true,
  };
}

function prepareForOutput(
  state: TranslatorState,
  event: OutputEvent,
  options: ResolvedTranslatorOptions,
): PreparedOutput {
  const toolName =
    event.type === "tool-output-available" ? (event.toolName ?? "unknown") : "unknown";
  const ensured = ensureStreamingCall(state, {
    base: event,
    toolCallId: event.toolCallId,
    toolName,
    // Output repairs resolve at the synthesized start from the output
    // event's tool name (ADR-041, SPEC §5.5 F3.3).
    providerExecuted: resolveProviderExecuted(options, toolName, undefined, undefined),
    repairWarning: "repair-synthesized-start",
  });
  if (ensured.created) {
    const call: ToolCallState = { ...ensured.call, status: "input-available" };
    return {
      state: withToolCall(ensured.state, ensured.resolvedId, call, event.toolCallId),
      resolvedId: ensured.resolvedId,
      call,
      intents: ensured.intents,
      warnings: ensured.warnings,
      violation: true,
      proceed: true,
    };
  }
  if (isTerminalStatus(ensured.call.status)) {
    return {
      state,
      resolvedId: ensured.resolvedId,
      call: ensured.call,
      intents: [],
      warnings: [afterTerminalWarning(event.toolCallId, event.type)],
      violation: true,
      proceed: false,
    };
  }
  if (ensured.call.status === "input-streaming") {
    return finalizeStreamingInput(ensured, event, options);
  }
  return {
    state,
    resolvedId: ensured.resolvedId,
    call: ensured.call,
    intents: [],
    warnings: [],
    violation: false,
    proceed: true,
  };
}

function finishOutput(
  prepared: PreparedOutput,
  event: OutputEvent,
  status: ToolCallState["status"],
  preliminary: boolean,
): TrackerResult {
  if (!prepared.proceed) {
    return {
      state: prepared.state,
      intents: prepared.intents,
      warnings: prepared.warnings,
      violation: prepared.violation,
    };
  }
  const updated: ToolCallState = preliminary ? prepared.call : { ...prepared.call, status };
  return {
    state: withToolCall(prepared.state, prepared.resolvedId, updated, event.toolCallId),
    intents: [...prepared.intents, { ...event, toolCallId: prepared.resolvedId }],
    warnings: prepared.warnings,
    violation: prepared.violation,
  };
}

/**
 * Handles a tool-output-available event (preliminary outputs forward
 * without terminalizing the call). Unserializable content terminalizes
 * the call with a tool-output error instead of throwing downstream
 * (QA1-D11).
 *
 * @param state - Current state.
 * @param event - The output event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolOutputAvailable(
  state: TranslatorState,
  event: ToolOutputAvailableEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const prepared = prepareForOutput(state, event, options);
  if (!prepared.proceed) {
    return finishOutput(prepared, event, "output-available", event.preliminary === true);
  }
  const sanitized = sanitizeOutputContent(event.content);
  if (!sanitized.ok) {
    const errorIntent: TranslatorIntent = {
      type: "tool-output-error",
      runId: event.runId,
      sequence: event.sequence,
      toolCallId: prepared.resolvedId,
      errorText: "Tool output could not be serialized as JSON.",
    };
    const failed: ToolCallState = { ...prepared.call, status: "output-error" };
    return {
      state: withToolCall(prepared.state, prepared.resolvedId, failed, event.toolCallId),
      intents: [...prepared.intents, errorIntent],
      warnings: [
        ...prepared.warnings,
        ...sanitized.warnings,
        makeWarning(
          "json-lossy-conversion",
          `Tool output for call "${event.toolCallId}" could not be serialized as JSON; output error emitted.`,
        ),
      ],
      violation: prepared.violation,
    };
  }
  const sanitizedEvent: ToolOutputAvailableEvent = { ...event, content: sanitized.content };
  const finished = finishOutput(
    prepared,
    sanitizedEvent,
    "output-available",
    event.preliminary === true,
  );
  return { ...finished, warnings: [...finished.warnings, ...sanitized.warnings] };
}

/**
 * Handles a tool-output-error event.
 *
 * @param state - Current state.
 * @param event - The output error event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolOutputError(
  state: TranslatorState,
  event: ToolOutputErrorEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const prepared = prepareForOutput(state, event, options);
  return finishOutput(prepared, event, "output-error", false);
}

/**
 * Handles a tool-output-denied event.
 *
 * @param state - Current state.
 * @param event - The denied event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolOutputDenied(
  state: TranslatorState,
  event: ToolOutputDeniedEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const prepared = prepareForOutput(state, event, options);
  return finishOutput(prepared, event, "output-denied", false);
}
