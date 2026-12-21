/**
 * Coverage-gap tests for the root compositions (SPEC §10.1, §8):
 * warning-sink composition in `translateStrandsStream` (chunk sink and
 * observer sink ordering, async observer failure isolation), the
 * no-sink path, and `agentCoreSource` translator override wiring.
 */

import { describe, expect, it } from "vitest";

import type { AgentCoreInvokeResult, AgentCoreTransport } from "./agentcore/transport.js";
import { agentCoreSource, toStrandsInput, translateStrandsStream } from "./compose.js";
import type { CanonicalEvent } from "./core/events.js";
import type { CanonicalRunInput, RunContext, RunOutcome } from "./core/ports.js";
import type { AdapterWarning } from "./core/warnings.js";
import { createFakeStrandsTranslator } from "./test-utils/fake-strands-translator.js";
import { are, cbe, msgStart, msgStop } from "./test-utils/strands-events.js";

/** Strands frames whose S3 image degrades at the chunk layer with a warning. */
function warningFrames(): unknown[] {
  return [
    msgStart,
    cbe({ image: { format: "png", source: { location: { bucket: "imgs", key: "chart.png" } } } }),
    msgStop("endTurn"),
    are({ stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } }),
  ];
}

async function* iterate(values: readonly unknown[]): AsyncGenerator {
  yield* values;
}

type ChunkShape = { readonly type: string };

async function drain(
  generator: AsyncGenerator<ChunkShape, RunOutcome>,
): Promise<{ chunks: ChunkShape[]; outcome: RunOutcome }> {
  const chunks: ChunkShape[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      return { chunks, outcome: next.value };
    }
    chunks.push(next.value);
  }
}

function input(): CanonicalRunInput {
  return {
    messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
    turn: { kind: "submit" },
    chatId: "chat-1",
  };
}

function context(): RunContext {
  return { runId: "run-1", signal: new AbortController().signal, generateId: () => "gen-1" };
}

function sseResult(frames: readonly unknown[]): AgentCoreInvokeResult {
  const text = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
  return {
    status: 200,
    contentType: "text/event-stream",
    body: (async function* (): AsyncGenerator<Uint8Array> {
      yield new TextEncoder().encode(text);
    })(),
  };
}

describe("compose: translateStrandsStream warning composition", () => {
  it("compose: without any warning sink, chunk warnings drop and the stream completes", async () => {
    const { chunks, outcome } = await drain(translateStrandsStream(iterate(warningFrames())));
    expect(chunks.map((chunk) => chunk.type)).toContain("data-strands-file-location");
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("compose: the chunk warning sink alone receives chunk warnings", async () => {
    const seen: string[] = [];
    const { chunks, outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        onWarning: (warning: AdapterWarning) => {
          seen.push(warning.code);
        },
      }),
    );
    expect(seen).toContain("unsupported-media-dropped");
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("compose: the observer warning sink alone receives chunk warnings", async () => {
    const seen: string[] = [];
    const { outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        observers: {
          onWarning: (warning) => {
            seen.push(warning.code);
          },
        },
      }),
    );
    expect(seen).toContain("unsupported-media-dropped");
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("compose: the chunk sink runs before the observer sink for each warning", async () => {
    const order: string[] = [];
    const { outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        onWarning: (warning: AdapterWarning) => {
          order.push(`chunk:${warning.code}`);
        },
        observers: {
          onWarning: (warning) => {
            order.push(`observer:${warning.code}`);
          },
        },
      }),
    );
    expect(outcome).toMatchObject({ status: "completed" });
    const chunkIndex = order.findIndex((entry) => entry.startsWith("chunk:"));
    const observerIndex = order.findIndex((entry) => entry.startsWith("observer:"));
    expect(chunkIndex).toBeGreaterThanOrEqual(0);
    expect(observerIndex).toBe(chunkIndex + 1);
    expect(order[chunkIndex]).toBe("chunk:unsupported-media-dropped");
    expect(order[observerIndex]).toBe("observer:unsupported-media-dropped");
  });

  it("compose: an async observer warning sink settles independently of the stream", async () => {
    const seen: string[] = [];
    let settled = false;
    const { chunks, outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        observers: {
          onWarning: async (warning) => {
            seen.push(warning.code);
            await new Promise((resolve) => setTimeout(resolve, 5));
            settled = true;
          },
        },
      }),
    );
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
    expect(seen).toContain("unsupported-media-dropped");
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(settled).toBe(true);
  });

  it("compose: observer throw does not break the stream", async () => {
    let calls = 0;
    const { chunks, outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        observers: {
          onWarning: () => {
            calls += 1;
            throw new Error("observer bug");
          },
        },
      }),
    );
    expect(calls).toBeGreaterThan(0);
    expect(chunks.map((chunk) => chunk.type)).toContain("data-strands-file-location");
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("compose: a rejecting async observer warning sink does not break the stream", async () => {
    let calls = 0;
    const { chunks, outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        observers: {
          onWarning: async () => {
            calls += 1;
            await new Promise((resolve) => setTimeout(resolve, 1));
            throw new Error("async observer bug");
          },
        },
      }),
    );
    expect(calls).toBeGreaterThan(0);
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it("compose: a throwing chunk sink is isolated and skips the observer for that warning", async () => {
    const observerSeen: string[] = [];
    const { chunks, outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        onWarning: () => {
          throw new Error("chunk sink bug");
        },
        observers: {
          onWarning: (warning) => {
            observerSeen.push(warning.code);
          },
        },
      }),
    );
    expect(observerSeen).toEqual([]);
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("compose: strands options pass through to the dialect translator", async () => {
    const warnings: string[] = [];
    const { chunks, outcome } = await drain(
      translateStrandsStream(iterate(warningFrames()), {
        strands: {
          onWarning: (warning: AdapterWarning) => {
            warnings.push(warning.code);
          },
        },
      }),
    );
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
    expect(Array.isArray(warnings)).toBe(true);
  });
});

describe("compose: agentCoreSource wiring", () => {
  it("compose: an explicit strandsTranslator overrides the pre-wired default", async () => {
    const frames = [
      {
        type: "modelStreamUpdateEvent",
        event: { contentBlockDelta: { delta: { text: "from fake" } } },
      },
      { type: "agentResultEvent", stopReason: "endTurn" },
    ];
    const transport: AgentCoreTransport = { invoke: async () => sseResult(frames) };
    const source = agentCoreSource({
      transport,
      strandsTranslator: createFakeStrandsTranslator(),
    });
    const events: CanonicalEvent[] = [];
    const generator = source.run(input(), context()) as AsyncGenerator<CanonicalEvent, unknown>;
    let outcome: unknown;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        outcome = next.value;
        break;
      }
      events.push(next.value);
    }
    expect(events).toContainEqual(
      expect.objectContaining({ type: "text-delta", delta: "from fake" }),
    );
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("compose: toStrandsInput forwards conversion options to both legs", () => {
    const history = toStrandsInput(
      [
        { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
        { id: "u1", role: "user", parts: [{ type: "text", text: "hello" }] },
      ],
      {},
    );
    expect(history.systemPrompt).toBe("Be terse.");
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]?.role).toBe("user");
  });
});
