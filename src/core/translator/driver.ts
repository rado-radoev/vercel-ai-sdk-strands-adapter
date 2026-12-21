/**
 * The translator driver (SPEC §5.5).
 *
 * `driveTranslator` is the async shell around the pure transition core: it
 * pulls canonical events one at a time (backpressure by construction),
 * yields mapped outputs, converts upstream throws and aborts into terminal
 * intents, and always terminates the output stream with exactly one
 * terminal intent. It returns the {@link RunOutcome} derived from the
 * terminal intent; message accumulation is a separate concern
 * (`accumulateMessage` over the intent stream).
 *
 * Every pull races the run's abort signal (ADR-039): a hanging upstream
 * can never hang settlement, a pre-aborted signal performs zero pulls,
 * and upstream teardown is bounded so an uncooperative iterator cannot
 * block the terminal intents. Events arriving after the terminal intent
 * are drained and warned (`event-after-terminal`), bounded at
 * {@link POST_TERMINAL_DRAIN_CAP} events (ADR-040.4).
 *
 * @packageDocumentation
 */

import {
  createAbortRace,
  isCausedByAbort,
  isTimeoutAbort,
  pullWithAbort,
  returnIteratorBounded,
  type AbortRace,
  type PullResult,
} from "../abort.js";
import {
  ObserverError,
  ProtocolViolationError,
  serializeError,
  toAdapterError,
  type AdapterError,
} from "../errors.js";
import type { CanonicalEvent } from "../events.js";
import { defaultGenerateId } from "../ids.js";
import type { RunOutcome } from "../ports.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import {
  createTranslatorState,
  type ChunkEmitter,
  type TranslatorIntent,
  type TranslatorOptions,
  type TranslatorState,
} from "./state.js";
import { transition, type TransitionResult } from "./transition.js";

/**
 * Hooks the driver calls as the run progresses.
 *
 * Hook failures never escape the stream boundary (QA2-D14): a throwing
 * hook is wrapped as {@link ObserverError} and routed to `onError`;
 * `onError` failures are swallowed.
 *
 * @beta
 */
export type TranslatorDriverHooks = {
  /** Called when the translator or driver raises a warning. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Called for every repaired intent the driver emits. */
  readonly onIntent?: ((intent: TranslatorIntent) => void) | undefined;
  /** Called once when the run settles, with its outcome. */
  readonly onTerminal?: ((outcome: RunOutcome) => void) | undefined;
  /** Receives hook failures as {@link ObserverError} (QA2-D14). */
  readonly onError?: ((error: AdapterError) => void) | undefined;
};

/** Maximum post-terminal events drained (and warned) before teardown. */
const POST_TERMINAL_DRAIN_CAP = 1000;

function outcomeFromIntent(intent: TranslatorIntent): RunOutcome | undefined {
  if (intent.type === "run-finished") {
    return {
      status: "completed",
      finishReason: intent.finishReason,
      ...(intent.usage !== undefined ? { usage: intent.usage } : {}),
    };
  }
  if (intent.type === "run-error") {
    return {
      status: "error",
      error: intent.error,
      ...(intent.usage !== undefined ? { usage: intent.usage } : {}),
    };
  }
  if (intent.type === "run-aborted") {
    return {
      status: "aborted",
      ...(intent.usage !== undefined ? { usage: intent.usage } : {}),
    };
  }
  return undefined;
}

/** The fixed canonical reason for a timeout abort (ADR-050). */
function timeoutAbortReason(signal: AbortSignal | undefined): string | undefined {
  return isTimeoutAbort(signal) ? "The run exceeded its time limit." : undefined;
}

function syntheticTerminal(
  state: TranslatorState,
  kind: "aborted" | "error",
  error?: unknown,
  abortReason?: string,
): CanonicalEvent {
  // The real run id once any event stamped it; a generated id only for a
  // zero-event stream, where no upstream identity exists (QA2-D48).
  const runId = state.runId ?? defaultGenerateId();
  const sequence = state.lastSequence + 1;
  if (kind === "aborted") {
    // A timeout abort carries the fixed server reason (ADR-050) so
    // the wire abort chunk explains the partial message; a plain
    // signal abort carries none. Source-emitted reasons pass
    // through untouched (they never reach this synthesis).
    return abortReason === undefined
      ? { type: "run-aborted", runId, sequence }
      : { type: "run-aborted", runId, sequence, reason: abortReason };
  }
  return {
    type: "run-error",
    runId,
    sequence,
    error: serializeError(
      error === undefined
        ? new ProtocolViolationError("Canonical stream ended without a terminal event.")
        : toAdapterError(error),
    ),
  };
}

