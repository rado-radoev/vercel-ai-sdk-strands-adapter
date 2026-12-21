/**
 * Pull-driven `TransformStream` adaptation of canonical transforms
 * (SPEC §9.1, QA2-D3). Split from `transforms.ts` for the module-size
 * cap.
 *
 * The transform runs over an internal bounded queue fed by the
 * writable side; output is pulled from the transform iterator only
 * as the readable side demands it: `flush()` ends the input and
 * awaits the full drain so no tail output is lost, and readable
 * `cancel()` bounded-returns the transform iterator. Aborting the
 * context signal errors the stream and tears the iterator down.
 *
 * @packageDocumentation
 */

import { createAbortRace, returnIteratorBounded, type AbortRace } from "./abort.js";
import type { CanonicalEvent } from "./events.js";
import type { CanonicalEventTransform, TransformContext } from "./transforms.js";

const INPUT_QUEUE_CAPACITY = 16;

type PumpState = {
  readonly queue: CanonicalEvent[];
  readonly race: AbortRace;
  iterator: AsyncIterator<CanonicalEvent> | undefined;
  inputEnded: boolean;
  cancelled: boolean;
  failed: boolean;
  starved: boolean;
  pendingNext: Promise<IteratorResult<CanonicalEvent>> | undefined;
  bufferedOutput: CanonicalEvent | undefined;
  queueWake: (() => void) | undefined;
  spaceWake: (() => void) | undefined;
  starvedWake: (() => void) | undefined;
  resumeWake: (() => void) | undefined;
};

type Controller = TransformStreamDefaultController<CanonicalEvent>;

function isStopped(state: PumpState): boolean {
  return state.cancelled || state.failed;
}

function wakeAll(state: PumpState): void {
  const wakes = [state.queueWake, state.spaceWake, state.starvedWake, state.resumeWake];
  state.queueWake = undefined;
  state.spaceWake = undefined;
  state.starvedWake = undefined;
  state.resumeWake = undefined;
  for (const wake of wakes) {
    wake?.();
  }
}

async function* queuedEvents(state: PumpState): AsyncGenerator<CanonicalEvent> {
  for (;;) {
    const item = state.queue.shift();
    if (item !== undefined) {
      state.starved = false;
      const wake = state.spaceWake;
      state.spaceWake = undefined;
      wake?.();
      yield item;
      continue;
    }
    if (state.inputEnded || state.cancelled) {
      return;
    }
    state.starved = true;
    const starvedWake = state.starvedWake;
    state.starvedWake = undefined;
    starvedWake?.();
    await new Promise<void>((resolve) => {
      state.queueWake = resolve;
    });
    state.starved = false;
  }
}

function starvedPromise(state: PumpState): Promise<"starved"> {
  if (state.starved) {
    return Promise.resolve("starved");
  }
  return new Promise<"starved">((resolve) => {
    state.starvedWake = () => {
      resolve("starved");
    };
  });
}

async function abortedSignal(state: PumpState): Promise<"aborted"> {
  await state.race.promise;
  return "aborted";
}

async function waitResume(state: PumpState): Promise<void> {
  // Consumer reads raise desiredSize without a transformer callback;
  // recheck on a short timer while paused with a buffered output.
  await Promise.race([
    new Promise<void>((resolve) => {
      state.resumeWake = resolve;
    }),
    new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    }),
  ]);
}

function failStream(state: PumpState, controller: Controller, error: unknown): void {
  state.failed = true;
  wakeAll(state);
  try {
    controller.error(error);
  } catch {
    // Already cancelled/errored: nothing left to signal.
  }
}

async function pullNext(
  state: PumpState,
  controller: Controller,
  flushMode: boolean,
): Promise<"starved" | "aborted" | "done" | "value" | "failed"> {
  const iterator = state.iterator;
  if (iterator === undefined) {
    return "failed";
  }
  state.pendingNext ??= iterator.next();
  let result: IteratorResult<CanonicalEvent> | "starved" | "aborted";
  try {
    result = flushMode
      ? await Promise.race([state.pendingNext, abortedSignal(state)])
      : await Promise.race([state.pendingNext, starvedPromise(state)]);
  } catch (error) {
    state.pendingNext = undefined;
    failStream(state, controller, error);
    return "failed";
  }
  if (result === "starved") {
    return "starved";
  }
  state.pendingNext = undefined;
  if (result === "aborted") {
    return "aborted";
  }
  if (result.done) {
    return "done";
  }
  state.bufferedOutput = result.value;
  return "value";
}

