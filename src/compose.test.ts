/**
 * Root composition tests (SPEC §10.1, ADR-037): the pre-wired root
 * `agentCoreSource` translates real Strands frames end-to-end, and the
 * one-call compositions produce chunk streams / Strands input.
 */

import { describe, expect, it } from "vitest";

import type { AgentCoreInvokeResult, AgentCoreTransport } from "./agentcore/transport.js";
import { agentCoreSource, toStrandsInput, translateStrandsStream } from "./compose.js";
import type { CanonicalEvent } from "./core/events.js";
import type { CanonicalRunInput, RunContext } from "./core/ports.js";
import {
  are,
  blockStart,
  blockStop,
  msgStart,
  msgStop,
  textDelta,
} from "./test-utils/strands-events.js";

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
    body: {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let sent = false;
        return {
          next(): Promise<IteratorResult<Uint8Array>> {
            if (sent) {
              return Promise.resolve({ done: true, value: undefined });
            }
            sent = true;
            return Promise.resolve({ done: false, value: new TextEncoder().encode(text) });
          },
        };
      },
    },
  };
}

async function* iterate(values: readonly unknown[]): AsyncGenerator {
  for (const value of values) {
    yield value;
  }
}

describe("root compositions", () => {
  it("agentCoreSource from the root translates Strands frames without explicit wiring", async () => {
    const frames = [
      msgStart,
      blockStart(),
      textDelta("Hello"),
      blockStop,
      msgStop("endTurn"),
      are({ stopReason: "endTurn" }),
    ];
    const transport: AgentCoreTransport = { invoke: async () => sseResult(frames) };
    const source = agentCoreSource({ transport });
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
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "Hello" }));
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("translateStrandsStream yields UI chunks and the run outcome", async () => {
    const frames = [
      msgStart,
      blockStart(),
      textDelta("Hi there"),
      blockStop,
      msgStop("endTurn"),
      are({ stopReason: "endTurn" }),
    ];
    const warnings: string[] = [];
    const chunks: { type: string }[] = [];
    const generator = translateStrandsStream(iterate(frames), {
      observers: {
        onWarning: (warning) => {
          warnings.push(warning.code);
        },
      },
    });
    let outcome: unknown;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        outcome = next.value;
        break;
      }
      chunks.push(next.value);
    }
    expect(chunks.map((chunk) => chunk.type)).toContain("text-delta");
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "completed" });
    expect(warnings).toEqual([]);
  });

  it("toStrandsInput converts UI messages to Strands history", () => {
    const history = toStrandsInput([
      { id: "u1", role: "user", parts: [{ type: "text", text: "hello" }] },
    ]);
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0]?.role).toBe("user");
    expect(JSON.stringify(history.messages[0])).toContain("hello");
  });
});
