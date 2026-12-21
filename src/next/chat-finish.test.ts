/**
 * Finish-boundary tests (ADR-043): the onFinish message is what the
 * run produced relative to the input-history boundary.
 */

import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { CanonicalEventSource, CanonicalRunInput } from "../core/ports.js";
import { createChatStream } from "./chat-stream.js";
import type { RouteFinishEvent } from "./chat-types.js";

function sourceOf(events: readonly CanonicalEvent[]): CanonicalEventSource {
  return {
    run: () =>
      (async function* (): AsyncGenerator<CanonicalEvent> {
        yield* events;
      })(),
  };
}

async function runToFinish(
  input: CanonicalRunInput,
  source: CanonicalEventSource,
  messageId?: string,
): Promise<RouteFinishEvent> {
  let finishEvent: RouteFinishEvent | undefined;
  const stream = createChatStream(input, {
    source,
    ...(messageId !== undefined ? { messageId } : {}),
    onFinish: (event) => {
      finishEvent = event;
    },
  });
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) {
      break;
    }
  }
  if (finishEvent === undefined) {
    throw new Error("onFinish never fired");
  }
  return finishEvent;
}

const HISTORY: CanonicalMessage[] = [
  { id: "u1", role: "user", parts: [{ type: "text", text: "calc" }] },
  {
    id: "a1",
    role: "assistant",
    parts: [
      {
        type: "tool-call",
        toolCallId: "t1",
        toolName: "calc",
        input: { a: 1 },
        approval: { approvalId: "ap1", status: "approved" },
      },
    ],
  },
];

describe("finish boundary (ADR-043)", () => {
  it("continuation merge keeps the frontier assistant id", async () => {
    const finish = await runToFinish(
      {
        messages: HISTORY,
        turn: { kind: "approval-continuation", approvalIds: ["ap1"] },
      },
      sourceOf([
        { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" },
        { type: "step-started", runId: "r", sequence: 1, stepId: "s1" },
        {
          type: "tool-output-available",
          runId: "r",
          sequence: 2,
          toolCallId: "t1",
          content: [{ type: "json", value: 8 }],
        },
        { type: "step-finished", runId: "r", sequence: 3, stepId: "s1", finishReason: "stop" },
        { type: "run-finished", runId: "r", sequence: 4, finishReason: "stop" },
      ]),
      "a1",
    );
    expect(finish.message.id).toBe("a1");
    expect(finish.messages.map((message) => message.id)).toEqual(["u1", "a1"]);
    const toolPart = finish.message.parts.find(
      (part) => "toolCallId" in part && part.toolCallId === "t1",
    );
    expect(toolPart).toMatchObject({ state: "output-available", output: 8 });
  });

  it("new segment is re-identified to the run message id", async () => {
    const finish = await runToFinish(
      {
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
          { id: "a1", role: "assistant", parts: [{ type: "text", text: "old" }] },
          { id: "u2", role: "user", parts: [{ type: "text", text: "again" }] },
        ],
        turn: { kind: "submit" },
      },
      sourceOf([
        { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" },
        { type: "step-started", runId: "r", sequence: 1, stepId: "s1" },
        { type: "text-start", runId: "r", sequence: 2, blockId: "b1" },
        { type: "text-delta", runId: "r", sequence: 3, blockId: "b1", delta: "new answer" },
        { type: "text-end", runId: "r", sequence: 4, blockId: "b1" },
        { type: "step-finished", runId: "r", sequence: 5, stepId: "s1", finishReason: "stop" },
        { type: "run-finished", runId: "r", sequence: 6, finishReason: "stop" },
      ]),
      "run-message",
    );
    expect(finish.message.id).toBe("run-message");
    expect(finish.messages.map((message) => message.id)).toEqual(["u1", "a1", "u2", "run-message"]);
  });

  it("failed run yields an empty finish message and untouched history", async () => {
    const finish = await runToFinish(
      {
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
          { id: "a1", role: "assistant", parts: [{ type: "text", text: "FIRST ANSWER" }] },
          { id: "u2", role: "user", parts: [{ type: "text", text: "again" }] },
        ],
        turn: { kind: "submit" },
      },
      sourceOf([
        { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" },
        {
          type: "run-error",
          runId: "r",
          sequence: 1,
          error: {
            name: "UpstreamTransportError",
            code: "upstream-transport",
            message: "AgentCore invocation failed with status 500.",
            retryable: true,
            statusCode: 500,
          },
        },
      ]),
      "run-message",
    );
    expect(finish.outcome.status).toBe("error");
    expect(finish.message).toEqual({ id: "run-message", role: "assistant", parts: [] });
    expect(finish.messages.map((message) => message.id)).toEqual(["u1", "a1", "u2"]);
  });
});
