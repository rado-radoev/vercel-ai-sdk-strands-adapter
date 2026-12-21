import { describe, expect, it } from "vitest";
import { AdapterInvariantError, resolveLiveAdapterError } from "../errors.js";
import type { CanonicalEvent } from "../events.js";
import type { RunOutcome } from "../ports.js";
import { createEventFactory, iterate } from "../../test-utils/events.js";
import { identityEmit } from "../../test-utils/translator.js";
import { driveTranslator } from "./driver.js";

async function runDriver(
  events: AsyncIterable<CanonicalEvent>,
  options?: Parameters<typeof driveTranslator>[2],
): Promise<{ outputs: CanonicalEvent[]; outcome: RunOutcome }> {
  const generator = driveTranslator(events, identityEmit, options);
  const outputs: CanonicalEvent[] = [];
  let result = await generator.next();
  while (result.done !== true) {
    outputs.push(result.value);
    result = await generator.next();
  }
  return { outputs, outcome: result.value };
}

describe("driveTranslator (SPEC §5.5)", () => {
  it("completes a well-formed run and returns the outcome", async () => {
    const factory = createEventFactory();
    const { outputs, outcome } = await runDriver(
      iterate([factory.runStarted(), factory.textDelta("b", "hi"), factory.runFinished()]),
    );
    expect(outputs.map((output) => output.type)).toContain("run-finished");
    expect(outcome.status).toBe("completed");
  });

  it("TC-T24: pulls upstream lazily (backpressure)", async () => {
    const factory = createEventFactory();
    let pulls = 0;
    async function* source(): AsyncGenerator<CanonicalEvent> {
      pulls += 1;
      yield factory.runStarted();
      pulls += 1;
      yield factory.textDelta("b", "hi");
      pulls += 1;
      yield factory.runFinished();
    }
    const generator = driveTranslator(source(), identityEmit);
    const first = await generator.next();
    expect(first.done).toBe(false);
    expect(pulls).toBeLessThanOrEqual(2);
    await generator.return({ status: "aborted" });
  });

  it("a pre-aborted signal settles as aborted with zero upstream pulls", async () => {
    let pulls = 0;
    async function* source(): AsyncGenerator<CanonicalEvent> {
      pulls += 1;
      yield createEventFactory().runStarted();
    }
    const controller = new AbortController();
    controller.abort();
    const { outcome } = await runDriver(source(), { signal: controller.signal });
    expect(outcome.status).toBe("aborted");
    expect(pulls).toBe(0);
  });

  it("upstream throws become run-error", async () => {
    const factory = createEventFactory();
    async function* source(): AsyncGenerator<CanonicalEvent> {
      yield factory.runStarted();
      throw new Error("upstream broke");
    }
    const { outputs, outcome } = await runDriver(source());
    expect(outputs.map((output) => output.type)).toContain("run-error");
    expect(outcome.status).toBe("error");
    expect(outcome.error?.message).toBe("An upstream error occurred.");
    const live = outcome.error === undefined ? undefined : resolveLiveAdapterError(outcome.error);
    expect(live?.cause).toBeInstanceOf(Error);
    expect((live?.cause as Error).message).toBe("upstream broke");
  });

  it("upstream abort-shaped throws settle as aborted", async () => {
    const factory = createEventFactory();
    async function* source(): AsyncGenerator<CanonicalEvent> {
      yield factory.runStarted();
      throw new DOMException("x", "AbortError");
    }
    const { outcome } = await runDriver(source());
    expect(outcome.status).toBe("aborted");
  });

  it("EOF without a terminal event settles as a protocol error", async () => {
    const factory = createEventFactory();
    const { outputs, outcome } = await runDriver(iterate([factory.textDelta("b", "hi")]));
    expect(outputs.map((output) => output.type)).toContain("run-error");
    expect(outcome.error?.code).toBe("protocol-violation");
  });

  it("TC-T17: concurrent runs keep isolated state", async () => {
    const factoryA = createEventFactory();
    const factoryB = createEventFactory();
    const [a, b] = await Promise.all([
      runDriver(iterate([factoryA.textDelta("b-1", "A"), factoryA.runFinished()])),
      runDriver(iterate([factoryB.textDelta("b-1", "B"), factoryB.runFinished()])),
    ]);
    const textOf = (outputs: CanonicalEvent[]): string =>
      outputs
        .filter((output) => output.type === "text-delta")
        .map((output) => output.delta)
        .join("");
    expect(textOf(a.outputs)).toBe("A");
    expect(textOf(b.outputs)).toBe("B");
  });

  it("hooks observe warnings, intents, and the terminal outcome", async () => {
    const factory = createEventFactory();
    const warningCodesSeen: string[] = [];
    const intentTypesSeen: string[] = [];
    let terminal: RunOutcome | undefined;
    await runDriver(iterate([factory.textDelta("b", "orphan"), factory.runFinished()]), {
      hooks: {
        onWarning: (warning) => warningCodesSeen.push(warning.code),
        onIntent: (intent) => intentTypesSeen.push(intent.type),
        onTerminal: (outcome) => {
          terminal = outcome;
        },
      },
    });
    expect(warningCodesSeen).toContain("delta-without-start");
    expect(intentTypesSeen).toContain("run-finished");
    expect(terminal?.status).toBe("completed");
  });
});

