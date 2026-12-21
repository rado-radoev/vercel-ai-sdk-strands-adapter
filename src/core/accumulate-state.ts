/**
 * Shared accumulation state for `accumulateMessage` (SPEC §3.6).
 *
 * @packageDocumentation
 */

import type { CanonicalPart, CanonicalToolCallPart, CanonicalToolResultPart } from "./messages.js";
import type { RunOutcome } from "./ports.js";
import type { AdapterWarning } from "./warnings.js";

export type TextBlockAccumulation = {
  partIndex: number;
  text: string;
  open: boolean;
  stepIndex: number;
};

export type ReasoningBlockAccumulation = {
  partIndex: number;
  text: string;
  open: boolean;
};

export type ToolCallAccumulation = {
  partIndex: number;
  toolName: string;
  providerExecuted: boolean | undefined;
  reasoningSignature: string | undefined;
  hasResult: boolean;
};

export type AccumulationState = {
  parts: (CanonicalPart | undefined)[];
  messageId: string | undefined;
  textBlocks: Map<string, TextBlockAccumulation>;
  reasoningBlocks: Map<string, ReasoningBlockAccumulation>;
  toolCalls: Map<string, ToolCallAccumulation>;
  pendingToolStarts: Map<
    string,
    {
      toolName: string;
      providerExecuted: boolean | undefined;
      reasoningSignature: string | undefined;
    }
  >;
  seenSourceIds: Set<string>;
  stepIndex: number;
  outcome: RunOutcome | undefined;
  /** Warning sink (unknown variants, lossy sanitization). */
  warn: (warning: AdapterWarning) => void;
};

export function createAccumulationState(
  warn: (warning: AdapterWarning) => void = () => undefined,
): AccumulationState {
  return {
    parts: [],
    messageId: undefined,
    textBlocks: new Map(),
    reasoningBlocks: new Map(),
    toolCalls: new Map(),
    pendingToolStarts: new Map(),
    seenSourceIds: new Set(),
    stepIndex: -1,
    outcome: undefined,
    warn,
  };
}

/**
 * Appends a part and returns its index (parts are later replaced in place
 * or tombstoned with `undefined`).
 *
 * @param state - The accumulation state.
 * @param part - The part to append.
 * @returns The part index.
 * @internal
 */
export function appendPart(state: AccumulationState, part: CanonicalPart): number {
  state.parts.push(part);
  return state.parts.length - 1;
}

/**
 * Creates or updates the tool-call part for a call.
 *
 * @param state - The accumulation state.
 * @param toolCallId - The call id.
 * @param build - Builds the part from the existing one, when present.
 * @returns The call's accumulation record.
 * @internal
 */
export function upsertToolCallPart(
  state: AccumulationState,
  toolCallId: string,
  build: (existing: CanonicalToolCallPart | undefined) => CanonicalToolCallPart,
): ToolCallAccumulation {
  const existingAccumulation = state.toolCalls.get(toolCallId);
  if (existingAccumulation !== undefined) {
    const existingPart = state.parts[existingAccumulation.partIndex];
    const existingToolPart = existingPart?.type === "tool-call" ? existingPart : undefined;
    const updated = build(existingToolPart);
    state.parts[existingAccumulation.partIndex] = updated;
    existingAccumulation.toolName = updated.toolName;
    return existingAccumulation;
  }
  const part = build(undefined);
  const partIndex = appendPart(state, part);
  const accumulation: ToolCallAccumulation = {
    partIndex,
    toolName: part.toolName,
    providerExecuted: part.providerExecuted,
    reasoningSignature: part.reasoningSignature,
    hasResult: false,
  };
  state.toolCalls.set(toolCallId, accumulation);
  return accumulation;
}

/**
 * Appends a tool-result part, synthesizing the tool-call part first when
 * the output arrived without input (SPEC §3.6: `input: {}`, tool name from
 * the event or `"unknown"`). Duplicate terminal results are ignored.
 *
 * @param state - The accumulation state.
 * @param part - The result part to append.
 * @internal
 */
export function appendToolResult(state: AccumulationState, part: CanonicalToolResultPart): void {
  const accumulation = state.toolCalls.get(part.toolCallId);
  if (accumulation?.hasResult === true) {
    return;
  }
  if (accumulation === undefined) {
    upsertToolCallPart(state, part.toolCallId, () => ({
      type: "tool-call",
      toolCallId: part.toolCallId,
      toolName: part.toolName ?? "unknown",
      input: {},
    }));
  }
  const target = state.toolCalls.get(part.toolCallId);
  if (target !== undefined) {
    target.hasResult = true;
  }
  appendPart(state, part);
}
