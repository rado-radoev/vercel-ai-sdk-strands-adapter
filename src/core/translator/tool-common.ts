/**
 * Shared tool-tracking helpers (SPEC §5.3).
 *
 * @packageDocumentation
 */

import { serializeError, type ToolInputParseError } from "../errors.js";
import { isJsonValue } from "../json.js";
import type { JsonValue } from "../messages.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type {
  ResolvedTranslatorOptions,
  ToolCallState,
  TranslatorIntent,
  TranslatorState,
} from "./state.js";

/**
 * Stores a tool-call state under its resolved id and records the canonical
 * alias. Terminal calls are stored payload-free (QA2-D23): the entry
 * remains as a settled marker (id + status) so late events drop as
 * after-terminal, but accumulated input text and the authoritative input
 * are released.
 *
 * @param state - Current state.
 * @param resolvedId - Resolved output id.
 * @param call - The call state to store.
 * @param canonicalId - Canonical id from the event.
 * @returns Next state.
 * @internal
 */
export function withToolCall(
  state: TranslatorState,
  resolvedId: string,
  call: ToolCallState,
  canonicalId: string,
): TranslatorState {
  const stored: ToolCallState = isTerminalStatus(call.status)
    ? { ...call, inputText: "", inputBytes: 0, input: undefined }
    : call;
  const toolCalls = new Map(state.toolCalls);
  toolCalls.set(resolvedId, stored);
  const toolIdAliases = new Map(state.toolIdAliases);
  toolIdAliases.set(canonicalId, resolvedId);
  return { ...state, toolCalls, toolIdAliases };
}

/**
 * Looks up a tool call by canonical id.
 *
 * @param state - Current state.
 * @param canonicalId - Canonical id from the event.
 * @returns The resolved id and call state, when known.
 * @internal
 */
export function lookupCall(
  state: TranslatorState,
  canonicalId: string,
): { resolvedId: string; call: ToolCallState } | undefined {
  const resolvedId = state.toolIdAliases.get(canonicalId);
  if (resolvedId === undefined) {
    return undefined;
  }
  const call = state.toolCalls.get(resolvedId);
  if (call === undefined) {
    return undefined;
  }
  return { resolvedId, call };
}

/**
 * Resolves an output id for a tool call, suffixing on collision.
 *
 * @param state - Current state.
 * @param canonicalId - Canonical id from the event.
 * @returns The output id and whether a collision was renamed.
 * @internal
 */
export function resolveToolChunkId(
  state: TranslatorState,
  canonicalId: string,
): { chunkId: string; collided: boolean } {
  if (!state.toolCalls.has(canonicalId)) {
    return { chunkId: canonicalId, collided: false };
  }
  let suffix = 2;
  let candidate = `${canonicalId}-${String(suffix)}`;
  while (state.toolCalls.has(candidate)) {
    suffix += 1;
    candidate = `${canonicalId}-${String(suffix)}`;
  }
  return { chunkId: candidate, collided: true };
}

/**
 * Resolves `providerExecuted` for a genuine input start: the stated
 * value, else "not a client tool" (SPEC §5.3, ADR-041).
 *
 * @param options - Resolved translator options.
 * @param toolName - The tool name.
 * @param fromStart - Value stated on the input-start event.
 * @param fromAvailable - Value stated on the input-available event.
 * @returns The resolved flag.
 * @internal
 */
export function resolveProviderExecuted(
  options: ResolvedTranslatorOptions,
  toolName: string,
  fromStart: boolean | undefined,
  fromAvailable: boolean | undefined,
): boolean {
  if (fromStart !== undefined) {
    return fromStart;
  }
  if (fromAvailable !== undefined) {
    return fromAvailable;
  }
  return !options.clientTools.has(toolName);
}

/**
 * Outcome of ADR-041 `providerExecuted` resolution at input-available.
 *
 * @internal
 */
export type AvailableResolution = {
  readonly providerExecuted: boolean;
  readonly toolName: string;
  readonly warnings: readonly AdapterWarning[];
};

/**
 * Resolves `providerExecuted` and the tool name at `tool-input-available`
 * (ADR-041): the event's value wins, else "not a client tool" by the
 * event's real name. A locked value (genuine start) stands; a conflicting
 * resolution warns `tool-input-reconciled`. The event's tool name always
 * wins (repair starts carry a placeholder); a name change against a
 * locked call also warns.
 *
 * @param options - Resolved translator options.
 * @param call - The call state before availability.
 * @param eventProviderExecuted - Value stated on the available event.
 * @param eventToolName - The available event's tool name.
 * @returns The resolved flag, name, and any reconciliation warnings.
 * @internal
 */
