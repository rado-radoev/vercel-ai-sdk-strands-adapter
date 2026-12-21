import { describe, expect, it } from "vitest";
import { createEventFactory } from "../../test-utils/events.js";
import { foldEvents, intentTypes, warningCodes } from "../../test-utils/translator.js";

describe("tool tracking (SPEC §5.3)", () => {
  it("TC-T06: well-formed tool call streams input then output", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":'),
      factory.toolInputDelta("t-1", '"cats"}'),
      factory.toolInputAvailable("t-1", "search", { q: "cats" }),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "found" }]),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toEqual([
      "run-started",
      "step-started",
      "tool-input-start",
      "tool-input-delta",
      "tool-input-delta",
      "tool-input-available",
      "tool-output-available",
      "step-finished",
      "run-finished",
    ]);
    expect(warnings).toEqual([]);
  });

  it("TC-T07: input delta without start synthesizes the start", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputDelta("t-1", "{}"),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-start");
    expect(warningCodes(warnings)).toContain("delta-without-start");
  });

  it("TC-T07a: unparseable fragments forward the authoritative input with a warning", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", "{not json"),
      factory.toolInputAvailable("t-1", "search", { a: 5 }),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.input).toEqual({ a: 5 });
    expect(intentTypes(intents)).not.toContain("tool-input-error");
    expect(intentTypes(intents)).toContain("tool-output-available");
    const unparseable = warnings.find((warning) => warning.code === "tool-input-unparseable");
    expect(unparseable?.message).toContain("authoritative input forwarded");
  });

  it("TC-T07c: cap tripped, then available drops as duplicate-block-start (ADR-040.3)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents(
      [
        factory.runStarted(),
        factory.toolInputStart("t-1", "search"),
        factory.toolInputDelta("t-1", '{"aaaaaaaaaaaaaaaaaaaaaaaa":1}'),
        factory.toolInputAvailable("t-1", "search", { a: 5 }),
        factory.runFinished(),
      ],
      { maxToolInputBytes: 8 },
    );
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-input-available");
    expect(warningCodes(warnings)).toContain("tool-input-truncated");
    expect(warningCodes(warnings)).toContain("duplicate-block-start");
  });

  it("settled id re-started via tool-input-available warns duplicate-block-start (QA round 2 Minor-1)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("dup", "search", { q: "first" }),
      factory.toolOutputAvailable("dup", [{ type: "text", text: "first result" }]),
      factory.toolInputAvailable("dup", "search", { q: "second" }),
      factory.toolOutputAvailable("dup", [{ type: "text", text: "second result" }]),
      factory.runFinished(),
    ]);
    const outputs = intents.filter((intent) => intent.type === "tool-output-available");
    expect(outputs).toHaveLength(1);
    expect(JSON.stringify(outputs)).toContain("first result");
    const codes = warningCodes(warnings);
    expect(codes).toContain("duplicate-block-start");
    expect(codes).toContain("event-after-terminal");
    expect(codes.indexOf("duplicate-block-start")).toBeLessThan(
      codes.indexOf("event-after-terminal"),
    );
  });

  it("TC-T09: divergent streamed input reconciles to the authoritative input", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":"dogs"}'),
      factory.toolInputAvailable("t-1", "search", { q: "cats" }),
      factory.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.input).toEqual({ q: "cats" });
    expect(warningCodes(warnings)).toContain("tool-input-reconciled");
  });

  it("TC-T10: input beyond the byte cap errors and terminates the call", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents(
      [
        factory.runStarted(),
        factory.toolInputStart("t-1", "search"),
        factory.toolInputDelta("t-1", "x".repeat(64)),
        factory.toolInputDelta("t-1", "more"),
        factory.runFinished(),
      ],
      { maxToolInputBytes: 16 },
    );
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(warningCodes(warnings)).toContain("tool-input-truncated");
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("TC-T11: step finish drops a still-streaming tool input", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":'),
      factory.stepFinished(),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(warningCodes(warnings)).toContain("incomplete-tool-call-dropped");
  });

  it("TC-T12: output without input synthesizes only the input start", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }], { toolName: "lookup" }),
      factory.runFinished(),
    ]);
    const types = intentTypes(intents);
    expect(types).toContain("tool-input-start");
    expect(types).not.toContain("tool-input-available");
    expect(warningCodes(warnings)).toContain("repair-synthesized-start");
    const start = intents.find((intent) => intent.type === "tool-input-start");
    expect(start?.type === "tool-input-start" && start.toolName).toBe("lookup");
    // Output repairs resolve providerExecuted at the synthesized start
    // (ADR-041): "lookup" is not a client tool.
    expect(start?.type === "tool-input-start" && start.providerExecuted).toBe(true);
  });

  it("second terminal output is dropped", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "one" }]),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "two" }]),
      factory.runFinished(),
    ]);
    const outputs = intents.filter((intent) => intent.type === "tool-output-available");
    expect(outputs).toHaveLength(1);
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("preliminary outputs forward without terminalizing", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "draft" }], { preliminary: true }),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "final" }]),
      factory.runFinished(),
    ]);
    const outputs = intents.filter((intent) => intent.type === "tool-output-available");
    expect(outputs).toHaveLength(2);
  });

  it("providerExecuted resolves from clientTools and locks at start", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents(
      [
        factory.runStarted(),
        factory.toolInputStart("t-1", "browserTool"),
        factory.toolInputAvailable("t-1", "browserTool", {}),
        factory.toolInputStart("t-2", "serverTool"),
        factory.toolInputAvailable("t-2", "serverTool", {}),
        factory.runFinished(),
      ],
      { clientTools: ["browserTool"] },
    );
    const starts = intents.filter((intent) => intent.type === "tool-input-start");
    expect(starts[0]?.type === "tool-input-start" && starts[0].providerExecuted).toBe(false);
    expect(starts[1]?.type === "tool-input-start" && starts[1].providerExecuted).toBe(true);
  });

  it("approval denial terminalizes the call with a denied output", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      {
        runId: "run-1",
        sequence: 50,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-1",
      },
      {
        runId: "run-1",
        sequence: 51,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-1",
        approved: false,
        reason: "no",
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-output-denied");
  });
});

