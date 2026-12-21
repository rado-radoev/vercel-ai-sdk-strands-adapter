/**
 * Content-type branching for AgentCore invoke results (SPEC §6.6):
 * SSE pipeline, NDJSON tolerance, single-JSON responses, and text
 * shorthand terminals.
 *
 * One stamper owns run identity and gapless sequence across every
 * leg: normalizer output is adopted into its counters, `parseEvent`
 * hook output is re-stamped through it (QA2-D26), and failure
 * settlement emits `run-started` before any terminal (QA2-D27).
 * Frame pulls race the abort signal (ADR-039.1); a retryable
 * failure before the first event is rethrown for the source retry
 * policy (QA2-D46). Nothing here settles blank success (ADR-042).
 *
 * @packageDocumentation
 */

import {
  createAbortRace,
  isCausedByAbort,
  pullWithAbort,
  returnIteratorBounded,
  type AbortRace,
} from "../core/abort.js";
import {
  AdapterError,
  UpstreamProtocolError,
  serializeError,
  toAdapterError,
} from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome } from "../core/ports.js";
import { createBarrierPump, type BarrierPump } from "./async-queue.js";
import { normalizeAgentCoreFrames } from "./normalize.js";
import { ndjsonFrames, peekFirstLine } from "./source-body.js";
import {
  createStreamTools,
  normalizeOptions,
  yieldTracked,
  type SourceStreamContext,
  type StreamTools,
} from "./source-stamper.js";
import { streamJsonBody, streamTextBody } from "./source-json.js";
import { parseSseStream, type SseFrame } from "./sse.js";
import type { AgentCoreInvokeResult } from "./transport.js";

function* handleHookFrame(
  tools: StreamTools,
  hooked: CanonicalEvent | readonly CanonicalEvent[],
): Generator<CanonicalEvent> {
  const events: readonly CanonicalEvent[] = Array.isArray(hooked) ? hooked : [hooked];
  for (const event of events) {
    if (event.type === "run-started" && tools.stamper.started()) {
      continue;
    }
    if (event.type !== "run-started") {
      const startedEvent = tools.stamper.ensureStarted();
      if (startedEvent !== undefined) {
        tools.tracker.track(startedEvent);
        yield startedEvent;
      }
    }
    const stamped = tools.stamper.restamp(event);
    tools.tracker.track(stamped);
    yield stamped;
  }
}

type FrameStep = "continue" | "stop";

async function* processFrame(
  tools: StreamTools,
  pump: BarrierPump<SseFrame, CanonicalEvent, RunOutcome>,
  context: SourceStreamContext,
  frame: SseFrame,
): AsyncGenerator<CanonicalEvent, FrameStep> {
  const hooked = context.parseEvent?.(frame);
  if (hooked !== undefined) {
    yield* handleHookFrame(tools, hooked);
    if (tools.tracker.outcome() !== undefined) {
      await pump.close();
      return "stop";
    }
    return "continue";
  }
  try {
    await pump.push(frame);
  } catch {
    return "stop";
  }
  yield* yieldTracked(tools, pump.takeOutputs());
  return pump.error() === undefined ? "continue" : "stop";
}

type FrameLoopArgs = {
  readonly tools: StreamTools;
  readonly pump: BarrierPump<SseFrame, CanonicalEvent, RunOutcome>;
  readonly context: SourceStreamContext;
  readonly iterator: AsyncIterator<SseFrame>;
  readonly race: AbortRace;
};

async function* runFrameLoop(args: FrameLoopArgs): AsyncGenerator<CanonicalEvent> {
  const { tools, pump, context, iterator, race } = args;
  for (;;) {
    if (tools.tracker.outcome() !== undefined || context.signal.aborted) {
      return;
    }
    const pulled = await pullWithAbort(iterator, race);
    if (pulled.kind === "aborted" || pulled.kind === "done") {
      return;
    }
    if (pulled.kind === "threw") {
      throw pulled.error;
    }
    const step = yield* processFrame(tools, pump, context, pulled.value);
    if (step === "stop") {
      return;
    }
  }
}

