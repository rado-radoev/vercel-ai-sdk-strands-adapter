/**
 * Minimal async queue for the normalizer's translator pump.
 *
 * Single-producer/single-consumer pull queue: `push` wakes a waiting
 * consumer, `close` ends iteration after buffered items drain.
 *
 * @packageDocumentation
 */

import { cleanupGrace } from "../core/abort.js";

/**
 * A pull-based async queue.
 *
 * @internal
 */
export class AsyncQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((result: IteratorResult<T>) => void)[] = [];
  private closed = false;

  /**
   * Enqueues an item, waking a waiting consumer when present. Items
   * pushed after {@link AsyncQueue.close} are dropped.
   *
   * @param item - The item to enqueue.
   */
  push(item: T): void {
    if (this.closed) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ done: false, value: item });
      return;
    }
    this.items.push(item);
  }

  /** Closes the queue; buffered items still drain to the consumer. */
  close(): void {
    this.closed = true;
    let waiter = this.waiters.shift();
    while (waiter !== undefined) {
      waiter({ done: true, value: undefined });
      waiter = this.waiters.shift();
    }
  }

  /**
   * Pulls the next item, waiting when the queue is empty and open.
   *
   * @returns The next item, or done when closed and drained.
   */
  async next(): Promise<IteratorResult<T>> {
    const item = this.items.shift();
    if (item !== undefined) {
      return { done: false, value: item };
    }
    if (this.closed) {
      return { done: true, value: undefined };
    }
    return new Promise<IteratorResult<T>>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  /**
   * Ends iteration early (async-iterator teardown): closes the queue
   * so no waiter is left suspended.
   *
   * @returns A done result.
   */
  return(): Promise<IteratorResult<T>> {
    this.close();
    return Promise.resolve({ done: true, value: undefined });
  }

  /** Returns the queue itself as its async iterator. */
  [Symbol.asyncIterator](): this {
    return this;
  }
}

type BarrierEntry = {
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
};

type BarrierItem<T> =
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "barrier"; readonly entry: BarrierEntry };

/**
 * A barrier pump: feeds inputs into a downstream async generator and
 * collects its outputs. `push` resolves once the generator has consumed
 * the input and yielded every output it produces for it, so interleaved
 * producers stay correctly ordered.
 *
 * Settlement (ADR-039.7): once the downstream generator settles (clean
 * return, throw, or {@link BarrierPump.close}), no `push` can hang —
 * pushes after a throw reject immediately with the stored error, and
 * pushes after a clean settlement resolve with the input discarded.
 * `close()` resolves every pending barrier and tears the downstream
 * generator down without blocking on an uncooperative upstream.
 *
 * @internal
 */
export type BarrierPump<TIn, TOut, TReturn> = {
  push(value: TIn): Promise<void>;
  finish(): Promise<void>;
  close(error?: unknown): Promise<void>;
  takeOutputs(): TOut[];
  readonly outcome: () => TReturn | undefined;
  readonly error: () => unknown;
  readonly used: () => boolean;
};

/**
 * Creates a barrier pump around a downstream generator factory.
 *
 * @param run - Builds the downstream generator from the input iterable.
 * @returns The pump.
 * @internal
 */
type PumpState<TIn, TOut, TReturn> = {
  readonly input: AsyncQueue<BarrierItem<TIn>>;
  readonly outputs: TOut[];
  readonly pendingBarriers: BarrierEntry[];
  started: boolean;
  finished: boolean;
  closed: boolean;
  settled: boolean;
  outcome: TReturn | undefined;
  storedError: unknown;
  hasError: boolean;
  pumpPromise: Promise<void> | undefined;
  generator: AsyncGenerator<TOut, TReturn> | undefined;
};

function settleBarriers<TIn, TOut, TReturn>(state: PumpState<TIn, TOut, TReturn>): void {
  // Settlement: no barrier may outlive the downstream generator. A
  // generator that terminates before consuming a queued barrier must
  // not leave push() waiting forever (QA2-D4).
  state.settled = true;
  for (const entry of state.pendingBarriers.splice(0, state.pendingBarriers.length)) {
    if (state.hasError) {
      entry.reject(state.storedError);
    } else {
      entry.resolve();
    }
  }
}