describe("tool tracking: additional branches", () => {
  it("tool-input-error terminates the call and suppresses output", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      {
        runId: "run-1",
        sequence: 40,
        type: "tool-input-error",
        toolCallId: "t-1",
        toolName: "search",
        inputText: "{bad",
        error: {
          name: "ToolInputParseError",
          code: "tool-input-parse",
          message: "bad",
          retryable: false,
        },
      },
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "late" }]),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-output-available");
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("tool-input-error without a prior start synthesizes framing", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      {
        runId: "run-1",
        sequence: 40,
        type: "tool-input-error",
        toolCallId: "t-7",
        toolName: "search",
        inputText: "",
        error: {
          name: "ToolInputParseError",
          code: "tool-input-parse",
          message: "bad",
          retryable: false,
        },
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-start");
    expect(intentTypes(intents)).toContain("tool-input-error");
  });

  it("duplicate available drops; unequal keeps the first input (QA2-D48)", () => {
    const factory = createEventFactory();
    const equal = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", { q: "x" }),
      factory.toolInputAvailable("t-1", "search", { q: "x" }),
      factory.runFinished(),
    ]);
    expect(equal.intents.filter((i) => i.type === "tool-input-available")).toHaveLength(1);

    const factory2 = createEventFactory();
    const unequal = foldEvents([
      factory2.runStarted(),
      factory2.toolInputAvailable("t-1", "search", { q: "x" }),
      factory2.toolInputAvailable("t-1", "search", { q: "y" }),
      factory2.runFinished(),
    ]);
    const availableIntents = unequal.intents.filter((i) => i.type === "tool-input-available");
    expect(availableIntents).toHaveLength(1);
    expect(
      availableIntents[0]?.type === "tool-input-available" && availableIntents[0].input,
    ).toEqual({
      q: "x",
    });
    expect(warningCodes(unequal.warnings)).toContain("tool-input-reconciled");
  });

  it("output while input streams finalizes parseable fragments", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":"x"}'),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.runFinished(),
    ]);
    const available = intents.find((i) => i.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.input).toEqual({ q: "x" });
    expect(intentTypes(intents)).toContain("tool-output-available");
    expect(warningCodes(warnings)).toContain("block-not-open");
  });

  it("output while input streams with unparseable fragments drops the output", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", "{oops"),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-output-available");
    expect(warningCodes(warnings)).toContain("tool-input-unparseable");
  });

  it("output-error and output-denied terminalize the call", () => {
    const factory = createEventFactory();
    const errored = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputError("t-1", "tool broke"),
      factory.runFinished(),
    ]);
    expect(intentTypes(errored.intents)).toContain("tool-output-error");

    const factory2 = createEventFactory();
    const denied = foldEvents([
      factory2.runStarted(),
      factory2.toolInputAvailable("t-1", "search", {}),
      { runId: "run-1", sequence: 60, type: "tool-output-denied", toolCallId: "t-1", reason: "no" },
      factory2.runFinished(),
    ]);
    expect(intentTypes(denied.intents)).toContain("tool-output-denied");
  });

  it("tool-progress forwards with the resolved id; unattributed progress forwards", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      { runId: "run-1", sequence: 61, type: "tool-progress", toolCallId: "t-1", data: { pct: 1 } },
      { runId: "run-1", sequence: 62, type: "tool-progress", data: { pct: 2 } },
      factory.runFinished(),
    ]);
    expect(intents.filter((i) => i.type === "tool-progress")).toHaveLength(2);
  });

  it("approval requested with input synthesizes framing for an unknown call", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      {
        runId: "run-1",
        sequence: 63,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-9",
        name: "search",
        input: { q: "x" },
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-start");
    expect(intentTypes(intents)).toContain("tool-input-available");
    expect(intentTypes(intents)).toContain("tool-approval-requested");
  });

  it("approval requested without input or call id forwards bare", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      { runId: "run-1", sequence: 64, type: "tool-approval-requested", approvalId: "a-2" },
      {
        runId: "run-1",
        sequence: 65,
        type: "tool-approval-requested",
        approvalId: "a-3",
        toolCallId: "t-unknown",
      },
      factory.runFinished(),
    ]);
    expect(intents.filter((i) => i.type === "tool-approval-requested")).toHaveLength(2);
    expect(intentTypes(intents)).not.toContain("tool-input-start");
  });

  it("approval approved returns the call to input-available", () => {
    const factory = createEventFactory();
    const { intents, state } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      {
        runId: "run-1",
        sequence: 66,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-1",
      },
      {
        runId: "run-1",
        sequence: 67,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-1",
        approved: true,
      },
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-output-available");
    expect(state.phase).toBe("finished");
  });

  it("approval responded for an unknown call forwards bare", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      {
        runId: "run-1",
        sequence: 68,
        type: "tool-approval-responded",
        approvalId: "a-9",
        approved: true,
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-approval-responded");
  });

  it("input delta after input-available drops as reconciled (QA2-D47)", () => {
    const factory = createEventFactory();
    const { warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolInputDelta("t-1", "late"),
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("tool-input-reconciled");
    expect(warningCodes(warnings)).not.toContain("event-after-terminal");
  });

  it("concurrent duplicate id suffixes among open calls (ADR-040)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.runFinished(),
    ]);
    const starts = intents.filter((i) => i.type === "tool-input-start");
    expect(starts).toHaveLength(2);
    expect(starts[1]?.type === "tool-input-start" && starts[1].toolCallId).toBe("t-1-2");
    expect(warningCodes(warnings)).toContain("id-collision");
  });

  it("QA1 P3: a settled tool id is never reused; the duplicate call drops", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "one" }]),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", "{}"),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.runFinished(),
    ]);
    const starts = intents.filter((i) => i.type === "tool-input-start");
    expect(starts).toHaveLength(1);
    expect(warningCodes(warnings)).toContain("duplicate-block-start");
    expect(warningCodes(warnings)).toContain("event-after-terminal");
    expect(intents.filter((i) => i.type === "tool-input-available")).toHaveLength(1);
  });
});

