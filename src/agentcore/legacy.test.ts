/**
 * Legacy WireEvent dialect tests (SPEC §6.5.2; TEST-PLAN F31/F32):
 * field-based guard, mapper block handling, citations, usage holding,
 * stop-reason mapping, and tool-output content conversion.
 */

import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import { isLegacyWireEvent, type LegacyWireEvent } from "./legacy-guard.js";
import { legacyOutputToContent, mapStopReason, mapUsage } from "./legacy-output.js";
import { createLegacyWireMapper } from "./legacy-wire.js";
import { normalizeAgentCoreFrames } from "./normalize.js";

function wire(event: Record<string, unknown>): LegacyWireEvent {
  return event as LegacyWireEvent;
}

describe("isLegacyWireEvent", () => {
  it("accepts each legacy type with its field shape", () => {
    expect(isLegacyWireEvent({ type: "text-delta", text: "x" })).toBe(true);
    expect(isLegacyWireEvent({ type: "reasoning-delta", text: "x" })).toBe(true);
    expect(isLegacyWireEvent({ type: "tool-input-start", toolCallId: "t", toolName: "c" })).toBe(
      true,
    );
    expect(
      isLegacyWireEvent({ type: "tool-input-delta", toolCallId: "t", inputTextDelta: "{" }),
    ).toBe(true);
    expect(
      isLegacyWireEvent({ type: "tool-call", toolCallId: "t", toolName: "c", input: {} }),
    ).toBe(true);
    expect(isLegacyWireEvent({ type: "tool-output", toolCallId: "t", output: 8 })).toBe(true);
    expect(isLegacyWireEvent({ type: "tool-output-error", toolCallId: "t", errorText: "x" })).toBe(
      true,
    );
    expect(isLegacyWireEvent({ type: "tool-progress", toolCallId: "t", data: {} })).toBe(true);
    expect(isLegacyWireEvent({ type: "citation", citation: {} })).toBe(true);
    expect(isLegacyWireEvent({ type: "usage", usage: {} })).toBe(true);
    expect(isLegacyWireEvent({ type: "error", error: "boom" })).toBe(true);
    expect(isLegacyWireEvent({ type: "error", error: { message: "boom" } })).toBe(true);
    expect(isLegacyWireEvent({ type: "done" })).toBe(true);
  });

  it("rejects canonical-shaped and malformed values", () => {
    expect(isLegacyWireEvent({ type: "text-delta", text: "x", runId: "r", sequence: 1 })).toBe(
      false,
    );
    expect(isLegacyWireEvent({ type: "text-delta", delta: "x", blockId: "b" })).toBe(false);
    expect(isLegacyWireEvent({ type: "text-delta" })).toBe(false);
    expect(isLegacyWireEvent({ type: "tool-call", toolCallId: "t", toolName: "c" })).toBe(false);
    expect(isLegacyWireEvent({ type: "unknown-thing", text: "x" })).toBe(false);
    expect(isLegacyWireEvent("text")).toBe(false);
    expect(isLegacyWireEvent(null)).toBe(false);
    expect(isLegacyWireEvent([{ type: "done" }])).toBe(false);
  });
});

describe("legacyOutputToContent", () => {
  it("converts every output shape", () => {
    expect(legacyOutputToContent(undefined)).toEqual([]);
    expect(legacyOutputToContent("eight")).toEqual([{ type: "text", text: "eight" }]);
    expect(legacyOutputToContent(8)).toEqual([{ type: "json", value: 8 }]);
    expect(legacyOutputToContent([])).toEqual([]);
    expect(legacyOutputToContent([{ type: "text", text: "a" }])).toEqual([
      { type: "text", text: "a" },
    ]);
    expect(legacyOutputToContent([{ type: "json", value: { n: 1 } }])).toEqual([
      { type: "json", value: { n: 1 } },
    ]);
    expect(
      legacyOutputToContent([
        { type: "file", mediaType: "image/png", url: "https://x/y.png", filename: "y.png" },
      ]),
    ).toEqual([
      { type: "file", file: { mediaType: "image/png", url: "https://x/y.png", filename: "y.png" } },
    ]);
    expect(legacyOutputToContent([{ type: "file", mediaType: "image/png", data: "AA==" }])).toEqual(
      [{ type: "file", file: { mediaType: "image/png", data: "AA==" } }],
    );
    expect(legacyOutputToContent([{ type: "text", text: "a", extra: 1 }])).toEqual([
      { type: "json", value: [{ type: "text", text: "a", extra: 1 }] },
    ]);
    expect(legacyOutputToContent([{ nope: true }])).toEqual([
      { type: "json", value: [{ nope: true }] },
    ]);
    expect(legacyOutputToContent({ answer: 8 })).toEqual([{ type: "json", value: { answer: 8 } }]);
  });
});

