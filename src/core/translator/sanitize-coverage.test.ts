import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../events.js";
import { foldEvents, intentTypes, warningCodes } from "../../test-utils/translator.js";

/**
 * Sanitization and repair-path coverage for the B1 translator rulings
 * (QA1-D11, QA2-D40/D47/D48): circular payloads terminalize or drop
 * with warnings instead of throwing at the edge; lossy conversions
 * warn; approval finalization from fragments is strict.
 */
function makeBuilder() {
  let sequence = 0;
  const base = (): { runId: string; sequence: number } => ({
    runId: "run-1",
    sequence: sequence++,
  });
  return {
    runStarted: (): CanonicalEvent => ({ ...base(), type: "run-started", protocolVersion: "1" }),
    runFinished: (): CanonicalEvent => ({ ...base(), type: "run-finished", finishReason: "stop" }),
    stepFinished: (stepId: string): CanonicalEvent => ({
      ...base(),
      type: "step-finished",
      stepId,
      finishReason: "stop",
    }),
    data: (name: string, data: unknown): CanonicalEvent => ({
      ...base(),
      type: "data",
      name,
      data: data as never,
    }),
    toolInputStart: (toolCallId: string, toolName: string): CanonicalEvent => ({
      ...base(),
      type: "tool-input-start",
      toolCallId,
      toolName,
    }),
    toolInputDelta: (toolCallId: string, inputTextDelta: string): CanonicalEvent => ({
      ...base(),
      type: "tool-input-delta",
      toolCallId,
      inputTextDelta,
    }),
    toolInputAvailable: (toolCallId: string, toolName: string, input: unknown): CanonicalEvent => ({
      ...base(),
      type: "tool-input-available",
      toolCallId,
      toolName,
      input: input as never,
    }),
    toolOutputAvailable: (
      toolCallId: string,
      content: unknown,
      toolName?: string,
    ): CanonicalEvent => ({
      ...base(),
      type: "tool-output-available",
      toolCallId,
      content: content as never,
      ...(toolName !== undefined ? { toolName } : {}),
    }),
    toolProgress: (toolCallId: string, data: unknown): CanonicalEvent => ({
      ...base(),
      type: "tool-progress",
      toolCallId,
      data: data as never,
    }),
    toolOutputError: (toolCallId: string, errorText: string): CanonicalEvent => ({
      ...base(),
      type: "tool-output-error",
      toolCallId,
      errorText,
    }),
    reasoningStart: (blockId: string): CanonicalEvent => ({
      ...base(),
      type: "reasoning-start",
      blockId,
    }),
    reasoningDelta: (blockId: string, delta: string): CanonicalEvent => ({
      ...base(),
      type: "reasoning-delta",
      blockId,
      delta,
    }),
    reasoningEnd: (blockId: string): CanonicalEvent => ({
      ...base(),
      type: "reasoning-end",
      blockId,
    }),
    reasoningEndSigned: (blockId: string): CanonicalEvent => ({
      ...base(),
      type: "reasoning-end",
      blockId,
      signature: "sig-1",
    }),
    approvalRequested: (toolCallId: string, input?: unknown): CanonicalEvent => ({
      ...base(),
      type: "tool-approval-requested",
      approvalId: `tool:${toolCallId}:approval`,
      toolCallId,
      name: "search",
      ...(input !== undefined ? { input: input as never } : {}),
    }),
    approvalResponded: (toolCallId: string, approved: boolean): CanonicalEvent => ({
      ...base(),
      type: "tool-approval-responded",
      approvalId: `tool:${toolCallId}:approval`,
      toolCallId,
      approved,
    }),
  };
}

function circularPayload(): Record<string, unknown> {
  const circular: Record<string, unknown> = {};
  circular["self"] = circular;
  return circular;
}

describe("translator sanitization paths (QA1-D11, QA2-D40)", () => {
  it("circular data event drops with a json-lossy-conversion warning", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.data("progress-note", circularPayload()),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("data");
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("circular tool progress data drops with a json-lossy-conversion warning", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolProgress("t-1", circularPayload()),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("tool-progress");
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("lossy tool input converts with a warning instead of failing", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputAvailable("t-1", "search", { score: Number.NaN }),
      b.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.input).toEqual({
      score: null,
    });
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("file output with a non-string mediaType terminalizes as tool-output-error", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputAvailable("t-1", "search", {}),
      b.toolOutputAvailable("t-1", [{ type: "file", file: { mediaType: 42 } }]),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-output-error");
    expect(intentTypes(intents)).not.toContain("tool-output-available");
  });

  it("file output with inline data and an S3 location passes sanitization", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputAvailable("t-1", "search", {}),
      b.toolOutputAvailable("t-1", [
        {
          type: "file",
          file: {
            mediaType: "text/plain",
            data: "aGVsbG8=",
            location: { kind: "s3", bucket: "artifacts", key: "out.txt" },
          },
        },
      ]),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-output-available");
    expect(warnings).toEqual([]);
  });

  it("fragments parsing to a non-JSON number fail finalization (1e999)", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputDelta("t-1", "1e999"),
      b.toolOutputAvailable("t-1", [{ type: "text", text: "done" }]),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-output-available");
  });
});

