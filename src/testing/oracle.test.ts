import { describe, expect, it } from "vitest";

import { assertValidUIMessageStream, readFinalUIMessage } from "./oracle.js";

function chunkStream(chunks: readonly unknown[]): ReadableStream<unknown> {
  return new ReadableStream<unknown>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

const validChunks: readonly unknown[] = [
  { type: "start", messageId: "msg-1" },
  { type: "start-step" },
  { type: "text-start", id: "txt-1" },
  { type: "text-delta", id: "txt-1", delta: "Hello" },
  { type: "text-delta", id: "txt-1", delta: " world" },
  { type: "text-end", id: "txt-1" },
  { type: "finish-step" },
  { type: "finish", finishReason: "stop" },
];

describe("readFinalUIMessage", () => {
  it("accumulates a valid chunk stream into the final message", async () => {
    const result = await readFinalUIMessage(chunkStream(validChunks));
    expect(result.errors).toEqual([]);
    expect(result.states).toBeGreaterThan(1);
    expect(result.message?.id).toBe("msg-1");
    expect(result.message?.parts).toEqual([
      { type: "step-start" },
      { type: "text", text: "Hello world", state: "done" },
    ]);
  });

  it("accepts an async iterable of chunks", async () => {
    async function* chunks(): AsyncGenerator {
      yield* validChunks;
    }
    const result = await readFinalUIMessage(chunks());
    expect(result.errors).toEqual([]);
    expect(result.message?.parts.at(-1)).toMatchObject({ text: "Hello world" });
  });

  it("reports oracle errors for a delta without a start", async () => {
    const invalid: readonly unknown[] = [
      { type: "start", messageId: "msg-1" },
      { type: "text-delta", id: "txt-1", delta: "orphan" },
      { type: "finish", finishReason: "stop" },
    ];
    const result = await readFinalUIMessage(chunkStream(invalid));
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("surfaces error chunks as oracle errors with partial text retained", async () => {
    const failing: readonly unknown[] = [
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "Partial ans" },
      { type: "text-end", id: "txt-1" },
      { type: "error", errorText: "An error occurred." },
    ];
    const result = await readFinalUIMessage(chunkStream(failing));
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.message?.parts).toContainEqual({
      type: "text",
      text: "Partial ans",
      state: "done",
    });
  });
});

describe("assertValidUIMessageStream", () => {
  it("returns the final message for a valid stream", async () => {
    const message = await assertValidUIMessageStream(chunkStream(validChunks));
    expect(message.id).toBe("msg-1");
  });

  it("throws when the oracle rejects the stream", async () => {
    const invalid: readonly unknown[] = [{ type: "text-delta", id: "txt-1", delta: "x" }];
    await expect(assertValidUIMessageStream(chunkStream(invalid))).rejects.toThrow(/oracle/);
  });

  it("throws when the stream produces no message", async () => {
    await expect(assertValidUIMessageStream(chunkStream([]))).rejects.toThrow(/no message/);
  });
});
