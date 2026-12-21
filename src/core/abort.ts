/**
 * Abort plumbing (SPEC §5.5 driver contract, R5 §3.7).
 *
 * One composed signal per run is threaded explicitly through handler,
 * transport, translator, transforms, and bridge — never read from ambient
 * state. Abort is an outcome (`run-aborted`), never an error.
 *
 * @packageDocumentation
 */

/**
 * Composes abort signals and timeouts into one signal.
 *
 * `undefined` entries are ignored; numbers become `AbortSignal.timeout`
 * deadlines. With zero effective signals the result never aborts; with one
 * it is returned unwrapped; with several they are combined with
 * `AbortSignal.any`.
 *
 * @param signals - Signals and/or millisecond timeouts to compose.
 * @returns The composed signal.
 * @public
 */
export function composeSignals(
  signals: readonly (AbortSignal | number | undefined)[],
): AbortSignal {
  const effective: AbortSignal[] = [];
  for (const signal of signals) {
    if (signal === undefined) {
      continue;
    }
    if (typeof signal === "number") {
      effective.push(AbortSignal.timeout(signal));
    } else {
      effective.push(signal);
    }
  }
  const first = effective[0];
  if (first === undefined) {
    return new AbortController().signal;
  }
  if (effective.length === 1) {
    return first;
  }
  return AbortSignal.any(effective);
}

/**
 * Registers an abort handler and returns its disposer.
 *
 * When the signal is already aborted the handler runs immediately
 * (synchronously) and the disposer is a no-op. Otherwise the listener is
 * registered with `{ once: true }` and removed by the disposer; callers
 * must dispose in a `finally` block so listeners never leak across runs.
 *
 * @param signal - The signal to observe.
 * @param handler - Called once when the signal aborts.
 * @returns A function that removes the listener.
 * @public
 */
export function onAbort(signal: AbortSignal, handler: () => void): () => void {
  if (signal.aborted) {
    handler();
    return () => undefined;
  }
  const listener = (): void => {
    handler();
  };
  signal.addEventListener("abort", listener, { once: true });
  return () => {
    signal.removeEventListener("abort", listener);
  };
}

function isAbortNamed(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "AbortError" || error.name === "TimeoutError";
}

/**
 * Where an abort came from (ADR-039.5, ADR-050).
 *
 * `"signal"` means the run's own `AbortSignal` aborted for a
 * client-side reason (client disconnect, consumer cancellation);
 * `"server"` means the abort is server-reported: either the source
 * reported `run-aborted` without the signal firing, or the signal
 * aborted with a `TimeoutError` reason (`AbortSignal.timeout` —
 * a server time limit, even when the consumer composed the signal;
 * `AbortSignal.any` propagates the first-firing reason, so a
 * timeout that wins the race is a server limit by construction).
 * The chunk layer emits the wire `abort` chunk only for `"server"`
 * provenance (ADR-021): a client disconnect has no reader left to
 * inform, while a server timeout must mark the partial message
 * aborted in the UI.
 *
 * @internal
 */
export type AbortProvenance = "signal" | "server";

/**
 * Checks whether a signal aborted because a time limit fired.
 *
 * @param signal - The run's abort signal, when one exists.
 * @returns True when the signal aborted with a `TimeoutError` reason.
 * @internal
 */
export function isTimeoutAbort(signal: AbortSignal | undefined): boolean {
  if (signal?.aborted !== true) {
    return false;
  }
  const reason: unknown = signal.reason;
  return (
    typeof reason === "object" &&
    reason !== null &&
    "name" in reason &&
    reason.name === "TimeoutError"
  );
}

/**
 * Resolves abort provenance for a settling run.
 *
 * @param signal - The run's abort signal, when one exists.
 * @returns `"signal"` for client-side signal aborts, `"server"` for
 * server-reported aborts and timeouts (ADR-050).
 * @internal
 */
export function resolveAbortProvenance(signal: AbortSignal | undefined): AbortProvenance {
  if (signal?.aborted === true && !isTimeoutAbort(signal)) {
    return "signal";
  }
  return "server";
}

/**
 * A per-run abort race: one listener, one promise that resolves (never
 * rejects) when the signal aborts. Every pull in a run races against the
 * same promise; {@link AbortRace.dispose} removes the listener when the
 * run settles.
 *
 * @internal
 */
export type AbortRace = {
  readonly signal: AbortSignal;
  readonly promise: Promise<void>;
  dispose(): void;
};

/**
 * Creates an {@link AbortRace} for a signal.
 *
 * An already-aborted signal yields a pre-resolved promise and registers
 * no listener. Otherwise exactly one `{ once: true }` listener is
 * registered; it is removed when the signal aborts or on
 * {@link AbortRace.dispose}, whichever comes first.
 *
 * @param signal - The signal to race against.
 * @returns The abort race. Callers must dispose it in a `finally` block.
 * @internal
 */
export function createAbortRace(signal: AbortSignal): AbortRace {
  if (signal.aborted) {
    return { signal, promise: Promise.resolve(), dispose: () => undefined };
  }
  let resolveRace: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveRace = resolve;
  });
  const listener = (): void => {
    resolveRace();
  };
  signal.addEventListener("abort", listener, { once: true });
  return {
    signal,
    promise,
    dispose: () => {
      signal.removeEventListener("abort", listener);
    },
  };
}

function isAbortRace(value: AbortRace | AbortSignal): value is AbortRace {
  return "promise" in value && "dispose" in value;
}