export function resolveAtAvailable(
  options: ResolvedTranslatorOptions,
  call: ToolCallState,
  eventProviderExecuted: boolean | undefined,
  eventToolName: string,
): AvailableResolution {
  const warnings: AdapterWarning[] = [];
  const resolved = eventProviderExecuted ?? !options.clientTools.has(eventToolName);
  let providerExecuted = resolved;
  if (call.providerExecutedLocked && call.providerExecuted !== undefined) {
    providerExecuted = call.providerExecuted;
    if (resolved !== call.providerExecuted) {
      warnings.push(
        makeWarning(
          "tool-input-reconciled",
          `Tool call "${call.chunkId}" providerExecuted was locked at input start (${String(call.providerExecuted)}); conflicting available value ignored.`,
        ),
      );
    }
    if (eventToolName !== call.toolName) {
      warnings.push(
        makeWarning(
          "tool-input-reconciled",
          `Tool call "${call.chunkId}" tool name changed from "${call.toolName}" to "${eventToolName}" at input-available; event name forwarded.`,
        ),
      );
    }
  }
  return { providerExecuted, toolName: eventToolName, warnings };
}

/**
 * Checks whether a tool-call status is terminal.
 *
 * @param status - The call status.
 * @returns True for output/input-error terminal statuses.
 * @internal
 */
export function isTerminalStatus(status: ToolCallState["status"]): boolean {
  return (
    status === "output-available" ||
    status === "output-error" ||
    status === "output-denied" ||
    status === "input-error"
  );
}

/**
 * Builds the after-terminal warning for a dropped tool event.
 *
 * @param canonicalId - Canonical call id.
 * @param eventType - The dropped event type.
 * @returns The warning.
 * @internal
 */
export function afterTerminalWarning(canonicalId: string, eventType: string): AdapterWarning {
  return makeWarning(
    "event-after-terminal",
    `Tool event ${eventType} for call "${canonicalId}" arrived after its terminal state; dropped.`,
  );
}

/**
 * Builds id-collision warnings when a rename happened.
 *
 * @param collided - Whether the id was renamed.
 * @param canonicalId - Canonical call id.
 * @param resolvedId - Resolved output id.
 * @returns Zero or one warning.
 * @internal
 */
export function collisionWarnings(
  collided: boolean,
  canonicalId: string,
  resolvedId: string,
): AdapterWarning[] {
  if (!collided) {
    return [];
  }
  return [
    makeWarning(
      "id-collision",
      `Tool call id "${canonicalId}" was already used in this run; renamed to "${resolvedId}".`,
    ),
  ];
}

/**
 * Fields for a synthesized tool-input-start intent.
 *
 * @internal
 */
export type StartIntentSpec = {
  readonly base: { readonly runId: string; readonly sequence: number };
  readonly chunkId: string;
  readonly toolName: string;
  /** Omitted from the intent while unresolved (ADR-041 repair starts). */
  readonly providerExecuted: boolean | undefined;
  readonly reasoningSignature?: string | undefined;
};

/**
 * Builds a tool-input-start intent.
 *
 * @param spec - Intent fields.
 * @returns The intent.
 * @internal
 */
export function startIntent(spec: StartIntentSpec): TranslatorIntent {
  return {
    type: "tool-input-start",
    runId: spec.base.runId,
    sequence: spec.base.sequence,
    toolCallId: spec.chunkId,
    toolName: spec.toolName,
    ...(spec.providerExecuted !== undefined ? { providerExecuted: spec.providerExecuted } : {}),
    ...(spec.reasoningSignature !== undefined
      ? { reasoningSignature: spec.reasoningSignature }
      : {}),
  };
}

/**
 * Creates a fresh input-streaming call state.
 *
 * @param chunkId - Resolved output id.
 * @param toolName - The tool name.
 * @param providerExecuted - Resolved flag, or `undefined` while a repair
 * start awaits ADR-041 resolution at input-available.
 * @returns The call state.
 * @internal
 */
