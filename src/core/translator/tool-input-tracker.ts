/**
 * Tool input tracking (SPEC §5.3): start and partial-JSON deltas under
 * the byte cap. Availability reconciliation lives in
 * `tool-input-available.ts`.
 *
 * @packageDocumentation
 */

import { ToolInputTooLargeError, serializeError } from "../errors.js";
import type { ToolInputDeltaEvent, ToolInputStartEvent } from "../events.js";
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
  collisionWarnings,
  ensureStreamingCall,
  isTerminalStatus,
  lookupCall,
  newStreamingCall,
  resolveProviderExecuted,
  resolveToolChunkId,
  withToolCall,
  type EnsuredCall,
} from "./tool-common.js";

const textEncoder = new TextEncoder();

/**
 * Handles a tool-input-start event.
 *
 * @param state - Current state.
 * @param event - The start event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolInputStart(
  state: TranslatorState,
  event: ToolInputStartEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const existing = lookupCall(state, event.toolCallId);
  if (existing !== undefined && isTerminalStatus(existing.call.status)) {
    // ADR-040/QA1-D10: a settled tool id is never reused — the whole
    // duplicate call drops (suffixing applies only among open calls).
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "duplicate-block-start",
          `Tool call "${event.toolCallId}" was already settled; duplicate input start dropped.`,
        ),
      ],
      violation: true,
    };
  }
  if (existing?.call.status === "input-streaming" && existing.call.inputBytes === 0) {
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "duplicate-block-start",
          `Tool call "${event.toolCallId}" input was started twice.`,
        ),
      ],
      violation: true,
    };
  }
  const resolved = resolveToolChunkId(state, event.toolCallId);
  const providerExecuted = resolveProviderExecuted(
    options,
    event.toolName,
    event.providerExecuted,
    undefined,
  );
  const call = newStreamingCall(resolved.chunkId, event.toolName, providerExecuted);
  const intent: TranslatorIntent = {
    ...event,
    toolCallId: resolved.chunkId,
    providerExecuted,
  };
  return {
    state: withToolCall(state, resolved.chunkId, call, event.toolCallId),
    intents: [intent],
    warnings: collisionWarnings(resolved.collided, event.toolCallId, resolved.chunkId),
    violation: false,
  };
}

function applyInputFragment(
  ensured: EnsuredCall,
  event: ToolInputDeltaEvent,
  options: ResolvedTranslatorOptions,
  prefixWarnings: readonly AdapterWarning[],
): TrackerResult {
  const { resolvedId, call } = ensured;
  const fragmentBytes = textEncoder.encode(event.inputTextDelta).byteLength;
  const totalBytes = call.inputBytes + fragmentBytes;
  if (totalBytes > options.maxToolInputBytes) {
    const error = new ToolInputTooLargeError(
      `Tool input for call "${event.toolCallId}" exceeded the ${String(options.maxToolInputBytes)} byte cap (${String(totalBytes)} bytes received).`,
    );
    const errorIntent: TranslatorIntent = {
      type: "tool-input-error",
      runId: event.runId,
      sequence: event.sequence,
      toolCallId: resolvedId,
      toolName: call.toolName,
      // Bounded: only the pre-fragment accumulation (≤ cap) is carried;
      // the crossing fragment is reported by byte count, never echoed.
      inputText: call.inputText,
      error: serializeError(error),
    };
    const failed: ToolCallState = { ...call, status: "input-error", inputBytes: totalBytes };
    return {
      state: withToolCall(ensured.state, resolvedId, failed, event.toolCallId),
      intents: [...ensured.intents, errorIntent],
      warnings: [
        ...prefixWarnings,
        makeWarning(
          "tool-input-truncated",
          `Tool input for call "${event.toolCallId}" exceeded the byte cap and was truncated.`,
        ),
      ],
      violation: ensured.created,
    };
  }
  const updated: ToolCallState = {
    ...call,
    inputText: call.inputText + event.inputTextDelta,
    inputBytes: totalBytes,
  };
  return {
    state: withToolCall(ensured.state, resolvedId, updated, event.toolCallId),
    intents: [...ensured.intents, { ...event, toolCallId: resolvedId }],
    warnings: prefixWarnings,
    violation: ensured.created,
  };
}

/**
 * Handles a tool-input-delta event: fragments accumulate under the byte
 * cap; crossing it produces a tool-input error and terminates the call.
 *
 * @param state - Current state.
 * @param event - The delta event.
 * @param options - Resolved translator options.
 * @returns Tracker result.
 * @internal
 */
export function trackToolInputDelta(
  state: TranslatorState,
  event: ToolInputDeltaEvent,
  options: ResolvedTranslatorOptions,
): TrackerResult {
  const ensured = ensureStreamingCall(state, {
    base: event,
    toolCallId: event.toolCallId,
    toolName: "unknown",
    providerExecuted: undefined,
    repairWarning: "delta-without-start",
  });
  if (!ensured.created && ensured.call.status !== "input-streaming") {
    if (isTerminalStatus(ensured.call.status)) {
      return {
        state,
        intents: [],
        warnings: [afterTerminalWarning(event.toolCallId, event.type)],
        violation: true,
      };
    }
    // Input already available: late fragments reconcile against the
    // authoritative input and drop (QA2-D47).
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "tool-input-reconciled",
          `Tool input delta for call "${event.toolCallId}" arrived after input-available; dropped.`,
        ),
      ],
      violation: false,
    };
  }
  return applyInputFragment(ensured, event, options, ensured.warnings);
}
