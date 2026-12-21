import type { Agent } from "@strands-agents/sdk";
import { agentCoreSource } from "strands-ai-sdk-adapter";
import type { AdapterWarning, CanonicalEvent, CanonicalMessage } from "strands-ai-sdk-adapter/core";
import { isStrandsStreamEvent } from "strands-ai-sdk-adapter/strands";
import { createStrandsWireFactory } from "strands-ai-sdk-adapter/testing";
import { describe, expect, it } from "vitest";

import type { AdapterPayload } from "./payload.js";
import { streamTurn } from "./turn.js";
import type { ToolResultData } from "./turn.js";

/**
 * Entrypoint regression tests (QA2-D12, QA2-D29 entrypoint leg):
 * frames are single-encoded event objects in the Strands wire
 * shape, denied executions carry the shared denied text, the
 * agent's configured system prompt wins over the payload's, and
 * abort is honored between approved executions.
 */

const wire = createStrandsWireFactory();

type FakeAgent = {
  toolRegistry: { get(name: string): unknown };
  tool: Record<
    string,
    {
      invoke(
        input: unknown,
        options: { recordDirectToolCall: boolean },
      ): Promise<{ toJSON(): { toolResult: ToolResultData } }>;
    }
  >;
  messages: unknown[];
  systemPrompt?: string;
  stream(args: unknown, options?: unknown): AsyncGenerator<unknown, unknown, undefined>;
};

function fakeAgent(options?: {
  systemPrompt?: string;
  onInvoke?: (toolName: string) => void;
  answer?: string;
}): { agent: Agent; fake: FakeAgent; invocations: string[] } {
  const invocations: string[] = [];
  const answer = options?.answer ?? "The answer is 8.";
  const fake: FakeAgent = {
    toolRegistry: {
      get: (name) => (name === "calculator" ? { name } : undefined),
    },
    tool: {
      calculator: {
        invoke: (input) => {
          invocations.push("calculator");
          options?.onInvoke?.("calculator");
          const parsed = input as { a: number; b: number };
          return Promise.resolve({
            toJSON: () => ({
              toolResult: {
                toolUseId: "minted-by-direct-invoke",
                status: "success" as const,
                content: [{ text: String(parsed.a + parsed.b) }],
              },
            }),
          });
        },
      },
    },
    messages: [],
    ...(options?.systemPrompt !== undefined ? { systemPrompt: options.systemPrompt } : {}),
    stream: async function* () {
      yield wire.beforeInvocation();
      yield wire.modelMessageStart();
      yield wire.textBlockStart();
      yield wire.textDelta(answer);
      yield wire.blockStop();
      yield wire.contentBlockText(answer);
      yield wire.modelMessageStop("endTurn");
      yield wire.metadata({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
      yield wire.modelMessage(wire.textMessage("assistant", answer), "endTurn");
      yield wire.afterModelCall(1);
      yield wire.afterInvocation();
      yield wire.agentResult("endTurn", wire.textMessage("assistant", answer));
      return undefined;
    },
  };
  return { agent: fake as unknown as Agent, fake, invocations };
}

function approvalPayload(approved: boolean, systemText?: string): AdapterPayload {
  const messages: unknown[] = [];
  if (systemText !== undefined) {
    messages.push({ id: "s1", role: "system", parts: [{ type: "text", text: systemText }] });
  }
  messages.push(
    { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-call",
          toolCallId: "tooluse_1",
          toolName: "calculator",
          input: { a: 5, b: 3 },
          approval: {
            approvalId: "tool:tooluse_1:approval",
            status: approved ? "approved" : "denied",
          },
        },
      ],
    },
  );
  return {
    version: 1,
    messages,
    prompt: "add 5+3",
    sessionId: "test-session-0000000000000000000001",
    trigger: "submit-message",
    approvals: [{ approvalId: "tool:tooluse_1:approval", toolCallId: "tooluse_1", approved }],
  };
}

async function collectFrames(
  payload: AdapterPayload,
  deps: Parameters<typeof streamTurn>[1],
): Promise<{ data: unknown }[]> {
  const frames: { data: unknown }[] = [];
  for await (const frame of streamTurn(payload, deps)) {
    frames.push(frame);
  }
  return frames;
}

function toolResultFrames(frames: readonly { data: unknown }[]): ToolResultData[] {
  const results: ToolResultData[] = [];
  for (const frame of frames) {
    const data = frame.data as { type?: string; result?: ToolResultData };
    if (data.type === "toolResultEvent" && data.result !== undefined) {
      results.push(data.result);
    }
  }
  return results;
}

