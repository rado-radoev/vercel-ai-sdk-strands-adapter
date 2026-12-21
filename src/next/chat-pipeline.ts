/**
 * Chat pipeline stages (SPEC §7.2): run framing guarantee and the
 * observer tap. The pipeline order is source → transforms → framing →
 * sequence re-stamping → observer tap → chunk translation → readable
 * stream bridge.
 *
 * @packageDocumentation
 */

import { isCausedByAbort } from "../core/abort.js";
import { ProtocolViolationError, serializeError, toAdapterError } from "../core/errors.js";
import { CANONICAL_PROTOCOL_VERSION, type CanonicalEvent } from "../core/events.js";
import type { ObserverRunner } from "../core/observers.js";
import type { RunOutcome } from "../core/ports.js";
import { deserializeAdapterError } from "../ai-sdk/deserialize-error.js";

/** Shared mutable run state threaded through the pipeline stages. */
export type PipelineState = {
  /** Set once the observer tap has seen (and reported) a terminal event. */
  terminalObserved: boolean;
};

function isTerminalEvent(event: CanonicalEvent): boolean {
  return (
    event.type === "run-finished" || event.type === "run-error" || event.type === "run-aborted"
  );
}

/**
 * Derives the run outcome from a terminal canonical event. Aborted runs
 * carry `finishReason: "interrupted"` at this layer (ADR-021; TC-H24).
 *
 * @param event - The terminal event.
 * @returns The outcome, or undefined for non-terminal events.
 */
