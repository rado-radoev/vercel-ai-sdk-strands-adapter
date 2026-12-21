/**
 * F29 `multi-turn-history` (TEST-PLAN §2.2): two sequential runs
 * against one adapter factory. Run 1 is the F04 tool turn; run 2's
 * input history is run 1's final UIMessages plus "And 10+20?". The
 * Strands-side history the real SDK receives in run 2 must contain
 * run 1's toolUse/toolResult pair exactly once, run 2 streams its
 * own tool call under a fresh toolCallId, and no per-run state leaks
 * across runs. Programmatic fixture (manifest-named equivalent; no
 * .events.json leg exists for a two-run scenario).
 */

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
  type ModelStreamEvent,
} from "@strands-agents/sdk";
import { readUIMessageStream, type UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { toReadableStream } from "../core/bridge.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { RunContext } from "../core/ports.js";
import { canonicalToUIMessageChunks } from "../ai-sdk/chunks.js";
import { uiMessagesToCanonical } from "../ai-sdk/messages-in.js";
import { agentSource } from "../strands-sdk/index.js";

type TurnScript = readonly ModelStreamEvent[];

class CapturingModel extends Model {
  readonly #turns: readonly TurnScript[];
  readonly #captured: Message[][];
  #calls = 0;

  constructor(turns: readonly TurnScript[], captured: Message[][]) {
    super();
    this.#turns = turns;
    this.#captured = captured;
  }

  // eslint-disable-next-line @typescript-eslint/no-empty-function -- fake model takes no config
  updateConfig(): void {}

  getConfig(): { modelId: string } {
    return { modelId: "fake-model" };
  }

  async *stream(messages: Message[]): AsyncGenerator<ModelStreamEvent, void, undefined> {
    this.#captured.push([...messages]);
    const turn = this.#turns[this.#calls];
    this.#calls += 1;
    if (turn === undefined) {
      throw new Error("CapturingModel: no scripted turn left");
    }
    yield* turn;
  }
}

function toolTurn(toolUseId: string, fragments: readonly string[]): TurnScript {
  return [
    new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" }),
    new ModelContentBlockStartEvent({
      type: "modelContentBlockStartEvent",
      start: { type: "toolUseStart", name: "calculator", toolUseId },
    }),
    ...fragments.map(
      (input) =>
        new ModelContentBlockDeltaEvent({
          type: "modelContentBlockDeltaEvent",
          delta: { type: "toolUseInputDelta", input },
        }),
    ),
    new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" }),
    new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "toolUse" }),
  ];
}

function textTurn(text: string): TurnScript {
  return [
    new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" }),
    new ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent" }),
    new ModelContentBlockDeltaEvent({
      type: "modelContentBlockDeltaEvent",
      delta: { type: "textDelta", text },
    }),
    new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" }),
    new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "endTurn" }),
  ];
}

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

function runContext(runId: string, messageId: string): RunContext {
  return { runId, signal: new AbortController().signal, generateId: () => messageId };
}

async function runOnce(
  source: ReturnType<typeof agentSource>,
  messages: readonly CanonicalMessage[],
  context: RunContext,
): Promise<CanonicalEvent[]> {
  const events: CanonicalEvent[] = [];
  for await (const event of source.run({ messages, turn: { kind: "submit" } }, context)) {
    events.push(event);
  }
  return events;
}

async function finalUIMessage(events: readonly CanonicalEvent[]): Promise<UIMessage> {
  async function* stream(): AsyncGenerator<CanonicalEvent> {
    yield* events;
  }
  let message: UIMessage | undefined;
  for await (const snapshot of readUIMessageStream({
    stream: toReadableStream(canonicalToUIMessageChunks(stream())),
    terminateOnError: true,
  })) {
    message = snapshot;
  }
  if (message === undefined) {
    throw new Error("run produced no UIMessage");
  }
  return message;
}

type WireBlock = Record<string, unknown>;