export function newStreamingCall(
  chunkId: string,
  toolName: string,
  providerExecuted: boolean | undefined,
): ToolCallState {
  return {
    status: "input-streaming",
    chunkId,
    toolName,
    inputText: "",
    inputBytes: 0,
    input: undefined,
    providerExecuted,
    providerExecutedLocked: providerExecuted !== undefined,
  };
}

/**
 * Result of ensuring a tool call exists.
 *
 * @internal
 */
export type EnsuredCall = {
  readonly state: TranslatorState;
  readonly resolvedId: string;
  readonly call: ToolCallState;
  readonly intents: readonly TranslatorIntent[];
  readonly warnings: readonly AdapterWarning[];
  readonly created: boolean;
};

/**
 * Ensures a tool call exists, synthesizing the input-start framing when the
 * call is unknown. Existing calls are returned unchanged (callers decide
 * terminal handling).
 *
 * @param state - Current state.
 * @param spec - Call identity and framing fields.
 * @returns The ensured call with any synthesized intents/warnings.
 * @internal
 */
export function ensureStreamingCall(
  state: TranslatorState,
  spec: {
    readonly base: { readonly runId: string; readonly sequence: number };
    readonly toolCallId: string;
    readonly toolName: string;
    /** `undefined` leaves the repair start unresolved (ADR-041). */
    readonly providerExecuted: boolean | undefined;
    readonly reasoningSignature?: string | undefined;
    /** Warning raised when the start framing is synthesized. */
    readonly repairWarning: "delta-without-start" | "repair-synthesized-start";
  },
): EnsuredCall {
  const existing = lookupCall(state, spec.toolCallId);
  if (existing !== undefined) {
    return {
      state,
      resolvedId: existing.resolvedId,
      call: existing.call,
      intents: [],
      warnings: [],
      created: false,
    };
  }
  const resolved = resolveToolChunkId(state, spec.toolCallId);
  const call = newStreamingCall(resolved.chunkId, spec.toolName, spec.providerExecuted);
  const warnings = collisionWarnings(resolved.collided, spec.toolCallId, resolved.chunkId);
  warnings.push(
    makeWarning(
      spec.repairWarning,
      `Tool call "${spec.toolCallId}" arrived without an input start; start synthesized.`,
    ),
  );
  return {
    state: withToolCall(state, resolved.chunkId, call, spec.toolCallId),
    resolvedId: resolved.chunkId,
    call,
    intents: [
      startIntent({
        base: spec.base,
        chunkId: resolved.chunkId,
        toolName: spec.toolName,
        providerExecuted: spec.providerExecuted,
        reasoningSignature: spec.reasoningSignature,
      }),
    ],
    warnings,
    created: true,
  };
}

/**
 * Outcome of parsing accumulated partial tool-input JSON.
 *
 * @internal
 */
export type ParseOutcome =
  | { readonly kind: "empty" }
  | { readonly kind: "parsed"; readonly value: JsonValue }
  | { readonly kind: "failed" };

/**
 * Parses accumulated tool-input text.
 *
 * @param inputText - Accumulated fragments.
 * @returns The parse outcome.
 * @internal
 */
export function parseAccumulatedInput(inputText: string): ParseOutcome {
  if (inputText.trim() === "") {
    return { kind: "empty" };
  }
  try {
    const parsed: unknown = JSON.parse(inputText);
    // JSON.parse can still produce non-JSON values (e.g. 1e999 →
    // Infinity); those fail rather than silently coercing (QA2-D40).
    if (!isJsonValue(parsed)) {
      return { kind: "failed" };
    }
    return { kind: "parsed", value: parsed };
  } catch {
    return { kind: "failed" };
  }
}

type InputErrorIntentSpec = {
  readonly base: { readonly runId: string; readonly sequence: number };
  readonly chunkId: string;
  readonly toolName: string;
  readonly inputText: string;
  readonly error: ToolInputParseError;
};

/**
 * Builds a tool-input-error intent.
 *
 * @param spec - Intent fields.
 * @returns The intent.
 * @internal
 */
export function inputErrorIntent(spec: InputErrorIntentSpec): TranslatorIntent {
  return {
    type: "tool-input-error",
    runId: spec.base.runId,
    sequence: spec.base.sequence,
    toolCallId: spec.chunkId,
    toolName: spec.toolName,
    inputText: spec.inputText,
    error: serializeError(spec.error),
  };
}
