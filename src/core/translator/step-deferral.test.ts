import { describe, expect, it } from "vitest";
import type {
  CanonicalEvent,
  CanonicalFinishReason,
  StepFinishedEvent,
  TokenUsage,
} from "../events.js";
import { foldEvents, intentTypes, warningCodes } from "../../test-utils/translator.js";

/**
 * ADR-033 UI step deferral (ARCH-CONSULT-INTEGRATION §2): canonical
 * `step-finished(tool-calls)` precedes tool execution, but the emitted
 * step finish follows the step's tool outputs.
 */
function makeBuilder() {
  let sequence = 0;
  const base = (): { runId: string; sequence: number } => ({
    runId: "run-1",
    sequence: sequence++,
  });
  return {
    runStarted: (): CanonicalEvent => ({ ...base(), type: "run-started", protocolVersion: "1" }),
    stepStarted: (stepId: string): CanonicalEvent => ({ ...base(), type: "step-started", stepId }),
    stepFinished: (
      stepId: string,
      finishReason: CanonicalFinishReason,
      usage?: TokenUsage,
    ): CanonicalEvent => ({
      ...base(),
      type: "step-finished",
      stepId,
      finishReason,
      ...(usage !== undefined ? { usage } : {}),
    }),
    textStart: (blockId: string): CanonicalEvent => ({ ...base(), type: "text-start", blockId }),
    textDelta: (blockId: string, delta: string): CanonicalEvent => ({
      ...base(),
      type: "text-delta",
      blockId,
      delta,
    }),
    textEnd: (blockId: string): CanonicalEvent => ({ ...base(), type: "text-end", blockId }),
    toolInputStart: (toolCallId: string, toolName: string): CanonicalEvent => ({
      ...base(),
      type: "tool-input-start",
      toolCallId,
      toolName,
      providerExecuted: true,
    }),
    toolInputDelta: (toolCallId: string, inputTextDelta: string): CanonicalEvent => ({
      ...base(),
      type: "tool-input-delta",
      toolCallId,
      inputTextDelta,
    }),
    toolInputAvailable: (toolCallId: string, toolName: string): CanonicalEvent => ({
      ...base(),
      type: "tool-input-available",
      toolCallId,
      toolName,
      input: {},
      providerExecuted: true,
    }),
    toolOutputAvailable: (
      toolCallId: string,
      text: string,
      options?: { preliminary?: boolean; toolName?: string },
    ): CanonicalEvent => ({
      ...base(),
      type: "tool-output-available",
      toolCallId,
      content: [{ type: "text", text }],
      ...(options?.preliminary === true ? { preliminary: true } : {}),
      ...(options?.toolName !== undefined ? { toolName: options.toolName } : {}),
    }),
    toolOutputError: (toolCallId: string, errorText: string): CanonicalEvent => ({
      ...base(),
      type: "tool-output-error",
      toolCallId,
      errorText,
    }),
    toolOutputDenied: (toolCallId: string): CanonicalEvent => ({
      ...base(),
      type: "tool-output-denied",
      toolCallId,
      reason: "denied",
    }),
    toolInputError: (toolCallId: string, toolName: string): CanonicalEvent => ({
      ...base(),
      type: "tool-input-error",
      toolCallId,
      toolName,
      inputText: "",
      error: {
        name: "ToolInputParseError",
        code: "tool-input-parse",
        message: "bad input",
        retryable: false,
      },
    }),
    toolProgress: (toolCallId: string): CanonicalEvent => ({
      ...base(),
      type: "tool-progress",
      toolCallId,
      data: { pct: 40 },
    }),
    approvalRequested: (toolCallId: string): CanonicalEvent => ({
      ...base(),
      type: "tool-approval-requested",
      approvalId: `tool:${toolCallId}:approval`,
      toolCallId,
    }),
    approvalResponded: (toolCallId: string, approved: boolean): CanonicalEvent => ({
      ...base(),
      type: "tool-approval-responded",
      approvalId: `tool:${toolCallId}:approval`,
      toolCallId,
      approved,
      ...(approved ? {} : { reason: "no" }),
    }),
    runFinished: (finishReason: CanonicalFinishReason): CanonicalEvent => ({
      ...base(),
      type: "run-finished",
      finishReason,
    }),
    runError: (): CanonicalEvent => ({
      ...base(),
      type: "run-error",
      error: { name: "AdapterError", code: "unknown", message: "boom", retryable: false },
    }),
    runAborted: (): CanonicalEvent => ({ ...base(), type: "run-aborted" }),
  };
}

