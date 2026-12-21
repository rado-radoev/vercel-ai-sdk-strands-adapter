import { describe, expect, it } from "vitest";
import { isCanonicalEvent } from "./event-guards.js";

const base = { runId: "r", sequence: 0 };

describe("isCanonicalEvent variant coverage", () => {
  it("accepts every variant shape", () => {
    const valid: unknown[] = [
      { ...base, type: "run-started", protocolVersion: "1", threadId: "t", messageId: "m" },
      {
        ...base,
        type: "run-finished",
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 2 },
      },
      {
        ...base,
        type: "run-error",
        error: { name: "AdapterError", code: "unknown", message: "x", retryable: false },
      },
      { ...base, type: "run-aborted", reason: "user" },
      { ...base, type: "step-started", stepId: "s", attempt: 1 },
      { ...base, type: "step-finished", stepId: "s", finishReason: "stop" },
      { ...base, type: "text-start", blockId: "b" },
      { ...base, type: "text-delta", blockId: "b", delta: "x" },
      {
        ...base,
        type: "text-end",
        blockId: "b",
        citations: [
          { sourceId: "s-1", location: { kind: "document", documentIndex: 0, start: 0, end: 3 } },
        ],
      },
      { ...base, type: "reasoning-start", blockId: "b" },
      { ...base, type: "reasoning-delta", blockId: "b", delta: "x" },
      { ...base, type: "reasoning-end", blockId: "b", signature: "sig", redactedContent: "r" },
      {
        ...base,
        type: "tool-input-start",
        toolCallId: "t",
        toolName: "search",
        providerExecuted: true,
      },
      { ...base, type: "tool-input-delta", toolCallId: "t", inputTextDelta: "{}" },
      {
        ...base,
        type: "tool-input-available",
        toolCallId: "t",
        toolName: "search",
        input: { q: 1 },
      },
      {
        ...base,
        type: "tool-input-error",
        toolCallId: "t",
        toolName: "search",
        inputText: "{",
        error: {
          name: "ToolInputParseError",
          code: "tool-input-parse",
          message: "x",
          retryable: false,
        },
      },
      {
        ...base,
        type: "tool-output-available",
        toolCallId: "t",
        content: [
          { type: "text", text: "ok" },
          { type: "json", value: { a: 1 } },
        ],
        preliminary: true,
      },
      { ...base, type: "tool-output-error", toolCallId: "t", errorText: "nope" },
      { ...base, type: "tool-output-denied", toolCallId: "t", reason: "denied" },
      { ...base, type: "tool-approval-requested", approvalId: "a", toolCallId: "t", input: {} },
      { ...base, type: "tool-approval-responded", approvalId: "a", approved: true },
      { ...base, type: "tool-progress", toolCallId: "t", data: { pct: 50 } },
      {
        ...base,
        type: "source",
        sourceId: "s-1",
        source: { kind: "url", url: "https://example.com", title: "Example" },
      },
      {
        ...base,
        type: "file",
        file: { mediaType: "image/png", data: "aGk=", filename: "x.png" },
      },
      { ...base, type: "interrupt-requested", interruptId: "i-1", name: "confirm" },
      { ...base, type: "data", name: "custom", data: [1, 2], id: "d-1", transient: false },
      { ...base, type: "raw", dialect: "strands", payload: null },
    ];
    for (const event of valid) {
      expect(isCanonicalEvent(event)).toBe(true);
    }
  });

  it("rejects malformed variants", () => {
    const invalid: unknown[] = [
      { ...base, type: "run-started", protocolVersion: "2" },
      { ...base, type: "run-finished", finishReason: "stop", usage: { inputTokens: "many" } },
      { ...base, type: "run-error", error: { name: "E" } },
      { ...base, type: "step-started", stepId: 3 },
      { ...base, type: "text-end", blockId: "b", citations: [{ sourceId: 1 }] },
      { ...base, type: "reasoning-end", blockId: "b", signature: 4 },
      { ...base, type: "tool-input-delta", toolCallId: "t" },
      { ...base, type: "tool-input-available", toolCallId: "t", toolName: "s", input: undefined },
      { ...base, type: "tool-output-available", toolCallId: "t", content: "not-an-array" },
      { ...base, type: "tool-output-available", toolCallId: "t", content: [{ type: "mystery" }] },
      { ...base, type: "tool-approval-responded", approvalId: "a", approved: "yes" },
      { ...base, type: "source", sourceId: "s", source: { kind: "carrier-pigeon" } },
      { ...base, type: "file", file: { mediaType: 5 } },
      { ...base, type: "data", name: "x" },
      { ...base, type: "raw", payload: {} },
      { ...base, type: "tool-progress", toolCallId: 3, data: {} },
    ];
    for (const event of invalid) {
      expect(isCanonicalEvent(event)).toBe(false);
    }
  });

  it("validates file locations as exact-key S3 descriptors (QA2-D40)", () => {
    const fileEvent = (location: unknown) => ({
      ...base,
      type: "file",
      file: { mediaType: "image/png", location },
    });
    expect(isCanonicalEvent(fileEvent({ kind: "s3", bucket: "b", key: "k" }))).toBe(true);
    expect(isCanonicalEvent(fileEvent({ kind: "s3", bucket: "b", key: "k", region: "us" }))).toBe(
      true,
    );
    expect(isCanonicalEvent(fileEvent({ kind: "s3", bucket: 42, key: "k" }))).toBe(false);
    expect(isCanonicalEvent(fileEvent({ kind: "s3", bucket: "", key: "k" }))).toBe(false);
    expect(isCanonicalEvent(fileEvent({ kind: "s3", bucket: "b", key: "k", extra: 1 }))).toBe(
      false,
    );
    expect(isCanonicalEvent(fileEvent({ kind: "gcs", bucket: "b", key: "k" }))).toBe(false);
    expect(isCanonicalEvent(fileEvent("s3://b/k"))).toBe(false);
  });

  it("rejects a bad traceId and accepts a good one", () => {
    expect(isCanonicalEvent({ ...base, type: "text-start", blockId: "b", traceId: 9 })).toBe(false);
    expect(isCanonicalEvent({ ...base, type: "text-start", blockId: "b", traceId: "t-1" })).toBe(
      true,
    );
  });
});