describe("streamTurn frames", () => {
  it("yields single-encoded event objects that pass the dialect guard", async () => {
    const { agent, invocations } = fakeAgent();
    const frames = await collectFrames(approvalPayload(true), { createAgent: () => agent });
    expect(invocations).toEqual(["calculator"]);
    for (const frame of frames) {
      // Single-encoded: the runtime serializes `data`; a string
      // here would reach the adapter double-encoded.
      expect(typeof frame.data).toBe("object");
      expect(isStrandsStreamEvent(frame.data)).toBe(true);
    }
    expect(toolResultFrames(frames)).toEqual([
      { toolUseId: "tooluse_1", status: "success", content: [{ text: "8" }] },
    ]);
  });

  it("denied executions carry the shared denied text and never invoke", async () => {
    const { agent, invocations } = fakeAgent({ answer: "Understood." });
    const frames = await collectFrames(approvalPayload(false), { createAgent: () => agent });
    expect(invocations).toEqual([]);
    expect(toolResultFrames(frames)).toEqual([
      {
        toolUseId: "tooluse_1",
        status: "error",
        content: [{ text: "Tool execution denied by user" }],
      },
    ]);
  });

  it("unknown tools settle as error results without invoking", async () => {
    const { agent, invocations } = fakeAgent();
    const payload = approvalPayload(true);
    const messages = payload.messages as { parts: { toolName?: string }[] }[];
    const assistant = messages.at(-1);
    if (assistant?.parts[0] !== undefined) {
      assistant.parts[0].toolName = "weather";
    }
    const frames = await collectFrames(payload, { createAgent: () => agent });
    expect(invocations).toEqual([]);
    expect(toolResultFrames(frames)).toEqual([
      { toolUseId: "tooluse_1", status: "error", content: [{ text: "Unknown tool: weather" }] },
    ]);
  });

  it("abort between executions stops further tool calls", async () => {
    const controller = new AbortController();
    const { agent, invocations } = fakeAgent({
      onInvoke: () => {
        controller.abort();
      },
    });
    const payload = approvalPayload(true);
    const messages = payload.messages as unknown[];
    messages.push({
      id: "a2",
      role: "assistant",
      parts: [
        {
          type: "tool-call",
          toolCallId: "tooluse_2",
          toolName: "calculator",
          input: { a: 1, b: 2 },
          approval: { approvalId: "tool:tooluse_2:approval", status: "approved" },
        },
      ],
    });
    payload.approvals = [
      ...(payload.approvals ?? []),
      { approvalId: "tool:tooluse_2:approval", toolCallId: "tooluse_2", approved: true },
    ];
    const frames = await collectFrames(payload, {
      createAgent: () => agent,
      signal: controller.signal,
    });
    expect(invocations).toEqual(["calculator"]);
    expect(toolResultFrames(frames)).toHaveLength(1);
  });

  it("agent-configured system prompt wins over the payload prompt", async () => {
    const configured = fakeAgent({ systemPrompt: "Agent config prompt." });
    await collectFrames(approvalPayload(true, "Client prompt."), {
      createAgent: () => configured.agent,
    });
    expect(configured.fake.systemPrompt).toBe("Agent config prompt.");

    const unconfigured = fakeAgent();
    await collectFrames(approvalPayload(true, "Client prompt."), {
      createAgent: () => unconfigured.agent,
    });
    expect(unconfigured.fake.systemPrompt).toBe("Client prompt.");
  });
});

describe("entrypoint frames through the adapter (strictEnvelopes)", () => {
  async function runThroughAdapter(
    approved: boolean,
  ): Promise<{ events: CanonicalEvent[]; warnings: AdapterWarning[] }> {
    const { agent } = fakeAgent({
      answer: approved ? "The answer is 8." : "Understood — I will not run the calculator.",
    });
    const frames = await collectFrames(approvalPayload(approved), { createAgent: () => agent });
    // Serialize exactly as the AgentCore runtime's SSE layer does.
    const sse = frames.map((frame) => `data: ${JSON.stringify(frame.data)}\n\n`).join("");
    const warnings: AdapterWarning[] = [];
    const source = agentCoreSource({
      transport: {
        invoke: () =>
          Promise.resolve({
            status: 200,
            contentType: "text/event-stream",
            body: (async function* () {
              yield new TextEncoder().encode(sse);
            })(),
          }),
      },
      strictEnvelopes: true,
      strands: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    });
    const events: CanonicalEvent[] = [];
    const generator = source.run(
      {
        messages: approvalPayload(approved).messages as CanonicalMessage[],
        turn: { kind: "submit" },
        chatId: "chat-1",
      },
      { runId: "run-1", signal: new AbortController().signal, generateId: () => "gen-1" },
    ) as AsyncGenerator<CanonicalEvent, unknown>;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        break;
      }
      events.push(next.value);
    }
    return { events, warnings };
  }

  it("approved leg: tool-output-available, no double-encoding", async () => {
    const { events, warnings } = await runThroughAdapter(true);
    expect(warnings.map((warning) => warning.code)).not.toContain("double-encoded-payload");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool-output-available", toolCallId: "tooluse_1" }),
    );
    expect(events.at(-1)?.type).toBe("run-finished");
  });

  it("denied leg: tool-output-denied, no double-encoding", async () => {
    const { events, warnings } = await runThroughAdapter(false);
    expect(warnings.map((warning) => warning.code)).not.toContain("double-encoded-payload");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool-output-denied", toolCallId: "tooluse_1" }),
    );
    expect(events.at(-1)?.type).toBe("run-finished");
  });
});
