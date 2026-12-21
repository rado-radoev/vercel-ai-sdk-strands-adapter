/**
 * The pure transition core (SPEC §5.5).
 *
 * `transition(state, event, emit, options)` routes one canonical event
 * through the trackers, applies repair/fail policy, and maps the repaired
 * intents through the caller's emitter. It performs no I/O and reads no
 * clocks; malformed streams produce repairs and warnings, never throws
 * from the trackers. Emitter warnings aggregate after tracker warnings,
 * in intent order (ADR-031). An emitter throw propagates to the driver,
 * which settles it as a `run-error` (nothing throws across the streaming
 * boundary).
 *
 * @packageDocumentation
 */

import { ProtocolViolationError, serializeError } from "../errors.js";
import type { CanonicalEvent } from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";

import {
  resolveTranslatorOptions,
  type ChunkEmitter,
  type TranslatorIntent,
  type TranslatorOptions,
  type TranslatorState,
} from "./state.js";
import { closeStepContents, deferredFinishIntent } from "./step-deferral.js";
import { ensureStepOpen, trackRunStarted } from "./step-tracker.js";
import { routeContent } from "./route.js";
import type { TrackerResult } from "./text-tracker.js";

/**
 * Result of one transition: the next state, the emitted outputs in order,
 * the repaired intents (for drivers that accumulate), and the warnings
 * raised.
 *
 * @beta
 */
export type TransitionResult<Output> = {
  /** The next translator state. */
  readonly state: TranslatorState;
  /** Outputs emitted by this transition, in order. */
  readonly outputs: readonly Output[];
  /** Repaired intents emitted by this transition, for drivers that accumulate. */
  readonly intents: readonly TranslatorIntent[];
  /** Warnings raised by this transition. */
  readonly warnings: readonly AdapterWarning[];
};

function isTerminalPhase(state: TranslatorState): boolean {
  return state.phase === "finished" || state.phase === "error" || state.phase === "aborted";
}

const STEPLESS_TYPES: ReadonlySet<CanonicalEvent["type"]> = new Set([
  "run-started",
  "run-finished",
  "run-error",
  "run-aborted",
  "step-started",
  "step-finished",
  "raw",
]);

function needsStep(event: CanonicalEvent): boolean {
  return !STEPLESS_TYPES.has(event.type);
}

