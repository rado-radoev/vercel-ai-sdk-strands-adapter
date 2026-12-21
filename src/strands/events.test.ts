import { describe, expect, it } from "vitest";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  blockStop,
  bmc,
  btc,
  cbe,
  citationsDelta,
  collectCanonical,
  eventTypes,
  interruptEv,
  mme,
  msgStart,
  msgStop,
  reasoningDelta,
  textBlock,
  textDelta,
  toolDelta,
  toolResult,
  toolStart,
  toolUseBlock,
  tre,
} from "../test-utils/strands-events.js";

const calc = { name: "calculator", toolUseId: "tooluse_1", input: { a: 5, b: 3 } };

describe("strandsEventsToCanonical edge cases", () => {
  it("empty stream settles as run-error upstream-protocol (ADR-042)", async () => {
    const { events } = await collectCanonical([]);
    expect(eventTypes(events)).toEqual(["run-started", "run-error"]);
    const terminal = events[events.length - 1];
    expect(terminal?.type).toBe("run-error");
    if (terminal?.type === "run-error") {
      expect(terminal.error.code).toBe("upstream-protocol");
    }
  });

  it("stream ending without agentResultEvent settles run-error with content retained (ADR-042)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
    ]);
    expect(eventTypes(events)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-error",
    ]);
    const terminal = events[events.length - 1];
    if (terminal?.type === "run-error") {
      expect(terminal.error.code).toBe("upstream-protocol");
    }
    const delta = events.find((event) => event.type === "text-delta");
    expect(delta).toMatchObject({ delta: "Hi" });
  });

  it("unknown inner model events become raw events with a warning", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      { type: "modelStreamUpdateEvent", event: { type: "modelFutureEvent", x: 1 } },
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(events.some((event) => event.type === "raw")).toBe(true);
    expect(warnings.map((warning) => warning.code)).toContain("unknown-event");
  });

  it("malformed events become raw events, never throws", async () => {
    const { events } = await collectCanonical([
      null,
      42,
      "junk",
      { type: "toolResultEvent", result: { nope: true } },
    ]);
    expect(events.filter((event) => event.type === "raw")).toHaveLength(4);
    // No terminal event ever arrived: EOF settles as run-error (ADR-042).
    expect(events[events.length - 1]?.type).toBe("run-error");
  });

  it("abort signal settles as run-aborted", async () => {
    const controller = new AbortController();
    const { events } = await collectCanonical([bmc, msgStart, blockStart(), textDelta("Partial")], {
      signal: controller.signal,
    });
    controller.abort();
    // The signal was already consumed; use a pre-aborted signal instead:
    const aborted = await collectCanonical([bmc, msgStart, blockStart(), textDelta("Partial")], {
      signal: AbortSignal.abort(),
    });
    expect(aborted.events[aborted.events.length - 1]?.type).toBe("run-aborted");
    expect(events.length).toBeGreaterThan(0);
  });

  it("pauseTurn and checkpoint map per SPEC §5.3", async () => {
    const paused = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("pauseTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "pauseTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    const pausedFinish = paused.events[paused.events.length - 1];
    expect(pausedFinish).toMatchObject({ type: "run-finished", finishReason: "other" });

    const checkpoint = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("checkpoint"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "checkpoint", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(checkpoint.events[checkpoint.events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "interrupted",
    });
  });

  it("checkpoint payload is preserved as a strands-checkpoint data event (ADR-035)", async () => {
    const checkpoint = { position: "afterTools", cycleIndex: 2, state: { step: "x" } };
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("checkpoint"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({
        stopReason: "checkpoint",
        checkpoint,
        lastMessage: assistantMsg([textBlock("Hi")]),
      }),
    ]);
    const dataIndex = events.findIndex((event) => event.type === "data");
    expect(dataIndex).toBe(events.length - 2);
    expect(events[dataIndex]).toMatchObject({
      type: "data",
      name: "strands-checkpoint",
      transient: false,
      data: checkpoint,
    });
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "interrupted",
    });
    expect(warnings).toEqual([]);
  });

  it("malformed checkpoint payload warns unknown-event and still finishes interrupted", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("checkpoint"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({
        stopReason: "checkpoint",
        checkpoint: "not-an-object",
        lastMessage: assistantMsg([textBlock("Hi")]),
      }),
    ]);
    expect(events.some((event) => event.type === "data")).toBe(false);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "interrupted",
    });
    expect(warnings.map((warning) => warning.code)).toEqual(["unknown-event"]);
  });

  it("in-process checkpoint objects serialize through toJSON; non-checkpoint stops ignore payloads", async () => {
    const inProcess = await collectCanonical([
      bmc,
      msgStart,
      msgStop("checkpoint"),
      mme(assistantMsg([])),
      amc(),
      are({
        stopReason: "checkpoint",
        checkpoint: { toJSON: () => ({ position: "afterTools", cycleIndex: 3 }) },
        lastMessage: assistantMsg([]),
      }),
    ]);
    const data = inProcess.events.find((event) => event.type === "data");
    expect(data).toMatchObject({
      name: "strands-checkpoint",
      data: { position: "afterTools", cycleIndex: 3 },
    });

    const endTurn = await collectCanonical([
      bmc,
      msgStart,
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({
        stopReason: "endTurn",
        checkpoint: { position: "afterTools", cycleIndex: 3 },
        lastMessage: assistantMsg([]),
      }),
    ]);
    expect(endTurn.events.some((event) => event.type === "data")).toBe(false);
    expect(endTurn.events[endTurn.events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "stop",
    });
  });

  it("limitStructuredOutputAttempts finishes with error, not length", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      msgStop("limitStructuredOutputAttempts"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "limitStructuredOutputAttempts", lastMessage: assistantMsg([]) }),
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "error",
    });
  });

  it("contentFiltered maps to content-filter", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      msgStop("contentFiltered"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "contentFiltered", lastMessage: assistantMsg([]) }),
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "content-filter",
    });
  });
});

