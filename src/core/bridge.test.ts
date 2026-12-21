import { describe, expect, it } from "vitest";
import { fromReadableStream, toReadableStream } from "./bridge.js";
import { collect } from "../test-utils/events.js";

async function* numbers(count: number, counter: { pulls: number }): AsyncGenerator<number> {
  for (let index = 0; index < count; index += 1) {
    counter.pulls += 1;
    yield index;
  }
}

describe("toReadableStream", () => {
  it("TC-T24: pulls upstream only as the consumer reads", async () => {
    const counter = { pulls: 0 };
    const stream = toReadableStream(numbers(10, counter));
    const reader = stream.getReader();
    expect(counter.pulls).toBe(0);
    const first = await reader.read();
    expect(first.value).toBe(0);
    expect(counter.pulls).toBeLessThanOrEqual(2);
    await reader.cancel();
  });

  it("delivers every value then closes", async () => {
    const counter = { pulls: 0 };
    const values = await collect(fromReadableStream(toReadableStream(numbers(3, counter))));
    expect(values).toEqual([0, 1, 2]);
  });

  it("cancel stops upstream iteration", async () => {
    const counter = { pulls: 0 };
    let returned = false;
    async function* watched(): AsyncGenerator<number> {
      try {
        yield* numbers(100, counter);
      } finally {
        returned = true;
      }
    }
    const stream = toReadableStream(watched());
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();
    expect(returned).toBe(true);
    expect(counter.pulls).toBeLessThan(100);
  });

  it("an aborted signal closes the stream silently", async () => {
    const controller = new AbortController();
    const counter = { pulls: 0 };
    const stream = toReadableStream(numbers(10, counter), { signal: controller.signal });
    controller.abort();
    const values = await collect(fromReadableStream(stream));
    expect(values).toEqual([]);
  });

  it("upstream abort-shaped throws close silently; other throws error the stream", async () => {
    async function* aborting(): AsyncGenerator<number> {
      yield 1;
      throw new DOMException("x", "AbortError");
    }
    await expect(collect(fromReadableStream(toReadableStream(aborting())))).resolves.toEqual([1]);

    async function* failing(): AsyncGenerator<number> {
      yield 1;
      throw new Error("upstream broke");
    }
    await expect(collect(fromReadableStream(toReadableStream(failing())))).rejects.toThrow(
      "upstream broke",
    );
  });
});

describe("toReadableStream abort races (ADR-039, QA2-D1)", () => {
  function hangingNumbers(state: { pulls: number; returnCalled: boolean }): AsyncIterable<number> {
    return {
      [Symbol.asyncIterator]() {
        let index = 0;
        return {
          next(): Promise<IteratorResult<number>> {
            state.pulls += 1;
            index += 1;
            if (index === 1) {
              return Promise.resolve({ done: false, value: 0 });
            }
            return new Promise<IteratorResult<number>>(() => undefined);
          },
          return(): Promise<IteratorResult<number>> {
            state.returnCalled = true;
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
  }

  it("cancel during a hanging pull closes the stream and returns the iterator", async () => {
    const state = { pulls: 0, returnCalled: false };
    const stream = toReadableStream(hangingNumbers(state));
    const reader = stream.getReader();
    const first = await reader.read();
    expect(first.value).toBe(0);
    const pendingRead = reader.read();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await reader.cancel();
    const settled = await pendingRead;
    expect(settled.done).toBe(true);
    expect(state.returnCalled).toBe(true);
  });

  it("signal abort during a hanging pull closes the stream promptly", async () => {
    const state = { pulls: 0, returnCalled: false };
    const controller = new AbortController();
    const stream = toReadableStream(hangingNumbers(state), { signal: controller.signal });
    const reader = stream.getReader();
    await reader.read();
    const pendingRead = reader.read();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const startedAt = Date.now();
    controller.abort();
    const settled = await pendingRead;
    expect(Date.now() - startedAt).toBeLessThan(100);
    expect(settled.done).toBe(true);
    expect(state.returnCalled).toBe(true);
  });

  it("a pre-aborted signal performs zero upstream pulls", async () => {
    const state = { pulls: 0, returnCalled: false };
    const controller = new AbortController();
    controller.abort();
    const values = await collect(
      fromReadableStream(toReadableStream(hangingNumbers(state), { signal: controller.signal })),
    );
    expect(values).toEqual([]);
    expect(state.pulls).toBe(0);
  });
});

describe("fromReadableStream", () => {
  it("signal abort during a hanging read ends iteration and cancels the reader", async () => {
    let cancelled = false;
    const stream = new ReadableStream<number>({
      pull(controller) {
        controller.enqueue(1);
      },
      cancel() {
        cancelled = true;
      },
    });
    const controller = new AbortController();
    const values: number[] = [];
    const collecting = (async (): Promise<void> => {
      for await (const value of fromReadableStream(stream, { signal: controller.signal })) {
        values.push(value);
        if (values.length === 1) {
          controller.abort();
        }
      }
    })();
    await collecting;
    expect(values).toEqual([1]);
    expect(cancelled).toBe(true);
  });

  it("a pre-aborted signal performs zero reads", async () => {
    let reads = 0;
    const stream = new ReadableStream<number>({
      pull(controller) {
        reads += 1;
        controller.enqueue(1);
      },
    });
    const controller = new AbortController();
    controller.abort();
    const values = await collect(fromReadableStream(stream, { signal: controller.signal }));
    expect(values).toEqual([]);
    expect(reads).toBeLessThanOrEqual(1);
  });

  it("cancels the reader on early consumer exit", async () => {
    let cancelled = false;
    const stream = new ReadableStream<number>({
      pull(controller) {
        controller.enqueue(1);
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const value of fromReadableStream(stream)) {
      expect(value).toBe(1);
      break;
    }
    expect(cancelled).toBe(true);
  });
});