function resolveRace(raceOrSignal: AbortRace | AbortSignal): {
  readonly race: AbortRace;
  readonly owned: boolean;
} {
  if (isAbortRace(raceOrSignal)) {
    return { race: raceOrSignal, owned: false };
  }
  return { race: createAbortRace(raceOrSignal), owned: true };
}

/**
 * The discriminated outcome of one raced pull (ADR-039.1).
 *
 * @internal
 */
export type PullResult<T, TReturn = unknown> =
  | { readonly kind: "event"; readonly value: T }
  | { readonly kind: "done"; readonly value: TReturn }
  | { readonly kind: "threw"; readonly error: unknown }
  | { readonly kind: "aborted" };

async function settleNext<T, TReturn>(
  iterator: AsyncIterator<T, TReturn>,
): Promise<PullResult<T, TReturn>> {
  try {
    const result = await iterator.next();
    if (result.done === true) {
      return { kind: "done", value: result.value };
    }
    return { kind: "event", value: result.value };
  } catch (error) {
    return { kind: "threw", error };
  }
}

async function settleAbort<T, TReturn>(race: AbortRace): Promise<PullResult<T, TReturn>> {
  await race.promise;
  return { kind: "aborted" };
}

/**
 * Pulls one item from an iterator, racing the pull against abort
 * (ADR-039.1). Every pull site in the adapter goes through this helper so
 * a hanging upstream can never hang settlement (QA2-D1).
 *
 * A pre-aborted signal returns `{ kind: "aborted" }` with **zero pulls**
 * (ADR-039.2). When abort wins the race the underlying `next()` is left
 * in flight; its late settlement is absorbed (a late rejection becomes a
 * discarded `threw` result, never an unhandled rejection) and the caller
 * settles the run, then cleans up with {@link returnIteratorBounded}.
 * Passing an {@link AbortRace} shares one listener across a run's pulls;
 * passing a bare signal creates and disposes a race for this pull.
 *
 * @param iterator - The iterator to pull from.
 * @param raceOrSignal - The run's abort race or signal; omit for an
 * unraced pull (the result is still discriminated).
 * @returns The pull outcome.
 * @internal
 */
export async function pullWithAbort<T, TReturn = unknown>(
  iterator: AsyncIterator<T, TReturn>,
  raceOrSignal?: AbortRace | AbortSignal,
): Promise<PullResult<T, TReturn>> {
  if (raceOrSignal === undefined) {
    return settleNext(iterator);
  }
  const { race, owned } = resolveRace(raceOrSignal);
  try {
    if (race.signal.aborted) {
      return { kind: "aborted" };
    }
    return await Promise.race([settleNext(iterator), settleAbort<T, TReturn>(race)]);
  } finally {
    if (owned) {
      race.dispose();
    }
  }
}

async function settleReturn<T, TReturn>(iterator: AsyncIterator<T, TReturn>): Promise<void> {
  try {
    await iterator.return?.();
  } catch {
    // Cleanup failures never mask settlement; late rejections are absorbed.
  }
}

/**
 * Resolves after one macrotask turn: the bounded-teardown grace
 * (ADR-039.3, ratified by ADR-049). A cleanup chain already settling
 * through microtasks (nested generator returns, transport teardown)
 * always wins within a single macrotask, while a cleanup parked on
 * timers or I/O is indistinguishable from hung and is abandoned.
 * The one shared mechanism for every bounded cleanup in the package.
 *
 * @returns A promise resolving after one macrotask turn.
 * @internal
 */
export function cleanupGrace(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function abortGrace(race: AbortRace): Promise<void> {
  await race.promise;
  await cleanupGrace();
}

/**
 * Returns an iterator without letting an uncooperative upstream block
 * settlement (ADR-039.3).
 *
 * `iterator.return()` is fired immediately and raced against the abort
 * promise plus a one-macrotask grace, so an already-settling cleanup
 * still wins while a hanging one is abandoned (its late rejection is
 * absorbed). Settlement of the run happens on the abort-race win, not
 * after this cleanup. Without a race or signal the return is awaited to
 * settlement, with rejections absorbed.
 *
 * @param iterator - The iterator to return.
 * @param raceOrSignal - The run's abort race or signal, when one exists.
 * @internal
 */
export async function returnIteratorBounded<T, TReturn = unknown>(
  iterator: AsyncIterator<T, TReturn>,
  raceOrSignal?: AbortRace | AbortSignal,
): Promise<void> {
  if (typeof iterator.return !== "function") {
    return;
  }
  const returned = settleReturn(iterator);
  if (raceOrSignal === undefined) {
    await returned;
    return;
  }
  const { race, owned } = resolveRace(raceOrSignal);
  try {
    await Promise.race([returned, abortGrace(race)]);
  } finally {
    if (owned) {
      race.dispose();
    }
  }
}

/**
 * Checks whether a thrown value was caused by an abort, walking the `cause`
 * chain (providers wrap aborts; a top-level name check is insufficient).
 * `TimeoutError` counts as abort-caused because `AbortSignal.timeout`
 * aborts with that reason.
 *
 * @param error - The thrown value.
 * @returns True when the value or any cause in its chain is abort-shaped.
 * @public
 */
export function isCausedByAbort(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 10; depth += 1) {
    if (isAbortNamed(current)) {
      return true;
    }
    if (current instanceof Error && current.cause !== undefined) {
      current = current.cause;
      continue;
    }
    return false;
  }
  return false;
}
