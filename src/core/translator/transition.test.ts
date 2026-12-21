import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../events.js";
import { createEventFactory } from "../../test-utils/events.js";
import { foldEvents, intentTypes, warningCodes } from "../../test-utils/translator.js";

describe("transition core: text pairing (SPEC §5.2)", () => {
  it("TC-T01: well-formed text stream passes through with step framing", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "hi"),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    expect(warnings).toEqual([]);
  });

  it("TC-T02: delta without start synthesizes the start with a warning", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textDelta("b-1", "hi"),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("text-start");
    expect(warningCodes(warnings)).toContain("delta-without-start");
  });

  it("TC-T03: end without open block is dropped with a warning", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("text-end");
    expect(warningCodes(warnings)).toContain("block-not-open");
  });

  it("TC-T04: run-finished closes open blocks and finishes the step", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "partial"),
      factory.runFinished(),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("text-end")).toBeGreaterThan(-1);
    expect(types.indexOf("text-end")).toBeLessThan(types.indexOf("run-finished"));
    expect(types).toContain("step-finished");
  });

  it("TC-T05: events after the terminal are dropped with a warning", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.runFinished(),
      factory.textDelta("b-1", "late"),
    ]);
    expect(intentTypes(intents)).not.toContain("text-delta");
    expect(warningCodes(warnings)).toContain("event-after-terminal");
  });

  it("TC-T13: empty deltas never emit a start; empty blocks vanish", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", ""),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("text-start");
    expect(intentTypes(intents)).not.toContain("text-delta");
  });

  it("TC-T14: id collision renames the later block with a warning", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "first"),
      factory.textEnd("b-1"),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "second"),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    const starts = intents.filter((intent) => intent.type === "text-start");
    expect(starts).toHaveLength(2);
    const second = starts[1];
    expect(second?.type === "text-start" && second.blockId).toBe("b-1-2");
    expect(warningCodes(warnings)).toContain("id-collision");
  });

  it("duplicate start before any delta warns and drops", () => {
    const factory = createEventFactory();
    const { warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "hi"),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("duplicate-block-start");
  });

  it("TC-T18: fail mode converts a violation into run-error", () => {
    const factory = createEventFactory();
    const { intents, state } = foldEvents(
      [factory.runStarted(), factory.textDelta("b-1", "orphan"), factory.runFinished()],
      { onProtocolViolation: "fail" },
    );
    expect(intentTypes(intents)).toContain("run-error");
    expect(intentTypes(intents)).not.toContain("text-start");
    expect(state.phase).toBe("error");
  });

  it("TC-T19: reasoning end with signature emits start+end without deltas", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.reasoningStart("r-1"),
      factory.reasoningEnd("r-1", { signature: "sig" }),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("reasoning-start");
    expect(intentTypes(intents)).toContain("reasoning-end");
  });

  it("TC-T20: run-error force-closes emitted blocks with truncation warnings", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "partial"),
      factory.runError(),
    ]);
    const types = intentTypes(intents);
    expect(types.indexOf("text-end")).toBeLessThan(types.indexOf("run-error"));
    expect(warningCodes(warnings)).toContain("text-truncated");
    expect(types).not.toContain("step-finished");
  });

  it("TC-T21: step-finished without an open step warns", () => {
    const factory = createEventFactory();
    const { warnings } = foldEvents([factory.runStarted(), factory.stepFinished()]);
    expect(warningCodes(warnings)).toContain("block-not-open");
  });

  it("content before run-started synthesizes run-started", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([factory.textDelta("b-1", "hi"), factory.runFinished()]);
    expect(intents[0]?.type).toBe("run-started");
  });

  it("raw events do not synthesize steps", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      { runId: "run-1", sequence: 99, type: "raw", dialect: "strands", payload: {} },
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("step-started");
  });
});

