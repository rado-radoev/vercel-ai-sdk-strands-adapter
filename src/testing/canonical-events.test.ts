import { describe, expect, it } from "vitest";

import { isCanonicalEvent } from "../core/event-guards.js";
import { canonicalTextRun, createCanonicalEventFactory } from "./canonical-events.js";

describe("createCanonicalEventFactory", () => {
  it("stamps run id and gapless sequences", () => {
    const factory = createCanonicalEventFactory({ runId: "run-x" });
    const started = factory.runStarted({ messageId: "msg-1" });
    const step = factory.stepStarted();
    expect(started).toMatchObject({ runId: "run-x", sequence: 0, type: "run-started" });
    expect(step).toMatchObject({ runId: "run-x", sequence: 1, type: "step-started" });
  });

  it("produces events the canonical guard accepts", () => {
    const factory = createCanonicalEventFactory();
    const events = [
      factory.runStarted(),
      factory.stepStarted(),
      factory.reasoningStart("rsn-1"),
      factory.reasoningDelta("rsn-1", "thinking"),
      factory.reasoningEnd("rsn-1", { signature: "sig" }),
      factory.textStart("text-0"),
      factory.textDelta("text-0", "hi"),
      factory.textEnd("text-0"),
      factory.toolInputStart("tooluse_1", "calculator", { providerExecuted: true }),
      factory.toolInputDelta("tooluse_1", '{"a":5}'),
      factory.toolInputAvailable("tooluse_1", "calculator", { a: 5 }, { providerExecuted: true }),
      factory.toolOutputAvailable("tooluse_1", [{ type: "text", text: "8" }]),
      factory.toolOutputError("tooluse_2", "failed"),
      factory.toolApprovalRequested("tool:tooluse_3:approval", "tooluse_3", {
        interruptId: "tool:tooluse_3:approval",
      }),
      factory.source("src-1", { kind: "url", url: "https://example.com" }),
      factory.data("metrics", { tokens: 3 }, { id: "m-1", transient: true }),
      factory.stepFinished({ usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }),
      factory.runFinished(),
    ];
    for (const event of events) {
      expect(isCanonicalEvent(event)).toBe(true);
    }
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
  });

  it("omits optional fields when not provided", () => {
    const factory = createCanonicalEventFactory();
    expect(factory.runStarted()).not.toHaveProperty("messageId");
    expect(factory.runAborted()).not.toHaveProperty("reason");
    expect(factory.runAborted("user stopped")).toMatchObject({ reason: "user stopped" });
    expect(factory.runError()).toMatchObject({
      type: "run-error",
      error: { message: "boom" },
    });
    expect(factory.textEnd("text-0")).not.toHaveProperty("citations");
    expect(factory.data("metrics", 1)).not.toHaveProperty("transient");
  });
});

describe("canonicalTextRun", () => {
  it("builds a well-formed single-step text run", () => {
    const events = canonicalTextRun(["Hel", "lo"], { messageId: "msg-1" });
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    for (const event of events) {
      expect(isCanonicalEvent(event)).toBe(true);
    }
  });

  it("carries usage onto step and run finish when provided", () => {
    const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
    const events = canonicalTextRun(["hi"], { usage });
    const finished = events.at(-1);
    expect(finished).toMatchObject({ type: "run-finished", usage });
  });
});