describe("driveTranslator: additional branches", () => {
  it("carries usage from terminal intents into the outcome", async () => {
    const factory = createEventFactory();
    const finished = factory.runFinishedWithUsage({ inputTokens: 10, outputTokens: 5 });
    const { outcome } = await runDriver(iterate([factory.runStarted(), finished]));
    expect(outcome.usage).toEqual({ inputTokens: 10, outputTokens: 5 });

    const factory2 = createEventFactory();
    const errored = factory2.runErrorWithUsage("bad", { totalTokens: 3 });
    const second = await runDriver(iterate([factory2.runStarted(), errored]));
    expect(second.outcome.usage).toEqual({ totalTokens: 3 });

    const factory3 = createEventFactory();
    const aborted = factory3.runAbortedWithUsage({ totalTokens: 1 });
    const third = await runDriver(iterate([factory3.runStarted(), aborted]));
    expect(third.outcome.usage).toEqual({ totalTokens: 1 });
  });

  it("aborting mid-stream settles as aborted", async () => {
    const factory = createEventFactory();
    const controller = new AbortController();
    async function* source(): AsyncGenerator<CanonicalEvent> {
      yield factory.runStarted();
      controller.abort();
      yield factory.textDelta("b", "never seen");
    }
    const { outcome } = await runDriver(source(), { signal: controller.signal });
    expect(outcome.status).toBe("aborted");
  });

  it("TC-T27: an emitter throw settles as run-error; the generator does not throw", async () => {
    const factory = createEventFactory();
    const throwingEmit = (intent: CanonicalEvent) => {
      if (intent.type === "text-delta") {
        throw new AdapterInvariantError("emitter bug");
      }
      return identityEmit(intent);
    };
    const generator = driveTranslator(
      iterate([factory.runStarted(), factory.textDelta("b", "hi"), factory.runFinished()]),
      throwingEmit,
    );
    const outputs: CanonicalEvent[] = [];
    let result = await generator.next();
    while (result.done !== true) {
      outputs.push(result.value);
      result = await generator.next();
    }
    expect(outputs.map((output) => output.type)).toContain("run-error");
    expect(result.value.status).toBe("error");
    expect(result.value.error?.code).toBe("invariant");
    expect(result.value.error?.message).toContain("emitter bug");
  });

  it("TC-T27b: an emitter that also throws on settlement settles the outcome directly", async () => {
    const factory = createEventFactory();
    const alwaysThrowingEmit = (intent: CanonicalEvent) => {
      if (intent.type === "run-started") {
        return identityEmit(intent);
      }
      throw new AdapterInvariantError("emitter always fails");
    };
    const generator = driveTranslator(
      iterate([factory.runStarted(), factory.textDelta("b", "hi"), factory.runFinished()]),
      alwaysThrowingEmit,
    );
    const outputs: CanonicalEvent[] = [];
    let result = await generator.next();
    while (result.done !== true) {
      outputs.push(result.value);
      result = await generator.next();
    }
    expect(outputs.map((output) => output.type)).toEqual(["run-started"]);
    expect(result.value.status).toBe("error");
    expect(result.value.error?.code).toBe("invariant");
    expect(result.value.error?.message).toContain("emitter always fails");
  });

  it("upstream return() failures do not mask the outcome", async () => {
    const factory = createEventFactory();
    const source: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let index = 0;
        const events = [factory.runStarted(), factory.runFinished()];
        return {
          next(): Promise<IteratorResult<CanonicalEvent>> {
            const value = events[index];
            index += 1;
            if (value === undefined) {
              return Promise.resolve({ done: true, value: undefined });
            }
            return Promise.resolve({ done: false, value });
          },
          return(): Promise<IteratorResult<CanonicalEvent>> {
            return Promise.reject(new Error("cleanup broke"));
          },
        };
      },
    };
    const { outcome } = await runDriver(source);
    expect(outcome.status).toBe("completed");
  });
});
