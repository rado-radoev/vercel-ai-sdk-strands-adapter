/**
 * Normalizer framing state (SPEC §6.5): run/step framing, shorthand
 * blocks, block tracking, and stamping. Split from `normalizer.ts`
 * for the module-size cap.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent, CanonicalFinishReason } from "../core/events.js";
import type { RunOutcome } from "../core/ports.js";
import type { CanonicalDraft, LegacyWireMapper } from "./legacy-wire.js";

/** Mutable per-run normalizer state. */
export type NormalizerState = {
  readonly runId: string;
  sequence: number;
  runStartedEmitted: boolean;
  stepOpen: boolean;
  stepCounter: number;
  currentStepId: string;
  shorthandOpen: boolean;
  shorthandCounter: number;
  shorthandBlockId: string;
  /** Non-empty shorthand text was emitted (EOF terminal evidence). */
  shorthandTextEmitted: boolean;
  /** Open text/reasoning blocks across every dialect leg. */
  readonly openTextBlocks: Set<string>;
  readonly openReasoningBlocks: Set<string>;
  translatorStepId: string | undefined;
  readonly closedTranslatorSteps: Set<string>;
  legacyMapper: LegacyWireMapper | undefined;
  outcome: RunOutcome | undefined;
};

/**
 * Creates fresh normalizer state for one run.
 *
 * @param runId - The run identity.
 * @returns The state.
 */
export function createNormalizerState(runId: string): NormalizerState {
  return {
    runId,
    sequence: 0,
    runStartedEmitted: false,
    stepOpen: false,
    stepCounter: 0,
    currentStepId: "",
    shorthandOpen: false,
    shorthandCounter: 0,
    shorthandBlockId: "",
    shorthandTextEmitted: false,
    openTextBlocks: new Set(),
    openReasoningBlocks: new Set(),
    translatorStepId: undefined,
    closedTranslatorSteps: new Set(),
    legacyMapper: undefined,
    outcome: undefined,
  };
}

function trackBlock(state: NormalizerState, event: CanonicalEvent): void {
  if (event.type === "text-start") {
    state.openTextBlocks.add(event.blockId);
  } else if (event.type === "text-end") {
    state.openTextBlocks.delete(event.blockId);
  } else if (event.type === "reasoning-start") {
    state.openReasoningBlocks.add(event.blockId);
  } else if (event.type === "reasoning-end") {
    state.openReasoningBlocks.delete(event.blockId);
  }
}

/**
 * Re-stamps an event with the run identity and next sequence.
 *
 * @param state - Normalizer state.
 * @param event - The event to stamp.
 * @returns The stamped event.
 */
export function stampEvent(state: NormalizerState, event: CanonicalEvent): CanonicalEvent {
  const stamped = { ...event, runId: state.runId, sequence: state.sequence };
  state.sequence += 1;
  trackBlock(state, stamped);
  return stamped;
}

/**
 * Stamps a draft with the run identity and next sequence.
 *
 * @param state - Normalizer state.
 * @param draft - The draft to stamp.
 * @returns The stamped event.
 */
export function stampDraft(state: NormalizerState, draft: CanonicalDraft): CanonicalEvent {
  const stamped: CanonicalEvent = { ...draft, runId: state.runId, sequence: state.sequence };
  state.sequence += 1;
  trackBlock(state, stamped);
  return stamped;
}

/**
 * Closes every still-open text/reasoning block (synthesized terminals
 * must not leave blocks open, SPEC §3.4). Shorthand and legacy blocks
 * are tracked here too; their own closers run first and remove them
 * from the open sets.
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 */
export function closeOpenBlocks(state: NormalizerState, out: CanonicalEvent[]): void {
  for (const blockId of state.openTextBlocks) {
    out.push(stampDraft(state, { type: "text-end", blockId }));
  }
  for (const blockId of state.openReasoningBlocks) {
    out.push(stampDraft(state, { type: "reasoning-end", blockId }));
  }
}

/**
 * Emits `run-started` when it has not been emitted yet.
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 */
export function ensureRunStarted(state: NormalizerState, out: CanonicalEvent[]): void {
  if (!state.runStartedEmitted) {
    state.runStartedEmitted = true;
    out.push(stampDraft(state, { type: "run-started", protocolVersion: "1" }));
  }
}

/**
 * Opens the implicit step when none is open.
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 */
export function ensureStep(state: NormalizerState, out: CanonicalEvent[]): void {
  if (!state.stepOpen) {
    state.stepOpen = true;
    state.stepCounter += 1;
    state.currentStepId = `agentcore-step-${String(state.stepCounter)}`;
    out.push(stampDraft(state, { type: "step-started", stepId: state.currentStepId }));
  }
}

/**
 * Closes the implicit step with `step-finished`.
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 * @param finishReason - Step finish reason.
 */
export function closeStep(
  state: NormalizerState,
  out: CanonicalEvent[],
  finishReason: CanonicalFinishReason = "stop",
): void {
  if (state.stepOpen) {
    state.stepOpen = false;
    out.push(
      stampDraft(state, { type: "step-finished", stepId: state.currentStepId, finishReason }),
    );
  }
}

/**
 * Drops the implicit step without `step-finished` (error/abort
 * terminals carry no finish-step).
 *
 * @param state - Normalizer state.
 */
export function dropStep(state: NormalizerState): void {
  state.stepOpen = false;
}

/**
 * Closes the shorthand text block only (no step-finished).
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 */
export function closeShorthandText(state: NormalizerState, out: CanonicalEvent[]): void {
  if (state.shorthandOpen) {
    state.shorthandOpen = false;
    out.push(stampDraft(state, { type: "text-end", blockId: state.shorthandBlockId }));
  }
}

/**
 * Closes the shorthand block and its step.
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 */
export function closeShorthand(state: NormalizerState, out: CanonicalEvent[]): void {
  if (state.shorthandOpen) {
    closeShorthandText(state, out);
    closeStep(state, out);
  }
}

function closeTranslatorStep(state: NormalizerState, out: CanonicalEvent[]): void {
  const stepId = state.translatorStepId;
  if (stepId !== undefined) {
    state.translatorStepId = undefined;
    state.closedTranslatorSteps.add(stepId);
    out.push(stampDraft(state, { type: "step-finished", stepId, finishReason: "stop" }));
  }
}

/**
 * Emits one shorthand text frame (SPEC §6.5.1 framing).
 *
 * @param state - Normalizer state.
 * @param out - Event sink.
 * @param text - The shorthand text.
 */
export function emitShorthand(state: NormalizerState, out: CanonicalEvent[], text: string): void {
  closeTranslatorStep(state, out);
  ensureRunStarted(state, out);
  ensureStep(state, out);
  if (!state.shorthandOpen) {
    state.shorthandOpen = true;
    state.shorthandCounter += 1;
    state.shorthandBlockId = `shorthand-text-${String(state.shorthandCounter)}`;
    out.push(stampDraft(state, { type: "text-start", blockId: state.shorthandBlockId }));
  }
  if (text.length > 0) {
    state.shorthandTextEmitted = true;
  }
  out.push(stampDraft(state, { type: "text-delta", blockId: state.shorthandBlockId, delta: text }));
}
