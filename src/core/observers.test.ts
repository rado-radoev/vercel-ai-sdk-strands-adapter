import { describe, expect, it } from "vitest";
import { ProtocolViolationError } from "./errors.js";
import { createObserverRunner } from "./observers.js";
import { createEventFactory } from "../test-utils/events.js";

describe("createObserverRunner", () => {
  it("TC-W06: dispatches hooks and settle awaits outstanding promises", async () => {
    const factory = createEventFactory();
    const seen: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner = createObserverRunner({
      onRunStarted: () => {
        seen.push("started");
      },
      onEvent: async () => {
        await gate;
        seen.push("event");
      },
      onFinish: () => {
        seen.push("finish");
      },
    });
    const started = factory.runStarted();
    if (started.type !== "run-started") {
      throw new Error("factory shape");
    }
    runner.runStarted(started);
    runner.event(factory.textDelta("b", "x"));
    runner.finish({ status: "completed", finishReason: "stop" });
    release?.();
    await runner.settle();
    expect(seen).toContain("started");
    expect(seen).toContain("event");
    expect(seen).toContain("finish");
  });

  it("TC-W07: observer throws become ObserverError via onError, never propagate", async () => {
    const factory = createEventFactory();
    const errors: string[] = [];
    const runner = createObserverRunner({
      onEvent: () => {
        throw new Error("observer broke");
      },
      onError: (error) => {
        errors.push(error.code);
      },
    });
    runner.event(factory.textDelta("b", "x"));
    await runner.settle();
    expect(errors).toEqual(["observer"]);
  });

  it("onError failures are swallowed", async () => {
    const runner = createObserverRunner({
      onError: () => {
        throw new Error("error handler broke");
      },
    });
    runner.error(new ProtocolViolationError("x"));
    await expect(runner.settle()).resolves.toBeUndefined();
  });

  it("works with no observers at all", async () => {
    const factory = createEventFactory();
    const runner = createObserverRunner();
    runner.event(factory.textDelta("b", "x"));
    runner.warning({ code: "unknown-event", message: "x" });
    await expect(runner.settle()).resolves.toBeUndefined();
  });
});