function blocksOf(messages: readonly Message[]): WireBlock[] {
  return messages.flatMap((message) => {
    const wire = message.toJSON() as { content: WireBlock[] };
    return wire.content;
  });
}

function countToolBlocks(
  blocks: readonly WireBlock[],
  kind: "toolUse" | "toolResult",
  toolUseId: string,
): number {
  return blocks.filter((block) => {
    const payload = block[kind];
    return (
      typeof payload === "object" &&
      payload !== null &&
      (payload as WireBlock)["toolUseId"] === toolUseId
    );
  }).length;
}

describe("F29 multi-turn history (two runs, one adapter factory)", () => {
  it("run 2 history carries run 1's tool pair exactly once; fresh id; no leaked state", async () => {
    const captured: Message[][] = [];
    const scripts: readonly (readonly TurnScript[])[] = [
      [toolTurn("tooluse_1", ['{"a": 5,', ' "b":', " 3}"]), textTurn("The answer is 8.")],
      [toolTurn("tooluse_2", ['{"a":10,"b":20}']), textTurn("30")],
    ];
    let factoryCalls = 0;
    const source = agentSource(() => {
      const script = scripts[factoryCalls];
      factoryCalls += 1;
      if (script === undefined) {
        throw new Error("factory called more often than scripted");
      }
      return new Agent({
        model: new CapturingModel(script, captured),
        tools: [calculator],
        printer: false,
      });
    });

    const user1: UIMessage = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "What is 5+3?" }],
    };
    const run1 = await runOnce(
      source,
      uiMessagesToCanonical([user1], { turn: { kind: "submit" } }),
      runContext("run-1", "msg-1"),
    );
    expect(run1.find((event) => event.type === "tool-output-available")).toMatchObject({
      toolCallId: "tooluse_1",
      content: [{ type: "text", text: "8" }],
    });
    const assistant1 = await finalUIMessage(run1);
    expect(assistant1.parts.map((part) => part.type)).toEqual([
      "step-start",
      "dynamic-tool",
      "step-start",
      "text",
    ]);

    const user2: UIMessage = {
      id: "u2",
      role: "user",
      parts: [{ type: "text", text: "And 10+20?" }],
    };
    const history2 = uiMessagesToCanonical([user1, assistant1, user2], {
      turn: { kind: "submit" },
    });
    const run2 = await runOnce(source, history2, runContext("run-2", "msg-2"));

    // Run 2's Strands-side history (first model call of run 2):
    // run 1's toolUse/toolResult pair exactly once, text once.
    const run2FirstCall = captured[2];
    expect(run2FirstCall).toBeDefined();
    const blocks = blocksOf(run2FirstCall ?? []);
    expect(countToolBlocks(blocks, "toolUse", "tooluse_1")).toBe(1);
    expect(countToolBlocks(blocks, "toolResult", "tooluse_1")).toBe(1);
    expect(blocks.filter((block) => block["text"] === "The answer is 8.")).toHaveLength(1);

    // Fresh toolCallId and its own output.
    expect(run2.find((event) => event.type === "tool-input-start")).toMatchObject({
      toolCallId: "tooluse_2",
    });
    expect(run2.find((event) => event.type === "tool-output-available")).toMatchObject({
      toolCallId: "tooluse_2",
      content: [{ type: "text", text: "30" }],
    });

    // No leaked per-run state: sequences restart gapless at 0, run 1's
    // tool id and text never re-stream.
    expect(run2.map((event) => event.sequence)).toEqual(run2.map((_, index) => index));
    expect(run2[0]).toMatchObject({ type: "run-started", runId: "run-2" });
    expect(JSON.stringify(run2)).not.toContain("tooluse_1");
    const run2Text = run2
      .flatMap((event) => (event.type === "text-delta" ? [event.delta] : []))
      .join("");
    expect(run2Text).toBe("30");
    expect(factoryCalls).toBe(2);
  });
});
