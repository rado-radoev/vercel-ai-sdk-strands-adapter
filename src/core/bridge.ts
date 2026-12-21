/**
 * Pull-based bridges between `AsyncIterable` and web `ReadableStream`
 * (SPEC §7.2, R5 §3.7).
 *
 * The core speaks `AsyncIterable`; the AI SDK edge needs `ReadableStream`.
 * The bridge drives the iterator from `pull` — one `iterator.next()` per
 * consumer pull — never from a push-style `start()` loop, so memory stays
 * bounded and downstream cancel stops upstream work. Every pull races
 * abort (ADR-039): cancel during a hanging pull closes the stream
 * promptly and tears the upstream down with bounded cleanup. The adapter
 * ships its own bridge because `ReadableStream.from` is not typed in
 * every consumer lib configuration.
 *
 * @packageDocumentation
 */

import {
  composeSignals,
  createAbortRace,
  isCausedByAbort,
  pullWithAbort,
  returnIteratorBounded,
  type AbortRace,
} from "./abort.js";

/**
 * Minimal structural reader shape accepted by {@link fromReadableStream}, so
 * consumer lib configurations cannot break the signature.
 *
 * @public
 */
export type ReadableStreamLike<T> = {
  /**
   * Acquires a reader for the stream.
   *
   * @returns A reader with `read`, `releaseLock`, and optional `cancel`.
   */
  getReader(): {
    /**
     * Reads the next chunk.
     *
     * @returns The next value, or `done` at end of stream.
     */
    read(): Promise<
      | {
          /** Discriminant: whether the stream ended (`true`) or a value follows (`false`). */
          readonly done: true;
          /** The chunk value; absent when `done` is true. */
          readonly value?: undefined;
        }
      | {
          /** Discriminant: whether the stream ended (`true`) or a value follows (`false`). */
          readonly done: false;
          /** The chunk value; absent when `done` is true. */
          readonly value: T;
        }
    >;
    /** Releases the reader's lock on the stream. */
    releaseLock(): void;
    /**
     * Cancels the stream.
     *
     * @param reason - Cancellation reason, forwarded to the source.
     * @returns Resolves when cancellation completes.
     */
    cancel?(reason?: unknown): Promise<void>;
  };
};

/**
 * Options for {@link toReadableStream}.
 *
 * @public
 */
export type ToReadableStreamOptions = {
  /** Abort signal that cancels the stream (calls `iterator.return()` upstream). */
  readonly signal?: AbortSignal | undefined;
};

/**
 * Converts an async iterable to a pull-based `ReadableStream`.
 *
 * Cancellation (stream `cancel`, or the provided `signal` aborting) calls
 * `iterator.return()` on the upstream iterator with bounded cleanup, so
 * cancel during a hanging pull settles promptly (QA2-D1). A pre-aborted
 * signal performs zero upstream pulls. Abort-shaped upstream throws
 * close the stream silently; other throws error it.
 *
 * @param events - The source iterable.
 * @param options - Optional abort signal that cancels the stream.
 * @returns The readable stream.
 * @public
 */
export function toReadableStream<T>(
  events: AsyncIterable<T>,
  options?: ToReadableStreamOptions,
): ReadableStream<T> {
  const iterator = events[Symbol.asyncIterator]();
  const cancelController = new AbortController();
  const signal = composeSignals([options?.signal, cancelController.signal]);
  const race = createAbortRace(signal);
  let cancelled = false;
  let finished = false;

  const settleAborted = async (controller: ReadableStreamDefaultController<T>): Promise<void> => {
    finished = true;
    await returnIteratorBounded(iterator, race);
    race.dispose();
    if (!cancelled) {
      controller.close();
    }
  };

  return new ReadableStream<T>({
    async pull(controller) {
      if (finished) {
        return;
      }
      const pull = await pullWithAbort(iterator, race);
      if (pull.kind === "aborted") {
        await settleAborted(controller);
        return;
      }
      if (cancelled) {
        // Cancel won the race against a same-tick event: drop the value
        // (enqueue after cancel would throw) and tear down bounded.
        finished = true;
        await returnIteratorBounded(iterator, race);
        race.dispose();
        return;
      }
      if (pull.kind === "done") {
        finished = true;
        race.dispose();
        controller.close();
        return;
      }
      if (pull.kind === "threw") {
        finished = true;
        race.dispose();
        if (isCausedByAbort(pull.error) || signal.aborted) {
          controller.close();
          return;
        }
        controller.error(pull.error);
        return;
      }
      controller.enqueue(pull.value);
    },
    async cancel() {
      cancelled = true;
      cancelController.abort();
      await returnIteratorBounded(iterator, race);
      race.dispose();
    },
  });
}

