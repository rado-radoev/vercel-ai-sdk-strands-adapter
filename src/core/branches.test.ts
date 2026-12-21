import { describe, expect, it } from "vitest";
import { accumulateMessage } from "./accumulate.js";
import { isCanonicalEvent } from "./event-guards.js";
import { iterate } from "../test-utils/events.js";

const base = { runId: "run-1", sequence: 0 };

describe("isCanonicalEvent branch coverage", () => {
  it("accepts well-formed variants and rejects field violations", () => {
    const valid: unknown[] = [
      { ...base, type: "run-started", protocolVersion: "1" },
      { ...base, type: "run-started", protocolVersion: "1", messageId: "m1" },
      { ...base, type: "step-started", stepId: "s1" },
      { ...base, type: "step-started", stepId: "s1", attempt: 2 },
      { ...base, type: "step-finished", stepId: "s1", finishReason: "stop" },
      {
        ...base,
        type: "step-finished",
        stepId: "s1",
        finishReason: "stop",
        usage: { inputTokens: 1 },
      },
      { ...base, type: "text-start", blockId: "b1" },
      { ...base, type: "text-delta", blockId: "b1", delta: "hi" },
      { ...base, type: "text-end", blockId: "b1" },
      { ...base, type: "reasoning-start", blockId: "b1" },
      { ...base, type: "reasoning-delta", blockId: "b1", delta: "hi" },
      { ...base, type: "reasoning-end", blockId: "b1", signature: "s" },
      { ...base, type: "reasoning-end", blockId: "b1", redactedContent: "AA==" },
      { ...base, type: "tool-input-start", toolCallId: "t1", toolName: "calc" },
      { ...base, type: "tool-input-delta", toolCallId: "t1", inputTextDelta: "{}" },
      { ...base, type: "tool-input-available", toolCallId: "t1", toolName: "calc", input: {} },
      {
        ...base,
        type: "tool-input-error",
        toolCallId: "t1",
        toolName: "calc",
        inputText: "{}",
        error: { name: "E", code: "tool-input-parse", message: "x", retryable: false },
      },
      {
        ...base,
        type: "tool-output-available",
        toolCallId: "t1",
        content: [{ type: "text", text: "5" }],
      },
      { ...base, type: "tool-output-error", toolCallId: "t1", errorText: "boom" },
      { ...base, type: "tool-output-denied", toolCallId: "t1" },
      {
        ...base,
        type: "tool-approval-requested",
        toolCallId: "t1",
        toolName: "calc",
        approvalId: "a1",
        input: {},
      },
      { ...base, type: "tool-progress", toolCallId: "t1", data: { pct: 1 } },
      { ...base, type: "tool-approval-responded", approvalId: "a1", approved: true },
      { ...base, type: "interrupt-requested", interruptId: "i1", name: "q" },
      {
        ...base,
        type: "source",
        sourceId: "s1",
        source: { kind: "url", url: "https://example.com" },
      },
      { ...base, type: "file", file: { mediaType: "image/png", data: "AA==" } },
      { ...base, type: "data", name: "x-thing", data: { a: 1 } },
      { ...base, type: "data", name: "x-thing", data: null, transient: true },
      { ...base, type: "raw", dialect: "strands", value: { anything: true } },
      { ...base, type: "run-finished", finishReason: "stop" },
      { ...base, type: "run-finished", finishReason: "stop", usage: { totalTokens: 3 } },
      { ...base, type: "run-aborted" },
      {
        ...base,
        type: "run-error",
        error: { name: "E", code: "unknown", message: "x", retryable: true, statusCode: 500 },
      },
    ];
    for (const event of valid) {
      expect(isCanonicalEvent(event), JSON.stringify(event)).toBe(true);
    }
  });

  it("rejects malformed variants", () => {
    const invalid: unknown[] = [
      null,
      "run-started",
      { type: "run-started", protocolVersion: "1" },
      { ...base, type: "run-started", protocolVersion: 1 },
      { ...base, type: "run-started", protocolVersion: 1, messageId: 42 },
      { ...base, type: "step-started" },
      { ...base, type: "step-started", stepId: "s1", attempt: "2" },
      { ...base, type: "step-finished", stepId: "s1", finishReason: 42 },
      {
        ...base,
        type: "step-finished",
        stepId: "s1",
        finishReason: "stop",
        usage: { inputTokens: "1" },
      },
      { ...base, type: "text-delta", blockId: "b1", delta: 42 },
      { ...base, type: "reasoning-end", blockId: "b1", signature: 42 },
      { ...base, type: "tool-input-available", toolCallId: "t1", toolName: "calc" },
      {
        ...base,
        type: "tool-input-error",
        toolCallId: "t1",
        toolName: "calc",
        error: { name: "E", code: "bogus", message: "x", retryable: false },
      },
      { ...base, type: "tool-output-available", toolCallId: "t1", content: "5" },
      { ...base, type: "tool-output-available", toolCallId: "t1", content: [{ type: "bogus" }] },
      { ...base, type: "tool-approval-requested", toolCallId: "t1", approvalId: 42 },
      { ...base, type: "interrupt-requested", interruptId: "i1" },
      { ...base, type: "source", sourceId: "s1", source: { kind: "url" } },
      { ...base, type: "file", file: { data: "AA==" } },
      { ...base, type: "data", name: "x-thing" },
      { ...base, type: "data", name: "x-thing", data: null, transient: "yes" },
      { ...base, type: "run-finished", finishReason: 42 },
      {
        ...base,
        type: "run-error",
        error: { name: "E", code: "unknown", message: "x", retryable: "yes" },
      },
      { ...base, type: "future-event" },
      { runId: "run-1", sequence: "0", type: "run-aborted" },
    ];
    for (const event of invalid) {
      expect(isCanonicalEvent(event), JSON.stringify(event)).toBe(false);
    }
  });
});