describe("translator approval and repair paths (QA2-D47/D48)", () => {
  it("approval request carrying a circular input for a new call terminalizes as input-error", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.approvalRequested("t-1", circularPayload()),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-input-available");
  });

  it("approval request carrying a circular input mid-stream terminalizes as input-error", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputDelta("t-1", '{"q":'),
      b.approvalRequested("t-1", circularPayload()),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).not.toContain("tool-input-available");
  });

  it("approval response with unparseable fragments drops with tool-input-unparseable", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputDelta("t-1", "{not json"),
      b.approvalResponded("t-1", true),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("tool-approval-responded");
    expect(warningCodes(warnings)).toContain("tool-input-unparseable");
  });

  it("tool name change at input-available forwards the event name with a warning", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputAvailable("t-1", "lookup", { q: "cats" }),
      b.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.toolName).toBe("lookup");
    const reconciled = warnings.find((warning) => warning.code === "tool-input-reconciled");
    expect(reconciled?.message).toContain("tool name changed");
  });

  it("output-available carrying an explicit toolName resolves against it", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputAvailable("t-1", "search", {}),
      b.toolOutputAvailable("t-1", [{ type: "text", text: "found" }], "search"),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("tool-output-available");
  });

  it("output while input streams finalizes from fragments under the call tool name", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputDelta("t-1", '{"q":"cats"}'),
      b.toolOutputAvailable("t-1", [{ type: "text", text: "found" }]),
      b.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.toolName).toBe("search");
    expect(available?.type === "tool-input-available" && available.input).toEqual({ q: "cats" });
    expect(intentTypes(intents)).toContain("tool-output-available");
  });

  it("output while input streams prefers the output event tool name when carried", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputDelta("t-1", '{"q":"cats"}'),
      b.toolOutputAvailable("t-1", [{ type: "text", text: "found" }], "lookup"),
      b.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.toolName).toBe("lookup");
    expect(warningCodes(warnings)).toContain("tool-input-reconciled");
  });

  it("output-error while input streams finalizes from fragments under the call tool name", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolInputDelta("t-1", '{"q":"cats"}'),
      b.toolOutputError("t-1", "search backend down"),
      b.runFinished(),
    ]);
    const available = intents.find((intent) => intent.type === "tool-input-available");
    expect(available?.type === "tool-input-available" && available.toolName).toBe("search");
    expect(intentTypes(intents)).toContain("tool-output-error");
  });

  it("output with no fragments streamed proceeds with an empty input and a warning", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.toolInputStart("t-1", "search"),
      b.toolOutputAvailable("t-1", [{ type: "text", text: "found" }]),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("tool-input-available");
    expect(intentTypes(intents)).toContain("tool-output-available");
    expect(warningCodes(warnings)).toContain("block-not-open");
  });

  it("empty reasoning delta on an open block drops silently", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.reasoningStart("r-1"),
      b.reasoningDelta("r-1", ""),
      b.reasoningDelta("r-1", "thinking"),
      b.reasoningEnd("r-1"),
      b.runFinished(),
    ]);
    const deltas = intents.filter((intent) => intent.type === "reasoning-delta");
    expect(deltas).toHaveLength(1);
    expect(warningCodes(warnings)).not.toContain("delta-without-start");
  });

  it("reasoning end with no delta and no signature closes silently", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.reasoningStart("r-1"),
      b.reasoningEnd("r-1"),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("reasoning-end");
    expect(warnings).toEqual([]);
  });

  it("signed reasoning end with no delta synthesizes start and end", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      b.runStarted(),
      b.reasoningStart("r-1"),
      b.reasoningEndSigned("r-1"),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("reasoning-start");
    expect(intentTypes(intents)).toContain("reasoning-end");
  });

  it("step-finish with no open step drops with a block-not-open warning", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.stepFinished("step-9"),
      b.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("step-finished");
    expect(warningCodes(warnings)).toContain("block-not-open");
  });
});
