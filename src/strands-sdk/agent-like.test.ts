/**
 * ADR-047 contract: structural strands-sdk surface, factory-based
 * agentSource, shape validation, per-run system prompt.
 */
import { readFile } from "node:fs/promises";
import {
  Agent,
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelContentBlockStopEvent,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  tool,
  type Message,
  type MessageData,
  type ModelStreamEvent,
} from "@strands-agents/sdk";
import { describe, expect, it } from "vitest";
import { AdapterConfigurationError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { RunContext } from "../core/ports.js";
import {
  agentSource,
  toStrandsAgentLike,
  toStrandsSdkMessages,
  type StrandsSdkAgent,
} from "./index.js";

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

type ModelCall = {
  readonly messageTexts: string[];
  readonly systemPrompt: unknown;
};

class RecordingModel extends Model {
  readonly calls: ModelCall[] = [];

  // eslint-disable-next-line @typescript-eslint/no-empty-function -- fake model takes no config
  updateConfig(): void {}

  getConfig(): { modelId: string } {
    return { modelId: "recording-model" };
  }

  async *stream(
    messages: Message[],
    options?: { systemPrompt?: unknown },
  ): AsyncGenerator<ModelStreamEvent, void, undefined> {
    this.calls.push({
      messageTexts: messages.flatMap((message) =>
        message.content.flatMap((block) =>
          "text" in block && typeof block.text === "string" ? [block.text] : [],
        ),
      ),
      systemPrompt: options?.systemPrompt,
    });
    yield new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });
    yield new ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent" });
    yield new ModelContentBlockDeltaEvent({
      type: "modelContentBlockDeltaEvent",
      delta: { type: "textDelta", text: "ok" },
    });
    yield new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
    yield new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "endTurn" });
  }
}

function context(): RunContext {
  return { runId: "run-1", signal: new AbortController().signal, generateId: () => "msg-1" };
}

async function collect(
  source: ReturnType<typeof agentSource>,
  history: readonly CanonicalMessage[],
  systemPrompt?: string,
): Promise<CanonicalEvent[]> {
  const events: CanonicalEvent[] = [];
  for await (const event of source.run(
    {
      messages: history,
      turn: { kind: "submit" },
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
    },
    context(),
  )) {
    events.push(event);
  }
  return events;
}

describe("agentSource factory contract (ADR-047.2)", () => {
  it("two runs through the factory do not duplicate agent history", async () => {
    const models: RecordingModel[] = [];
    let factoryCalls = 0;
    const source = agentSource(() => {
      factoryCalls += 1;
      const model = new RecordingModel();
      models.push(model);
      return new Agent({ model, tools: [calculator], printer: false });
    });
    await collect(source, [{ role: "user", parts: [{ type: "text", text: "first" }] }]);
    await collect(source, [{ role: "user", parts: [{ type: "text", text: "second" }] }]);
    expect(factoryCalls).toBe(2);
    expect(models).toHaveLength(2);
    expect(models[0]?.calls[0]?.messageTexts).toEqual(["first"]);
    // A reused Agent would replay run 1's history into run 2.
    expect(models[1]?.calls[0]?.messageTexts).toEqual(["second"]);
  });

  it("sessionful factory receives the session id and may return the session agent", async () => {
    const sessionIds: string[] = [];
    const model = new RecordingModel();
    const agent = new Agent({ model, tools: [calculator], printer: false });
    const source = agentSource(
      (createContext) => {
        sessionIds.push(createContext.sessionId);
        return agent;
      },
      { history: "sessionful" },
    );
    const events: CanonicalEvent[] = [];
    for await (const event of source.run(
      {
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        turn: { kind: "submit" },
        chatId: "chat-42",
      },
      context(),
    )) {
      events.push(event);
    }
    expect(sessionIds).toEqual(["chat-42"]);
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });

  it("MessageData[] seeding is accepted identically to Message[] (ADR-047.1)", async () => {
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "seeded question" }] },
      { role: "assistant", parts: [{ type: "text", text: "seeded answer" }] },
    ];
    const data = toStrandsSdkMessages(history).messages;
    const model = new RecordingModel();
    const agent = new Agent({
      model,
      tools: [calculator],
      messages: [...data] as unknown as MessageData[],
      printer: false,
    });
    expect(agent.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const source = agentSource(() => new Agent({ model, tools: [calculator], printer: false }));
    const events = await collect(source, history);
    expect(events[events.length - 1]?.type).toBe("run-finished");
    expect(model.calls[0]?.messageTexts).toEqual(["seeded question", "seeded answer"]);
  });

  it("per-run systemPrompt is applied to the agent before streaming (ADR-044.5)", async () => {
    const model = new RecordingModel();
    let created: Agent | undefined;
    const source = agentSource(() => {
      created = new Agent({
        model,
        tools: [calculator],
        systemPrompt: "Constructor prompt.",
        printer: false,
      });
      return created;
    });
    await collect(source, [{ role: "user", parts: [{ type: "text", text: "hi" }] }], "Be terse.");
    expect(created?.systemPrompt).toBe("Be terse.");
    expect(model.calls[0]?.systemPrompt).toBe("Be terse.");
  });
});

function asSdkAgent(value: unknown): StrandsSdkAgent {
  return value as StrandsSdkAgent;
}

async function* emptyStream(): AsyncGenerator<never, void, undefined> {
  // Shape stubs only need a callable stream member.
  yield* [];
}

describe("shape validation (ADR-047.3, QA1-D18)", () => {
  it("toStrandsAgentLike rejects non-agent values naming the missing member", () => {
    expect(() => toStrandsAgentLike(asSdkAgent(42))).toThrow(AdapterConfigurationError);
    expect(() => toStrandsAgentLike(asSdkAgent(42))).toThrow(/Agent instance/);
    expect(() => toStrandsAgentLike(asSdkAgent({}))).toThrow(/"stream" member/);
    expect(() => toStrandsAgentLike(asSdkAgent({ stream: emptyStream }))).toThrow(
      /"toolRegistry\.get" member/,
    );
    expect(() =>
      toStrandsAgentLike(asSdkAgent({ stream: emptyStream, toolRegistry: { get: () => 1 } })),
    ).toThrow(/"tool" member/);
  });

  it("agentSource rejects a non-function factory synchronously", () => {
    expect(() => agentSource(42 as never)).toThrow(AdapterConfigurationError);
    expect(() => agentSource(42 as never)).toThrow(/factory function/);
  });

  it("a factory returning a non-agent settles as a configuration run-error", async () => {
    const events = await collect(
      agentSource(() => 42 as never),
      [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
    const terminal = events[1];
    expect(terminal?.type === "run-error" ? terminal.error.code : undefined).toBe("configuration");
  });
});

describe("zero runtime SDK import (ADR-047.1, PK9a)", () => {
  it("strands-sdk sources import the SDK in type positions only", async () => {
    const files = ["agent-like.ts", "messages.ts", "index.ts"];
    for (const file of files) {
      const source = await readFile(new URL(`./${file}`, import.meta.url), "utf8");
      const runtimeImport = /^\s*import\s+(?!type\b)[^;]*?from\s+"@strands-agents\/sdk"/m;
      const dynamicImport = /import\s*\(\s*"@strands-agents\/sdk"\s*\)/;
      expect(runtimeImport.test(source), `${file} must not runtime-import the SDK`).toBe(false);
      expect(dynamicImport.test(source), `${file} must not dynamic-import the SDK`).toBe(false);
    }
  });
});
