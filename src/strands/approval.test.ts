import { describe, expect, it, vi } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { CanonicalEventSource, RunContext } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import { strandsAgentSource, strandsEventSource, type StrandsAgentLike } from "./source.js";
import type { StrandsToolResultData } from "./types.js";

function runContext(): RunContext {
  return {
    runId: "run-1",
    signal: new AbortController().signal,
    generateId: () => "msg-1",
  };
}

async function collect(
  source: CanonicalEventSource,
  history: readonly CanonicalMessage[],
  turn: { kind: "submit" } | { kind: "approval-continuation"; approvalIds: string[] } = {
    kind: "submit",
  },
  context: RunContext = runContext(),
): Promise<CanonicalEvent[]> {
  const events: CanonicalEvent[] = [];
  for await (const event of source.run({ messages: history, turn }, context)) {
    events.push(event);
  }
  return events;
}

const approvalHistory = (
  status: "approved" | "denied" | "requested",
  overrides: Record<string, unknown> = {},
): CanonicalMessage[] => [
  { role: "user", parts: [{ type: "text", text: "2+3?" }] },
  {
    role: "assistant",
    parts: [
      {
        type: "tool-call",
        toolCallId: "t1",
        toolName: "calculator",
        input: { a: 2, b: 3 },
        approval: { approvalId: "tool:t1:approval", status, ...overrides },
      },
    ],
  },
];