describe("tool tracking: terminal-state guards", () => {
  it("approval requested for a terminal call is dropped", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      {
        runId: "run-1",
        sequence: 70,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-1",
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("tool-approval-requested");
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("approval requested while input streams finalizes the input", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":'),
      {
        runId: "run-1",
        sequence: 71,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-1",
        input: { q: "x" },
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-available");
    expect(intentTypes(intents)).toContain("tool-approval-requested");
  });

  it("approval responded for an unknown call id forwards bare", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      {
        runId: "run-1",
        sequence: 72,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-ghost",
        approved: false,
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-approval-responded");
    expect(intentTypes(intents)).not.toContain("tool-output-denied");
  });

  it("approval responded for a terminal call is dropped", () => {
    const factory = createEventFactory();
    const { warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      {
        runId: "run-1",
        sequence: 73,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-1",
        approved: true,
      },
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("tool-input-error after a terminal output is dropped", () => {
    const factory = createEventFactory();
    const { warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      {
        runId: "run-1",
        sequence: 74,
        type: "tool-input-error",
        toolCallId: "t-1",
        toolName: "search",
        inputText: "",
        error: {
          name: "ToolInputParseError",
          code: "tool-input-parse",
          message: "x",
          retryable: false,
        },
      },
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("output-error and output-denied after a terminal output are dropped", () => {
    const factory = createEventFactory();
    const errored = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.toolOutputError("t-1", "late error"),
      factory.runFinished(),
    ]);
    expect(intentTypes(errored.intents)).not.toContain("tool-output-error");

    const factory2 = createEventFactory();
    const denied = foldEvents([
      factory2.runStarted(),
      factory2.toolInputAvailable("t-1", "search", {}),
      factory2.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      { runId: "run-1", sequence: 75, type: "tool-output-denied", toolCallId: "t-1" },
      factory2.runFinished(),
    ]);
    expect(intentTypes(denied.intents)).not.toContain("tool-output-denied");
  });

  it("progress for an unknown call drops as unattributed (QA2-D47)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      { runId: "run-1", sequence: 76, type: "tool-progress", toolCallId: "t-ghost", data: 1 },
      factory.runFinished(),
    ]);
    expect(intents.find((i) => i.type === "tool-progress")).toBeUndefined();
    expect(warningCodes(warnings)).toContain("unattributed-tool-progress");
  });

  it("progress forwards only once input is available (QA2-D47)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      { runId: "run-1", sequence: 77, type: "tool-progress", toolCallId: "t-1", data: "early" },
      factory.toolInputAvailable("t-1", "search", {}),
      { runId: "run-1", sequence: 78, type: "tool-progress", toolCallId: "t-1", data: "late" },
      factory.runFinished(),
    ]);
    const progress = intents.filter((i) => i.type === "tool-progress");
    expect(progress).toHaveLength(1);
    expect(progress[0]?.type === "tool-progress" && progress[0].data).toBe("late");
    expect(warningCodes(warnings)).toContain("unattributed-tool-progress");
  });

  it("providerExecuted from the start event wins over clientTools", () => {
    const factory = createEventFactory();
    const start = { ...factory.toolInputStart("t-1", "serverTool"), providerExecuted: false };
    const { intents } = foldEvents([factory.runStarted(), start, factory.runFinished()]);
    const startIntent = intents.find((i) => i.type === "tool-input-start");
    expect(startIntent?.type === "tool-input-start" && startIntent.providerExecuted).toBe(false);
  });
});