type Builder = ReturnType<typeof makeBuilder>;

function stepFinishes(intents: readonly CanonicalEvent[]): StepFinishedEvent[] {
  return intents.filter((intent): intent is StepFinishedEvent => intent.type === "step-finished");
}

function indexOfType(intents: readonly CanonicalEvent[], type: string): number {
  return intentTypes(intents).indexOf(type);
}

/** Events through the deferring step-finished(tool-calls) for call t1. */
function deferredPrefix(b: Builder, usage?: TokenUsage): CanonicalEvent[] {
  return [
    b.runStarted(),
    b.stepStarted("step-1"),
    b.toolInputStart("t1", "calc"),
    b.toolInputAvailable("t1", "calc"),
    b.stepFinished("step-1", "tool-calls", usage),
  ];
}

describe("ADR-033 deferral: flush on settle", () => {
  it("defers step-finished(tool-calls) until the pending call settles; usage preserved", () => {
    const b = makeBuilder();
    const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };
    const prefix = deferredPrefix(b, usage);
    const atDefer = foldEvents(prefix);
    expect(atDefer.state.deferredStepFinish).toEqual({
      stepId: "step-1",
      finishReason: "tool-calls",
      usage,
    });
    expect(atDefer.state.pendingToolCallIds).toEqual(new Set(["t1"]));
    expect(atDefer.state.stepOpen).toBe(true);
    expect(intentTypes(atDefer.intents)).not.toContain("step-finished");

    const { intents, warnings } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "8"),
      b.stepStarted("step-2"),
      b.textStart("b1"),
      b.textDelta("b1", "The answer is 8."),
      b.textEnd("b1"),
      b.stepFinished("step-2", "stop"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-output-available")).toBeLessThan(types.indexOf("step-finished"));
    expect(types.indexOf("step-finished")).toBeLessThan(types.lastIndexOf("step-started"));
    expect(types.filter((type) => type === "step-started")).toHaveLength(2);
    const finishes = stepFinishes(intents);
    expect(finishes).toHaveLength(2);
    expect(finishes[0]).toMatchObject({ stepId: "step-1", finishReason: "tool-calls", usage });
    expect(finishes[1]).toMatchObject({ stepId: "step-2", finishReason: "stop" });
    expect(warnings).toEqual([]);
  });

  it("tolerant inbound (output before step-finished) yields the same intent order", () => {
    const build = (outputFirst: boolean): CanonicalEvent[] => {
      const b = makeBuilder();
      const output = b.toolOutputAvailable("t1", "8");
      const finish = b.stepFinished("step-1", "tool-calls");
      return [
        b.runStarted(),
        b.stepStarted("step-1"),
        b.toolInputStart("t1", "calc"),
        b.toolInputAvailable("t1", "calc"),
        ...(outputFirst ? [output, finish] : [finish, output]),
        b.stepStarted("step-2"),
        b.textDelta("b1", "done"),
        b.stepFinished("step-2", "stop"),
        b.runFinished("stop"),
      ];
    };
    const tolerant = foldEvents(build(true));
    const canonical = foldEvents(build(false));
    expect(intentTypes(tolerant.intents)).toEqual(intentTypes(canonical.intents));
    expect(tolerant.state.deferredStepFinish).toBeUndefined();
  });

  it("multi-tool (F05): finish flushes only after the last output", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [
      b.runStarted(),
      b.stepStarted("step-1"),
      b.toolInputStart("t1", "calc"),
      b.toolInputAvailable("t1", "calc"),
      b.toolInputStart("t2", "calc"),
      b.toolInputAvailable("t2", "calc"),
      b.stepFinished("step-1", "tool-calls"),
      b.toolOutputAvailable("t2", "second"),
    ];
    const midway = foldEvents(prefix);
    expect(midway.state.deferredStepFinish?.stepId).toBe("step-1");
    expect(midway.state.pendingToolCallIds).toEqual(new Set(["t1"]));
    expect(intentTypes(midway.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "first"),
      b.stepStarted("step-2"),
      b.textDelta("b1", "both done"),
      b.stepFinished("step-2", "stop"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.lastIndexOf("tool-output-available")).toBeLessThan(types.indexOf("step-finished"));
    const finishes = stepFinishes(intents);
    expect(finishes[0]).toMatchObject({ stepId: "step-1", finishReason: "tool-calls" });
    expect(finishes[0]?.usage).toBeUndefined();
  });

  it("output-error settles and flushes", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      ...deferredPrefix(b),
      b.toolOutputError("t1", "division by zero"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-output-error")).toBeLessThan(types.indexOf("step-finished"));
    expect(stepFinishes(intents)[0]).toMatchObject({ finishReason: "tool-calls" });
  });

  it("output-denied settles and flushes", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      ...deferredPrefix(b),
      b.toolOutputDenied("t1"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-output-denied")).toBeLessThan(types.indexOf("step-finished"));
  });

  it("input-error during deferral settles and flushes", () => {
    const b = makeBuilder();
    const { intents, state } = foldEvents([
      ...deferredPrefix(b),
      b.toolInputError("t1", "calc"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-input-error")).toBeLessThan(types.indexOf("step-finished"));
    expect(state.pendingToolCallIds.size).toBe(0);
  });

  it("preliminary output does not settle; the final output flushes", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [
      ...deferredPrefix(b),
      b.toolOutputAvailable("t1", "draft", { preliminary: true }),
    ];
    const midway = foldEvents(prefix);
    expect(midway.state.deferredStepFinish).toBeDefined();
    expect(intentTypes(midway.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "final"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.lastIndexOf("tool-output-available")).toBeLessThan(types.indexOf("step-finished"));
  });

  it("flush closes blocks and streaming inputs opened during the deferral", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      ...deferredPrefix(b),
      b.textStart("b1"),
      b.textDelta("b1", "meanwhile"),
      b.toolInputStart("t2", "calc"),
      b.toolInputDelta("t2", '{"q":'),
      b.toolOutputAvailable("t1", "8"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    const output = types.indexOf("tool-output-available");
    expect(output).toBeLessThan(types.indexOf("text-end"));
    expect(types.indexOf("text-end")).toBeLessThan(types.indexOf("tool-input-error"));
    expect(types.indexOf("tool-input-error")).toBeLessThan(types.indexOf("step-finished"));
    expect(warningCodes(warnings)).toContain("incomplete-tool-call-dropped");
  });

  it("blocks open at defer time close immediately, before tool outputs", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [
      b.runStarted(),
      b.stepStarted("step-1"),
      b.textStart("b1"),
      b.textDelta("b1", "hi"),
      b.toolInputStart("t1", "calc"),
      b.toolInputAvailable("t1", "calc"),
      b.stepFinished("step-1", "tool-calls"),
    ];
    const atDefer = foldEvents(prefix);
    expect(intentTypes(atDefer.intents)).toContain("text-end");
    expect(intentTypes(atDefer.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "8"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("text-end")).toBeLessThan(types.indexOf("tool-output-available"));
    expect(types.indexOf("tool-output-available")).toBeLessThan(types.indexOf("step-finished"));
  });
});

describe("ADR-033 deferral: non-settling tool events", () => {
  it("tool-progress emits inside the step without settling", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [...deferredPrefix(b), b.toolProgress("t1")];
    const midway = foldEvents(prefix);
    expect(midway.state.deferredStepFinish).toBeDefined();
    expect(intentTypes(midway.intents)).toContain("tool-progress");
    expect(intentTypes(midway.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "8"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-progress")).toBeLessThan(types.indexOf("step-finished"));
  });

  it("approval-requested does not settle; run-finished(interrupted) flushes (F15)", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [...deferredPrefix(b), b.approvalRequested("t1")];
    const midway = foldEvents(prefix);
    expect(midway.state.deferredStepFinish).toBeDefined();
    expect(midway.state.pendingToolCallIds).toEqual(new Set(["t1"]));
    expect(intentTypes(midway.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([...prefix, b.runFinished("interrupted")]);
    const types = intentTypes(intents);
    expect(types.indexOf("tool-approval-requested")).toBeLessThan(types.indexOf("step-finished"));
    expect(types.indexOf("step-finished")).toBeLessThan(types.indexOf("run-finished"));
    expect(stepFinishes(intents)[0]).toMatchObject({ finishReason: "tool-calls" });
  });

  it("approval denial settles and flushes immediately after the denied output", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([
      ...deferredPrefix(b),
      b.approvalRequested("t1"),
      b.approvalResponded("t1", false),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("step-finished")).toBe(types.indexOf("tool-output-denied") + 1);
  });

  it("approval approval does not settle; the later output flushes", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [
      ...deferredPrefix(b),
      b.approvalRequested("t1"),
      b.approvalResponded("t1", true),
    ];
    const midway = foldEvents(prefix);
    expect(midway.state.deferredStepFinish).toBeDefined();
    expect(intentTypes(midway.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "8"),
      b.runFinished("stop"),
    ]);
    expect(indexOfType(intents, "tool-output-available")).toBeLessThan(
      indexOfType(intents, "step-finished"),
    );
  });

  it("unknown output during deferral emits inside the open step, no synthesized step", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [
      ...deferredPrefix(b),
      b.toolOutputAvailable("t-ghost", "boo", { toolName: "calc" }),
    ];
    const midway = foldEvents(prefix);
    expect(midway.state.deferredStepFinish).toBeDefined();
    expect(midway.state.pendingToolCallIds).toEqual(new Set(["t1"]));
    expect(intentTypes(midway.intents).filter((type) => type === "step-started")).toHaveLength(1);
    expect(intentTypes(midway.intents)).not.toContain("step-finished");

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "8"),
      b.runFinished("stop"),
    ]);
    expect(intentTypes(intents).filter((type) => type === "step-started")).toHaveLength(1);
    expect(stepFinishes(intents)).toHaveLength(1);
  });
});

