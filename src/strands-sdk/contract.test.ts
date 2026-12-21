/**
 * Contract tests against the real Strands SDK (1.29.0) and the
 * 1.19.0 leg: a fake Model drives a real Agent through agentSource, and
 * converted messages round-trip through the SDK's own Message.fromJSON.
 */
import {
  Agent,
  BeforeToolCallEvent,
  Message,
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelContentBlockStopEvent,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  ModelMetadataEvent,
  TextBlock,
  tool,
  type MessageData,
  type ModelStreamEvent,
} from "@strands-agents/sdk";
import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { RunContext } from "../core/ports.js";
import { canonicalToStrandsMessages } from "../strands/messages-in.js";
import { isStrandsStreamEvent } from "../strands/guards.js";
import { agentSource, toStrandsSdkMessages } from "./index.js";
import { toStrandsAgentLike } from "./agent-like.js";

const calculator = tool({
  name: "calculator",
  description: "Adds two numbers",
  inputSchema: {
    type: "object",
    properties: { a: { type: "number" }, b: { type: "number" } },
    required: ["a", "b"],
  },
  callback: (input: unknown) => {
    const { a, b } = input as { a: number; b: number };
    return String(a + b);
  },
});

class FakeModel extends Model {
  #calls = 0;

  // eslint-disable-next-line @typescript-eslint/no-empty-function -- fake model takes no config
  updateConfig(): void {}

  getConfig(): { modelId: string } {
    return { modelId: "fake-model" };
  }

  async *stream(): AsyncGenerator<ModelStreamEvent, void, undefined> {
    this.#calls += 1;
    yield new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });
    if (this.#calls === 1) {
      yield new ModelContentBlockStartEvent({
        type: "modelContentBlockStartEvent",
        start: { type: "toolUseStart", name: "calculator", toolUseId: "tooluse_1" },
      });
      yield new ModelContentBlockDeltaEvent({
        type: "modelContentBlockDeltaEvent",
        delta: { type: "toolUseInputDelta", input: '{"a": 5,' },
      });
      yield new ModelContentBlockDeltaEvent({
        type: "modelContentBlockDeltaEvent",
        delta: { type: "toolUseInputDelta", input: ' "b": 3}' },
      });
      yield new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
      yield new ModelMetadataEvent({
        type: "modelMetadataEvent",
        usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
      });
      yield new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "toolUse" });
      return;
    }
    yield new ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent" });
    yield new ModelContentBlockDeltaEvent({
      type: "modelContentBlockDeltaEvent",
      delta: { type: "textDelta", text: "The answer is 8." },
    });
    yield new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
    yield new ModelMetadataEvent({
      type: "modelMetadataEvent",
      usage: { inputTokens: 25, outputTokens: 10, totalTokens: 35 },
    });
    yield new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "endTurn" });
  }
}

function runContext(): RunContext {
  return { runId: "run-1", signal: new AbortController().signal, generateId: () => "msg-1" };
}

async function collect(
  agent: Agent,
  history: readonly CanonicalMessage[],
): Promise<CanonicalEvent[]> {
  const events: CanonicalEvent[] = [];
  for await (const event of agentSource(() => agent).run(
    { messages: history, turn: { kind: "submit" } },
    runContext(),
  )) {
    events.push(event);
  }
  return events;
}

describe("contract: real Agent + fake Model through agentSource (TC-S10)", () => {
  it("produces the F04 canonical shape end to end", async () => {
    const agent = new Agent({ model: new FakeModel(), tools: [calculator], printer: false });
    const events = await collect(agent, [
      { role: "user", parts: [{ type: "text", text: "What is 5+3?" }] },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "tool-input-start",
      "tool-input-delta",
      "tool-input-delta",
      "tool-input-available",
      "step-finished",
      "tool-output-available",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    const output = events.find((event) => event.type === "tool-output-available");
    expect(output).toMatchObject({ content: [{ type: "text", text: "8" }] });
    const finished = events[events.length - 1];
    expect(finished).toMatchObject({
      type: "run-finished",
      usage: { inputTokens: 45, outputTokens: 18, totalTokens: 63 },
    });
  });

  it("real SDK stream events pass the dialect guards", async () => {
    const agent = new Agent({ model: new FakeModel(), tools: [calculator], printer: false });
    let count = 0;
    for await (const event of agent.stream("What is 5+3?")) {
      expect(isStrandsStreamEvent(event)).toBe(true);
      count += 1;
    }
    expect(count).toBeGreaterThan(5);
  });
});

describe("contract: message conversion vs SDK Message.fromJSON", () => {
  it("converted messages round-trip through the SDK parser", () => {
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "What is 5+3?" }] },
      {
        role: "assistant",
        parts: [
          { type: "reasoning", text: "add", signature: "sig-1" },
          { type: "tool-call", toolCallId: "t1", toolName: "calculator", input: { a: 5, b: 3 } },
        ],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "calculator",
            status: "success",
            content: [{ type: "text", text: "8" }],
          },
        ],
      },
    ];
    const sdkMessages = toStrandsSdkMessages(history).messages;
    expect(sdkMessages).toHaveLength(3);
    // Structural data form (ADR-047): plain wire objects, accepted by
    // the SDK parser and by constructor seeding alike.
    expect(sdkMessages[0]).toEqual({ role: "user", content: [{ text: "What is 5+3?" }] });
    const seeded = new Agent({
      model: new FakeModel(),
      tools: [calculator],
      messages: [...sdkMessages] as unknown as MessageData[],
      printer: false,
    });
    expect(seeded.messages).toHaveLength(3);
    expect(seeded.messages[0]).toBeInstanceOf(Message);
    expect(seeded.messages[0]?.content[0]).toBeInstanceOf(TextBlock);
    const wire = canonicalToStrandsMessages(history).messages;
    const reparsed = wire.map((message) =>
      Message.fromJSON(JSON.parse(JSON.stringify(message)) as never),
    );
    expect(reparsed.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  });
});

