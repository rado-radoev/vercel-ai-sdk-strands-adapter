import { describe, expect, it } from "vitest";
import { createTranslatorState } from "./state.js";
import { trackRunFinished, trackStepStarted } from "./step-tracker.js";

describe("step tracker defensive branches", () => {
  it("falls back to a synthesized step id when currentStepId is absent", () => {
    const state = {
      ...createTranslatorState(),
      phase: "running" as const,
      stepOpen: true,
      stepCounter: 3,
    };
    const finished = trackRunFinished(state, {
      runId: "run-1",
      sequence: 9,
      type: "run-finished",
      finishReason: "stop",
    });
    const stepFinish = finished.intents.find((intent) => intent.type === "step-finished");
    expect(stepFinish?.type === "step-finished" && stepFinish.stepId).toBe("step-3");

    const restarted = trackStepStarted(state, {
      runId: "run-1",
      sequence: 10,
      type: "step-started",
      stepId: "s-next",
    });
    const previousFinish = restarted.intents.find((intent) => intent.type === "step-finished");
    expect(previousFinish?.type === "step-finished" && previousFinish.stepId).toBe("step-3");
  });
});
