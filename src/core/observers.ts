/**
 * Stream observers (SPEC §9.2).
 *
 * Observers are pure taps: return values are ignored, exceptions are caught
 * and reported as {@link ObserverError} through `onError`, and observers can
 * never drop, reorder, or mutate events. Outstanding observer promises are
 * awaited at stream end so persistence hooks complete before finish
 * handling resolves.
 *
 * @packageDocumentation
 */

import { ObserverError, toAdapterError, type AdapterError } from "./errors.js";
import type { CanonicalEvent, RunStartedEvent } from "./events.js";
import type { RunOutcome } from "./ports.js";
import type { AdapterWarning } from "./warnings.js";

/**
 * Observer hooks for one run. All hooks are optional.
 *
 * @public
 */
export type StreamObservers = {
  /** Called when the run starts, with the `run-started` event. */
  readonly onRunStarted?: ((event: RunStartedEvent) => void | Promise<void>) | undefined;
  /** Called for every canonical event as it streams. */
  readonly onEvent?: ((event: CanonicalEvent) => void | Promise<void>) | undefined;
  /** Called when the pipeline raises a warning. */
  readonly onWarning?: ((warning: AdapterWarning) => void | Promise<void>) | undefined;
  /** Called when the run fails, with the live error. */
  readonly onError?: ((error: AdapterError) => void | Promise<void>) | undefined;
  /** Called once when the run settles, with its outcome. */
  readonly onFinish?: ((outcome: RunOutcome) => void | Promise<void>) | undefined;
};

/**
 * Safe observer dispatcher used by the pipeline shells.
 *
 * Dispatch methods never throw and never reject: observer failures are
 * wrapped as {@link ObserverError} and routed to `onError` (whose own
 * failures are swallowed). `settle()` resolves after every outstanding
 * observer promise has finished.
 *
 * @internal
 */
export type ObserverRunner = {
  runStarted(event: RunStartedEvent): void;
  event(event: CanonicalEvent): void;
  warning(warning: AdapterWarning): void;
  error(error: AdapterError): void;
  finish(outcome: RunOutcome): void;
  settle(): Promise<void>;
};

function wrapObserverFailure(hookName: string, thrown: unknown): ObserverError {
  const cause = toAdapterError(thrown);
  return new ObserverError(`Observer hook ${hookName} threw: ${cause.message}`, { cause: thrown });
}

/**
 * Creates an {@link ObserverRunner} for a set of observer hooks.
 *
 * @param observers - The hooks to dispatch to (may be undefined).
 * @returns The runner.
 * @internal
 */
export function createObserverRunner(observers?: StreamObservers): ObserverRunner {
  const pending = new Set<Promise<void>>();

  const track = (promise: Promise<void>): void => {
    pending.add(promise);
    const forget = async (): Promise<void> => {
      try {
        await promise;
      } catch {
        // Failures are reported at dispatch time; tracking only waits.
      } finally {
        pending.delete(promise);
      }
    };
    void forget();
  };

  const dispatch = <Argument>(
    hookName: string,
    hook: ((argument: Argument) => void | Promise<void>) | undefined,
    argument: Argument,
  ): void => {
    if (hook === undefined) {
      return;
    }
    const run = async (): Promise<void> => {
      try {
        await hook(argument);
      } catch (thrown) {
        reportError(wrapObserverFailure(hookName, thrown));
      }
    };
    track(run());
  };

  const reportError = (error: AdapterError): void => {
    const hook = observers?.onError;
    if (hook === undefined) {
      return;
    }
    const run = async (): Promise<void> => {
      try {
        await hook(error);
      } catch {
        // onError failures are swallowed: error reporting must not recurse.
      }
    };
    track(run());
  };

  return {
    runStarted(event: RunStartedEvent): void {
      dispatch("onRunStarted", observers?.onRunStarted, event);
    },
    event(event: CanonicalEvent): void {
      dispatch("onEvent", observers?.onEvent, event);
    },
    warning(warning: AdapterWarning): void {
      dispatch("onWarning", observers?.onWarning, warning);
    },
    error(error: AdapterError): void {
      reportError(error);
    },
    finish(outcome: RunOutcome): void {
      dispatch("onFinish", observers?.onFinish, outcome);
    },
    async settle(): Promise<void> {
      while (pending.size > 0) {
        const outstanding = [...pending];
        await Promise.allSettled(outstanding);
      }
    },
  };
}
