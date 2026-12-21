/**
 * Text and reasoning block tracking (SPEC §5.2).
 *
 * Enforces the pairing invariants for content blocks: a start precedes
 * deltas, an end closes exactly one open block, ids are unique per run
 * (collisions are suffixed, never reused). Starts are lazy — a block's
 * start intent is emitted only with its first non-empty delta, so empty
 * blocks never reach the output (reasoning blocks with fidelity data are
 * the exception: they emit start+end with no deltas).
 *
 * @packageDocumentation
 */

import type { TextDeltaEvent, TextEndEvent, TextStartEvent } from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type {
  ReasoningBlockState,
  TextBlockState,
  TranslatorIntent,
  TranslatorState,
} from "./state.js";

/**
 * Result of a tracker step: next state, intents to emit, warnings raised,
 * and whether a pairing violation occurred (fail-mode input).
 *
 * @internal
 */
export type TrackerResult = {
  readonly state: TranslatorState;
  readonly intents: readonly TranslatorIntent[];
  readonly warnings: readonly AdapterWarning[];
  readonly violation: boolean;
};

function withTextBlock(
  state: TranslatorState,
  resolvedId: string,
  block: TextBlockState,
  canonicalId: string,
): TranslatorState {
  const textBlocks = new Map(state.textBlocks);
  textBlocks.set(resolvedId, block);
  const textIdAliases = new Map(state.textIdAliases);
  textIdAliases.set(canonicalId, resolvedId);
  const usedChunkIds = new Set(state.usedChunkIds);
  usedChunkIds.add(resolvedId);
  return { ...state, textBlocks, textIdAliases, usedChunkIds };
}

export function withReasoningBlock(
  state: TranslatorState,
  resolvedId: string,
  block: ReasoningBlockState,
  canonicalId: string,
): TranslatorState {
  const reasoningBlocks = new Map(state.reasoningBlocks);
  reasoningBlocks.set(resolvedId, block);
  const reasoningIdAliases = new Map(state.reasoningIdAliases);
  reasoningIdAliases.set(canonicalId, resolvedId);
  const usedChunkIds = new Set(state.usedChunkIds);
  usedChunkIds.add(resolvedId);
  return { ...state, reasoningBlocks, reasoningIdAliases, usedChunkIds };
}

export function resolveChunkId(
  state: TranslatorState,
  canonicalId: string,
): { chunkId: string; collided: boolean } {
  if (!state.usedChunkIds.has(canonicalId)) {
    return { chunkId: canonicalId, collided: false };
  }
  let suffix = 2;
  let candidate = `${canonicalId}-${String(suffix)}`;
  while (state.usedChunkIds.has(candidate)) {
    suffix += 1;
    candidate = `${canonicalId}-${String(suffix)}`;
  }
  return { chunkId: candidate, collided: true };
}

export function collisionWarning(canonicalId: string, resolvedId: string): AdapterWarning {
  return makeWarning(
    "id-collision",
    `Block id "${canonicalId}" was already used in this run; renamed to "${resolvedId}".`,
  );
}

/**
 * Handles a text-start event.
 *
 * @param state - Current state.
 * @param event - The start event.
 * @returns Tracker result.
 * @internal
 */
export function trackTextStart(state: TranslatorState, event: TextStartEvent): TrackerResult {
  const existingId = state.textIdAliases.get(event.blockId);
  const existing = existingId === undefined ? undefined : state.textBlocks.get(existingId);
  if (existing?.status === "open" && !existing.emitted) {
    return {
      state,
      intents: [],
      warnings: [
        makeWarning("duplicate-block-start", `Text block "${event.blockId}" was started twice.`),
      ],
      violation: true,
    };
  }
  const resolved = resolveChunkId(state, event.blockId);
  const warnings: AdapterWarning[] = [];
  if (resolved.collided) {
    warnings.push(collisionWarning(event.blockId, resolved.chunkId));
  }
  const block: TextBlockState = { status: "open", chunkId: resolved.chunkId, emitted: false };
  return {
    state: withTextBlock(state, resolved.chunkId, block, event.blockId),
    intents: [],
    warnings,
    violation: false,
  };
}

