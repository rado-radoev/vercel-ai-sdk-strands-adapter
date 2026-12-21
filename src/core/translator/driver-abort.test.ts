import { describe, expect, it } from "vitest";
import { ObserverError } from "../errors.js";
import type { CanonicalEvent } from "../events.js";
import type { RunOutcome } from "../ports.js";
import type { AdapterWarning } from "../warnings.js";
import { createEventFactory, iterate } from "../../test-utils/events.js";
import { identityEmit } from "../../test-utils/translator.js";
import { driveTranslator, type TranslatorDriverHooks } from "./driver.js";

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

function hangingSource(prefix: readonly CanonicalEvent[]): {
  source: AsyncIterable<CanonicalEvent>;
  state: { pulls: number; returnCalled: boolean };
} {
  const state = { pulls: 0, returnCalled: false };
  const source: AsyncIterable<CanonicalEvent> = {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next(): Promise<IteratorResult<CanonicalEvent>> {
          state.pulls += 1;
          const value = prefix[index];
          index += 1;
          if (value !== undefined) {
            return Promise.resolve({ done: false, value });
          }
          // Hang forever: only abort or teardown can settle the run.
          return new Promise<IteratorResult<CanonicalEvent>>(() => undefined);
        },
        return(): Promise<IteratorResult<CanonicalEvent>> {
          state.returnCalled = true;
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
  return { source, state };
}

describe("driveTranslator abort architecture (ADR-039, QA2-D1)", () => {
  it("abort during a hanging pull settles <100ms with terminal intents and upstream teardown (QA2 V1)", async () => {
    const factory = createEventFactory();
    const { source, state } = hangingSource([factory.runStarted(), factory.textDelta("b", "hi")]);
    const controller = new AbortController();
    const generator = driveTranslator(source, identityEmit, { signal: controller.signal });
    const outputs: CanonicalEvent[] = [];
    const startedAt = Date.now();
    const collecting = (async (): Promise<RunOutcome> => {
      let result = await generator.next();
      while (result.done !== true) {
        outputs.push(result.value);
        result = await generator.next();
      }
      return result.value;
    })();
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const outcome = await collecting;
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeLessThan(100);
    expect(outcome.status).toBe("aborted");
    expect(outputs.map((output) => output.type)).toContain("run-aborted");
    expect(state.returnCalled).toBe(true);
  });

  it("settles even when upstream return() never resolves (bounded cleanup)", async () => {
    const factory = createEventFactory();
    const source: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let index = 0;
        const prefix = [factory.runStarted()];
        return {
          next(): Promise<IteratorResult<CanonicalEvent>> {
            const value = prefix[index];
            index += 1;
            if (value !== undefined) {
              return Promise.resolve({ done: false, value });
            }
            return new Promise<IteratorResult<CanonicalEvent>>(() => undefined);
          },
          return(): Promise<IteratorResult<CanonicalEvent>> {
            return new Promise<IteratorResult<CanonicalEvent>>(() => undefined);
          },
        };
      },
    };
    const controller = new AbortController();
    const collecting = runDriver(source, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const { outcome } = await collecting;
    expect(outcome.status).toBe("aborted");
  });

  it("done-after-abort settles as aborted, not error (QA2-D13)", async () => {
    const factory = createEventFactory();
    const controller = new AbortController();
    async function* source(): AsyncGenerator<CanonicalEvent> {
      yield factory.runStarted();
      controller.abort();
      // Well-behaved source: ends iteration when it observes abort.
      return;
    }
    const { outputs, outcome } = await runDriver(source(), { signal: controller.signal });
    expect(outcome.status).toBe("aborted");
    expect(outputs.map((output) => output.type)).toContain("run-aborted");
    expect(outputs.map((output) => output.type)).not.toContain("run-error");
  });

  it("deltas A,B then throw retain full text before run-error (QA2 V3b core leg)", async () => {
    const factory = createEventFactory();
    async function* source(): AsyncGenerator<CanonicalEvent> {
      yield factory.runStarted();
      yield factory.textDelta("b", "A");
      yield factory.textDelta("b", "B");
      throw new Error("model blew up");
    }
    const { outputs, outcome } = await runDriver(source());
    const text = outputs
      .filter((output) => output.type === "text-delta")
      .map((output) => output.delta)
      .join("");
    expect(text).toBe("AB");
    expect(outcome.status).toBe("error");
    expect(outputs.map((output) => output.type)).toContain("text-end");
  });
});

describe("driveTranslator hook guarding (QA2-D14)", () => {
  it("throwing onWarning/onIntent hooks do not escape; ObserverError routes to onError", async () => {
    const factory = createEventFactory();
    const hookErrors: unknown[] = [];
    const hooks: TranslatorDriverHooks = {
      onWarning: () => {
        throw new Error("metrics hook broke");
      },
      onIntent: () => {
        throw new Error("intent hook broke");
      },
      onError: (error) => {
        hookErrors.push(error);
      },
    };
    const { outputs, outcome } = await runDriver(
      iterate([factory.textDelta("b", "orphan"), factory.runFinished()]),
      { hooks },
    );
    expect(outcome.status).toBe("completed");
    expect(outputs.map((output) => output.type)).toContain("run-finished");
    expect(hookErrors.length).toBeGreaterThan(0);
    expect(hookErrors[0]).toBeInstanceOf(ObserverError);
  });

  it("a throwing onTerminal hook does not mask the outcome", async () => {
    const factory = createEventFactory();
    const { outcome } = await runDriver(iterate([factory.runStarted(), factory.runFinished()]), {
      hooks: {
        onTerminal: () => {
          throw new Error("terminal hook broke");
        },
      },
    });
    expect(outcome.status).toBe("completed");
  });

  it("consumer early return fires onTerminal once with an aborted outcome (QA2-D48)", async () => {
    const factory = createEventFactory();
    const terminals: RunOutcome[] = [];
    const generator = driveTranslator(
      iterate([factory.runStarted(), factory.textDelta("b", "hi"), factory.runFinished()]),
      identityEmit,
      {
        hooks: {
          onTerminal: (outcome) => {
            terminals.push(outcome);
          },
        },
      },
    );
    const first = await generator.next();
    expect(first.done).toBe(false);
    await generator.return({ status: "aborted" });
    expect(terminals).toHaveLength(1);
    expect(terminals[0]?.status).toBe("aborted");
  });
});

describe("driveTranslator post-terminal drain (ADR-040.4, QA2-D47)", () => {
  it("events after the terminal are drained and warned event-after-terminal", async () => {
    const factory = createEventFactory();
    const warnings: AdapterWarning[] = [];
    const { outcome } = await runDriver(
      iterate([
        factory.runStarted(),
        factory.runFinished(),
        factory.textDelta("b", "late"),
        factory.textDelta("b", "later"),
      ]),
      {
        hooks: {
          onWarning: (warning) => {
            warnings.push(warning);
          },
        },
      },
    );
    expect(outcome.status).toBe("completed");
    const afterTerminal = warnings.filter((warning) => warning.code === "event-after-terminal");
    expect(afterTerminal).toHaveLength(2);
  });

  it("drain is capped at 1000 events, then the upstream is returned", async () => {
    const factory = createEventFactory();
    const events: CanonicalEvent[] = [factory.runStarted(), factory.runFinished()];
    for (let index = 0; index < 1005; index += 1) {
      events.push(factory.textDelta("b", "x"));
    }
    let returnCalled = false;
    const source: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        const iterator = iterate(events)[Symbol.asyncIterator]();
        return {
          next: () => iterator.next(),
          return: async () => {
            returnCalled = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const warnings: AdapterWarning[] = [];
    const { outcome } = await runDriver(source, {
      hooks: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    });
    expect(outcome.status).toBe("completed");
    expect(warnings.filter((warning) => warning.code === "event-after-terminal")).toHaveLength(
      1000,
    );
    expect(returnCalled).toBe(true);
  });
});