describe("ADR-033 deferral: step and terminal flush rules", () => {
  it("flushes before the next step-started when outputs never arrive", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      ...deferredPrefix(b),
      b.stepStarted("step-2"),
      b.textDelta("b1", "next"),
      b.stepFinished("step-2", "stop"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("step-finished")).toBe(types.lastIndexOf("step-started") - 1);
    expect(stepFinishes(intents)[0]).toMatchObject({
      stepId: "step-1",
      finishReason: "tool-calls",
    });
    expect(warningCodes(warnings)).not.toContain("duplicate-block-start");
  });

  it("flushes at run-finished as tool-calls (pending client tool)", () => {
    const b = makeBuilder();
    const { intents } = foldEvents([...deferredPrefix(b), b.runFinished("tool-calls")]);
    const types = intentTypes(intents);
    expect(types.indexOf("step-finished")).toBe(types.indexOf("run-finished") - 1);
    expect(stepFinishes(intents)[0]).toMatchObject({ finishReason: "tool-calls" });
  });

  it("run-error during deferral flushes as step-finished{error} (F12)", () => {
    const b = makeBuilder();
    const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };
    const { intents, state } = foldEvents([...deferredPrefix(b, usage), b.runError()]);
    const types = intentTypes(intents);
    expect(types.indexOf("step-finished")).toBe(types.indexOf("run-error") - 1);
    expect(stepFinishes(intents)[0]).toMatchObject({
      stepId: "step-1",
      finishReason: "error",
      usage,
    });
    expect(state.phase).toBe("error");
    expect(state.deferredStepFinish).toBeUndefined();
  });

  it("run-aborted during deferral does not flush (F14)", () => {
    const b = makeBuilder();
    const { intents, state } = foldEvents([...deferredPrefix(b), b.runAborted()]);
    expect(intentTypes(intents)).not.toContain("step-finished");
    expect(intentTypes(intents).at(-1)).toBe("run-aborted");
    expect(state.phase).toBe("aborted");
    expect(state.deferredStepFinish).toBeUndefined();
    expect(state.pendingToolCallIds.size).toBe(0);
  });

  it("second step-finished during deferral flushes once and drops the duplicate", () => {
    const b = makeBuilder();
    const { intents, warnings, state } = foldEvents([
      ...deferredPrefix(b),
      b.stepFinished("step-1", "stop"),
      b.runFinished("stop"),
    ]);
    expect(stepFinishes(intents)).toHaveLength(1);
    expect(stepFinishes(intents)[0]).toMatchObject({ finishReason: "tool-calls" });
    expect(warningCodes(warnings)).toContain("block-not-open");
    expect(state.stepOpen).toBe(false);
  });

  it("step-finished(stop) with an unsettled call finishes immediately; later output synthesizes a step", () => {
    const b = makeBuilder();
    const prefix: CanonicalEvent[] = [
      b.runStarted(),
      b.stepStarted("step-1"),
      b.toolInputStart("t1", "calc"),
      b.toolInputAvailable("t1", "calc"),
      b.stepFinished("step-1", "stop"),
    ];
    const atFinish = foldEvents(prefix);
    expect(atFinish.state.deferredStepFinish).toBeUndefined();
    expect(atFinish.state.stepOpen).toBe(false);
    expect(atFinish.state.pendingToolCallIds.size).toBe(0);

    const { intents } = foldEvents([
      ...prefix,
      b.toolOutputAvailable("t1", "8"),
      b.runFinished("stop"),
    ]);
    const types = intentTypes(intents);
    expect(types.filter((type) => type === "step-started")).toHaveLength(2);
    expect(types.lastIndexOf("step-started")).toBeLessThan(types.indexOf("tool-output-available"));
  });

  it("two tool rounds defer and flush independently (F07)", () => {
    const b = makeBuilder();
    const { intents, warnings } = foldEvents([
      b.runStarted(),
      b.stepStarted("step-1"),
      b.toolInputStart("t1", "calc"),
      b.toolInputAvailable("t1", "calc"),
      b.stepFinished("step-1", "tool-calls"),
      b.toolOutputAvailable("t1", "8"),
      b.stepStarted("step-2"),
      b.toolInputStart("t2", "calc"),
      b.toolInputAvailable("t2", "calc"),
      b.stepFinished("step-2", "tool-calls"),
      b.toolOutputAvailable("t2", "9"),
      b.stepStarted("step-3"),
      b.textStart("b1"),
      b.textDelta("b1", "8 and 9"),
      b.textEnd("b1"),
      b.stepFinished("step-3", "stop"),
      b.runFinished("stop"),
    ]);
    expect(intentTypes(intents)).toEqual([
      "run-started",
      "step-started",
      "tool-input-start",
      "tool-input-available",
      "tool-output-available",
      "step-finished",
      "step-started",
      "tool-input-start",
      "tool-input-available",
      "tool-output-available",
      "step-finished",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    expect(warnings).toEqual([]);
  });

  it("fail mode: a violation during deferral flushes step-finished{error} before run-error", () => {
    const b = makeBuilder();
    const { intents, state } = foldEvents(
      [
        ...deferredPrefix(b),
        b.toolInputStart("t2", "calc"),
        b.toolInputDelta("t2", '{"q":"x"}'),
        b.toolOutputAvailable("t2", "late"),
        b.runFinished("stop"),
      ],
      { onProtocolViolation: "fail" },
    );
    const types = intentTypes(intents);
    expect(types).not.toContain("tool-output-available");
    expect(types.indexOf("step-finished")).toBe(types.indexOf("run-error") - 1);
    expect(stepFinishes(intents)[0]).toMatchObject({ finishReason: "error" });
    expect(state.phase).toBe("error");
  });
});
