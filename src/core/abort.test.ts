import { describe, expect, it } from "vitest";
import {
  composeSignals,
  createAbortRace,
  isCausedByAbort,
  isTimeoutAbort,
  onAbort,
  pullWithAbort,
  resolveAbortProvenance,
  returnIteratorBounded,
} from "./abort.js";

describe("composeSignals", () => {
  it("returns a never-aborting signal for empty input", () => {
    expect(composeSignals([]).aborted).toBe(false);
    expect(composeSignals([undefined]).aborted).toBe(false);
  });

  it("returns a single signal unwrapped", () => {
    const controller = new AbortController();
    expect(composeSignals([controller.signal])).toBe(controller.signal);
  });

  it("aborts when any composed signal aborts", () => {
    const first = new AbortController();
    const second = new AbortController();
    const composed = composeSignals([first.signal, second.signal]);
    expect(composed.aborted).toBe(false);
    second.abort();
    expect(composed.aborted).toBe(true);
  });

  it("turns numbers into timeouts", async () => {
    const composed = composeSignals([5]);
    expect(composed.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(composed.aborted).toBe(true);
  });
});

describe("onAbort", () => {
  it("runs the handler immediately for an already-aborted signal", () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    onAbort(controller.signal, () => {
      calls += 1;
    });
    expect(calls).toBe(1);
  });

  it("runs the handler on abort and the disposer detaches", () => {
    const controller = new AbortController();
    let calls = 0;
    const dispose = onAbort(controller.signal, () => {
      calls += 1;
    });
    dispose();
    controller.abort();
    expect(calls).toBe(0);
  });

  it("fires exactly once", () => {
    const controller = new AbortController();
    let calls = 0;
    onAbort(controller.signal, () => {
      calls += 1;
    });
    controller.abort();
    controller.abort();
    expect(calls).toBe(1);
  });
});