describe("tool input finalization (SPEC §5.4)", () => {
  it("TC-T07a: unparseable fragments forward the authoritative input with a warning", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":'),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", { a: 5 })),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5 })])),
      amc(),
      tre(toolResult("tooluse_1", "success", [{ text: "5" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const available = events.find((event) => event.type === "tool-input-available");
    expect(available).toMatchObject({ input: { a: 5 } });
    expect(warnings.map((warning) => warning.code)).toEqual(["tool-input-unparseable"]);
  });

  it("assembled input over the byte cap settles as tool-input-error", async () => {
    const { events, warnings } = await collectCanonical(
      [
        bmc,
        msgStart,
        toolStart("calculator", "tooluse_1"),
        toolDelta('{"a":1}'),
        blockStop,
        cbe(toolUseBlock("calculator", "tooluse_1", { a: "0123456789" })),
        msgStop("toolUse"),
        mme(assistantMsg([])),
        amc(),
        are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
      ],
      { maxToolInputBytes: 8 },
    );
    expect(events.some((event) => event.type === "tool-input-error")).toBe(true);
    expect(warnings.map((warning) => warning.code)).toContain("tool-input-truncated");
  });

  it("beforeToolCallEvent divergence emits a corrective tool-input-available", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":5}'),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", { a: 5 })),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5 })])),
      amc(),
      btc({ name: "calculator", toolUseId: "tooluse_1", input: { a: 9 } }),
      tre(toolResult("tooluse_1", "success", [{ text: "9" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const available = events.filter((event) => event.type === "tool-input-available");
    expect(available).toHaveLength(2);
    expect(available[1]).toMatchObject({ input: { a: 9 } });
  });

  it("beforeToolCallEvent opens a call with no streamed block (block-only tools)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      btc(calc),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(eventTypes(events)).toContain("tool-input-start");
    expect(eventTypes(events)).toContain("tool-input-available");
    expect(eventTypes(events)).toContain("tool-output-available");
  });

  it("tool result JSON and image content convert to canonical content", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      tre(
        toolResult("tooluse_1", "success", [
          { json: { total: 8 } },
          { image: { format: "png", source: { bytes: "AQID" } } },
        ]),
      ),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const output = events.find((event) => event.type === "tool-output-available");
    expect(output).toMatchObject({
      content: [
        { type: "json", value: { total: 8 } },
        { type: "file", file: { mediaType: "image/png", data: "AQID" } },
      ],
    });
  });
});

