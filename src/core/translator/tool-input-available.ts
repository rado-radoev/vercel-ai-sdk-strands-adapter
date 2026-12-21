/**
 * Tool input availability tracking (SPEC §5.3): authoritative input
 * reconciliation and input errors. Split from `tool-input-tracker.ts`
 * for the module-size cap.
 *
 * @packageDocumentation
 */

import { ToolInputParseError } from "../errors.js";
import type { ToolInputAvailableEvent, ToolInputErrorEvent } from "../events.js";
import { isJsonDeepEqual } from "../json.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type { ResolvedTranslatorOptions, ToolCallState, TranslatorState } from "./state.js";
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
import { sanitizeToolPayload } from "./tool-sanitize.js";

function reconcileAvailable(
  ensured: EnsuredCall,
  event: ToolInputAvailableEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const { resolvedId, call } = ensured;
  const warnings: AdapterWarning[] = [...ensured.warnings];
  const sanitized = sanitizeToolPayload(event.input);
  warnings.push(...sanitized.warnings);
  if (!sanitized.ok) {
    const error = new ToolInputParseError(
      `Tool input for call "${event.toolCallId}" is not JSON-serializable.`,
    );
    const failed: ToolCallState = { ...call, status: "input-error", toolName: event.toolName };
    return {
      state: withToolCall(ensured.state, resolvedId, failed, event.toolCallId),
      intents: [
        ...ensured.intents,
        inputErrorIntent({
          base: event,
          chunkId: resolvedId,
          toolName: event.toolName,
          inputText: call.inputText,
          error,
        }),
      ],
      warnings,
      violation: false,
    };
  }
  const input = sanitized.value;
  const parsed = parseAccumulatedInput(call.inputText);
  if (parsed.kind === "failed") {
    // Fragments are advisory; the available event carries the
    // authoritative input (ARCH-CONSULT-E1 Q-E1-3). Forward it and warn
    // rather than discarding a valid input over garbled fragments.
    warnings.push(
      makeWarning(
        "tool-input-unparseable",
        `Accumulated tool input for call "${event.toolCallId}" could not be parsed; authoritative input forwarded.`,
      ),
    );
  }
  if (parsed.kind === "parsed" && !isJsonDeepEqual(parsed.value, input)) {
    warnings.push(
      makeWarning(
        "tool-input-reconciled",
        `Tool call "${event.toolCallId}" streamed input differed from the authoritative input; authoritative input forwarded.`,
      ),
    );
  }
  const resolution = resolveAtAvailable(options, call, event.providerExecuted, event.toolName);
  warnings.push(...resolution.warnings);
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
    intents: [
      ...ensured.intents,
      {
        ...event,
        toolCallId: resolvedId,
        toolName: resolution.toolName,
        input,
        providerExecuted: resolution.providerExecuted,
      },
    ],
    warnings,
    violation: false,
  };
}

function repeatAvailable(
  state: TranslatorState,
  ensured: EnsuredCall,
  event: ToolInputAvailableEvent,
): TrackerResult {
  const { call } = ensured;
  if (call.input !== undefined && isJsonDeepEqual(call.input, event.input)) {
    return { state, intents: [], warnings: [], violation: false };
  }
  // First authoritative input wins (QA2-D48): a repeat available never
  // rewrites an input the client may already be executing.
  return {
    state,
    intents: [],
    warnings: [
      makeWarning(
        "tool-input-reconciled",
        `Tool call "${event.toolCallId}" input-available repeated with a different input; first input kept.`,
      ),
    ],
    violation: false,
  };
}

/**
 * Handles a tool-input-available event: accumulated fragments are
 * reconciled against the authoritative input. The authoritative input
 * always wins — parseable disagreement warns `tool-input-reconciled`,
 * unparseable fragments warn `tool-input-unparseable` and the input is
 * still forwarded (SPEC §5.4 behavior matrix). An available event
 * for an already-settled call is a re-start of a settled id: the
 * duplicate drops with `duplicate-block-start` (ADR-040.3).
 *
 * @param state - Current state.
 * @param event - The available event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolInputAvailable(
  state: TranslatorState,
  event: ToolInputAvailableEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const ensured = ensureStreamingCall(state, {
    base: event,
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    providerExecuted: undefined,
    reasoningSignature: event.reasoningSignature,
    repairWarning: "repair-synthesized-start",
  });
  if (!ensured.created && isTerminalStatus(ensured.call.status)) {
    // ADR-040.3: an available event for a settled id is a re-start —
    // the whole duplicate call drops with `duplicate-block-start`,
    // exactly as on the input-start path.
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "duplicate-block-start",
          `Tool call "${event.toolCallId}" was already settled; duplicate input available dropped.`,
        ),
      ],
      violation: true,
    };
  }
  if (
    !ensured.created &&
    (ensured.call.status === "input-available" || ensured.call.status === "approval-requested")
  ) {
    return repeatAvailable(state, ensured, event);
  }
  return reconcileAvailable(ensured, event, options);
}

/**
 * Handles a tool-input-error event.
 *
 * @param state - Current state.
 * @param event - The error event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolInputError(
  state: TranslatorState,
  event: ToolInputErrorEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const ensured = ensureStreamingCall(state, {
    base: event,
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    // Input-error repairs resolve at the synthesized start from the
    // error event's tool name (ADR-041).
    providerExecuted: resolveProviderExecuted(options, event.toolName, undefined, undefined),
    repairWarning: "repair-synthesized-start",
  });
  if (!ensured.created && isTerminalStatus(ensured.call.status)) {
    return {
      state,
      intents: [],
      warnings: [afterTerminalWarning(event.toolCallId, event.type)],
      violation: true,
    };
  }
  const failed: ToolCallState = {
    ...ensured.call,
    status: "input-error",
    toolName: event.toolName,
  };
  return {
    state: withToolCall(ensured.state, ensured.resolvedId, failed, event.toolCallId),
    intents: [...ensured.intents, { ...event, toolCallId: ensured.resolvedId }],
    warnings: ensured.warnings,
    violation: false,
  };
}
