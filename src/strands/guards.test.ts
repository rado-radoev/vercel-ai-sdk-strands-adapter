import { describe, expect, it } from "vitest";
import { classifyContentBlockData, classifyToolResult } from "./classify.js";
import { classifyToolResultContent } from "./classify-tool-content.js";
import { isStrandsModelStreamEvent, isStrandsStreamEvent } from "./guards.js";
import { normalizeStopReason } from "./stop-reason.js";

describe("isStrandsStreamEvent (TC-S01)", () => {
  it("accepts every known event type with its minimal payload", () => {
    const samples: Record<string, unknown> = {
      modelStreamUpdateEvent: { event: { type: "modelMessageStartEvent" } },
      contentBlockEvent: { contentBlock: { text: "hi" } },
      modelMessageEvent: { message: { role: "assistant", content: [] } },
      toolStreamUpdateEvent: { event: {} },
      toolResultEvent: { result: { toolUseId: "t1", status: "success", content: [] } },
      beforeInvocationEvent: {},
      afterInvocationEvent: {},
      beforeModelCallEvent: {},
      afterModelCallEvent: {},
      beforeToolsEvent: {},
      afterToolsEvent: {},
      beforeToolCallEvent: { toolUse: { name: "calc", toolUseId: "t1", input: {} } },
      afterToolCallEvent: {},
      messageAddedEvent: {},
      interruptEvent: { interrupt: { id: "i1", name: "approval" } },
      agentResultEvent: { result: { stopReason: "endTurn" } },
    };
    for (const [type, payload] of Object.entries(samples)) {
      expect(isStrandsStreamEvent({ type, ...(payload as Record<string, unknown>) }), type).toBe(
        true,
      );
    }
  });

  it("rejects payload-bearing types whose payload is missing or malformed (QA2-D49)", () => {
    expect(isStrandsStreamEvent({ type: "toolResultEvent" })).toBe(false);
    expect(isStrandsStreamEvent({ type: "agentResultEvent" })).toBe(false);
    expect(isStrandsStreamEvent({ type: "agentResultEvent", result: "nope" })).toBe(false);
    expect(isStrandsStreamEvent({ type: "modelMessageEvent", message: null })).toBe(false);
    expect(isStrandsStreamEvent({ type: "interruptEvent", interrupt: 42 })).toBe(false);
    expect(isStrandsStreamEvent({ type: "beforeToolCallEvent" })).toBe(false);
    expect(isStrandsStreamEvent({ type: "modelStreamUpdateEvent", event: "x" })).toBe(false);
    expect(isStrandsStreamEvent({ type: "contentBlockEvent" })).toBe(false);
  });

  it("rejects unknown types and non-objects", () => {
    expect(isStrandsStreamEvent({ type: "modelFutureEvent" })).toBe(false);
    expect(isStrandsStreamEvent(null)).toBe(false);
    expect(isStrandsStreamEvent("modelStreamUpdateEvent")).toBe(false);
    expect(isStrandsStreamEvent([{ type: "contentBlockEvent" }])).toBe(false);
    expect(isStrandsStreamEvent({})).toBe(false);
    expect(isStrandsStreamEvent({ type: 42 })).toBe(false);
  });

  it("accepts in-process events carrying agent/invocationState extras", () => {
    expect(
      isStrandsStreamEvent({
        type: "contentBlockEvent",
        contentBlock: { text: "hi" },
        agent: { name: "a" },
        invocationState: {},
      }),
    ).toBe(true);
  });
});

describe("isStrandsModelStreamEvent (TC-S02)", () => {
  it("accepts the seven model event types", () => {
    for (const type of [
      "modelMessageStartEvent",
      "modelContentBlockStartEvent",
      "modelContentBlockDeltaEvent",
      "modelContentBlockStopEvent",
      "modelMessageStopEvent",
      "modelMetadataEvent",
      "modelRedactionEvent",
    ]) {
      expect(isStrandsModelStreamEvent({ type })).toBe(true);
    }
  });

  it("rejects outer event types and junk", () => {
    expect(isStrandsModelStreamEvent({ type: "contentBlockEvent" })).toBe(false);
    expect(isStrandsModelStreamEvent(undefined)).toBe(false);
  });
});