function fakeAgent(overrides: Partial<StrandsAgentLike> = {}): StrandsAgentLike {
  return {
    stream: async function* () {
      yield { type: "beforeModelCallEvent" };
      yield {
        type: "modelStreamUpdateEvent",
        event: { type: "modelMessageStartEvent", role: "assistant" },
      };
      yield { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStartEvent" } };
      yield {
        type: "modelStreamUpdateEvent",
        event: { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: "Done" } },
      };
      yield { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStopEvent" } };
      yield { type: "contentBlockEvent", contentBlock: { text: "Done" } };
      yield {
        type: "modelStreamUpdateEvent",
        event: { type: "modelMessageStopEvent", stopReason: "endTurn" },
      };
      yield {
        type: "modelMessageEvent",
        message: { role: "assistant", content: [{ text: "Done" }] },
      };
      yield { type: "afterModelCallEvent" };
      yield {
        type: "agentResultEvent",
        result: {
          stopReason: "endTurn",
          lastMessage: { role: "assistant", content: [{ text: "Done" }] },
        },
      };
    },
    invokeTool: async () => ({ toolUseId: "t1", status: "success", content: [{ text: "5" }] }),
    ...overrides,
  };
}

describe("stateless approval execution (TC-R)", () => {
  it("TC-R01: approved calls execute with history input before streaming, re-keyed", async () => {
    const invokeTool = vi.fn(async () => ({
      toolUseId: "fresh-id",
      status: "success" as const,
      content: [{ text: "5" }],
    }));
    const events = await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool }) }),
      approvalHistory("approved"),
    );
    expect(invokeTool).toHaveBeenCalledWith("calculator", { a: 2, b: 3 }, expect.any(AbortSignal));
    const output = events.find((event) => event.type === "tool-output-available");
    expect(output).toMatchObject({ toolCallId: "t1", content: [{ type: "text", text: "5" }] });
    expect(events[0]?.type).toBe("run-started");
    expect(events.indexOf(output as CanonicalEvent)).toBeGreaterThan(0);
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
  });

  it("TC-R02: approved calls execute sequentially in history order", async () => {
    const order: string[] = [];
    const invokeTool = async (name: string) => {
      order.push(name);
      return { toolUseId: "x", status: "success" as const, content: [{ text: "ok" }] };
    };
    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "first",
            input: {},
            approval: { approvalId: "tool:t1:approval", status: "approved" },
          },
          {
            type: "tool-call",
            toolCallId: "t2",
            toolName: "second",
            input: {},
            approval: { approvalId: "tool:t2:approval", status: "approved" },
          },
        ],
      },
    ];
    await collect(strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool }) }), history);
    expect(order).toEqual(["first", "second"]);
  });

  it("TC-R03: invokeTool rejection becomes an error result and the run continues", async () => {
    const invokeTool = async (): Promise<never> => {
      throw new Error("tool exploded");
    };
    const warnings: AdapterWarning[] = [];
    const events = await collect(
      strandsAgentSource({
        createAgent: () => fakeAgent({ invokeTool }),
        strands: { onWarning: (warning) => warnings.push(warning) },
      }),
      approvalHistory("approved"),
    );
    const error = events.find((event) => event.type === "tool-output-error");
    // Adapter-synthesized tool errors use fixed text (ADR-045); the
    // foreign detail never reaches the wire.
    expect(error).toMatchObject({ toolCallId: "t1", errorText: "Tool execution failed" });
    expect(JSON.stringify(events)).not.toContain("tool exploded");
    expect(warnings.map((warning) => warning.code)).toContain("history-repaired");
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });

  it("TC-R03b: malformed invokeTool results become error results, never run failures", async () => {
    const malformed: unknown = { nope: true };
    const invokeTool = async () => malformed as StrandsToolResultData;
    const events = await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool }) }),
      approvalHistory("approved"),
    );
    const error = events.find((event) => event.type === "tool-output-error");
    expect(error).toMatchObject({ toolCallId: "t1", errorText: "Tool execution failed" });
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });

  it("TC-R04: denied calls emit tool-output-denied without executing", async () => {
    const invokeTool = vi.fn(async () => ({
      toolUseId: "t1",
      status: "success" as const,
      content: [],
    }));
    const events = await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool }) }),
      approvalHistory("denied"),
    );
    expect(invokeTool).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "tool-output-denied")).toBe(true);
  });

  it("TC-R05: approved calls without invokeTool settle as a configuration run-error before content", async () => {
    const agent = fakeAgent();
    delete (agent as { invokeTool?: unknown }).invokeTool;
    const events = await collect(
      strandsAgentSource({ createAgent: () => agent }),
      approvalHistory("approved"),
    );
    expect(events[0]?.type).toBe("run-started");
    expect(events[1]?.type).toBe("run-error");
    expect(events).toHaveLength(2);
    if (events[1]?.type === "run-error") {
      expect(events[1].error.code).toBe("configuration");
    }
  });

  it("TC-R06: custom approvalId executes with the history-recorded input (ADR-038.4)", async () => {
    const invokeTool = vi.fn(async () => ({
      toolUseId: "minted-elsewhere",
      status: "success" as const,
      content: [{ text: "5" }],
    }));
    const history = approvalHistory("approved", { approvalId: "appr-123" });
    const events = await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool }) }),
      history,
      { kind: "approval-continuation", approvalIds: ["appr-123"] },
    );
    // approvalId is never validated; correlation is by toolCallId and
    // the executed input is the history part's recorded input.
    expect(invokeTool).toHaveBeenCalledTimes(1);
    expect(invokeTool).toHaveBeenCalledWith("calculator", { a: 2, b: 3 }, expect.any(AbortSignal));
    const output = events.find((event) => event.type === "tool-output-available");
    expect(output).toMatchObject({ toolCallId: "t1" });
  });

  it("TC-R06b: decided approval on an already-resulted call is inert with history-repaired", async () => {
    const invokeTool = vi.fn(async () => ({
      toolUseId: "t1",
      status: "success" as const,
      content: [],
    }));
    const warnings: AdapterWarning[] = [];
    const history: CanonicalMessage[] = [
      ...approvalHistory("approved"),
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "calculator",
            status: "success",
            content: [{ type: "text", text: "5" }],
          },
        ],
      },
    ];
    await collect(
      strandsAgentSource({
        createAgent: () => fakeAgent({ invokeTool }),
        strands: { onWarning: (warning) => warnings.push(warning) },
      }),
      history,
      { kind: "approval-continuation", approvalIds: ["tool:t1:approval"] },
    );
    expect(invokeTool).not.toHaveBeenCalled();
    expect(warnings.map((warning) => warning.code)).toContain("history-repaired");
  });

  it("TC-R07: stateless topology executes interrupt-linked approvals (ADR-038.3)", async () => {
    const invokeTool = vi.fn(async () => ({
      toolUseId: "t1",
      status: "success" as const,
      content: [{ text: "5" }],
    }));
    const seen: unknown[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (_messages, options) {
      seen.push(options);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const history = approvalHistory("approved", { interruptId: "tool:t1:approval" });
    await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool, stream }) }),
      history,
      { kind: "approval-continuation", approvalIds: ["tool:t1:approval"] },
    );
    // A fresh stateless agent holds no pending interrupt: execution
    // happens here and no interrupt responses are sent.
    expect(invokeTool).toHaveBeenCalledTimes(1);
    expect(seen[0]).toMatchObject({ interruptResponses: [] });
  });

  it("TC-R07b: sessionful topology resumes interrupt-linked approvals without executing", async () => {
    const invokeTool = vi.fn(async () => ({
      toolUseId: "t1",
      status: "success" as const,
      content: [{ text: "5" }],
    }));
    const seen: unknown[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (_messages, options) {
      seen.push(options);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const history = approvalHistory("approved", { interruptId: "tool:t1:approval" });
    await collect(
      strandsAgentSource({
        createAgent: () => fakeAgent({ invokeTool, stream }),
        history: "sessionful",
      }),
      history,
      { kind: "approval-continuation", approvalIds: ["tool:t1:approval"] },
    );
    expect(invokeTool).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      interruptResponses: [
        {
          interruptResponse: {
            interruptId: "tool:t1:approval",
            response: { approved: true },
          },
        },
      ],
    });
  });

  it("frontier with a partial tool message executes the remaining call after existing results", async () => {
    const seeded: unknown[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (messages) {
      seeded.push(messages);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const invokeTool = vi.fn(async () => ({
      toolUseId: "fresh",
      status: "success" as const,
      content: [{ text: "5" }],
    }));
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "two tools" }] },
      {
        role: "assistant",
        parts: [
          { type: "tool-call", toolCallId: "t1", toolName: "first", input: {} },
          {
            type: "tool-call",
            toolCallId: "t2",
            toolName: "calculator",
            input: { a: 2, b: 3 },
            approval: { approvalId: "appr-9", status: "approved" },
          },
        ],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "first",
            status: "success",
            content: [{ type: "text", text: "one" }],
          },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "and then?" }] },
    ];
    await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool, stream }) }),
      history,
      { kind: "approval-continuation", approvalIds: ["appr-9"] },
    );
    expect(invokeTool).toHaveBeenCalledTimes(1);
    const messages = seeded[0] as {
      role: string;
      content: { toolResult?: { toolUseId: string } }[];
    }[];
    const toolResultIds = messages
      .filter((message) => message.role === "user")
      .flatMap((message) =>
        message.content.flatMap((block) =>
          block.toolResult === undefined ? [] : [block.toolResult.toolUseId],
        ),
      );
    // t2's result lands immediately after t1's tool message, before
    // the trailing user turn.
    expect(toolResultIds).toEqual(["t1", "t2"]);
    const lastText = JSON.stringify(messages[messages.length - 1]);
    expect(lastText).toContain("and then?");
  });

  it("abort between executions: the second tool is never invoked and the run settles aborted", async () => {
    const controller = new AbortController();
    const invoked: string[] = [];
    const invokeTool = async (name: string) => {
      invoked.push(name);
      controller.abort();
      return { toolUseId: "x", status: "success" as const, content: [{ text: "ok" }] };
    };
    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "first",
            input: {},
            approval: { approvalId: "a1", status: "approved" },
          },
          {
            type: "tool-call",
            toolCallId: "t2",
            toolName: "second",
            input: {},
            approval: { approvalId: "a2", status: "approved" },
          },
        ],
      },
    ];
    const events = await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ invokeTool }) }),
      history,
      { kind: "approval-continuation", approvalIds: ["a1", "a2"] },
      { runId: "run-1", signal: controller.signal, generateId: () => "msg-1" },
    );
    expect(invoked).toEqual(["first"]);
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-aborted"]);
  });

  it("TC-R08: requested approvals stay pending and drop silently from the agent history", async () => {
    const seen: unknown[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (messages) {
      seen.push(messages);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ stream }) }),
      approvalHistory("requested"),
    );
    const messages = seen[0] as { role: string; content: unknown[] }[];
    expect(messages).toEqual([{ role: "user", content: [{ text: "2+3?" }] }]);
  });
});

