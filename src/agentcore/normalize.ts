/**
 * AgentCore envelope normalizer (SPEC §6.5).
 *
 * Maps SSE frames to canonical events for TypeScript agents: raw Strands
 * events (through the injected dialect translator seam), canonical
 * passthrough (re-stamped with this run's identity and gapless
 * sequence, RC-16), legacy WireEvents, text shorthand, and unknown
 * JSON (`raw`). The normalizer owns the per-run sequence counter and
 * run/step framing for the shorthand and legacy paths.
 *
 * Dialect seam (FF-1, ADR-037): `agentcore` never imports the Strands
 * dialect. The seam types live in core ({@link StrandsDialectPort});
 * the Strands translator is injected, and root composition wires the
 * dialect's `strandsDialectTranslator` as the default. Without a
 * translator, Strands-shaped frames fail the run with a configuration
 * error naming the missing wiring (ADR-037) instead of silently
 * completing an empty run.
 *
 * EOF policy (ADR-042): a frame stream that ends without terminal
 * evidence settles `run-error`/`upstream-protocol`; shorthand text is
 * the one dialect that completes at EOF (SPEC §6.5.1). Frame pulls
 * race the abort signal (ADR-039.1), so a hanging upstream can never
 * hang settlement.
 *
 * @packageDocumentation
 */

import {
  createAbortRace,
  pullWithAbort,
  returnIteratorBounded,
  type AbortRace,
} from "../core/abort.js";
import { UpstreamProtocolError, serializeError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome, StrandsDialectOptions, StrandsDialectPort } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import { classifyFrame } from "./normalize-classify.js";
import { Normalizer } from "./normalizer.js";
import type { SseFrame } from "./sse.js";

export type { StrandsDialectOptions, StrandsDialectPort } from "../core/ports.js";

/**
 * Options for {@link normalizeAgentCoreFrames}.
 *
 * @public
 */
export type NormalizeAgentCoreFramesOptions = {
  /** Run id stamped on emitted events; defaults to a generated id. */
  readonly runId?: string | undefined;
  /** Id generator for blocks and steps created while normalizing. */
  readonly generateId?: () => string;
  /** Warning sink for lossy normalization conversions. */
  readonly onWarning?: (warning: AdapterWarning) => void;
  /**
   * Fail the run on envelope shape violations instead of handling them leniently. Default `false`.
   */
  readonly strictEnvelopes?: boolean;
  /** Strands dialect translator seam; required when frames carry Strands events. */
  readonly strandsTranslator?: StrandsDialectPort | undefined;
  /** Options forwarded to the Strands dialect translator. */
  readonly strands?: StrandsDialectOptions | undefined;
  /** Abort signal; aborting settles the run as `run-aborted`. */
  readonly signal?: AbortSignal | undefined;
};

async function processFrame(
  normalizer: Normalizer,
  frame: SseFrame,
  options?: NormalizeAgentCoreFramesOptions,
): Promise<CanonicalEvent[]> {
  const translator = options?.strandsTranslator;
  const classification = classifyFrame(frame, {
    strictEnvelopes: options?.strictEnvelopes ?? false,
    isStrandsEvent:
      translator === undefined ? undefined : (value: unknown) => translator.isEvent(value),
  });
  for (const warning of classification.warnings) {
    normalizer.warning(warning);
  }
  const out: CanonicalEvent[] = [];
  await normalizer.handleAction(classification.action, out);
  return out;
}

async function settleAbortedEvents(normalizer: Normalizer): Promise<CanonicalEvent[]> {
  const out: CanonicalEvent[] = [];
  await normalizer.settleAborted(out);
  return out;
}

async function* settleAtEof(
  normalizer: Normalizer,
  signal: AbortSignal | undefined,
): AsyncGenerator<CanonicalEvent> {
  if (normalizer.outcome !== undefined) {
    return;
  }
  if (signal?.aborted === true) {
    yield* await settleAbortedEvents(normalizer);
    return;
  }
  const out: CanonicalEvent[] = [];
  await normalizer.finish(out);
  yield* out;
}

type PullOutcome =
  | { readonly kind: "frame"; readonly frame: SseFrame }
  | { readonly kind: "stop" }
  | { readonly kind: "aborted" };

async function pullFrame(
  iterator: AsyncIterator<SseFrame>,
  race: AbortRace | undefined,
  signal: AbortSignal | undefined,
): Promise<PullOutcome> {
  if (signal?.aborted === true) {
    return { kind: "aborted" };
  }
  const pulled = await pullWithAbort(iterator, race);
  if (pulled.kind === "aborted") {
    return { kind: "aborted" };
  }
  if (pulled.kind === "threw") {
    throw pulled.error;
  }
  if (pulled.kind === "done") {
    return { kind: "stop" };
  }
  return { kind: "frame", frame: pulled.value };
}

/**
 * Normalizes AgentCore SSE frames to canonical events (SPEC §6.5).
 *
 * @param frames - The SSE frame stream.
 * @param options - Run identity, strictness, dialect seam, abort signal.
 * @returns An async generator of canonical events; its return value is the outcome.
 * @public
 */
export async function* normalizeAgentCoreFrames(
  frames: AsyncIterable<SseFrame>,
  options?: NormalizeAgentCoreFramesOptions,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const normalizer = new Normalizer(options);
  const iterator = frames[Symbol.asyncIterator]();
  const signal = options?.signal;
  const race: AbortRace | undefined = signal === undefined ? undefined : createAbortRace(signal);
  // Return-unwind (consumer abandoned the stream) skips EOF
  // settlement; the translator pump must still be torn down or its
  // generator stays suspended awaiting input forever. Settlement
  // runs inside the try so a return completion queued behind a
  // pending await cannot mark the loop complete yet skip it.
  let settled = false;
  try {
    for (;;) {
      const pulled = await pullFrame(iterator, race, signal);
      if (pulled.kind === "aborted") {
        yield* await settleAbortedEvents(normalizer);
        break;
      }
      if (pulled.kind === "stop") {
        break;
      }
      yield* await processFrame(normalizer, pulled.frame, options);
      if (normalizer.outcome !== undefined) {
        break;
      }
    }
    yield* settleAtEof(normalizer, signal);
    settled = true;
    return (
      normalizer.outcome ?? {
        status: "error",
        error: serializeError(
          new UpstreamProtocolError("AgentCore stream ended without a terminal event."),
        ),
      }
    );
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
    if (!settled) {
      await normalizer.teardown();
    }
  }
}