async function runPump<TIn, TOut, TReturn>(
  state: PumpState<TIn, TOut, TReturn>,
  run: (input: AsyncIterable<TIn>) => AsyncGenerator<TOut, TReturn>,
): Promise<void> {
  try {
    state.generator = run(inputEvents(state));
    let next = await state.generator.next();
    while (!next.done) {
      state.outputs.push(next.value);
      next = await state.generator.next();
    }
    state.outcome = next.value;
  } catch (thrown) {
    state.storedError = thrown;
    state.hasError = true;
  } finally {
    settleBarriers(state);
  }
}

async function* inputEvents<TIn, TOut, TReturn>(
  state: PumpState<TIn, TOut, TReturn>,
): AsyncGenerator<TIn> {
  for await (const item of state.input) {
    if (item.kind === "barrier") {
      const index = state.pendingBarriers.indexOf(item.entry);
      if (index !== -1) {
        state.pendingBarriers.splice(index, 1);
      }
      item.entry.resolve();
      continue;
    }
    yield item.value;
  }
}

function ensureStarted<TIn, TOut, TReturn>(
  state: PumpState<TIn, TOut, TReturn>,
  run: (input: AsyncIterable<TIn>) => AsyncGenerator<TOut, TReturn>,
): void {
  if (!state.started) {
    state.started = true;
    state.pumpPromise = runPump(state, run);
  }
}

async function closePump<TIn, TOut, TReturn>(
  state: PumpState<TIn, TOut, TReturn>,
  error?: unknown,
): Promise<void> {
  if (state.closed) {
    return;
  }
  state.closed = true;
  if (error !== undefined && !state.hasError) {
    state.storedError = error;
    state.hasError = true;
  }
  state.settled = true;
  state.input.close();
  for (const entry of state.pendingBarriers.splice(0, state.pendingBarriers.length)) {
    entry.resolve();
  }
  const downstream = state.generator;
  if (downstream === undefined) {
    return;
  }
  // Bounded teardown (ADR-039.3/ADR-049): fire the return, then wait
  // for the pump to settle within the shared one-macrotask cleanup
  // grace so a cooperative downstream finishes its cleanup while an
  // uncooperative one is abandoned (its late settlement is absorbed
  // by runPump).
  const returned = (async (): Promise<void> => {
    try {
      await downstream.return(undefined as unknown as TReturn);
    } catch {
      // Cleanup failures never mask settlement.
    }
  })();
  void returned;
  await Promise.race([state.pumpPromise ?? Promise.resolve(), cleanupGrace()]);
}

export function createBarrierPump<TIn, TOut, TReturn>(
  run: (input: AsyncIterable<TIn>) => AsyncGenerator<TOut, TReturn>,
): BarrierPump<TIn, TOut, TReturn> {
  const state: PumpState<TIn, TOut, TReturn> = {
    input: new AsyncQueue<BarrierItem<TIn>>(),
    outputs: [],
    pendingBarriers: [],
    started: false,
    finished: false,
    closed: false,
    settled: false,
    outcome: undefined,
    storedError: undefined,
    hasError: false,
    pumpPromise: undefined,
    generator: undefined,
  };
  return {
    async push(value: TIn): Promise<void> {
      ensureStarted(state, run);
      if (state.settled) {
        if (state.hasError) {
          throw state.storedError;
        }
        return;
      }
      state.input.push({ kind: "value", value });
      await new Promise<void>((resolve, reject) => {
        const entry: BarrierEntry = { resolve, reject };
        state.pendingBarriers.push(entry);
        state.input.push({ kind: "barrier", entry });
      });
    },
    async finish(): Promise<void> {
      if (state.finished) {
        return;
      }
      state.finished = true;
      // Start the generator even with zero pushes so its EOF synthesis
      // (run framing, terminal events) still runs.
      ensureStarted(state, run);
      state.input.close();
      if (state.closed) {
        return;
      }
      if (state.pumpPromise !== undefined) {
        await state.pumpPromise;
      }
    },
    close: (error?: unknown) => closePump(state, error),
    takeOutputs(): TOut[] {
      return state.outputs.splice(0, state.outputs.length);
    },
    outcome: () => state.outcome,
    error: () => (state.hasError ? state.storedError : undefined),
    used: () => state.started,
  };
}

/**
 * Wraps a readonly array as an async iterable.
 *
 * @param items - The items to iterate.
 * @returns The async iterable.
 * @internal
 */
export function iterableOf<T>(items: readonly T[]): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<T> {
      let index = 0;
      return {
        next(): Promise<IteratorResult<T>> {
          if (index < items.length) {
            const value = items[index] as T;
            index += 1;
            return Promise.resolve({ done: false, value });
          }
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}