describe("strandsAgentSource / strandsEventSource", () => {
  it("throws AdapterInputError before any event for corrupt history", async () => {
    const source = strandsAgentSource({ createAgent: () => fakeAgent() });
    const events: CanonicalEvent[] = [];
    await expect(async () => {
      for await (const event of source.run(
        {
          messages: [{ role: "user", parts: [{ type: "text", text: "  " }] }],
          turn: { kind: "submit" },
        },
        runContext(),
      )) {
        events.push(event);
      }
    }).rejects.toThrow(/blank/);
    expect(events).toHaveLength(0);
  });

  it("passes systemPrompt to the agent; stateless runs send no interrupt responses", async () => {
    const seen: unknown[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (_messages, options) {
      seen.push(options);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const history: CanonicalMessage[] = [
      { role: "system", parts: [{ type: "text", text: "Be terse." }] },
      {
        role: "user",
        parts: [
          {
            type: "data",
            name: "strands-interrupt-response",
            data: { interruptId: "i1", response: "yes" },
          },
        ],
      },
    ];
    await collect(strandsAgentSource({ createAgent: () => fakeAgent({ stream }) }), history);
    expect(seen[0]).toMatchObject({ systemPrompt: "Be terse.", interruptResponses: [] });
  });

  it("sessionful runs forward new-turn interrupt responses to the agent", async () => {
    const seen: unknown[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (_messages, options) {
      seen.push(options);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const history: CanonicalMessage[] = [
      { role: "system", parts: [{ type: "text", text: "Be terse." }] },
      {
        role: "user",
        parts: [
          {
            type: "data",
            name: "strands-interrupt-response",
            data: { interruptId: "i1", response: "yes" },
          },
        ],
      },
    ];
    await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ stream }), history: "sessionful" }),
      history,
    );
    expect(seen[0]).toMatchObject({
      systemPrompt: "Be terse.",
      interruptResponses: [{ interruptResponse: { interruptId: "i1", response: "yes" } }],
    });
  });

  it("server systemPrompt wins over client system text with a warning (ADR-044)", async () => {
    const seen: unknown[] = [];
    const warnings: AdapterWarning[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (_messages, options) {
      seen.push(options);
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const source = strandsAgentSource({
      createAgent: () => fakeAgent({ stream }),
      strands: { onWarning: (warning) => warnings.push(warning) },
    });
    const events: CanonicalEvent[] = [];
    for await (const event of source.run(
      {
        messages: [
          { role: "system", parts: [{ type: "text", text: "Client prompt." }] },
          { role: "user", parts: [{ type: "text", text: "hi" }] },
        ],
        turn: { kind: "submit" },
        systemPrompt: "Server prompt.",
      },
      runContext(),
    )) {
      events.push(event);
    }
    expect(seen[0]).toMatchObject({ systemPrompt: "Server prompt." });
    expect(warnings.map((warning) => warning.code)).toContain("system-prompt-overridden");
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });

  it("mixed sessionful turn relays the resume stream, then streams the new user turn", async () => {
    const calls: { messages: unknown; interruptResponses: unknown }[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (messages, options) {
      calls.push({ messages, interruptResponses: options.interruptResponses });
      const text = calls.length === 1 ? "Resumed." : "New turn.";
      yield {
        type: "modelStreamUpdateEvent",
        event: { type: "modelMessageStartEvent", role: "assistant" },
      };
      yield { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStartEvent" } };
      yield {
        type: "modelStreamUpdateEvent",
        event: { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text } },
      };
      yield { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStopEvent" } };
      yield {
        type: "modelStreamUpdateEvent",
        event: { type: "modelMessageStopEvent", stopReason: "endTurn" },
      };
      yield {
        type: "agentResultEvent",
        result: {
          stopReason: "endTurn",
          lastMessage: { role: "assistant", content: [{ text }] },
        },
      };
    };
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "2+3?" }] },
      {
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "calculator",
            input: { a: 2, b: 3 },
            approval: {
              approvalId: "tool:t1:approval",
              status: "approved",
              interruptId: "tool:t1:approval",
            },
          },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "also explain" }] },
    ];
    const events = await collect(
      strandsAgentSource({ createAgent: () => fakeAgent({ stream }), history: "sessionful" }),
      history,
      { kind: "approval-continuation", approvalIds: ["tool:t1:approval"] },
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.interruptResponses).toEqual([
      { interruptResponse: { interruptId: "tool:t1:approval", response: { approved: true } } },
    ]);
    expect(calls[0]?.messages).toEqual([]);
    expect(JSON.stringify(calls[1]?.messages)).toContain("also explain");
    expect(calls[1]?.interruptResponses).toEqual([]);
    const texts = events.flatMap((event) => (event.type === "text-delta" ? [event.delta] : []));
    expect(texts).toEqual(["Resumed.", "New turn."]);
    expect(events.filter((event) => event.type === "run-finished")).toHaveLength(1);
    expect(events[events.length - 1]?.type).toBe("run-finished");
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
  });

  it("sessionful unlinked approvals execute and seed results via the new-turn slice", async () => {
    const calls: { messages: unknown; interruptResponses: unknown }[] = [];
    const stream: StrandsAgentLike["stream"] = async function* (messages, options) {
      calls.push({ messages, interruptResponses: options.interruptResponses });
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    };
    const invokeTool = vi.fn(async () => ({
      toolUseId: "fresh",
      status: "success" as const,
      content: [{ text: "5" }],
    }));
    const events = await collect(
      strandsAgentSource({
        createAgent: () => fakeAgent({ invokeTool, stream }),
        history: "sessionful",
      }),
      approvalHistory("approved"),
      { kind: "approval-continuation", approvalIds: ["tool:t1:approval"] },
    );
    expect(invokeTool).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.interruptResponses).toEqual([]);
    expect(JSON.stringify(calls[0]?.messages)).toContain('"toolUseId":"t1"');
    expect(events.some((event) => event.type === "tool-output-available")).toBe(true);
  });

  it("non-agent factory results settle as configuration run-errors (QA1-D18)", async () => {
    const notAnAgent: unknown = {};
    const events = await collect(
      strandsAgentSource({ createAgent: () => notAnAgent as StrandsAgentLike }),
      [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
    const terminal = events[1];
    expect(terminal?.type === "run-error" ? terminal.error.code : undefined).toBe("configuration");
  });

  it("strandsEventSource re-stamps gapless sequences", async () => {
    const source = strandsEventSource(async function* () {
      yield { type: "beforeModelCallEvent" };
      yield {
        type: "agentResultEvent",
        result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
      };
    });
    const events = await collect(source, [{ role: "user", parts: [{ type: "text", text: "hi" }] }]);
    expect(events[0]?.type).toBe("run-started");
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
  });
});