type ReaderLike<T> = {
  read(): Promise<
    | { readonly done: true; readonly value?: undefined }
    | { readonly done: false; readonly value: T }
  >;
  releaseLock(): void;
  cancel?(reason?: unknown): Promise<void>;
};

function isReaderLike<T>(value: unknown): value is ReaderLike<T> {
  return typeof value === "object" && value !== null && "read" in value && "releaseLock" in value;
}

/**
 * Options for {@link fromReadableStream}.
 *
 * @public
 */
export type FromReadableStreamOptions = {
  /** Aborting ends iteration promptly and cancels the reader (ADR-039). */
  readonly signal?: AbortSignal | undefined;
};

async function nextReadOutcome<T>(
  reader: ReaderLike<T>,
  race: AbortRace | undefined,
): Promise<ReadOutcome<T>> {
  if (race?.signal.aborted === true) {
    return { kind: "aborted" };
  }
  const readOutcome = async (): Promise<ReadOutcome<T>> => {
    const result = await reader.read();
    return { kind: "read", result };
  };
  if (race === undefined) {
    return readOutcome();
  }
  const abortOutcome = async (): Promise<ReadOutcome<T>> => {
    await race.promise;
    return { kind: "aborted" };
  };
  return Promise.race([readOutcome(), abortOutcome()]);
}

type ReadOutcome<T> =
  | {
      readonly kind: "read";
      readonly result:
        | { readonly done: true; readonly value?: undefined }
        | { readonly done: false; readonly value: T };
    }
  | { readonly kind: "aborted" };

/**
 * Converts a readable stream to an async generator.
 *
 * Early consumer exit cancels the reader; the reader lock is always
 * released. Read rejections propagate to the consumer. With a `signal`,
 * every read races abort: aborting ends iteration promptly (the reader
 * is cancelled) even while a read hangs, and a pre-aborted signal
 * performs zero reads.
 *
 * @param stream - The source stream (a web `ReadableStream` or a structural
 * equivalent).
 * @param options - Optional abort signal.
 * @returns An async generator over the stream's values.
 * @public
 */
export async function* fromReadableStream<T>(
  stream: ReadableStream<T> | ReadableStreamLike<T>,
  options?: FromReadableStreamOptions,
): AsyncGenerator<T> {
  const rawReader: unknown = stream.getReader();
  if (!isReaderLike<T>(rawReader)) {
    throw new TypeError("fromReadableStream: stream.getReader() did not return a reader.");
  }
  const reader = rawReader;
  const race = options?.signal === undefined ? undefined : createAbortRace(options.signal);
  let completed = false;
  try {
    for (;;) {
      const outcome = await nextReadOutcome(reader, race);
      if (outcome.kind === "aborted") {
        return;
      }
      if (outcome.result.done) {
        completed = true;
        return;
      }
      yield outcome.result.value;
    }
  } finally {
    if (!completed) {
      try {
        await reader.cancel?.();
      } catch {
        // Cancellation errors must not mask the consumer's exit reason.
      }
    }
    reader.releaseLock();
    race?.dispose();
  }
}