describe("tool tracking: remaining branches", () => {
  it("approval with input but no name uses the unknown tool name", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      {
        runId: "run-1",
        sequence: 80,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-9",
        input: {},
      },
      factory.runFinished(),
    ]);
    const start = intents.find((i) => i.type === "tool-input-start");
    expect(start?.type === "tool-input-start" && start.toolName).toBe("unknown");
  });

  it("approval denial without a reason still terminalizes", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      {
        runId: "run-1",
        sequence: 81,
        type: "tool-approval-requested",
        approvalId: "a-1",
        toolCallId: "t-1",
      },
      {
        runId: "run-1",
        sequence: 82,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-1",
        approved: false,
      },
      factory.runFinished(),
    ]);
    const denied = intents.find((i) => i.type === "tool-output-denied");
    expect(denied?.type === "tool-output-denied" && denied.reason).toBeUndefined();
  });

  it("available without start carries the reasoning signature into the start", () => {
    const factory = createEventFactory();
    const available = {
      ...factory.toolInputAvailable("t-1", "search", {}),
      reasoningSignature: "sig-1",
    };
    const { intents } = foldEvents([factory.runStarted(), available, factory.runFinished()]);
    const start = intents.find((i) => i.type === "tool-input-start");
    expect(start?.type === "tool-input-start" && start.reasoningSignature).toBe("sig-1");
  });

  it("output-error without input synthesizes framing with unknown name", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolOutputError("t-1", "broke"),
      factory.runFinished(),
    ]);
    const start = intents.find((i) => i.type === "tool-input-start");
    expect(start?.type === "tool-input-start" && start.toolName).toBe("unknown");
    expect(warningCodes(warnings)).toContain("repair-synthesized-start");
  });
});

describe("tool tracking: id suffix escalation", () => {
  it("third concurrent call with the same id gets the -3 suffix", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", "{"),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", "{"),
      factory.toolInputStart("t-1", "search"),
      factory.runFinished(),
    ]);
    const starts = intents.filter((i) => i.type === "tool-input-start");
    expect(starts.map((i) => i.toolCallId)).toEqual(["t-1", "t-1-2", "t-1-3"]);
  });
});