describe("classifyContentBlockData (TC-S03)", () => {
  it("classifies wire key-presence blocks", () => {
    expect(classifyContentBlockData({ text: "hi" })).toEqual({ kind: "text", text: "hi" });
    expect(
      classifyContentBlockData({ toolUse: { name: "calc", toolUseId: "t1", input: { a: 1 } } }),
    ).toEqual({
      kind: "toolUse",
      toolUse: { name: "calc", toolUseId: "t1", input: { a: 1 } },
    });
    expect(classifyContentBlockData({ cachePoint: { cacheType: "default" } })).toEqual({
      kind: "cachePoint",
    });
    expect(classifyContentBlockData({ guardContent: { text: "x" } })).toEqual({ kind: "guard" });
    expect(classifyContentBlockData({ injected: { text: "note" } })).toEqual({
      kind: "injected",
      text: "note",
    });
    expect(classifyContentBlockData({ summary: { text: "sum" } })).toEqual({
      kind: "summary",
      text: "sum",
    });
  });

  it("classifies in-process class-shaped blocks", () => {
    expect(classifyContentBlockData({ type: "textBlock", text: "hi" })).toEqual({
      kind: "text",
      text: "hi",
    });
    expect(
      classifyContentBlockData({ type: "toolUseBlock", name: "calc", toolUseId: "t1", input: {} }),
    ).toMatchObject({ kind: "toolUse" });
    expect(classifyContentBlockData({ type: "cachePointBlock", cacheType: "default" })).toEqual({
      kind: "cachePoint",
    });
  });

  it("normalizes Uint8Array reasoning redactedContent to base64", () => {
    const classified = classifyContentBlockData({
      type: "reasoningBlock",
      redactedContent: new Uint8Array([104, 105]),
    });
    expect(classified).toEqual({ kind: "reasoning", reasoning: { redactedContent: "aGk=" } });
  });

  it("normalizes Uint8Array image bytes to base64", () => {
    const classified = classifyContentBlockData({
      image: { format: "png", source: { bytes: new Uint8Array([1, 2, 3]) } },
    });
    expect(classified).toEqual({
      kind: "image",
      image: { format: "png", source: { bytes: "AQID" } },
    });
  });

  it("classifies unknown and malformed blocks as unknown without throwing", () => {
    expect(classifyContentBlockData({ futureBlock: { y: 2 } })).toEqual({ kind: "unknown" });
    expect(classifyContentBlockData({ type: "unknownBlock", data: {} })).toEqual({
      kind: "unknown",
    });
    expect(classifyContentBlockData(null)).toEqual({ kind: "unknown" });
    expect(classifyContentBlockData(42)).toEqual({ kind: "unknown" });
    expect(classifyContentBlockData({ toolUse: { name: "x" } })).toEqual({ kind: "unknown" });
    expect(classifyContentBlockData({ text: 42 })).toEqual({ kind: "unknown" });
  });

  it("classifies citations blocks with joined content text", () => {
    const classified = classifyContentBlockData({
      citations: {
        citations: [
          {
            location: { type: "web", url: "https://example.com" },
            source: "Example",
            sourceContent: [{ text: "cited" }],
            title: "Example",
          },
        ],
        content: [{ text: "a" }, { text: "b" }],
      },
    });
    expect(classified).toMatchObject({ kind: "citations", contentText: "ab" });
  });
});

describe("classifyToolResultContent (TC-S04)", () => {
  it("classifies wire and class forms", () => {
    expect(classifyToolResultContent({ text: "8" })).toEqual({ kind: "text", text: "8" });
    expect(classifyToolResultContent({ type: "textBlock", text: "8" })).toEqual({
      kind: "text",
      text: "8",
    });
    expect(classifyToolResultContent({ json: { a: 1 } })).toEqual({
      kind: "json",
      value: { a: 1 },
    });
    expect(classifyToolResultContent({ toolReference: { name: "calc" } })).toEqual({
      kind: "toolReference",
      name: "calc",
    });
    expect(classifyToolResultContent({ nope: true })).toEqual({ kind: "unknown" });
  });

  it("classifyToolResult requires id and status", () => {
    expect(
      classifyToolResult({ toolUseId: "t1", status: "success", content: [{ text: "8" }] }),
    ).toEqual({
      toolUseId: "t1",
      status: "success",
      content: [{ kind: "text", text: "8" }],
    });
    expect(classifyToolResult({ status: "success" })).toBeUndefined();
    expect(classifyToolResult({ toolUseId: "t1", status: "pending" })).toBeUndefined();
  });
});

describe("normalizeStopReason (TC-S05)", () => {
  it("maps the full SPEC §5.3 table", () => {
    expect(normalizeStopReason("endTurn")).toEqual({ kind: "finished", finishReason: "stop" });
    expect(normalizeStopReason("stopSequence")).toEqual({ kind: "finished", finishReason: "stop" });
    expect(normalizeStopReason("toolUse")).toEqual({
      kind: "finished",
      finishReason: "tool-calls",
    });
    for (const reason of [
      "maxTokens",
      "limitOutputTokens",
      "limitTotalTokens",
      "limitTurns",
      "modelContextWindowExceeded",
    ]) {
      expect(normalizeStopReason(reason)).toEqual({ kind: "finished", finishReason: "length" });
    }
    // Structured-output exhaustion is a failure, not length (ADR-035).
    expect(normalizeStopReason("limitStructuredOutputAttempts")).toEqual({
      kind: "finished",
      finishReason: "error",
    });
    for (const reason of ["contentFiltered", "guardrailIntervened", "refusal"]) {
      expect(normalizeStopReason(reason)).toEqual({
        kind: "finished",
        finishReason: "content-filter",
      });
    }
    expect(normalizeStopReason("pauseTurn")).toEqual({ kind: "finished", finishReason: "other" });
    expect(normalizeStopReason("cancelled")).toEqual({ kind: "aborted" });
    expect(normalizeStopReason("interrupt")).toEqual({ kind: "interrupted" });
    expect(normalizeStopReason("checkpoint")).toEqual({ kind: "interrupted" });
  });

  it("maps unknown future stop reasons to other", () => {
    expect(normalizeStopReason("futureReason")).toEqual({
      kind: "finished",
      finishReason: "other",
    });
  });
});