async function drain(state: PumpState, controller: Controller, flushMode: boolean): Promise<void> {
  for (;;) {
    if (isStopped(state)) {
      return;
    }
    if (state.bufferedOutput !== undefined) {
      const desiredSize = controller.desiredSize;
      // desiredSize is 0 while a transform slot is open (enqueue is
      // expected) and negative once the readable queue is over its
      // high-water mark; pause only then.
      if (!flushMode && desiredSize !== null && desiredSize < 0) {
        await waitResume(state);
        continue;
      }
      const output = state.bufferedOutput;
      state.bufferedOutput = undefined;
      controller.enqueue(output);
      continue;
    }
    const pulled = await pullNext(state, controller, flushMode);
    if (pulled !== "value") {
      return;
    }
  }
}

function wakeQueueAndResume(state: PumpState): void {
  const queueWake = state.queueWake;
  state.queueWake = undefined;
  queueWake?.();
  const resumeWake = state.resumeWake;
  state.resumeWake = undefined;
  resumeWake?.();
}

async function pumpTransform(
  state: PumpState,
  event: CanonicalEvent,
  controller: Controller,
): Promise<void> {
  if (isStopped(state)) {
    return;
  }
  while (state.queue.length >= INPUT_QUEUE_CAPACITY && !isStopped(state)) {
    await new Promise<void>((resolve) => {
      state.spaceWake = resolve;
    });
  }
  if (isStopped(state)) {
    return;
  }
  state.queue.push(event);
  wakeQueueAndResume(state);
  await drain(state, controller, false);
}

async function watchAbort(
  state: PumpState,
  context: TransformContext,
  controller: Controller,
): Promise<void> {
  await state.race.promise;
  if (isStopped(state)) {
    return;
  }
  state.cancelled = true;
  wakeAll(state);
  failStream(state, controller, context.signal.reason ?? new DOMException("Aborted", "AbortError"));
  if (state.iterator !== undefined) {
    await returnIteratorBounded(state.iterator, state.race);
  }
  state.race.dispose();
}

/**
 * Adapts a transform to a web `TransformStream` for stream-native
 * composition.
 *
 * @param transform - The transform to adapt.
 * @param context - The run context for the transform.
 * @returns The transform stream.
 * @public
 */
export function toTransformStream(
  transform: CanonicalEventTransform,
  context: TransformContext,
): TransformStream<CanonicalEvent, CanonicalEvent> {
  const state: PumpState = {
    queue: [],
    race: createAbortRace(context.signal),
    iterator: undefined,
    inputEnded: false,
    cancelled: false,
    failed: false,
    starved: false,
    pendingNext: undefined,
    bufferedOutput: undefined,
    queueWake: undefined,
    spaceWake: undefined,
    starvedWake: undefined,
    resumeWake: undefined,
  };
  const transformed = transform(queuedEvents(state), context);
  state.iterator = transformed[Symbol.asyncIterator]();
  const pump = state;
  // The TS lib Transformer type omits `cancel`, but the runtime invokes
  // it on readable cancellation (verified against Node's web streams);
  // the local extension keeps the callback typed.
  type CancellableTransformer = Transformer<CanonicalEvent, CanonicalEvent> & {
    cancel?: (reason?: unknown) => Promise<void>;
  };
  const transformer: CancellableTransformer = {
    start(controller) {
      void watchAbort(pump, context, controller);
    },
    async transform(event, controller) {
      await pumpTransform(pump, event, controller);
    },
    async flush(controller) {
      pump.inputEnded = true;
      wakeQueueAndResume(pump);
      await drain(pump, controller, true);
      pump.race.dispose();
    },
    async cancel() {
      pump.cancelled = true;
      wakeAll(pump);
      // Bounded cleanup must not depend on the run signal: race the
      // iterator return against an immediately-aborted local signal so
      // an uncooperative transform cannot hang cancellation.
      const cleanup = new AbortController();
      cleanup.abort();
      if (pump.iterator !== undefined) {
        await returnIteratorBounded(pump.iterator, cleanup.signal);
      }
      pump.race.dispose();
    },
  };
  return new TransformStream<CanonicalEvent, CanonicalEvent>(transformer);
}