describe("accumulateMessage branch coverage", () => {
  let sequence = 0;
  const ev = (event: Record<string, unknown>): never => {
    const built = { runId: "run-1", sequence, ...event };
    sequence += 1;
    return built as never;
  };
  const reset = (): void => {
    sequence = 0;
  };

  it("accumulates approvals into tool-call parts", async () => {
    reset();
    const { messages, outcome } = await accumulateMessage(
      iterate([
        ev({ type: "run-started", protocolVersion: "1", messageId: "msg-1" }),
        ev({ type: "step-started", stepId: "step-1" }),
        ev({ type: "tool-input-start", toolCallId: "t1", toolName: "calc" }),
        ev({ type: "tool-input-available", toolCallId: "t1", toolName: "calc", input: { a: 1 } }),
        ev({
          type: "tool-approval-requested",
          toolCallId: "t1",
          toolName: "calc",
          approvalId: "tool:t1:approval",
          input: { a: 1 },
        }),
        ev({ type: "run-finished", finishReason: "interrupted" }),
      ]),
    );
    expect(outcome.status).toBe("completed");
    const parts = messages.flatMap((message) => [...message.parts]);
    expect(parts.some((part) => part.type === "tool-call")).toBe(true);
  });

  it("accumulates tool errors and denied outputs", async () => {
    reset();
    const { messages } = await accumulateMessage(
      iterate([
        ev({ type: "run-started", protocolVersion: "1", messageId: "msg-1" }),
        ev({ type: "tool-input-start", toolCallId: "t1", toolName: "calc" }),
        ev({ type: "tool-input-available", toolCallId: "t1", toolName: "calc", input: {} }),
        ev({ type: "tool-output-error", toolCallId: "t1", errorText: "boom" }),
        ev({ type: "tool-input-start", toolCallId: "t2", toolName: "calc" }),
        ev({ type: "tool-input-available", toolCallId: "t2", toolName: "calc", input: {} }),
        ev({ type: "tool-output-denied", toolCallId: "t2" }),
        ev({ type: "run-finished", finishReason: "stop" }),
      ]),
    );
    const toolMessages = messages.filter((message) => message.role === "tool");
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0]?.parts[0]).toMatchObject({ status: "error", errorText: "boom" });
    expect(toolMessages[1]?.parts[0]).toMatchObject({ status: "denied" });
  });

  it("accumulates reasoning, sources, files, and step framing", async () => {
    reset();
    const { messages } = await accumulateMessage(
      iterate([
        ev({ type: "run-started", protocolVersion: "1", messageId: "msg-1" }),
        ev({ type: "step-started", stepId: "step-1" }),
        ev({ type: "reasoning-start", blockId: "r1" }),
        ev({ type: "reasoning-delta", blockId: "r1", delta: "think" }),
        ev({ type: "reasoning-end", blockId: "r1", signature: "s1" }),
        ev({ type: "source", sourceId: "s1", source: { kind: "url", url: "https://example.com" } }),
        ev({ type: "text-start", blockId: "b1" }),
        ev({ type: "text-delta", blockId: "b1", delta: "Answer" }),
        ev({ type: "text-end", blockId: "b1" }),
        ev({ type: "file", file: { mediaType: "image/png", data: "AA==" } }),
        ev({ type: "data", name: "x-note", data: { a: 1 } }),
        ev({ type: "step-finished", stepId: "step-1", finishReason: "stop" }),
        ev({ type: "run-finished", finishReason: "stop" }),
      ]),
    );
    const parts = messages.flatMap((message) => [...message.parts]);
    expect(parts.map((part) => part.type)).toEqual(
      expect.arrayContaining(["reasoning", "source", "text", "file", "step-start"]),
    );
  });

  it("settles aborted and error outcomes with partial content", async () => {
    reset();
    const aborted = await accumulateMessage(
      iterate([
        ev({ type: "run-started", protocolVersion: "1", messageId: "msg-1" }),
        ev({ type: "text-start", blockId: "b1" }),
        ev({ type: "text-delta", blockId: "b1", delta: "Partial" }),
        ev({ type: "run-aborted" }),
      ]),
    );
    expect(aborted.outcome.status).toBe("aborted");

    reset();
    const errored = await accumulateMessage(
      iterate([
        ev({ type: "run-started", protocolVersion: "1", messageId: "msg-1" }),
        ev({
          type: "run-error",
          error: { name: "E", code: "unknown", message: "x", retryable: false },
        }),
      ]),
    );
    expect(errored.outcome.status).toBe("error");
  });
});
