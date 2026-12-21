/**
 * Canonical transform pipeline (SPEC §9.1).
 *
 * Transforms are the primary pluggability surface: they see one stable
 * vocabulary (canonical events), apply in array order (`transforms[0]` sees
 * inbound events first), and may drop, synthesize, buffer, or fail the
 * stream by throwing an {@link AdapterError} (the driver converts it to
 * `run-error`). Per-run state lives in the generator frame; the factory form
 * exists because `TransformStream` instances are single-use.
 *
 * Transforms observe real monotonic dialect sequences and may order or
 * correlate by them; they never manage sequencing — the pipeline re-stamps
 * sequences gaplessly after all transforms ({@link restampSequences}).
 * Synthesized events should carry the sequence of the event that prompted
 * them (or the last seen sequence); re-stamping makes the choice safe.
 *
 * Events are shallow-frozen before any transform observes them
 * (ADR-045.5): transforms return new objects, never mutate.
 *
 * @packageDocumentation
 */

import { createAbortRace, pullWithAbort, returnIteratorBounded, type AbortRace } from "./abort.js";
import type { CanonicalEvent } from "./events.js";
import type { CanonicalRunInput } from "./ports.js";
import type { AdapterWarning } from "./warnings.js";

/**
 * Context handed to transforms for one run.
 *
 * @public
 */
export type TransformContext = {
  /** Id of the run being transformed. */
  readonly runId: string;
  /** Run abort signal. */
  readonly signal: AbortSignal;
  /** Canonical run input that started the run. */
  readonly input: CanonicalRunInput;
  /**
   * Emits a warning from the transform.
   *
   * @param warning - The warning to emit.
   */
  readonly warn: (warning: AdapterWarning) => void;
};

/**
 * A canonical event transform: events in, events out.
 *
 * @public
 */
export type CanonicalEventTransform = (
  events: AsyncIterable<CanonicalEvent>,
  context: TransformContext,
) => AsyncIterable<CanonicalEvent>;

/**
 * Factory form of a transform, resolved once per run so construction-time
 * configuration never shares state across runs. The object form replaces
 * the earlier arity-based discrimination (QA2-D50): a plain function is
 * always a transform, an object with `create` is always a factory.
 *
 * @public
 */
export type CanonicalEventTransformFactory = {
  /**
   * Creates the transform instance for one run.
   *
   * @returns A fresh transform for the run.
   */
  readonly create: () => CanonicalEventTransform;
};

function resolveTransform(
  transform: CanonicalEventTransform | CanonicalEventTransformFactory,
): CanonicalEventTransform {
  return typeof transform === "function" ? transform : transform.create();
}

async function* freezeEvents(
  events: AsyncIterable<CanonicalEvent>,
): AsyncGenerator<CanonicalEvent> {
  for await (const event of events) {
    Object.freeze(event);
    yield event;
  }
}

/**
 * Composes transforms into one transform applying them in array order.
 * Factories are resolved per run (each application of the composed
 * transform), never shared across runs. Events are shallow-frozen before
 * each stage observes them (ADR-045.5).
 *
 * @param transforms - Transforms and/or factories, in application order.
 * @returns The composed transform.
 * @public
 */
export function composeTransforms(
  transforms: readonly (CanonicalEventTransform | CanonicalEventTransformFactory)[],
): CanonicalEventTransform {
  return (events, context) => {
    let current = events;
    for (const transform of transforms) {
      const resolved = resolveTransform(transform);
      current = resolved(freezeEvents(current), context);
    }
    return current;
  };
}

/**
 * Builds a transform from a per-event mapping function (the common
 * one-to-many synchronous case). Returning `undefined` drops the event;
 * returning an array emits each element in order. Pulls race the run
 * signal (ADR-039): aborting settles promptly and tears the upstream
 * down with bounded cleanup.
 *
 * @param map - The mapping function.
 * @returns The transform.
 * @public
 */
export function mapEvents(
  map: (
    event: CanonicalEvent,
    context: TransformContext,
  ) => CanonicalEvent | readonly CanonicalEvent[] | undefined,
): CanonicalEventTransform {
  return async function* mapped(events, context) {
    const iterator = events[Symbol.asyncIterator]();
    const race = createAbortRace(context.signal);
    try {
      for (;;) {
        const pull = await pullWithAbort(iterator, race);
        if (pull.kind === "aborted" || pull.kind === "done") {
          return;
        }
        if (pull.kind === "threw") {
          throw pull.error;
        }
        const mappedEvent = map(pull.value, context);
        if (mappedEvent === undefined) {
          continue;
        }
        if (Array.isArray(mappedEvent)) {
          yield* mappedEvent;
        } else {
          yield mappedEvent;
        }
      }
    } finally {
      await returnIteratorBounded(iterator, race);
      race.dispose();
    }
  };
}

/**
 * Options for {@link restampSequences}.
 *
 * @public
 */
export type RestampSequencesOptions = {
  /** Aborting ends the re-stamped stream promptly (ADR-039). */
  readonly signal?: AbortSignal | undefined;
};

/**
 * Re-stamps event sequences gaplessly from 0, preserving event identity
 * otherwise (events are recreated, never mutated, and shallow-frozen).
 * Applied by the pipeline after transforms so downstream consumers always
 * see a gapless cursor (SPEC §3.4).
 *
 * @param events - The event stream to re-stamp.
 * @param options - Optional abort signal.
 * @returns The re-stamped stream.
 * @beta
 */
export async function* restampSequences(
  events: AsyncIterable<CanonicalEvent>,
  options?: RestampSequencesOptions,
): AsyncGenerator<CanonicalEvent> {
  const iterator = events[Symbol.asyncIterator]();
  const race: AbortRace | undefined =
    options?.signal === undefined ? undefined : createAbortRace(options.signal);
  let sequence = 0;
  try {
    for (;;) {
      const pull = await pullWithAbort(iterator, race);
      if (pull.kind === "aborted" || pull.kind === "done") {
        return;
      }
      if (pull.kind === "threw") {
        throw pull.error;
      }
      const restamped: CanonicalEvent = { ...pull.value, sequence };
      sequence += 1;
      Object.freeze(restamped);
      yield restamped;
    }
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
}

export { toTransformStream } from "./transform-stream.js";