type DriverSession<Output> = {
  readonly isAborted: () => boolean;
  readonly applyEvent: (event: CanonicalEvent) => Output[];
  readonly settleAborted: () => Output[];
  readonly settleError: (error?: unknown) => Output[];
  readonly warnAfterTerminal: (event: CanonicalEvent) => void;
  readonly outcome: () => RunOutcome | undefined;
  readonly settleConsumerReturn: () => void;
  readonly notifyTerminal: () => void;
};

type HookCaller = <Argument>(
  hookName: string,
  hook: ((argument: Argument) => void) | undefined,
  argument: Argument,
) => void;

function createHookCaller(hooks: TranslatorDriverHooks | undefined): HookCaller {
  const reportHookFailure = (hookName: string, thrown: unknown): void => {
    const cause = toAdapterError(thrown);
    const error = new ObserverError(`Driver hook ${hookName} threw: ${cause.message}`, {
      cause: thrown,
    });
    try {
      hooks?.onError?.(error);
    } catch {
      // onError failures are swallowed: error reporting must not recurse.
    }
  };
  return (hookName, hook, argument) => {
    if (hook === undefined) {
      return;
    }
    try {
      hook(argument);
    } catch (thrown) {
      reportHookFailure(hookName, thrown);
    }
  };
}

function createDriverSession<Output>(
  emit: ChunkEmitter<Output>,
  options?: TranslatorOptions & {
    readonly signal?: AbortSignal | undefined;
    readonly hooks?: TranslatorDriverHooks | undefined;
  },
): DriverSession<Output> {
  const signal = options?.signal;
  const isAborted = (): boolean => signal?.aborted === true;
  const hooks = options?.hooks;
  const callHook = createHookCaller(hooks);
  let state = createTranslatorState();
  let outcome: RunOutcome | undefined;
  let terminalNotified = false;

  const recordResult = (result: TransitionResult<Output>): void => {
    for (const warning of result.warnings) {
      callHook("onWarning", hooks?.onWarning, warning);
    }
    for (const intent of result.intents) {
      Object.freeze(intent);
      callHook("onIntent", hooks?.onIntent, intent);
      outcome ??= outcomeFromIntent(intent);
    }
  };

  const applyEvent = (event: CanonicalEvent, settling = false): Output[] => {
    // Events are facts (SPEC §3.4.5, ADR-045.5): freeze before the
    // transition, emitter, or hooks can observe them.
    Object.freeze(event);
    let result: TransitionResult<Output>;
    try {
      result = transition(state, event, emit, options);
    } catch (thrown) {
      // Nothing throws across the streaming boundary (P4): an emitter
      // throw settles the run via a synthetic run-error terminal.
      if (settling) {
        // The emitter threw on the settlement itself; no outputs can be
        // produced, so settle the outcome directly.
        outcome = { status: "error", error: serializeError(toAdapterError(thrown)) };
        return [];
      }
      return applyEvent(syntheticTerminal(state, "error", thrown), true);
    }
    state = result.state;
    recordResult(result);
    return [...result.outputs];
  };

  const settleAborted = (): Output[] =>
    applyEvent(syntheticTerminal(state, "aborted", undefined, timeoutAbortReason(signal)));

  const settleError = (error?: unknown): Output[] =>
    applyEvent(syntheticTerminal(state, "error", error));

  const warnAfterTerminal = (event: CanonicalEvent): void => {
    callHook(
      "onWarning",
      hooks?.onWarning,
      makeWarning(
        "event-after-terminal",
        `Event ${event.type} arrived after the run terminated; dropped.`,
      ),
    );
  };

  return {
    isAborted,
    applyEvent,
    settleAborted,
    settleError,
    warnAfterTerminal,
    outcome: () => outcome,
    settleConsumerReturn: () => {
      // Consumer early return is a cancellation: settle as aborted so
      // onTerminal always fires exactly once (QA2-D48).
      outcome ??= { status: "aborted" };
    },
    notifyTerminal: () => {
      // Single call site in driveTranslator's finally; the guard keeps
      // onTerminal exactly-once (QA2-D48) as a defensive invariant.
      /* istanbul ignore next */
      if (terminalNotified) {
        return;
      }
      terminalNotified = true;
      // settleConsumerReturn runs first in the same finally and always
      // settles an outcome; this fallback is a defensive invariant,
      // unreachable through the public API.
      /* istanbul ignore next */
      outcome ??= {
        status: "error",
        error: serializeError(new ProtocolViolationError("Translator settled without an outcome.")),
      };
      callHook("onTerminal", hooks?.onTerminal, outcome);
    },
  };
}

