/**
 * Reasoning block tracking (SPEC §5.2): lazy starts, fidelity-preserving
 * ends (signature/redacted content survive empty text).
 *
 * @packageDocumentation
 */

import type { ReasoningDeltaEvent, ReasoningEndEvent, ReasoningStartEvent } from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type { ReasoningBlockState, TranslatorIntent, TranslatorState } from "./state.js";
import {
  collisionWarning,
  resolveChunkId,
  withReasoningBlock,
  type TrackerResult,
} from "./text-tracker.js";

/**
 * Handles a reasoning-start event.
 *
 * @param state - Current state.
 * @param event - The start event.
 * @returns Tracker result.
 * @internal
 */
export function trackReasoningStart(
  state: TranslatorState,
  event: ReasoningStartEvent,
): TrackerResult {
  const existingId = state.reasoningIdAliases.get(event.blockId);
  const existing = existingId === undefined ? undefined : state.reasoningBlocks.get(existingId);
  if (existing?.status === "open" && !existing.emitted) {
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "duplicate-block-start",
          `Reasoning block "${event.blockId}" was started twice.`,
        ),
      ],
      violation: true,
    };
  }
  const resolved = resolveChunkId(state, event.blockId);
  const warnings: AdapterWarning[] = [];
  if (resolved.collided) {
    warnings.push(collisionWarning(event.blockId, resolved.chunkId));
  }
  const block: ReasoningBlockState = { status: "open", chunkId: resolved.chunkId, emitted: false };
  return {
    state: withReasoningBlock(state, resolved.chunkId, block, event.blockId),
    intents: [],
    warnings,
    violation: false,
  };
}

/**
 * Handles a reasoning-delta event.
 *
 * @param state - Current state.
 * @param event - The delta event.
 * @returns Tracker result.
 * @internal
 */
export function trackReasoningDelta(
  state: TranslatorState,
  event: ReasoningDeltaEvent,
): TrackerResult {
  const existingId = state.reasoningIdAliases.get(event.blockId);
  const existing = existingId === undefined ? undefined : state.reasoningBlocks.get(existingId);
  if (event.delta === "") {
    // Empty deltas never create blocks (QA2-D53): silent on an open
    // block, a delta-without-start warning otherwise.
    if (existing?.status === "open") {
      return { state, intents: [], warnings: [], violation: false };
    }
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "delta-without-start",
          `Empty reasoning delta for block "${event.blockId}" arrived without an open start; dropped.`,
        ),
      ],
      violation: true,
    };
  }
  if (existing === undefined || existing.status === "closed") {
    const resolved = resolveChunkId(state, event.blockId);
    const warnings: AdapterWarning[] = [
      makeWarning(
        "delta-without-start",
        `Reasoning delta for block "${event.blockId}" arrived without an open start; start synthesized.`,
      ),
    ];
    if (resolved.collided) {
      warnings.push(collisionWarning(event.blockId, resolved.chunkId));
    }
    const block: ReasoningBlockState = { status: "open", chunkId: resolved.chunkId, emitted: true };
    const nextState = withReasoningBlock(state, resolved.chunkId, block, event.blockId);
    const startIntent: TranslatorIntent = {
      type: "reasoning-start",
      runId: event.runId,
      sequence: event.sequence,
      blockId: resolved.chunkId,
    };
    const deltaIntent: TranslatorIntent = { ...event, blockId: resolved.chunkId };
    return { state: nextState, intents: [startIntent, deltaIntent], warnings, violation: true };
  }
  const intents: TranslatorIntent[] = [];
  let nextState = state;
  if (!existing.emitted) {
    const startIntent: TranslatorIntent = {
      type: "reasoning-start",
      runId: event.runId,
      sequence: event.sequence,
      blockId: existing.chunkId,
    };
    intents.push(startIntent);
    nextState = withReasoningBlock(
      state,
      existing.chunkId,
      { ...existing, emitted: true },
      event.blockId,
    );
  }
  intents.push({ ...event, blockId: existing.chunkId });
  return { state: nextState, intents, warnings: [], violation: false };
}

/**
 * Handles a reasoning-end event. A pending (never-emitted) block emits
 * start+end only when the end carries fidelity data (signature,
 * redactedContent, or providerData); otherwise it is dropped entirely.
 *
 * @param state - Current state.
 * @param event - The end event.
 * @returns Tracker result.
 * @internal
 */
export function trackReasoningEnd(state: TranslatorState, event: ReasoningEndEvent): TrackerResult {
  const existingId = state.reasoningIdAliases.get(event.blockId);
  const existing = existingId === undefined ? undefined : state.reasoningBlocks.get(existingId);
  if (existing === undefined || existing.status === "closed") {
    return {
      state,
      intents: [],
      warnings: [
        makeWarning(
          "block-not-open",
          `Reasoning end for block "${event.blockId}" with no open block.`,
        ),
      ],
      violation: true,
    };
  }
  const closed: ReasoningBlockState = { ...existing, status: "closed" };
  const nextState = withReasoningBlock(state, existing.chunkId, closed, event.blockId);
  if (existing.emitted) {
    return {
      state: nextState,
      intents: [{ ...event, blockId: existing.chunkId }],
      warnings: [],
      violation: false,
    };
  }
  const hasFidelity =
    event.signature !== undefined ||
    event.redactedContent !== undefined ||
    event.providerData !== undefined;
  if (!hasFidelity) {
    return { state: nextState, intents: [], warnings: [], violation: false };
  }
  const startIntent: TranslatorIntent = {
    type: "reasoning-start",
    runId: event.runId,
    sequence: event.sequence,
    blockId: existing.chunkId,
  };
  return {
    state: nextState,
    intents: [startIntent, { ...event, blockId: existing.chunkId }],
    warnings: [],
    violation: false,
  };
}
