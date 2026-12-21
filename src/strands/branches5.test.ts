import { describe, expect, it } from "vitest";
import type { CanonicalMessage } from "../core/messages.js";
import type { RunContext } from "../core/ports.js";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  blockStop,
  bmc,
  cbe,
  collectCanonical,
  metadata,
  mme,
  msgStart,
  msgStop,
  textBlock,
  textDelta,
} from "../test-utils/strands-events.js";
import { strandsAgentSource, type StrandsAgentLike } from "./source.js";

const context: RunContext = {
  runId: "run-1",
  signal: new AbortController().signal,
  generateId: () => "msg-1",
};

describe("source option branches", () => {
  it("createAgent sessionId is chatId ?? generateId, forwarded to stream options", async () => {
    const seen: unknown[] = [];
    const createContexts: unknown[] = [];
    const agent: StrandsAgentLike = {
      stream: async function* (_messages, options) {
        seen.push(options);
        yield {
          type: "agentResultEvent",
          result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
        };
      },
    };
    const source = strandsAgentSource({
      createAgent: (createContext) => {
        createContexts.push(createContext);
        return agent;
      },
    });
    const history: CanonicalMessage[] = [{ role: "user", parts: [{ type: "text", text: "hi" }] }];
    for await (const event of source.run(
      { messages: history, turn: { kind: "submit" }, chatId: "chat-9" },
      context,
    )) {
      expect(event.type).toBeDefined();
    }
    expect(createContexts[0]).toMatchObject({ sessionId: "chat-9" });
    expect(seen[0]).toMatchObject({ sessionId: "chat-9" });

    for await (const event of source.run(
      { messages: history, turn: { kind: "submit" } },
      context,
    )) {
      expect(event.type).toBeDefined();
    }
    // context.generateId() returns "msg-1" in this suite.
    expect(createContexts[1]).toMatchObject({ sessionId: "msg-1" });
    expect(seen[1]).toMatchObject({ sessionId: "msg-1" });
  });

  it("createAgent throwing settles as run-error after run-started", async () => {
    const source = strandsAgentSource({
      createAgent: () => {
        throw new Error("factory exploded");
      },
    });
    const types: string[] = [];
    for await (const event of source.run(
      {
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        turn: { kind: "submit" },
      },
      context,
    )) {
      types.push(event.type);
    }
    expect(types).toEqual(["run-started", "run-error"]);
  });

  it("sessionful history seeds only the new turn", async () => {
    const seen: unknown[] = [];
    const agent: StrandsAgentLike = {
      stream: async function* (messages) {
        seen.push(messages);
        yield {
          type: "agentResultEvent",
          result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
        };
      },
    };
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "add 5+3" }] },
      { role: "assistant", parts: [{ type: "text", text: "8" }] },
      { role: "user", parts: [{ type: "text", text: "now 10+20" }] },
    ];
    for await (const event of strandsAgentSource({
      createAgent: () => agent,
      history: "sessionful",
    }).run({ messages: history, turn: { kind: "submit" }, chatId: "chat-9" }, context)) {
      expect(event.type).toBeDefined();
    }
    expect(seen[0]).toEqual([{ role: "user", content: [{ text: "now 10+20" }] }]);

    for await (const event of strandsAgentSource({ createAgent: () => agent }).run(
      { messages: history, turn: { kind: "submit" }, chatId: "chat-9" },
      context,
    )) {
      expect(event.type).toBeDefined();
    }
    expect(seen[1]).toHaveLength(3);
  });

  it("server systemPrompt wins over extracted system messages (ADR-044)", async () => {
    const seen: unknown[] = [];
    const agent: StrandsAgentLike = {
      stream: async function* (_messages, options) {
        seen.push(options);
        yield {
          type: "agentResultEvent",
          result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
        };
      },
    };
    for await (const event of strandsAgentSource({ createAgent: () => agent }).run(
      {
        messages: [
          { role: "system", parts: [{ type: "text", text: "From history." }] },
          { role: "user", parts: [{ type: "text", text: "hi" }] },
        ],
        turn: { kind: "submit" },
        systemPrompt: "From input.",
      },
      context,
    )) {
      expect(event.type).toBeDefined();
    }
    expect(seen[0]).toMatchObject({ systemPrompt: "From input." });
  });
});

describe("step usage merge branches", () => {
  it("cache token fields sum when present in every step", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      metadata({
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cacheReadInputTokens: 3,
        cacheWriteInputTokens: 1,
      }),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cacheReadInputTokens: 3,
        cacheWriteInputTokens: 1,
      },
    });
  });

  it("usage without input/output tokens is dropped", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      metadata({ totalTokens: 9 }),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    const finished = events[events.length - 1];
    expect(finished?.type).toBe("run-finished");
    if (finished?.type === "run-finished") {
      expect(finished.usage).toBeUndefined();
    }
  });

  it("second model call without beforeModelCallEvent still opens a step", async () => {
    const { events } = await collectCanonical([
      msgStart,
      blockStart(),
      textDelta("One"),
      blockStop,
      cbe(textBlock("One")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("One")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("One")]) }),
    ]);
    expect(events.map((event) => event.type)).toContain("step-started");
  });
});