function settleFromPull<Output>(
  session: DriverSession<Output>,
  pull: Exclude<PullResult<CanonicalEvent>, { kind: "event" }>,
): Output[] {
  if (pull.kind === "aborted") {
    return session.settleAborted();
  }
  if (pull.kind === "done") {
    // EOF settlement checks abort first (ADR-039.4): a well-behaved
    // source that ends iteration on abort settles aborted, not error.
    return session.isAborted() ? session.settleAborted() : session.settleError();
  }
  const aborted = isCausedByAbort(pull.error) || session.isAborted();
  return aborted ? session.settleAborted() : session.settleError(pull.error);
}

async function drainPostTerminal<Output>(
  session: DriverSession<Output>,
  iterator: AsyncIterator<CanonicalEvent>,
  race: AbortRace | undefined,
): Promise<void> {
  // Drain-and-warn post-terminal events, bounded (ADR-040.4): the
  // terminal already settled, so drained events are dropped with a
  // warning each; the cap bounds a runaway upstream.
  for (let drained = 0; drained < POST_TERMINAL_DRAIN_CAP; drained += 1) {
    const pull = await pullWithAbort(iterator, race);
    if (pull.kind !== "event") {
      break;
    }
    session.warnAfterTerminal(pull.value);
  }
}

/**
 * Drives the translator over a canonical event stream.
 *
 * Abort handling: every upstream pull races the run signal (ADR-039), so
 * aborting during a hanging pull settles promptly as `run-aborted` with
 * terminal intents; a pre-aborted signal performs zero pulls. Upstream
 * abort-shaped throws and an upstream that ends iteration after abort
 * also settle as `run-aborted` (QA2-D13). Other upstream throws settle
 * as `run-error`. A stream that ends without a terminal event settles
 * as a protocol-violation `run-error`. Post-terminal upstream events
 * are drained and warned, bounded at 1000 events, before the upstream
 * iterator is returned (bounded cleanup). Consumer early return settles
 * the outcome as aborted and still fires `onTerminal` exactly once.
 *
 * @param events - The canonical event stream.
 * @param emit - Maps repaired intents to outputs.
 * @param options - Translator options plus the run abort signal and hooks.
 * @returns An async generator of outputs; its return value is the outcome.
 * @beta
 */
export async function* driveTranslator<Output>(
  events: AsyncIterable<CanonicalEvent>,
  emit: ChunkEmitter<Output>,
  options?: TranslatorOptions & {
    /** Run abort signal; aborting settles the run as `run-aborted`. */
    readonly signal?: AbortSignal | undefined;
    /** Hooks the driver calls as the run progresses. */
    readonly hooks?: TranslatorDriverHooks | undefined;
  },
): AsyncGenerator<Output, RunOutcome> {
  const iterator = events[Symbol.asyncIterator]();
  const session = createDriverSession(emit, options);
  const race: AbortRace | undefined =
    options?.signal === undefined ? undefined : createAbortRace(options.signal);
  let upstreamEnded = false;
  try {
    for (;;) {
      const pull = await pullWithAbort(iterator, race);
      if (pull.kind === "event") {
        yield* session.applyEvent(pull.value);
        if (session.outcome() !== undefined) {
          break;
        }
        continue;
      }
      upstreamEnded = pull.kind !== "aborted";
      yield* settleFromPull(session, pull);
      break;
    }
    if (!upstreamEnded && session.outcome() !== undefined) {
      await drainPostTerminal(session, iterator, race);
    }
  } finally {
    session.settleConsumerReturn();
    await returnIteratorBounded(iterator, race);
    race?.dispose();
    session.notifyTerminal();
  }

  // notifyTerminal guarantees a settled outcome; the fallback is a
  // defensive invariant, unreachable through the public API.
  /* istanbul ignore next */
  const settled =
    session.outcome() ??
    ({
      status: "error",
      error: serializeError(new ProtocolViolationError("Translator settled without an outcome.")),
    } satisfies RunOutcome);
  return settled;
}