export function outcomeFromTerminalEvent(event: CanonicalEvent): RunOutcome | undefined {
  if (event.type === "run-finished") {
    return {
      status: "completed",
      finishReason: event.finishReason,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  if (event.type === "run-error") {
    return {
      status: "error",
      error: event.error,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  if (event.type === "run-aborted") {
    return {
      status: "aborted",
      finishReason: "interrupted",
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  return undefined;
}

type FramingContext = {
  readonly runId: string;
  readonly signal: AbortSignal;
};

function runStartedEvent(context: FramingContext): CanonicalEvent {
  return {
    type: "run-started",
    runId: context.runId,
    sequence: 0,
    protocolVersion: CANONICAL_PROTOCOL_VERSION,
  };
}

function terminalForThrow(context: FramingContext, thrown: unknown): CanonicalEvent {
  if (context.signal.aborted || isCausedByAbort(thrown)) {
    return { type: "run-aborted", runId: context.runId, sequence: 0 };
  }
  return {
    type: "run-error",
    runId: context.runId,
    sequence: 0,
    error: serializeError(toAdapterError(thrown)),
  };
}

function terminalForEof(context: FramingContext): CanonicalEvent {
  if (context.signal.aborted) {
    return { type: "run-aborted", runId: context.runId, sequence: 0 };
  }
  return {
    type: "run-error",
    runId: context.runId,
    sequence: 0,
    error: serializeError(
      new ProtocolViolationError("Canonical stream ended without a terminal event."),
    ),
  };
}

/**
 * Guarantees run framing around an upstream event stream: a
 * `run-started` precedes all other events, and the stream always ends
 * with a terminal event — upstream throws, aborts, and silent EOFs are
 * converted (SPEC §8 channel policy: once the response is committed,
 * failures travel as `run-error`, aborts as `run-aborted`). Events
 * after a terminal pass through untouched; the translator drops them
 * with an `event-after-terminal` warning. Synthesized events carry
 * sequence 0; the downstream re-stamping stage makes sequences
 * gapless.
 *
 * @param factory - Creates the upstream iterable (a synchronous throw
 *   from `source.run` is converted like any upstream failure).
 * @param context - Run identity and abort signal.
 * @returns The framed event stream.
 */
type FramingState = {
  started: boolean;
  terminalSeen: boolean;
};

function framingPrefix(
  state: FramingState,
  context: FramingContext,
  event: CanonicalEvent,
): CanonicalEvent[] {
  const prefix: CanonicalEvent[] = [];
  if (!state.started) {
    state.started = true;
    if (event.type !== "run-started") {
      prefix.push(runStartedEvent(context));
    }
  }
  if (isTerminalEvent(event)) {
    state.terminalSeen = true;
  }
  return prefix;
}

function framingSettle(
  state: FramingState,
  context: FramingContext,
  terminal: CanonicalEvent,
): CanonicalEvent[] {
  const events: CanonicalEvent[] = [];
  if (!state.started) {
    state.started = true;
    events.push(runStartedEvent(context));
  }
  events.push(terminal);
  return events;
}

type PullResult =
  | { readonly kind: "next"; readonly result: IteratorResult<CanonicalEvent> }
  | { readonly kind: "aborted" };

async function pullNext(
  iterator: AsyncIterator<CanonicalEvent>,
  signal: AbortSignal,
): Promise<PullResult> {
  // Race the upstream pull against abort: a transport whose body pull
  // never settles must not hang disconnect/timeout teardown (TC-H12).
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<PullResult>((resolve) => {
    onAbort = () => {
      resolve({ kind: "aborted" });
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const nextPull = async (): Promise<PullResult> => {
    const result = await iterator.next();
    return { kind: "next", result };
  };
  try {
    return await Promise.race([nextPull(), aborted]);
  } finally {
    if (onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

async function* pumpFramedEvents(
  iterator: AsyncIterator<CanonicalEvent>,
  state: FramingState,
  context: FramingContext,
): AsyncGenerator<CanonicalEvent> {
  for (;;) {
    if (context.signal.aborted && !state.terminalSeen) {
      yield* framingSettle(state, context, {
        type: "run-aborted",
        runId: context.runId,
        sequence: 0,
      });
      return;
    }
    const pulled = await pullNext(iterator, context.signal);
    if (pulled.kind === "aborted") {
      if (!state.terminalSeen) {
        yield* framingSettle(state, context, {
          type: "run-aborted",
          runId: context.runId,
          sequence: 0,
        });
      }
      return;
    }
    const next = pulled.result;
    if (next.done) {
      if (!state.terminalSeen) {
        yield* framingSettle(state, context, terminalForEof(context));
      }
      return;
    }
    yield* framingPrefix(state, context, next.value);
    yield next.value;
  }
}

export async function* frameRunEvents(
  factory: () => AsyncIterable<CanonicalEvent>,
  context: FramingContext,
): AsyncGenerator<CanonicalEvent> {
  const state: FramingState = { started: false, terminalSeen: false };
  let iterator: AsyncIterator<CanonicalEvent> | undefined;
  try {
    iterator = factory()[Symbol.asyncIterator]();
    yield* pumpFramedEvents(iterator, state, context);
  } catch (thrown) {
    if (!state.terminalSeen) {
      yield* framingSettle(state, context, terminalForThrow(context, thrown));
    }
  } finally {
    // Fire-and-forget: a hung upstream pull must not hang teardown.
    const cleanup = async (): Promise<void> => {
      try {
        await iterator?.return?.();
      } catch {
        // Upstream cleanup errors must not mask the settled outcome.
      }
    };
    void cleanup();
  }
}

/**
 * Observer tap: forwards every event to the observer runner, reports
 * `run-started` and terminal outcomes, and records whether a terminal
 * was observed (finish processing reports the outcome itself when the
 * stream was cancelled before any terminal arrived).
 *
 * @param events - The framed, re-stamped event stream.
 * @param runner - The observer runner.
 * @param state - Shared pipeline state.
 * @returns The tapped event stream.
 */
export async function* observeEvents(
  events: AsyncIterable<CanonicalEvent>,
  runner: ObserverRunner,
  state: PipelineState,
): AsyncGenerator<CanonicalEvent> {
  for await (const event of events) {
    // Canonical events are frozen before observers and downstream
    // stages see them: no stage may mutate another stage's event.
    const frozen = Object.freeze(event);
    runner.event(frozen);
    if (frozen.type === "run-started") {
      runner.runStarted(frozen);
    }
    const outcome = outcomeFromTerminalEvent(frozen);
    if (outcome !== undefined && !state.terminalObserved) {
      state.terminalObserved = true;
      // Terminal ordering (QA2-D50): pending onEvent promises settle
      // before onError, and onError settles before onFinish. This runs
      // before the yield: downstream may never pull again after a
      // terminal, so post-yield settlement could be abandoned.
      await runner.settle();
      if (frozen.type === "run-error") {
        runner.error(deserializeAdapterError(frozen.error));
      }
      await runner.settle();
      runner.finish(outcome);
    }
    yield frozen;
  }
}