describe("transition core: step/run branches", () => {
  it("duplicate step-started closes the previous step with an error finish", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.stepStarted("s-1"),
      factory.textDelta("b-1", "hi"),
      factory.stepStarted("s-2"),
      factory.runFinished(),
    ]);
    const finishes = intents.filter((i) => i.type === "step-finished");
    expect(finishes.length).toBeGreaterThanOrEqual(1);
    expect(warningCodes(warnings)).toContain("duplicate-block-start");
  });

  it("duplicate run-started while running warns and drops", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.runStarted(),
      factory.runFinished(),
    ]);
    expect(intents.filter((i) => i.type === "run-started")).toHaveLength(1);
    expect(warningCodes(warnings)).toContain("duplicate-block-start");
  });

  it("run-aborted force-closes reasoning blocks with truncation warnings", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.reasoningStart("r-1"),
      factory.reasoningDelta("r-1", "thinking"),
      factory.runAborted(),
    ]);
    expect(intentTypes(intents)).toContain("reasoning-end");
    expect(warningCodes(warnings)).toContain("text-truncated");
  });

  it("fail mode also fails on step violations", () => {
    const factory = createEventFactory();
    const { intents, state } = foldEvents([factory.runStarted(), factory.stepFinished()], {
      onProtocolViolation: "fail",
    });
    expect(intentTypes(intents)).toContain("run-error");
    expect(state.phase).toBe("error");
  });

  it("reasoning delta without start synthesizes the start", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.reasoningDelta("r-1", "thinking"),
      factory.reasoningEnd("r-1"),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).toContain("reasoning-start");
    expect(warningCodes(warnings)).toContain("delta-without-start");
  });

  it("reasoning end without open block warns", () => {
    const factory = createEventFactory();
    const { warnings } = foldEvents([
      factory.runStarted(),
      factory.reasoningEnd("r-1"),
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("block-not-open");
  });
});

describe("transition: emitter mapping", () => {
  it("supports result-object and undefined emitter results", async () => {
    const { transition } = await import("./transition.js");
    const { createTranslatorState } = await import("./state.js");
    const factory = createEventFactory();
    const result = transition(createTranslatorState(), factory.textDelta("b-1", "hi"), (intent) => {
      if (intent.type === "run-started") {
        return undefined;
      }
      if (intent.type === "text-delta") {
        return { outputs: ["a", "b"], warnings: [] };
      }
      return { outputs: ["single"], warnings: [] };
    });
    expect(result.outputs).toContain("a");
    expect(result.outputs).toContain("b");
    expect(result.outputs).toContain("single");
  });

  it("TC-T26: emitter warnings aggregate after tracker warnings, in intent order", async () => {
    const { transition } = await import("./transition.js");
    const { createTranslatorState } = await import("./state.js");
    const factory = createEventFactory();
    // text-delta without start raises the tracker warning
    // delta-without-start; the emitter warns source-deduped on the
    // text-start intent and data-name-invalid on the text-delta intent.
    const result = transition(createTranslatorState(), factory.textDelta("b-1", "hi"), (intent) => {
      if (intent.type === "text-start") {
        return {
          outputs: [],
          warnings: [{ code: "source-deduped", message: "emitter: start" }],
        };
      }
      if (intent.type === "text-delta") {
        return {
          outputs: [],
          warnings: [{ code: "data-name-invalid", message: "emitter: delta" }],
        };
      }
      return undefined;
    });
    expect(warningCodes(result.warnings)).toEqual([
      "delta-without-start",
      "source-deduped",
      "data-name-invalid",
    ]);
  });

  it("warns on an unrecognized event type cast through the union", () => {
    const factory = createEventFactory();
    // Deliberately invalid event to exercise the defensive default branch.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- deliberately invalid fixture
    const bogus: CanonicalEvent = JSON.parse('{"runId":"run-1","sequence":5,"type":"mystery"}');
    const { warnings } = foldEvents([factory.runStarted(), bogus, factory.runFinished()]);
    expect(warningCodes(warnings)).toContain("unknown-event");
  });
});

describe("transition: pass-through content", () => {
  it("source, file, data, and interrupt events forward inside a step", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      {
        runId: "run-1",
        sequence: 10,
        type: "source",
        sourceId: "s-1",
        source: { kind: "url", url: "https://example.com" },
      },
      {
        runId: "run-1",
        sequence: 11,
        type: "file",
        file: { mediaType: "image/png", data: "aGk=" },
      },
      {
        runId: "run-1",
        sequence: 12,
        type: "interrupt-requested",
        interruptId: "i-1",
        name: "confirm",
      },
      factory.data("custom", { a: 1 }),
      factory.runFinished(),
    ]);
    const types = intentTypes(intents);
    expect(types).toContain("source");
    expect(types).toContain("file");
    expect(types).toContain("interrupt-requested");
    expect(types).toContain("data");
    expect(types).toContain("step-started");
  });

  it("reasoning duplicate start and id collision are handled", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.reasoningStart("r-1"),
      factory.reasoningStart("r-1"),
      factory.reasoningDelta("r-1", "think"),
      factory.reasoningEnd("r-1"),
      factory.reasoningStart("r-1"),
      factory.reasoningDelta("r-1", "again"),
      factory.reasoningEnd("r-1"),
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("duplicate-block-start");
    expect(warningCodes(warnings)).toContain("id-collision");
    const starts = intents.filter((i) => i.type === "reasoning-start");
    expect(starts).toHaveLength(2);
  });
});