describe("tool tracking: B1 rulings (ADR-041, QA2-D48, QA1-D11)", () => {
  it("QA2 V2: repair start stays unresolved; available resolves the client tool", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents(
      [
        factory.runStarted(),
        factory.toolInputDelta("t-1", '{"city":"SF"}'),
        factory.toolInputAvailable("t-1", "getWeather", { city: "SF" }),
        factory.runFinished(),
      ],
      { clientTools: ["getWeather"] },
    );
    const start = intents.find((i) => i.type === "tool-input-start");
    expect(start?.type === "tool-input-start" && start.providerExecuted).toBeUndefined();
    const available = intents.find((i) => i.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.toolName).toBe("getWeather");
    expect(available?.type === "tool-input-available" && available.providerExecuted).toBe(false);
  });

  it("genuine start locks providerExecuted against a conflicting available", () => {
    const factory = createEventFactory();
    const start = { ...factory.toolInputStart("t-1", "search"), providerExecuted: true };
    const available = {
      ...factory.toolInputAvailable("t-1", "search", {}),
      providerExecuted: false,
    };
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      start,
      available,
      factory.runFinished(),
    ]);
    const availableIntent = intents.find((i) => i.type === "tool-input-available");
    expect(
      availableIntent?.type === "tool-input-available" && availableIntent.providerExecuted,
    ).toBe(true);
    expect(warningCodes(warnings)).toContain("tool-input-reconciled");
  });

  it("cap error intent carries bounded inputText and the total byte count", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents(
      [
        factory.runStarted(),
        factory.toolInputStart("t-1", "search"),
        factory.toolInputDelta("t-1", "12345678"),
        factory.toolInputDelta("t-1", "x".repeat(64)),
        factory.runFinished(),
      ],
      { maxToolInputBytes: 16 },
    );
    const error = intents.find((i) => i.type === "tool-input-error");
    expect(error?.type === "tool-input-error" && error.inputText).toBe("12345678");
    expect(error?.type === "tool-input-error" && error.error.message).toContain("72 bytes");
  });

  it("QA1 P10: circular tool input terminalizes with a tool-input error", () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", circular),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-input-available");
  });

  it("QA1 P10: circular tool output terminalizes with a tool-output error", () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputAvailable("t-1", "search", {}),
      factory.toolOutputAvailable("t-1", [{ type: "json", value: circular }]),
      factory.runFinished(),
    ]);
    const error = intents.find((i) => i.type === "tool-output-error");
    expect(error?.type === "tool-output-error" && error.errorText).toBe(
      "Tool output could not be serialized as JSON.",
    );
    expect(intentTypes(intents)).not.toContain("tool-output-available");
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("approval responded while streaming finalizes parseable fragments first", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":"x"}'),
      {
        runId: "run-1",
        sequence: 90,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-1",
        approved: true,
      },
      factory.runFinished(),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-input-available")).toBeGreaterThan(-1);
    expect(types.indexOf("tool-input-available")).toBeLessThan(
      types.indexOf("tool-approval-responded"),
    );
  });

  it("approval responded with no fragments drops as block-not-open", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      {
        runId: "run-1",
        sequence: 91,
        type: "tool-approval-responded",
        approvalId: "a-1",
        toolCallId: "t-1",
        approved: true,
      },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("tool-approval-responded");
    expect(warningCodes(warnings)).toContain("block-not-open");
  });

  it("output while streaming with no fragments emits no available intent", () => {
    const factory = createEventFactory();
    const { intents, state } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("tool-input-available");
    expect(intentTypes(intents)).toContain("tool-output-available");
    expect(state.toolCalls.get("t-1")?.status).toBe("output-available");
  });

  it("settled calls are stored payload-free (QA2-D23)", () => {
    const factory = createEventFactory();
    const { state } = foldEvents([
      factory.runStarted(),
      factory.toolInputStart("t-1", "search"),
      factory.toolInputDelta("t-1", '{"q":"x"}'),
      factory.toolInputAvailable("t-1", "search", { q: "x" }),
      factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
      factory.runFinished(),
    ]);
    const settled = state.toolCalls.get("t-1");
    expect(settled?.status).toBe("output-available");
    expect(settled?.inputText).toBe("");
    expect(settled?.input).toBeUndefined();
  });
});