function failOnViolation(
  state: TranslatorState,
  event: CanonicalEvent,
  warnings: readonly AdapterWarning[],
): TrackerResult {
  // state.runId is always set by the time a violation can occur (the
  // transition stamps it from the first event); the fallback is defensive.
  /* istanbul ignore next */
  const runId = state.runId ?? event.runId;
  // Fail-mode closure matches canonical run-error framing: blocks and
  // still-streaming tool calls close (QA2-D15), not blocks alone.
  const closed = closeStepContents(state, { runId, sequence: event.sequence }, true);
  const errorIntent: TranslatorIntent = {
    type: "run-error",
    runId,
    sequence: event.sequence,
    error: serializeError(
      new ProtocolViolationError(
        `Canonical protocol violation on event ${event.type} (onProtocolViolation: "fail").`,
      ),
    ),
  };
  // A fail-mode run error flushes an ADR-033 deferral as
  // step-finished{error}, matching canonical run-error framing.
  const intents = [...closed.intents];
  const deferred = state.deferredStepFinish;
  if (deferred !== undefined) {
    intents.push(deferredFinishIntent(deferred, { runId, sequence: event.sequence }, "error"));
  }
  intents.push(errorIntent);
  return {
    state: {
      ...closed.state,
      phase: "error",
      stepOpen: false,
      currentStepId: undefined,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents,
    warnings: [...warnings, ...closed.warnings],
    violation: true,
  };
}

type MappedIntents<Output> = {
  readonly outputs: Output[];
  readonly warnings: AdapterWarning[];
};

function mapIntents<Output>(
  intents: readonly TranslatorIntent[],
  emit: ChunkEmitter<Output>,
): MappedIntents<Output> {
  const outputs: Output[] = [];
  const warnings: AdapterWarning[] = [];
  for (const intent of intents) {
    // Intents are shallow-frozen before the emitter observes them
    // (ADR-045.5): emitters map, never mutate.
    Object.freeze(intent);
    const mapped = emit(intent);
    if (mapped === undefined) {
      continue;
    }
    outputs.push(...mapped.outputs);
    warnings.push(...mapped.warnings);
  }
  return { outputs, warnings };
}

/**
 * Run identity and sequence monotonicity are repaired, never trusted
 * blindly (QA2-D47): a foreign runId or a regressed sequence warns
 * and restamps onto the run's own cursor.
 */
function restampEvent(
  state: TranslatorState,
  event: CanonicalEvent,
): { readonly event: CanonicalEvent; readonly warnings: readonly AdapterWarning[] } {
  const warnings: AdapterWarning[] = [];
  let effective = event;
  if (state.runId !== undefined && event.runId !== state.runId) {
    warnings.push(
      makeWarning(
        "event-restamped",
        `Event ${event.type} carried runId "${event.runId}" inside run "${state.runId}"; restamped.`,
      ),
    );
    effective = { ...effective, runId: state.runId };
  }
  if (state.lastSequence >= 0 && effective.sequence <= state.lastSequence) {
    warnings.push(
      makeWarning(
        "event-restamped",
        `Event ${event.type} sequence ${String(effective.sequence)} did not advance past ${String(state.lastSequence)}; restamped.`,
      ),
    );
    effective = { ...effective, sequence: state.lastSequence + 1 };
  }
  return { event: effective, warnings };
}

/**
 * Advances the translator by one canonical event.
 *
 * @param state - Current state.
 * @param event - The canonical event to process.
 * @param emit - Maps repaired intents to outputs.
 * @param options - Repair policy options.
 * @returns The next state, outputs, intents, and warnings.
 * @beta
 */
export function transition<Output>(
  state: TranslatorState,
  event: CanonicalEvent,
  emit: ChunkEmitter<Output>,
  options?: TranslatorOptions,
): TransitionResult<Output> {
  const resolved = resolveTranslatorOptions(options);
  const { event: effectiveEvent, warnings: restampWarnings } = restampEvent(state, event);
  const withSequence: TranslatorState = {
    ...state,
    runId: state.runId ?? effectiveEvent.runId,
    lastSequence: Math.max(state.lastSequence, effectiveEvent.sequence),
  };
  if (isTerminalPhase(state)) {
    return {
      state: withSequence,
      outputs: [],
      intents: [],
      warnings: [
        ...restampWarnings,
        makeWarning(
          "event-after-terminal",
          `Event ${event.type} arrived after the run terminated; dropped.`,
        ),
      ],
    };
  }
  let workingState = withSequence;
  const prefixIntents: TranslatorIntent[] = [];
  const prefixWarnings: AdapterWarning[] = [...restampWarnings];
  if (state.phase === "idle" && effectiveEvent.type !== "run-started") {
    const started = trackRunStarted(workingState, {
      type: "run-started",
      runId: effectiveEvent.runId,
      sequence: effectiveEvent.sequence,
      protocolVersion: "1",
    });
    workingState = started.state;
    prefixIntents.push(...started.intents);
    prefixWarnings.push(...started.warnings);
  }
  if (needsStep(effectiveEvent)) {
    const stepped = ensureStepOpen(workingState, effectiveEvent);
    workingState = stepped.state;
    prefixIntents.push(...stepped.intents);
    prefixWarnings.push(...stepped.warnings);
  }
  const routed = routeContent(workingState, effectiveEvent, resolved);
  const warnings = [...prefixWarnings, ...routed.warnings];
  if (routed.violation && resolved.onProtocolViolation === "fail") {
    // Close from the pre-route state: the violating event's own repairs are
    // discarded, so blocks it synthesized were never emitted.
    const failed = failOnViolation(workingState, effectiveEvent, warnings);
    const intents = [...prefixIntents, ...failed.intents];
    const mapped = mapIntents(intents, emit);
    return {
      state: failed.state,
      outputs: mapped.outputs,
      intents,
      // Tracker warnings first, then emitter warnings in intent order.
      warnings: [...failed.warnings, ...mapped.warnings],
    };
  }
  const intents = [...prefixIntents, ...routed.intents];
  const mapped = mapIntents(intents, emit);
  return {
    state: routed.state,
    outputs: mapped.outputs,
    intents,
    warnings: [...warnings, ...mapped.warnings],
  };
}