describe("mapStopReason / mapUsage", () => {
  it("maps every stop reason (amended SPEC §5.3 table)", () => {
    expect(mapStopReason("maxTokens")).toEqual({ kind: "finished", finishReason: "length" });
    expect(mapStopReason("contentFiltered")).toEqual({
      kind: "finished",
      finishReason: "content-filter",
    });
    expect(mapStopReason("refusal")).toEqual({ kind: "finished", finishReason: "content-filter" });
    expect(mapStopReason("toolUse")).toEqual({ kind: "finished", finishReason: "tool-calls" });
    expect(mapStopReason("interrupt")).toEqual({ kind: "finished", finishReason: "interrupted" });
    expect(mapStopReason("checkpoint")).toEqual({
      kind: "finished",
      finishReason: "interrupted",
    });
    expect(mapStopReason("limitStructuredOutputAttempts")).toEqual({
      kind: "finished",
      finishReason: "error",
    });
    expect(mapStopReason("pauseTurn")).toEqual({ kind: "finished", finishReason: "other" });
    expect(mapStopReason("someFutureReason")).toEqual({
      kind: "finished",
      finishReason: "other",
    });
    expect(mapStopReason("cancelled")).toEqual({ kind: "aborted" });
    expect(mapStopReason("endTurn")).toEqual({ kind: "finished", finishReason: "stop" });
    expect(mapStopReason(undefined)).toEqual({ kind: "finished", finishReason: "stop" });
  });

  it("maps usage fields defensively", () => {
    expect(mapUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 })).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(mapUsage({})).toEqual({});
    expect(mapUsage({ inputTokens: "x" })).toEqual({});
  });
});