/**
 * Handles a text-delta event.
 *
 * @param state - Current state.
 * @param event - The delta event.
 * @returns Tracker result.
 * @internal
 */
export function trackTextDelta(state: TranslatorState, event: TextDeltaEvent): TrackerResult {
  const existingId = state.textIdAliases.get(event.blockId);
  const existing = existingId === undefined ? undefined : state.textBlocks.get(existingId);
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
          `Empty text delta for block "${event.blockId}" arrived without an open start; dropped.`,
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
        `Text delta for block "${event.blockId}" arrived without an open start; start synthesized.`,
      ),
    ];
    if (resolved.collided) {
      warnings.push(collisionWarning(event.blockId, resolved.chunkId));
    }
    const block: TextBlockState = { status: "open", chunkId: resolved.chunkId, emitted: true };
    const nextState = withTextBlock(state, resolved.chunkId, block, event.blockId);
    const startIntent: TranslatorIntent = {
      type: "text-start",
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
      type: "text-start",
      runId: event.runId,
      sequence: event.sequence,
      blockId: existing.chunkId,
    };
    intents.push(startIntent);
    nextState = withTextBlock(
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
 * Handles a text-end event.
 *
 * @param state - Current state.
 * @param event - The end event.
 * @returns Tracker result.
 * @internal
 */
export function trackTextEnd(state: TranslatorState, event: TextEndEvent): TrackerResult {
  const existingId = state.textIdAliases.get(event.blockId);
  const existing = existingId === undefined ? undefined : state.textBlocks.get(existingId);
  if (existing === undefined || existing.status === "closed") {
    return {
      state,
      intents: [],
      warnings: [
        makeWarning("block-not-open", `Text end for block "${event.blockId}" with no open block.`),
      ],
      violation: true,
    };
  }
  const closed: TextBlockState = { ...existing, status: "closed" };
  const nextState = withTextBlock(state, existing.chunkId, closed, event.blockId);
  if (!existing.emitted) {
    return { state: nextState, intents: [], warnings: [], violation: false };
  }
  return {
    state: nextState,
    intents: [{ ...event, blockId: existing.chunkId }],
    warnings: [],
    violation: false,
  };
}

/**
 * Closes every open text/reasoning block, emitting end intents for emitted
 * blocks. On abnormal termination (`abnormal: true`) each force-closed
 * emitted block also raises `text-truncated`.
 *
 * @param state - Current state.
 * @param base - runId/sequence stamped on synthesized end intents.
 * @param abnormal - True for run-error/run-aborted termination.
 * @returns Tracker result with the closure intents.
 * @internal
 */
export function closeAllBlocks(
  state: TranslatorState,
  base: { readonly runId: string; readonly sequence: number },
  abnormal: boolean,
): TrackerResult {
  const intents: TranslatorIntent[] = [];
  const warnings: AdapterWarning[] = [];
  let nextState = state;
  for (const [chunkId, block] of state.textBlocks) {
    if (block.status !== "open") {
      continue;
    }
    nextState = withTextBlock(nextState, chunkId, { ...block, status: "closed" }, chunkId);
    if (block.emitted) {
      intents.push({
        type: "text-end",
        runId: base.runId,
        sequence: base.sequence,
        blockId: chunkId,
      });
      if (abnormal) {
        warnings.push(
          makeWarning(
            "text-truncated",
            `Text block "${chunkId}" was truncated by run termination.`,
          ),
        );
      }
    }
  }
  for (const [chunkId, block] of state.reasoningBlocks) {
    if (block.status !== "open") {
      continue;
    }
    nextState = withReasoningBlock(nextState, chunkId, { ...block, status: "closed" }, chunkId);
    if (block.emitted) {
      intents.push({
        type: "reasoning-end",
        runId: base.runId,
        sequence: base.sequence,
        blockId: chunkId,
      });
      if (abnormal) {
        warnings.push(
          makeWarning(
            "text-truncated",
            `Reasoning block "${chunkId}" was truncated by run termination.`,
          ),
        );
      }
    }
  }
  return { state: nextState, intents, warnings, violation: false };
}