describe("transition: reasoning multi-delta", () => {
  it("second reasoning delta does not re-emit the start", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.reasoningStart("r-1"),
      factory.reasoningDelta("r-1", "one "),
      factory.reasoningDelta("r-1", "two"),
      factory.reasoningEnd("r-1"),
      factory.runFinished(),
    ]);
    expect(intents.filter((i) => i.type === "reasoning-start")).toHaveLength(1);
    expect(intents.filter((i) => i.type === "reasoning-delta")).toHaveLength(2);
  });
});

describe("transition: text multi-delta", () => {
  it("second text delta does not re-emit the start", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "one "),
      factory.textDelta("b-1", "two"),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(intents.filter((i) => i.type === "text-start")).toHaveLength(1);
    expect(intents.filter((i) => i.type === "text-delta")).toHaveLength(2);
  });
});

describe("transition: B1 rulings (QA2-D15/D47/D52/D53)", () => {
  it("empty delta without an open block warns and creates nothing (D53)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textDelta("b-1", ""),
      factory.runFinished(),
    ]);
    expect(intentTypes(intents)).not.toContain("text-start");
    expect(intentTypes(intents)).not.toContain("text-delta");
    expect(warningCodes(warnings)).toContain("delta-without-start");
  });

  it("empty delta on an open block is a silent no-op (D53)", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", ""),
      factory.textDelta("b-1", "hi"),
      factory.textEnd("b-1"),
      factory.runFinished(),
    ]);
    expect(intents.filter((i) => i.type === "text-delta")).toHaveLength(1);
    expect(warningCodes(warnings)).not.toContain("delta-without-start");
  });

  it("step finish with a mismatched id closes the open step with a warning", () => {
    const factory = createEventFactory();
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "hi"),
      {
        runId: "run-1",
        sequence: 50,
        type: "step-finished",
        stepId: "step-99",
        finishReason: "stop",
      },
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("step-id-mismatch");
    const finish = intents.find((i) => i.type === "step-finished");
    expect(finish?.type === "step-finished" && finish.stepId).toBe("step-1");
  });

  it("a foreign runId warns and restamps onto the run", () => {
    const factory = createEventFactory();
    const foreign = { ...factory.textDelta("b-1", "hi"), runId: "run-other" };
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      foreign,
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("event-restamped");
    expect(warningCodes(warnings)).not.toContain("unknown-event");
    const delta = intents.find((i) => i.type === "text-delta");
    expect(delta?.runId).toBe("run-1");
  });

  it("a regressed sequence warns and restamps monotonically", () => {
    const factory = createEventFactory();
    const regressed = { ...factory.textDelta("b-1", "hi"), sequence: 0 };
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      factory.textStart("b-1"),
      regressed,
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("event-restamped");
    expect(warningCodes(warnings)).not.toContain("unknown-event");
    const sequences = intents.map((i) => i.sequence);
    const sorted = [...sequences].sort((a, b) => a - b);
    expect(sequences).toEqual(sorted);
  });

  it("an unknown tool-* variant warns instead of crashing (D52)", () => {
    const factory = createEventFactory();
    const unknown = {
      runId: "run-1",
      sequence: 60,
      type: "tool-teleported",
      toolCallId: "t-1",
    } as unknown as CanonicalEvent;
    const { intents, warnings } = foldEvents([
      factory.runStarted(),
      unknown,
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("unknown-event");
    expect(intentTypes(intents)).toContain("run-finished");
  });

  it("fail mode closes streaming tool calls, not just blocks (D15)", () => {
    const factory = createEventFactory();
    const { intents } = foldEvents(
      [
        factory.runStarted(),
        factory.toolInputStart("t-1", "search"),
        factory.toolInputDelta("t-1", "{"),
        factory.textEnd("b-ghost"),
        factory.runFinished(),
      ],
      { onProtocolViolation: "fail" },
    );
    expect(intentTypes(intents)).toContain("tool-input-error");
    expect(intentTypes(intents)).toContain("run-error");
  });
});