describe("createLegacyWireMapper", () => {
  it("F31: text/reasoning blocks close each other; tool events close blocks", () => {
    const mapper = createLegacyWireMapper();
    const types: string[] = [];
    const collect = (event: Record<string, unknown>): void => {
      for (const draft of mapper.push(wire(event)).drafts) {
        types.push(draft.type);
      }
    };
    collect({ type: "reasoning-delta", text: "thinking" });
    collect({ type: "text-delta", text: "hello" });
    collect({ type: "tool-input-start", toolCallId: "t1", toolName: "calc" });
    collect({ type: "tool-input-delta", toolCallId: "t1", inputTextDelta: '{"a":5}' });
    collect({ type: "tool-call", toolCallId: "t1", toolName: "calc", input: { a: 5 } });
    collect({ type: "tool-progress", toolCallId: "t1", data: { pct: 50 } });
    collect({ type: "tool-output", toolCallId: "t1", output: "8" });
    collect({ type: "text-delta", text: "done" });
    expect(types).toEqual([
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "tool-input-start",
      "tool-input-delta",
      "tool-input-available",
      "tool-progress",
      "tool-output-available",
      "text-start",
      "text-delta",
    ]);
    expect(mapper.close().drafts.map((draft) => draft.type)).toEqual(["text-end"]);
  });

  it("tool-output-error maps with errorText", () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(
      wire({ type: "tool-output-error", toolCallId: "t1", errorText: "nope" }),
    );
    expect(result.drafts).toEqual([
      { type: "tool-output-error", toolCallId: "t1", errorText: "nope" },
    ]);
  });

  it("citations: web dedupes by url+title and attaches to the text block", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(wire({ type: "text-delta", text: "Paris is in France." }));
    const cited = mapper.push(
      wire({
        type: "citation",
        citation: {
          location: { type: "web", url: "https://example.com/paris", title: "Paris" },
          generatedContent: { text: "Paris is in France." },
        },
      }),
    );
    expect(cited.drafts).toEqual([
      {
        type: "source",
        sourceId: "src-1",
        source: { kind: "url", url: "https://example.com/paris", title: "Paris" },
      },
    ]);
    expect(mapper.close().drafts).toEqual([
      {
        type: "text-end",
        blockId: "text-0",
        citations: [
          {
            sourceId: "src-1",
            title: "Paris",
            location: { kind: "web", url: "https://example.com/paris" },
            citedText: ["Paris is in France."],
          },
        ],
      },
    ]);
  });

  it("citations: document citations resolve through the registry", () => {
    const mapper = createLegacyWireMapper({
      documents: {
        0: { title: "Doc", mediaType: "application/pdf", filename: "doc.pdf" },
      },
    });
    mapper.push(wire({ type: "text-delta", text: "Answer" }));
    const resolved = mapper.push(
      wire({
        type: "citation",
        citation: {
          location: { type: "documentChar", documentIndex: 0, start: 0, end: 5 },
          generatedContent: { text: "cited" },
        },
      }),
    );
    expect(resolved.drafts).toEqual([
      {
        type: "source",
        sourceId: "src-1",
        source: {
          kind: "document",
          title: "Doc",
          mediaType: "application/pdf",
          filename: "doc.pdf",
        },
      },
    ]);
    expect(resolved.warnings).toEqual([]);
    expect(mapper.close().drafts).toEqual([
      {
        type: "text-end",
        blockId: "text-0",
        citations: [
          {
            sourceId: "src-1",
            title: "Doc",
            location: { kind: "document", documentIndex: 0, start: 0, end: 5 },
            citedText: ["cited"],
          },
        ],
      },
    ]);

    const duplicate = mapper.push(
      wire({
        type: "citation",
        citation: { location: { type: "documentChar", documentIndex: 0, start: 0, end: 5 } },
      }),
    );
    expect(duplicate.drafts).toEqual([]);
    expect(duplicate.warnings.map((warning) => warning.code)).toEqual(["source-deduped"]);

    const unregistered = mapper.push(
      wire({
        type: "citation",
        citation: { location: { type: "documentPage", documentIndex: 3, start: 1, end: 2 } },
      }),
    );
    expect(unregistered.drafts).toEqual([
      {
        type: "data",
        name: "strands-citation",
        data: { location: { type: "documentPage", documentIndex: 3, start: 1, end: 2 } },
      },
    ]);
    expect(unregistered.warnings.map((warning) => warning.code)).toEqual([
      "citation-document-unresolved",
    ]);
  });

  it("citations: web dedupes, documents degrade to data with warning", () => {
    const mapper = createLegacyWireMapper();
    const web = {
      type: "citation",
      citation: { location: { type: "web", url: "https://example.com", title: "Ex" } },
    };
    const first = mapper.push(wire(web));
    expect(first.drafts).toEqual([
      {
        type: "source",
        sourceId: "src-1",
        source: { kind: "url", url: "https://example.com", title: "Ex" },
      },
    ]);
    const duplicate = mapper.push(wire(web));
    expect(duplicate.drafts).toEqual([]);
    expect(duplicate.warnings.map((warning) => warning.code)).toEqual(["source-deduped"]);

    const noTitle = mapper.push(
      wire({ type: "citation", citation: { location: { type: "web", url: "https://a.b" } } }),
    );
    expect(noTitle.drafts).toEqual([
      { type: "source", sourceId: "src-2", source: { kind: "url", url: "https://a.b" } },
    ]);

    const document = mapper.push(
      wire({ type: "citation", citation: { location: { type: "document", id: "d1" } } }),
    );
    expect(document.drafts).toEqual([
      {
        type: "data",
        name: "strands-citation",
        data: { location: { type: "document", id: "d1" } },
      },
    ]);
    expect(document.warnings.map((warning) => warning.code)).toEqual([
      "citation-document-unresolved",
    ]);
  });

  it("usage is held and attached to the terminal", () => {
    const mapper = createLegacyWireMapper();
    expect(
      mapper.push(wire({ type: "usage", usage: { inputTokens: 3, outputTokens: 2 } })).drafts,
    ).toEqual([]);
    const done = mapper.push(wire({ type: "done", stopReason: "endTurn" }));
    expect(done.terminal).toMatchObject({
      kind: "finished",
      finishReason: "stop",
      usage: { inputTokens: 3, outputTokens: 2 },
    });
  });

  it("error terminal carries a protocol error; cancelled aborts", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(wire({ type: "text-delta", text: "partial" }));
    const error = mapper.push(wire({ type: "error", error: "kaboom" }));
    expect(error.drafts.map((draft) => draft.type)).toEqual(["text-end"]);
    expect(error.warnings.map((warning) => warning.code)).toEqual(["text-truncated"]);
    expect(error.terminal?.kind).toBe("error");

    const cancelled = createLegacyWireMapper().push(
      wire({ type: "done", stopReason: "cancelled" }),
    );
    expect(cancelled.terminal).toEqual({ kind: "aborted" });
  });
});