describe("contract: toStrandsAgentLike invokeTool (F1.1–F1.3)", () => {
  it("executes without recording into agent history", async () => {
    const agent = new Agent({ model: new FakeModel(), tools: [calculator], printer: false });
    const before = agent.messages.length;
    const like = toStrandsAgentLike(agent);
    const result = await like.invokeTool?.("calculator", { a: 2, b: 3 });
    expect(result).toMatchObject({ status: "success", content: [{ text: "5" }] });
    expect(agent.messages.length).toBe(before);
  });

  it("rejects unknown tools and normalized name matches", async () => {
    const agent = new Agent({ model: new FakeModel(), tools: [calculator], printer: false });
    const like = toStrandsAgentLike(agent);
    await expect(like.invokeTool?.("missing-tool", {})).rejects.toThrow(/Unknown tool/);
    await expect(like.invokeTool?.("CALCULATOR", { a: 1, b: 2 })).rejects.toThrow(/Unknown tool/);
  });

  it("approval execution through agentSource re-keys results to history ids", async () => {
    const agent = new Agent({ model: new FakeModel(), tools: [calculator], printer: false });
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "What is 2+3?" }] },
      {
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "history-t1",
            toolName: "calculator",
            input: { a: 2, b: 3 },
            approval: { approvalId: "tool:history-t1:approval", status: "approved" },
          },
        ],
      },
    ];
    const events = await collect(agent, history);
    const output = events.find((event) => event.type === "tool-output-available");
    expect(output).toMatchObject({
      toolCallId: "history-t1",
      content: [{ type: "text", text: "5" }],
    });
  });
});

describe("contract: hook approval resume with the real SDK (TC-S-HOOK2, ADR-052)", () => {
  const HOOK_ID = "hook:beforeToolCall:tooluse_1:approval";

  function hookAgent(executions: { count: number }): Agent {
    const counting = tool({
      name: "calculator",
      description: "Adds two numbers",
      inputSchema: {
        type: "object",
        properties: { a: { type: "number" }, b: { type: "number" } },
        required: ["a", "b"],
      },
      callback: (input: unknown) => {
        executions.count += 1;
        const { a, b } = input as { a: number; b: number };
        return String(a + b);
      },
    });
    const agent = new Agent({ model: new FakeModel(), tools: [counting], printer: false });
    agent.addHook(BeforeToolCallEvent, (event) => {
      // The documented hook-approval contract (ADR-052): the resume
      // response is the bare boolean; deny cancels the call.
      const answer: unknown = event.interrupt({ name: "approval", reason: "confirm?" });
      if (answer === false) {
        event.cancel = "Denied by user";
      }
    });
    return agent;
  }

  async function runHookTurn(
    agent: Agent,
    status: "approved" | "denied",
  ): Promise<CanonicalEvent[]> {
    const source = agentSource(() => agent, { history: "sessionful" });
    const first: CanonicalEvent[] = [];
    for await (const event of source.run(
      {
        messages: [{ role: "user", parts: [{ type: "text", text: "What is 5+3?" }] }],
        turn: { kind: "submit" },
        chatId: "chat-hook",
      },
      runContext(),
    )) {
      first.push(event);
    }
    expect(first.find((event) => event.type === "tool-approval-requested")).toMatchObject({
      approvalId: HOOK_ID,
      toolCallId: "tooluse_1",
    });
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "What is 5+3?" }] },
      {
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "tooluse_1",
            toolName: "calculator",
            input: { a: 5, b: 3 },
            approval: { approvalId: HOOK_ID, status, interruptId: HOOK_ID },
          },
        ],
      },
    ];
    const second: CanonicalEvent[] = [];
    for await (const event of source.run(
      { messages: history, turn: { kind: "submit" }, chatId: "chat-hook" },
      runContext(),
    )) {
      second.push(event);
    }
    return second;
  }

  it("approve resumes with bare true: the tool executes exactly once", async () => {
    const executions = { count: 0 };
    const events = await runHookTurn(hookAgent(executions), "approved");
    expect(executions.count).toBe(1);
    expect(events.find((event) => event.type === "tool-output-available")).toMatchObject({
      toolCallId: "tooluse_1",
      content: [{ type: "text", text: "8" }],
    });
  });

  it("deny resumes with bare false: no execution, canonical tool error", async () => {
    const executions = { count: 0 };
    const events = await runHookTurn(hookAgent(executions), "denied");
    expect(executions.count).toBe(0);
    const error = events.find((event) => event.type === "tool-output-error");
    expect(error).toMatchObject({ toolCallId: "tooluse_1" });
    expect(events.some((event) => event.type === "tool-output-available")).toBe(false);
  });
});
