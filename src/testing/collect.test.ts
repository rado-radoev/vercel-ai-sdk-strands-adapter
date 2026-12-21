import { describe, expect, it } from "vitest";

import { collect, collectChunks, iterateValues } from "./collect.js";

describe("collect", () => {
  it("collects async iterable values in order", async () => {
    async function* values(): AsyncGenerator<number> {
      yield 1;
      yield 2;
      yield 3;
    }
    await expect(collect(values())).resolves.toEqual([1, 2, 3]);
  });

  it("returns an empty array for an empty iterable", async () => {
    await expect(collect(iterateValues([]))).resolves.toEqual([]);
  });
});

describe("collectChunks", () => {
  it("collects readable stream chunks in order", async () => {
    const stream = new ReadableStream<unknown>({
      start(controller) {
        controller.enqueue({ type: "start" });
        controller.enqueue({ type: "finish" });
        controller.close();
      },
    });
    await expect(collectChunks(stream)).resolves.toEqual([{ type: "start" }, { type: "finish" }]);
  });

  it("releases the reader lock after an error", async () => {
    const stream = new ReadableStream<unknown>({
      start(controller) {
        controller.error(new Error("stream failed"));
      },
    });
    await expect(collectChunks(stream)).rejects.toThrow("stream failed");
    expect(stream.locked).toBe(false);
  });
});

describe("iterateValues", () => {
  it("stops early when the signal aborts", async () => {
    const controller = new AbortController();
    const seen: number[] = [];
    for await (const value of iterateValues([1, 2, 3], controller.signal)) {
      seen.push(value);
      controller.abort();
    }
    expect(seen).toEqual([1]);
  });

  it("yields nothing when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(collect(iterateValues([1, 2], controller.signal))).resolves.toEqual([]);
  });
});
