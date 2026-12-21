/**
 * Scripted canonical event sources for tests (SPEC §10.8).
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalEventSource, CanonicalRunInput, RunContext } from "../core/ports.js";

/**
 * Options for {@link scriptedCanonicalSource}.
 *
 * @public
 */
export type ScriptedSourceOptions = {
  /** Delay between events, in milliseconds. Default `0` (no delay). */
  readonly delayMs?: number | undefined;
  /** Called with the run input and context each time a run starts. */
  readonly onRun?: ((input: CanonicalRunInput, context: RunContext) => void) | undefined;
};

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

async function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (milliseconds <= 0) {
    return;
  }
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(undefined);
    }, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
      { once: true },
    );
  });
}

/**
 * Creates a {@link CanonicalEventSource} that replays a fixed canonical
 * event sequence for every run. The run stops yielding as soon as the
 * run signal aborts, mirroring a well-behaved source.
 *
 * @param events - The canonical events to replay, in order.
 * @param options - Optional pacing and run observer.
 * @returns The scripted source.
 * @public
 */
export function scriptedCanonicalSource(
  events: readonly CanonicalEvent[],
  options?: ScriptedSourceOptions,
): CanonicalEventSource {
  const delayMs = options?.delayMs ?? 0;
  return {
    async *run(input, context) {
      options?.onRun?.(input, context);
      for (const event of events) {
        if (isAborted(context.signal)) {
          return;
        }
        await delay(delayMs, context.signal);
        if (isAborted(context.signal)) {
          return;
        }
        yield event;
      }
    },
  };
}

/**
 * A scripted source plus the record of every run it served, for tests
 * that assert on the input a pipeline handed to its source.
 *
 * @public
 */
export type RecordingScriptedSource = {
  /** The scripted source to hand to the pipeline under test. */
  readonly source: CanonicalEventSource;
  /** Record of every run served, in order. */
  readonly runs: readonly {
    /** Canonical run input the pipeline handed to the source. */
    readonly input: CanonicalRunInput;
    /** Run context the pipeline handed to the source. */
    readonly context: RunContext;
  }[];
};

/**
 * Creates a scripted source that records each run's input and context.
 *
 * @param events - The canonical events to replay, in order.
 * @param options - Optional pacing.
 * @returns The source and its run record.
 * @public
 */
export function createRecordingScriptedSource(
  events: readonly CanonicalEvent[],
  options?: {
    /** Delay in milliseconds between scripted events. */
    readonly delayMs?: number;
  },
): RecordingScriptedSource {
  const runs: { input: CanonicalRunInput; context: RunContext }[] = [];
  const source = scriptedCanonicalSource(events, {
    delayMs: options?.delayMs,
    onRun: (input, context) => {
      runs.push({ input, context });
    },
  });
  return { source, runs };
}
