/**
 * Single-owner run stamper for the AgentCore source stream layer
 * (SPEC §6.5): assigns runId + gapless sequence to every event the
 * layer emits, and tracks whether the stream has terminated so EOF
 * settlement never synthesizes a second terminal.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome, StrandsDialectOptions, StrandsDialectPort } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import type { NormalizeAgentCoreFramesOptions } from "./normalize.js";
import type { SseFrame } from "./sse.js";
import type { CanonicalDraft } from "./legacy-wire.js";

/**
 * The stream-layer run stamper: the sole sequence authority for one
 * run. `ensureStarted` emits run-started at most once; `track`
 * adopts events produced by sub-layers (normalizer, hooks) whose own
 * sequencing is superseded by this one; `restamp` rewrites a
 * sub-layer event to this run's identity and next sequence.
 */
export type StreamStamper = {
  /** Stamps a draft with the run identity and next sequence. */
  stamp(draft: CanonicalDraft): CanonicalEvent;
  /** Returns run-started when it has not been emitted yet. */
  ensureStarted(): CanonicalEvent | undefined;
  /**
   * Adopts a sub-layer event: syncs the sequence past it, records
   * run-started emission, and records terminality.
   */
  track(event: CanonicalEvent): void;
  /** Rewrites a sub-layer event to this run's id and next sequence. */
  restamp(event: CanonicalEvent): CanonicalEvent;
  /** Whether a terminal event has been tracked or stamped. */
  terminated(): boolean;
  /** Whether any event has been emitted yet. */
  emittedAny(): boolean;
  /** Whether run-started has been emitted. */
  started(): boolean;
};

const TERMINAL_TYPES: ReadonlySet<string> = new Set(["run-finished", "run-error", "run-aborted"]);

/**
 * Creates the stream-layer stamper for one run.
 *
 * @param runId - The run identity.
 * @returns The stamper.
 */
export function createStreamStamper(runId: string): StreamStamper {
  let sequence = 0;
  let started = false;
  let terminated = false;
  return {
    stamp(draft: CanonicalDraft): CanonicalEvent {
      const event: CanonicalEvent = { ...draft, runId, sequence };
      sequence += 1;
      if (draft.type === "run-started") {
        started = true;
      }
      if (TERMINAL_TYPES.has(draft.type)) {
        terminated = true;
      }
      return event;
    },
    ensureStarted(): CanonicalEvent | undefined {
      if (started) {
        return undefined;
      }
      started = true;
      const event: CanonicalEvent = {
        type: "run-started",
        protocolVersion: "1",
        runId,
        sequence,
      };
      sequence += 1;
      return event;
    },
    track(event: CanonicalEvent): void {
      sequence = Math.max(sequence, event.sequence + 1);
      if (event.type === "run-started") {
        started = true;
      }
      if (TERMINAL_TYPES.has(event.type)) {
        terminated = true;
      }
    },
    restamp(event: CanonicalEvent): CanonicalEvent {
      const restamped: CanonicalEvent = { ...event, runId, sequence };
      sequence += 1;
      if (event.type === "run-started") {
        started = true;
      }
      if (TERMINAL_TYPES.has(event.type)) {
        terminated = true;
      }
      return restamped;
    },
    terminated: () => terminated,
    emittedAny: () => sequence > 0,
    started: () => started,
  };
}

/** Outcome tracker fed every event the stream layer emits. */
export type OutcomeTracker = {
  track(event: CanonicalEvent): void;
  outcome(): RunOutcome | undefined;
  emitted(): number;
};

/**
 * Creates the outcome tracker: the first terminal event wins.
 *
 * @returns The tracker.
 */
export function createOutcomeTracker(): OutcomeTracker {
  let outcome: RunOutcome | undefined;
  let emittedCount = 0;
  return {
    track(event: CanonicalEvent): void {
      emittedCount += 1;
      if (outcome !== undefined) {
        return;
      }
      if (event.type === "run-finished") {
        outcome = {
          status: "completed",
          finishReason: event.finishReason,
          ...(event.usage !== undefined ? { usage: event.usage } : {}),
        };
      } else if (event.type === "run-error") {
        outcome = {
          status: "error",
          error: event.error,
          ...(event.usage !== undefined ? { usage: event.usage } : {}),
        };
      } else if (event.type === "run-aborted") {
        outcome = {
          status: "aborted",
          ...(event.usage !== undefined ? { usage: event.usage } : {}),
        };
      }
    },
    outcome: () => outcome,
    emitted: () => emittedCount,
  };
}

/** The stamper + tracker pair every stream leg shares. */
export type StreamTools = {
  readonly stamper: StreamStamper;
  readonly tracker: OutcomeTracker;
};

/**
 * Creates the shared stream tools for one run.
 *
 * @param runId - The run identity.
 * @returns The tools.
 */
export function createStreamTools(runId: string): StreamTools {
  return { stamper: createStreamStamper(runId), tracker: createOutcomeTracker() };
}

/** Per-run context for streaming an invoke result. */
export type SourceStreamContext = {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly generateId: () => string;
  readonly warn: (warning: AdapterWarning) => void;
  readonly strictEnvelopes: boolean;
  readonly maxFrameBytes: number;
  readonly strandsTranslator?: StrandsDialectPort | undefined;
  readonly strands?: StrandsDialectOptions | undefined;
  readonly parseEvent?:
    ((frame: SseFrame) => CanonicalEvent | readonly CanonicalEvent[] | undefined) | undefined;
};

/** @internal */
export function normalizeOptions(context: SourceStreamContext): NormalizeAgentCoreFramesOptions {
  return {
    runId: context.runId,
    generateId: context.generateId,
    onWarning: context.warn,
    strictEnvelopes: context.strictEnvelopes,
    ...(context.strandsTranslator !== undefined
      ? { strandsTranslator: context.strandsTranslator }
      : {}),
    ...(context.strands !== undefined ? { strands: context.strands } : {}),
    signal: context.signal,
  };
}

/** @internal */
export function* yieldTracked(
  tools: StreamTools,
  events: Iterable<CanonicalEvent>,
): Generator<CanonicalEvent> {
  for (const event of events) {
    tools.stamper.track(event);
    tools.tracker.track(event);
    yield event;
  }
}
