/**
 * Stream collection helpers for tests (SPEC §10.8).
 *
 * @packageDocumentation
 */

/**
 * Collects every value of an async iterable into an array, in order.
 *
 * @param iterable - The async iterable to drain.
 * @returns All yielded values.
 * @public
 */
export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const results: T[] = [];
  for await (const item of iterable) {
    results.push(item);
  }
  return results;
}

/**
 * Collects every chunk of a `ReadableStream` into an array, in order.
 * The reader lock is always released, including on error.
 *
 * @param stream - The readable stream to drain.
 * @returns All enqueued chunks.
 * @public
 */
export async function collectChunks(stream: ReadableStream<unknown>): Promise<unknown[]> {
  const reader = stream.getReader();
  const chunks: unknown[] = [];
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) {
        return chunks;
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Wraps a fixed list of values as an async iterable that yields them
 * in order. The generator stops early when `signal` aborts.
 *
 * @param values - Values to yield.
 * @param signal - Optional abort signal checked before each yield.
 * @returns An async generator over `values`.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/require-await -- yields synchronously by design; the async-generator shape is the contract
export async function* iterateValues<T>(
  values: readonly T[],
  signal?: AbortSignal,
): AsyncGenerator<T> {
  for (const value of values) {
    if (signal?.aborted === true) {
      return;
    }
    yield value;
  }
}