describe("pullWithAbort (ADR-039)", () => {
  it("pre-aborted signal performs zero pulls", async () => {
    const controller = new AbortController();
    controller.abort();
    let pulls = 0;
    const iterator: AsyncIterator<string> = {
      next: async () => {
        pulls += 1;
        return { done: false, value: "x" };
      },
    };
    const result = await pullWithAbort(iterator, controller.signal);
    expect(result).toEqual({ kind: "aborted" });
    expect(pulls).toBe(0);
  });

  it("maps event, done, and threw outcomes", async () => {
    async function* events(): AsyncGenerator<string, number> {
      yield "a";
      return 7;
    }
    const iterator = events();
    expect(await pullWithAbort(iterator)).toEqual({ kind: "event", value: "a" });
    expect(await pullWithAbort(iterator)).toEqual({ kind: "done", value: 7 });

    const failing: AsyncIterator<string> = {
      next: async () => {
        throw new Error("upstream broke");
      },
    };
    const failed = await pullWithAbort(failing);
    expect(failed.kind).toBe("threw");
    if (failed.kind === "threw") {
      expect(failed.error).toBeInstanceOf(Error);
    }
  });

  it("abort wins against a hanging pull and settles promptly (QA2-D1)", async () => {
    const controller = new AbortController();
    let pulls = 0;
    const iterator: AsyncIterator<string> = {
      next: () => {
        pulls += 1;
        return new Promise<IteratorResult<string>>(() => undefined);
      },
    };
    const started = Date.now();
    const pending = pullWithAbort(iterator, controller.signal);
    controller.abort();
    const result = await pending;
    expect(result).toEqual({ kind: "aborted" });
    expect(pulls).toBe(1);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("absorbs a late rejection after abort wins", async () => {
    const controller = new AbortController();
    let rejectNext: (error: Error) => void = () => undefined;
    const iterator: AsyncIterator<string> = {
      next: () =>
        new Promise<IteratorResult<string>>((_resolve, reject) => {
          rejectNext = reject;
        }),
    };
    const pending = pullWithAbort(iterator, controller.signal);
    controller.abort();
    expect(await pending).toEqual({ kind: "aborted" });
    rejectNext(new Error("late failure"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it("shares one race across pulls and dispose detaches the listener", async () => {
    const controller = new AbortController();
    const race = createAbortRace(controller.signal);
    async function* events(): AsyncGenerator<string> {
      yield "a";
      yield "b";
    }
    const iterator = events();
    expect(await pullWithAbort(iterator, race)).toEqual({ kind: "event", value: "a" });
    race.dispose();
    controller.abort();
    let raceResolved = false;
    const probe = async (): Promise<void> => {
      await race.promise;
      raceResolved = true;
    };
    void probe();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(raceResolved).toBe(false);
    expect(await pullWithAbort(iterator, race)).toEqual({ kind: "aborted" });
  });
});

describe("returnIteratorBounded (ADR-039.3)", () => {
  it("awaits a cooperative return", async () => {
    let returned = false;
    const iterator: AsyncIterator<string> = {
      next: async () => ({ done: true, value: undefined }),
      return: async () => {
        returned = true;
        return { done: true, value: undefined };
      },
    };
    await returnIteratorBounded(iterator);
    expect(returned).toBe(true);
  });

  it("does not block on an uncooperative return after abort", async () => {
    const controller = new AbortController();
    let returnCalls = 0;
    const iterator: AsyncIterator<string> = {
      next: async () => ({ done: true, value: undefined }),
      return: () => {
        returnCalls += 1;
        return new Promise<IteratorResult<string>>(() => undefined);
      },
    };
    const started = Date.now();
    const pending = returnIteratorBounded(iterator, controller.signal);
    controller.abort();
    await pending;
    expect(returnCalls).toBe(1);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("absorbs a rejecting return and tolerates a missing return", async () => {
    const rejecting: AsyncIterator<string> = {
      next: async () => ({ done: true, value: undefined }),
      return: async () => {
        throw new Error("cleanup failed");
      },
    };
    await returnIteratorBounded(rejecting);
    const bare: AsyncIterator<string> = {
      next: async () => ({ done: true, value: undefined }),
    };
    await returnIteratorBounded(bare, new AbortController().signal);
  });

  it("completes a three-level nested generator teardown under abort (ADR-049)", async () => {
    const teardown: string[] = [];
    async function* innermost(): AsyncGenerator<string> {
      try {
        yield "deep";
      } finally {
        teardown.push("innermost");
      }
    }
    async function* middle(): AsyncGenerator<string> {
      try {
        yield* innermost();
      } finally {
        teardown.push("middle");
      }
    }
    async function* outermost(): AsyncGenerator<string> {
      try {
        yield* middle();
      } finally {
        teardown.push("outermost");
      }
    }
    const controller = new AbortController();
    const generator = outermost();
    await generator.next();
    controller.abort();
    await returnIteratorBounded(generator, controller.signal);
    expect(teardown).toEqual(["innermost", "middle", "outermost"]);
  });

  it("abandons a timer-parked cleanup instead of waiting for it (ADR-049)", async () => {
    const order: string[] = [];
    const iterator: AsyncIterator<string> = {
      next: async () => ({ done: true, value: undefined }),
      return: () =>
        new Promise<IteratorResult<string>>((resolve) => {
          setTimeout(() => {
            order.push("timer");
            resolve({ done: true, value: undefined });
          }, 50);
        }),
    };
    const controller = new AbortController();
    controller.abort();
    await returnIteratorBounded(iterator, controller.signal);
    order.push("bounded-settled");
    // The bounded return settled before the parked timer fired.
    expect(order).toEqual(["bounded-settled"]);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 80);
    });
    expect(order).toEqual(["bounded-settled", "timer"]);
  });
});

describe("resolveAbortProvenance (ADR-039.5)", () => {
  it("distinguishes signal aborts from server-reported aborts", () => {
    const controller = new AbortController();
    expect(resolveAbortProvenance(controller.signal)).toBe("server");
    controller.abort();
    expect(resolveAbortProvenance(controller.signal)).toBe("signal");
    expect(resolveAbortProvenance(undefined)).toBe("server");
  });

  it("treats a TimeoutError reason as server provenance (ADR-050)", async () => {
    const timedOut = AbortSignal.timeout(1);
    await new Promise<void>((resolve) => {
      timedOut.addEventListener("abort", () => {
        resolve();
      });
    });
    expect(isTimeoutAbort(timedOut)).toBe(true);
    expect(resolveAbortProvenance(timedOut)).toBe("server");

    const manual = new AbortController();
    manual.abort(new DOMException("timed out", "TimeoutError"));
    expect(resolveAbortProvenance(manual.signal)).toBe("server");

    const plain = new AbortController();
    plain.abort(new DOMException("gone", "AbortError"));
    expect(isTimeoutAbort(plain.signal)).toBe(false);
    expect(resolveAbortProvenance(plain.signal)).toBe("signal");
  });

  it("follows the first-firing reason through AbortSignal.any (ADR-050)", async () => {
    // Timeout wins the composition race: server provenance.
    const disconnect = new AbortController();
    const timeoutWins = AbortSignal.any([disconnect.signal, AbortSignal.timeout(1)]);
    await new Promise<void>((resolve) => {
      timeoutWins.addEventListener("abort", () => {
        resolve();
      });
    });
    expect(resolveAbortProvenance(timeoutWins)).toBe("server");

    // Disconnect wins: signal provenance, even though a timeout was composed.
    const gone = new AbortController();
    const disconnectWins = AbortSignal.any([gone.signal, AbortSignal.timeout(60_000)]);
    gone.abort();
    expect(resolveAbortProvenance(disconnectWins)).toBe("signal");
  });
});

describe("isCausedByAbort", () => {
  it("recognizes AbortError and TimeoutError", () => {
    expect(isCausedByAbort(new DOMException("x", "AbortError"))).toBe(true);
    expect(isCausedByAbort(new DOMException("x", "TimeoutError"))).toBe(true);
    expect(isCausedByAbort(new Error("plain"))).toBe(false);
    expect(isCausedByAbort("AbortError")).toBe(false);
  });

  it("walks the cause chain", () => {
    const wrapped = new Error("outer", { cause: new DOMException("x", "AbortError") });
    expect(isCausedByAbort(wrapped)).toBe(true);
    const deep = new Error("a", { cause: new Error("b", { cause: new Error("c") }) });
    expect(isCausedByAbort(deep)).toBe(false);
  });
});