describe("legacy through the normalizer (F31/F32)", () => {
  async function normalize(frames: readonly string[]): Promise<CanonicalEvent[]> {
    async function* input(): AsyncGenerator<{ data: string }> {
      for (const frame of frames) {
        yield { data: frame };
      }
    }
    const events: CanonicalEvent[] = [];
    for await (const event of normalizeAgentCoreFrames(input(), {
      runId: "run-1",
      generateId: () => "g",
    })) {
      events.push(event);
    }
    return events;
  }

  it("F31 {data: WireEvent} envelopes normalize with framing", async () => {
    const events = await normalize([
      JSON.stringify({ data: { type: "text-delta", text: "hi" } }),
      JSON.stringify({ data: { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } } }),
      JSON.stringify({ data: { type: "done", stopReason: "endTurn" } }),
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    const finished = events.at(-1) as Extract<CanonicalEvent, { type: "run-finished" }>;
    expect(finished.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 });
  });

  it("F33 legacy error becomes run-error with no step-finished", async () => {
    const events = await normalize([
      JSON.stringify({ type: "text-delta", text: "partial" }),
      JSON.stringify({ type: "error", error: "legacy boom" }),
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-error",
    ]);
  });

  it("legacy stream end without done settles run-error, partial text retained (ADR-042)", async () => {
    const events = await normalize([JSON.stringify({ type: "text-delta", text: "Hi" })]);
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-error",
    ]);
    const last = events.at(-1);
    expect(last?.type).toBe("run-error");
    if (last?.type === "run-error") {
      expect(last.error.code).toBe("upstream-protocol");
    }
  });

  it("legacy citation without open text is held and attached to the next text-end", async () => {
    const events = await normalize([
      JSON.stringify({
        type: "citation",
        citation: {
          location: { type: "web", url: "https://example.com/a", title: "A" },
        },
      }),
      JSON.stringify({ type: "text-delta", text: "cited" }),
      JSON.stringify({ type: "done" }),
    ]);
    const textEnd = events.find((event) => event.type === "text-end");
    expect(textEnd?.type).toBe("text-end");
    if (textEnd?.type === "text-end") {
      expect(textEnd.citations).toHaveLength(1);
      expect(textEnd.citations?.[0]?.location).toEqual({
        kind: "web",
        url: "https://example.com/a",
      });
    }
  });

  it("held legacy usage reaches an aborted terminal", async () => {
    const events = await normalize([
      JSON.stringify({ type: "usage", usage: { inputTokens: 4, outputTokens: 2 } }),
      JSON.stringify({ type: "done", stopReason: "cancelled" }),
    ]);
    const last = events.at(-1);
    expect(last?.type).toBe("run-aborted");
    if (last?.type === "run-aborted") {
      expect(last.usage).toMatchObject({ inputTokens: 4, outputTokens: 2 });
    }
  });

  it("legacy reasoning frames close text blocks on kind switch", async () => {
    const events = await normalize([
      JSON.stringify({ type: "reasoning-delta", text: "thinking" }),
      JSON.stringify({ type: "text-delta", text: "answer" }),
      JSON.stringify({ type: "done" }),
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
  });

  it("legacy tool-progress and maxTokens usage reach the terminal", async () => {
    const events = await normalize([
      JSON.stringify({ type: "tool-input-start", toolCallId: "t1", toolName: "calc" }),
      JSON.stringify({ type: "tool-progress", toolCallId: "t1", data: { pct: 50 } }),
      JSON.stringify({ type: "tool-output", toolCallId: "t1", output: "5" }),
      JSON.stringify({ type: "usage", usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } }),
      JSON.stringify({ type: "done", stopReason: "maxTokens" }),
    ]);
    expect(events.some((event) => event.type === "tool-progress")).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "run-finished",
      finishReason: "length",
      usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
    });
    const stepFinished = events.find((event) => event.type === "step-finished");
    expect(stepFinished).toMatchObject({ finishReason: "length" });
  });

  it("frames after legacy done are ignored", async () => {
    const events = await normalize([
      JSON.stringify({ type: "text-delta", text: "Hi" }),
      JSON.stringify({ type: "done" }),
      JSON.stringify({ type: "text-delta", text: "late" }),
    ]);
    expect(events.filter((event) => event.type === "text-delta")).toHaveLength(1);
  });

  it("unknown legacy stop reason finishes as other; interrupt finishes interrupted", async () => {
    const unknown = await normalize([
      JSON.stringify({ type: "text-delta", text: "Hi" }),
      JSON.stringify({ type: "done", stopReason: "brandNewReason" }),
    ]);
    expect(unknown.at(-1)).toMatchObject({ type: "run-finished", finishReason: "other" });

    const interrupted = await normalize([
      JSON.stringify({ type: "text-delta", text: "Hi" }),
      JSON.stringify({ type: "done", stopReason: "interrupt" }),
    ]);
    expect(interrupted.at(-1)).toMatchObject({
      type: "run-finished",
      finishReason: "interrupted",
    });
  });

  it("structured legacy error payloads settle with fixed text, detail in cause (ADR-045)", async () => {
    const events = await normalize([
      JSON.stringify({ type: "error", error: { message: "structured boom" } }),
    ]);
    const last = events.at(-1);
    expect(last?.type).toBe("run-error");
    if (last?.type === "run-error") {
      expect(last.error.message).toBe("Legacy agent reported an error.");
      expect(JSON.stringify(last.error)).not.toContain("structured boom");
    }
    const mapper = createLegacyWireMapper();
    const result = mapper.push(wire({ type: "error", error: { message: "structured boom" } }));
    expect(result.terminal?.kind).toBe("error");
    if (result.terminal?.kind === "error") {
      expect(result.terminal.error.message).toBe("Legacy agent reported an error.");
    }
  });

  it("malformed legacy citations degrade to data with a warning", async () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(
      wire({ type: "citation", citation: { location: { type: "carrier-pigeon" } } }),
    );
    expect(result.drafts).toEqual([
      { type: "data", name: "strands-citation", data: { location: { type: "carrier-pigeon" } } },
    ]);
    expect(result.warnings.map((warning) => warning.code)).toEqual([
      "citation-document-unresolved",
    ]);
  });

  it("legacy document citation resolves through strands.documents", async () => {
    const events: CanonicalEvent[] = [];
    async function* input(): AsyncGenerator<{ data: string }> {
      yield { data: JSON.stringify({ type: "text-delta", text: "Answer" }) };
      yield {
        data: JSON.stringify({
          type: "citation",
          citation: {
            location: { type: "documentChar", documentIndex: 0, start: 0, end: 5 },
            generatedContent: { text: "cited" },
          },
        }),
      };
      yield { data: JSON.stringify({ type: "done" }) };
    }
    for await (const event of normalizeAgentCoreFrames(input(), {
      runId: "run-1",
      generateId: () => "g",
      strands: { documents: { 0: { title: "Doc", mediaType: "application/pdf" } } },
    })) {
      events.push(event);
    }
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "source",
        source: { kind: "document", title: "Doc", mediaType: "application/pdf" },
      }),
    );
  });

  it("legacy cancelled done becomes run-aborted", async () => {
    const events = await normalize([JSON.stringify({ type: "done", stopReason: "cancelled" })]);
    expect(events.at(-1)?.type).toBe("run-aborted");
  });
});
