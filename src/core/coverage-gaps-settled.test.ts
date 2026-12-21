/**
 * Coverage-gap test for the settled-outcome guard in `foldEvent`
 * (SPEC §3.6): once a terminal event settles the outcome, an event
 * that was already in flight must be ignored rather than folded.
 *
 * The sequential accumulation loop normally breaks before pulling
 * another event, so this file wraps the accumulation state so the
 * outcome reads as unsettled for exactly the loop's post-fold check —
 * modeling a settlement racing an in-flight pull — and asserts the
 * in-flight event changes neither messages nor outcome.
 */

import { describe, expect, it, vi } from "vitest";

import { accumulateMessage } from "./accumulate.js";
import type { CanonicalEvent } from "./events.js";
import type { RunOutcome } from "./ports.js";
import type { AdapterWarning } from "./warnings.js";
import { createEventFactory } from "../test-utils/events.js";
import type * as StateModuleNamespace from "./accumulate-state.js";

type StateModule = typeof StateModuleNamespace;

vi.mock("./accumulate-state.js", async (importOriginal) => {
  const original = await importOriginal<StateModule>();
  return {
    ...original,
    createAccumulationState: (warn?: (warning: AdapterWarning) => void) => {
      const state = original.createAccumulationState(warn);
      let stored: RunOutcome | undefined;
      let lieOnce = false;
      Object.defineProperty(state, "outcome", {
        get: () => {
          if (lieOnce) {
            lieOnce = false;
            return undefined;
          }
          return stored;
        },
        set: (value: RunOutcome | undefined) => {
          stored = value;
          if (value !== undefined) {
            lieOnce = true;
          }
        },
        enumerable: true,
        configurable: true,
      });
      return state;
    },
  };
});

function countingStream(events: readonly CanonicalEvent[]): {
  stream: AsyncIterable<CanonicalEvent>;
  pulls: () => number;
  returned: () => boolean;
} {
  let pullCount = 0;
  let returnedFlag = false;
  const stream: AsyncIterable<CanonicalEvent> = {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next: async (): Promise<IteratorResult<CanonicalEvent>> => {
          pullCount += 1;
          const value = events[index];
          index += 1;
          if (value === undefined) {
            return { done: true, value: undefined };
          }
          return { done: false, value };
        },
        return: async () => {
          returnedFlag = true;
          return { done: true, value: undefined };
        },
      };
    },
  };
  return { stream, pulls: () => pullCount, returned: () => returnedFlag };
}

describe("accumulate: settled-outcome guard", () => {
  it("accumulate: an event in flight when the outcome settles is ignored", async () => {
    const factory = createEventFactory();
    const { stream, pulls, returned } = countingStream([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "kept"),
      factory.textEnd("b1"),
      factory.runFinished(),
      factory.textDelta("b2", "late"),
      factory.runFinished(),
    ]);
    const { messages, outcome } = await accumulateMessage(stream);
    expect(outcome).toMatchObject({ status: "completed", finishReason: "stop" });
    const texts = messages.flatMap((message) =>
      message.parts.filter((part) => part.type === "text").map((part) => part.text),
    );
    expect(texts).toEqual(["kept"]);
    expect(pulls()).toBe(6);
    expect(returned()).toBe(true);
  });

  it("accumulate: a stream ending right at the terminal still settles completed", async () => {
    const factory = createEventFactory();
    const { stream, pulls } = countingStream([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "kept"),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    const { messages, outcome } = await accumulateMessage(stream);
    expect(outcome).toMatchObject({ status: "completed", finishReason: "stop" });
    const texts = messages.flatMap((message) =>
      message.parts.filter((part) => part.type === "text").map((part) => part.text),
    );
    expect(texts).toEqual(["kept"]);
    expect(pulls()).toBe(6);
  });
});