describe("interrupts (SPEC §5.2)", () => {
  it("non-tool interrupts become interrupt-requested", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      interruptEv({
        id: "ask-user-1",
        name: "question",
        reason: { prompt: "Which one?" },
        source: "hook",
      }),
      are({ stopReason: "interrupt", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    const interrupt = events.find((event) => event.type === "interrupt-requested");
    expect(interrupt).toMatchObject({ interruptId: "ask-user-1", name: "question" });
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "interrupted",
    });
  });

  it("interrupt reason.input never fabricates tool input (ADR-038)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":'),
      blockStop,
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      interruptEv({
        id: "tool:tooluse_1:approval",
        name: "approval",
        reason: { input: { a: 5 } },
        source: "hook",
      }),
      are({ stopReason: "interrupt", lastMessage: assistantMsg([]) }),
    ]);
    // The streamed fragments are unparseable, so the call settles as
    // input-error; reason.input must not resurrect it as available
    // or supply the approval input.
    expect(
      events.some(
        (event) => event.type === "tool-input-available" && event.toolCallId === "tooluse_1",
      ),
    ).toBe(false);
    expect(events.find((event) => event.type === "tool-approval-requested")).toBeUndefined();
    expect(
      events.some((event) => event.type === "tool-input-error" && event.toolCallId === "tooluse_1"),
    ).toBe(true);
    expect(events.some((event) => event.type === "interrupt-requested")).toBe(true);
  });

  it("approval carries the tracked streamed input, not reason.input (ADR-038)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":5}'),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", { a: 5 })),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5 })])),
      amc(),
      interruptEv({
        id: "tool:tooluse_1:approval",
        name: "approval",
        reason: { input: { a: 999 } },
        source: "hook",
      }),
      are({
        stopReason: "interrupt",
        lastMessage: assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5 })]),
      }),
    ]);
    const approval = events.find((event) => event.type === "tool-approval-requested");
    expect(approval).toMatchObject({ toolCallId: "tooluse_1" });
    const available = events.find((event) => event.type === "tool-input-available");
    expect(available).toMatchObject({ toolCallId: "tooluse_1", input: { a: 5 } });
  });

  it("synthetic interrupted result flushes as a real error when no interrupt follows", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      tre(toolResult("tooluse_1", "error", [{ text: "Tool execution interrupted" }])),
      bmc,
      msgStart,
      blockStart(),
      textDelta("Recovered."),
      blockStop,
      cbe(textBlock("Recovered.")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Recovered.")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Recovered.")]) }),
    ]);
    const error = events.find((event) => event.type === "tool-output-error");
    expect(error).toMatchObject({ errorText: "Tool execution interrupted" });
  });
});

describe("structured output and citations", () => {
  it("showStructuredOutputTool surfaces the synthetic tool", async () => {
    const { events } = await collectCanonical(
      [
        bmc,
        msgStart,
        toolStart("strands_structured_output", "tooluse_1"),
        toolDelta('{"x":1}'),
        blockStop,
        cbe(toolUseBlock("strands_structured_output", "tooluse_1", { x: 1 })),
        msgStop("toolUse"),
        mme(assistantMsg([])),
        amc(),
        tre(toolResult("tooluse_1", "success", [{ json: { x: 1 } }])),
        are({ stopReason: "endTurn", structuredOutput: { x: 1 }, lastMessage: assistantMsg([]) }),
      ],
      { showStructuredOutputTool: true },
    );
    expect(eventTypes(events)).toContain("tool-input-start");
    expect(eventTypes(events)).toContain("tool-output-available");
  });

  it("search-result citations attach without a source event", async () => {
    const citation = {
      location: { type: "searchResult", searchResultIndex: 2, start: 0, end: 5 },
      source: "Search",
      sourceContent: [{ text: "found" }],
      title: "Search",
    };
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      citationsDelta([citation], [{ text: "found" }]),
      blockStop,
      cbe({ citations: { citations: [citation], content: [{ text: "found" }] } }),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("found")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("found")]) }),
    ]);
    expect(events.some((event) => event.type === "source")).toBe(false);
    const textEnd = events.find((event) => event.type === "text-end");
    expect(textEnd).toMatchObject({
      citations: [{ location: { kind: "search-result", searchResultIndex: 2 } }],
    });
  });

  it("redacted reasoning emits start/end with redactedContent and no delta", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      reasoningDelta({ redactedContent: "aGk=" }),
      blockStop,
      cbe({ reasoning: { redactedContent: "aGk=" } }),
      blockStart(),
      textDelta("Done"),
      blockStop,
      cbe(textBlock("Done")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Done")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Done")]) }),
    ]);
    expect(eventTypes(events)).toContain("reasoning-start");
    expect(eventTypes(events)).not.toContain("reasoning-delta");
    const end = events.find((event) => event.type === "reasoning-end");
    expect(end).toMatchObject({ redactedContent: "aGk=" });
  });
});
