/**
 * Strands events → canonical events (SPEC §5.2–§5.5).
 *
 * The dialect unwraps `modelStreamUpdateEvent`, suppresses the SDK's
 * triple emission (deltas are truth; assembled blocks finalize;
 * `modelMessageEvent` contributes usage and step finish only), maps
 * retries, redactions, interrupts, and structured output, and settles
 * exactly one terminal event. Nothing throws across this boundary:
 * upstream throws become `run-error` (or `run-aborted` /
 * `run-finished{length}` for abort- and max-tokens-shaped failures).
 *
 * @packageDocumentation
 */

import {
  createAbortRace,
  pullWithAbort,
  returnIteratorBounded,
  type PullResult,
} from "../core/abort.js";
import { AdapterInvariantError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome, StrandsDialectOptions, StrandsDialectPort } from "../core/ports.js";
import { StrandsDialectTranslator, type StrandsToCanonicalOptions } from "./events-translator.js";
import { isStrandsStreamEvent } from "./guards.js";

export type { DocumentRegistryEntry } from "../core/documents.js";
export type { StrandsToCanonicalOptions } from "./events-translator.js";

type IterationOutcome = {
  thrown: unknown;
  aborted: boolean;
};

function applyPullOutcome(outcome: IterationOutcome, pull: PullResult<unknown>): void {
  if (pull.kind === "threw") {
    outcome.thrown = pull.error;
  }
  if (pull.kind === "aborted") {
    outcome.aborted = true;
  }
}

/** Post-terminal upstream events are drained-and-warned up to this cap (ADR-040.4). */
const POST_TERMINAL_DRAIN_CAP = 1000;

/**
 * Buffered-current iteration (ADR-040.1): `current` is pushed only
 * after the following pull settles, so a throw or abort on that pull
 * still delivers `current` (with `next=undefined`) before settlement.
 * Every pull races the abort signal (ADR-039.1); a pre-aborted signal
 * performs zero pulls. After the translator settles its terminal,
 * remaining upstream events are drained with an
 * `event-after-terminal` warning each, capped at
 * {@link POST_TERMINAL_DRAIN_CAP}.
 */
async function* iterateBuffered(
  translator: StrandsDialectTranslator,
  events: AsyncIterable<unknown>,
  signal: AbortSignal | undefined,
  outcome: IterationOutcome,
): AsyncGenerator<CanonicalEvent, void, undefined> {
  const iterator = events[Symbol.asyncIterator]();
  const race = signal === undefined ? undefined : createAbortRace(signal);
  let postTerminalDrained = 0;
  try {
    let current = await pullWithAbort(iterator, race);
    while (current.kind === "event") {
      if (translator.terminal) {
        translator.push(current.value, undefined);
        postTerminalDrained += 1;
        if (postTerminalDrained >= POST_TERMINAL_DRAIN_CAP) {
          break;
        }
        current = await pullWithAbort(iterator, race);
        continue;
      }
      const next = await pullWithAbort(iterator, race);
      if (next.kind === "event") {
        yield* translator.push(current.value, next.value);
        const handlerError = translator.takeHandlerError();
        if (handlerError !== undefined) {
          outcome.thrown = handlerError;
          break;
        }
        current = next;
        continue;
      }
      yield* translator.push(current.value, undefined);
      applyPullOutcome(outcome, next);
      break;
    }
    applyPullOutcome(outcome, current);
    const handlerError = translator.takeHandlerError();
    if (handlerError !== undefined && outcome.thrown === undefined) {
      outcome.thrown = handlerError;
    }
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
}

/**
 * Translates a Strands event stream (in-process events or wire JSON)
 * into canonical events. The input may be any async iterable of
 * unknown values; malformed items become `raw` events. Exactly one
 * terminal event is emitted; upstream throws settle as `run-error`
 * unless abort- or max-tokens-shaped.
 *
 * @param events - The Strands event stream.
 * @param options - Run id, warning sink, and dialect options.
 * @returns The canonical event stream.
 * @public
 */
export async function* strandsEventsToCanonical(
  events: AsyncIterable<unknown>,
  options?: StrandsToCanonicalOptions,
): AsyncGenerator<CanonicalEvent, void, undefined> {
  const translator = new StrandsDialectTranslator(options ?? {});
  yield* translator.start(options?.messageId);
  const outcome: IterationOutcome = {
    thrown: undefined,
    aborted: options?.signal?.aborted ?? false,
  };
  yield* iterateBuffered(translator, events, options?.signal, outcome);
  yield* translator.finish(outcome.thrown, outcome.aborted);
}

function outcomeFromTerminal(event: CanonicalEvent): RunOutcome | undefined {
  if (event.type === "run-finished") {
    return {
      status: "completed",
      finishReason: event.finishReason,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  if (event.type === "run-error") {
    return {
      status: "error",
      error: event.error,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  if (event.type === "run-aborted") {
    return {
      status: "aborted",
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
  }
  return undefined;
}

async function* translateViaDialect(
  events: AsyncIterable<unknown>,
  options?: StrandsDialectOptions,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  let outcome: RunOutcome | undefined;
  const canonical = strandsEventsToCanonical(events, {
    documents: options?.documents,
    maxToolInputBytes: options?.maxToolInputBytes,
    showStructuredOutputTool: options?.showStructuredOutputTool,
    onWarning: options?.onWarning,
    runId: options?.runId,
    messageId: options?.messageId,
    signal: options?.signal,
  });
  for await (const event of canonical) {
    outcome = outcomeFromTerminal(event) ?? outcome;
    yield event;
  }
  // strandsEventsToCanonical settles exactly one terminal event; a
  // missing outcome is a translator invariant violation, never a
  // silent success (QA2-D43).
  if (outcome === undefined) {
    throw new AdapterInvariantError("Strands dialect translation ended without a terminal event.");
  }
  return outcome;
}

/**
 * The Strands dialect as a core {@link StrandsDialectPort} (ADR-037):
 * `isEvent` is `isStrandsStreamEvent`; `translate` wraps
 * `strandsEventsToCanonical`, forwards run identity and the abort
 * signal, and derives the `RunOutcome` from the terminal canonical
 * event. Root composition wires this as the `agentCoreSource`
 * default; `./agentcore` subpath consumers pass it explicitly as
 * `strandsTranslator`.
 *
 * @public
 */
export const strandsDialectTranslator: StrandsDialectPort = {
  isEvent: (value: unknown): boolean => isStrandsStreamEvent(value),
  translate: translateViaDialect,
};
