/**
 * Text and reasoning accumulation for `accumulateMessage` (SPEC §3.6).
 *
 * @packageDocumentation
 */

import {
  appendPart,
  type AccumulationState,
  type TextBlockAccumulation,
} from "./accumulate-state.js";
import type { CanonicalEvent, TextEndEvent } from "./events.js";
import type { CanonicalReasoningPart, CanonicalTextPart } from "./messages.js";

export function replaceTextPart(
  state: AccumulationState,
  block: TextBlockAccumulation,
  text: string,
): void {
  const existing = state.parts[block.partIndex];
  if (existing?.type !== "text") {
    return;
  }
  const citations = existing.citations;
  const updated: CanonicalTextPart =
    citations === undefined ? { type: "text", text } : { type: "text", text, citations };
  state.parts[block.partIndex] = updated;
  block.text = text;
}

export function handleTextStart(state: AccumulationState, blockId: string): void {
  if (state.textBlocks.has(blockId)) {
    return;
  }
  const partIndex = appendPart(state, { type: "text", text: "" });
  state.textBlocks.set(blockId, { partIndex, text: "", open: true, stepIndex: state.stepIndex });
}

export function handleTextDelta(state: AccumulationState, blockId: string, delta: string): void {
  if (!state.textBlocks.has(blockId)) {
    handleTextStart(state, blockId);
  }
  const block = state.textBlocks.get(blockId);
  if (block === undefined) {
    return;
  }
  replaceTextPart(state, block, block.text + delta);
}

export function handleTextEnd(state: AccumulationState, event: TextEndEvent): void {
  const block = state.textBlocks.get(event.blockId);
  if (block === undefined) {
    return;
  }
  block.open = false;
  if (event.citations !== undefined) {
    const existing = state.parts[block.partIndex];
    if (existing?.type === "text") {
      state.parts[block.partIndex] = {
        type: "text",
        text: existing.text,
        citations: event.citations,
      };
    }
  }
  if (block.text === "") {
    state.parts[block.partIndex] = undefined;
  }
}

export function handleReasoningStart(state: AccumulationState, blockId: string): void {
  if (state.reasoningBlocks.has(blockId)) {
    return;
  }
  const partIndex = appendPart(state, { type: "reasoning", text: "" });
  state.reasoningBlocks.set(blockId, { partIndex, text: "", open: true });
}

export function handleReasoningDelta(
  state: AccumulationState,
  blockId: string,
  delta: string,
): void {
  if (!state.reasoningBlocks.has(blockId)) {
    handleReasoningStart(state, blockId);
  }
  const block = state.reasoningBlocks.get(blockId);
  if (block === undefined) {
    return;
  }
  block.text += delta;
  const existing = state.parts[block.partIndex];
  if (existing?.type === "reasoning") {
    state.parts[block.partIndex] = { ...existing, text: block.text };
  }
}

export function handleReasoningEnd(
  state: AccumulationState,
  blockId: string,
  event: Extract<CanonicalEvent, { type: "reasoning-end" }>,
): void {
  if (!state.reasoningBlocks.has(blockId)) {
    handleReasoningStart(state, blockId);
  }
  const block = state.reasoningBlocks.get(blockId);
  if (block === undefined) {
    return;
  }
  block.open = false;
  const part: CanonicalReasoningPart = {
    type: "reasoning",
    text: block.text,
    ...(event.signature !== undefined ? { signature: event.signature } : {}),
    ...(event.redactedContent !== undefined ? { redactedContent: event.redactedContent } : {}),
    ...(event.providerData !== undefined ? { providerData: event.providerData } : {}),
  };
  const hasFidelity =
    part.signature !== undefined ||
    part.redactedContent !== undefined ||
    part.providerData !== undefined;
  if (block.text === "" && !hasFidelity) {
    state.parts[block.partIndex] = undefined;
    return;
  }
  state.parts[block.partIndex] = part;
}