async function* streamFrames(
  frames: AsyncIterable<SseFrame>,
  context: SourceStreamContext,
  tools: StreamTools,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const pump = createBarrierPump<SseFrame, CanonicalEvent, RunOutcome>((input) =>
    normalizeAgentCoreFrames(input, normalizeOptions(context)),
  );
  const race = createAbortRace(context.signal);
  const iterator = frames[Symbol.asyncIterator]();
  // Consumer-return unwind (the driver abandoned this run) must
  // close the pump: finish() is skipped on that path, and without
  // close the pump's downstream normalizer would stay suspended
  // awaiting input forever. Settlement runs inside the try so a
  // return completion queued behind a pending await cannot mark
  // the loop complete yet skip it. Normal EOF and abort paths
  // settle through finish() for EOF synthesis.
  let settled = false;
  try {
    yield* runFrameLoop({ tools, pump, context, iterator, race });
    const tracked = tools.tracker.outcome();
    if (tracked !== undefined) {
      return tracked;
    }
    await pump.finish();
    yield* yieldTracked(tools, pump.takeOutputs());
    const pumpError = pump.error();
    if (pumpError !== undefined && tools.tracker.outcome() === undefined) {
      throw pumpError instanceof Error ? pumpError : toAdapterError(pumpError);
    }
    const outcome = pump.outcome() ?? tools.tracker.outcome();
    if (outcome === undefined) {
      throw new UpstreamProtocolError("AgentCore stream ended without a terminal event.");
    }
    settled = true;
    return outcome;
  } finally {
    await returnIteratorBounded(iterator, race);
    race.dispose();
    if (!settled) {
      await pump.close();
    }
  }
}

function ndjsonBodyFrames(
  body: AsyncIterable<Uint8Array>,
  context: SourceStreamContext,
): AsyncIterable<SseFrame> {
  return ndjsonFrames(body, { maxFrameBytes: context.maxFrameBytes, signal: context.signal });
}

async function* dispatchInvokeResult(
  result: AgentCoreInvokeResult,
  context: SourceStreamContext,
  tools: StreamTools,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const contentType = (result.contentType ?? "").toLowerCase();
  if (contentType.includes("text/event-stream")) {
    // TC-E11 variant: an NDJSON body mislabeled as SSE is sniffed by
    // its first line; genuine SSE (data:/event:/comment) never is.
    const peekedSse = await peekFirstLine(result.body, context.signal);
    if (peekedSse.line.startsWith("{")) {
      return yield* streamFrames(ndjsonBodyFrames(peekedSse.replay, context), context, tools);
    }
    return yield* streamFrames(
      parseSseStream(peekedSse.replay, {
        maxFrameBytes: context.maxFrameBytes,
        signal: context.signal,
      }),
      context,
      tools,
    );
  }
  if (contentType.includes("application/x-ndjson")) {
    return yield* streamFrames(ndjsonBodyFrames(result.body, context), context, tools);
  }
  if (contentType.includes("application/json")) {
    return yield* streamJsonBody(result, context, tools);
  }
  const peeked = await peekFirstLine(result.body, context.signal);
  if (peeked.line.startsWith("{")) {
    return yield* streamFrames(ndjsonBodyFrames(peeked.replay, context), context, tools);
  }
  return yield* streamTextBody(peeked.replay, context, tools);
}

function* settleStreamFailure(
  tools: StreamTools,
  context: SourceStreamContext,
  thrown: unknown,
): Generator<CanonicalEvent, RunOutcome> {
  const settled = tools.tracker.outcome();
  if (settled !== undefined) {
    return settled;
  }
  const aborted = isCausedByAbort(thrown) || context.signal.aborted;
  if (
    !aborted &&
    tools.tracker.emitted() === 0 &&
    thrown instanceof AdapterError &&
    thrown.retryable
  ) {
    throw thrown;
  }
  const startedEvent = tools.stamper.ensureStarted();
  if (startedEvent !== undefined) {
    tools.tracker.track(startedEvent);
    yield startedEvent;
  }
  if (aborted) {
    const abortedEvent = tools.stamper.stamp({ type: "run-aborted" });
    tools.tracker.track(abortedEvent);
    yield abortedEvent;
    return { status: "aborted" };
  }
  const adapterError = toAdapterError(thrown);
  const errorEvent = tools.stamper.stamp({
    type: "run-error",
    error: serializeError(adapterError),
  });
  tools.tracker.track(errorEvent);
  yield errorEvent;
  return { status: "error", error: serializeError(adapterError) };
}

/**
 * Streams one successful invoke result as canonical events.
 *
 * @param result - The invoke result (status below 400).
 * @param context - Per-run streaming context.
 * @returns Canonical events; return value is the outcome.
 * @internal
 */
export async function* streamInvokeResult(
  result: AgentCoreInvokeResult,
  context: SourceStreamContext,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const tools = createStreamTools(context.runId);
  try {
    return yield* dispatchInvokeResult(result, context, tools);
  } catch (thrown) {
    return yield* settleStreamFailure(tools, context, thrown);
  }
}
