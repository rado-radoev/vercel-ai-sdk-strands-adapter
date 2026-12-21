/**
 * Non-streaming AgentCore body legs (SPEC §6.6): single-JSON
 * responses (with the raw-response fallback, F26b) and text
 * shorthand terminals. Split from `source-stream.ts` for the
 * module-size cap.
 *
 * @packageDocumentation
 */

import { UpstreamProtocolError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import { toJsonValue } from "../core/json.js";
import { DEFAULT_MAX_BODY_BYTES } from "../core/limits.js";
import type { RunOutcome } from "../core/ports.js";
import { makeWarning } from "../core/warnings.js";
import { iterableOf } from "./async-queue.js";
import type { CanonicalDraft } from "./legacy-wire.js";
import { normalizeAgentCoreFrames } from "./normalize.js";
import { collectBodyBytes, decodeTextFatal } from "./source-body.js";
import {
  normalizeOptions,
  yieldTracked,
  type SourceStreamContext,
  type StreamTools,
} from "./source-stamper.js";
import type { SseFrame } from "./sse.js";
import type { AgentCoreInvokeResult } from "./transport.js";

/** @internal */
export function* shorthandTerminal(
  tools: StreamTools,
  text: string,
): Generator<CanonicalEvent, RunOutcome> {
  if (text.length === 0) {
    throw new UpstreamProtocolError("AgentCore returned an empty response body.");
  }
  const { stamper, tracker } = tools;
  const events: CanonicalDraft[] = [
    { type: "run-started", protocolVersion: "1" },
    { type: "step-started", stepId: "agentcore-step-1" },
    { type: "text-start", blockId: "shorthand-text-1" },
    { type: "text-delta", blockId: "shorthand-text-1", delta: text },
    { type: "text-end", blockId: "shorthand-text-1" },
    { type: "step-finished", stepId: "agentcore-step-1", finishReason: "stop" },
    { type: "run-finished", finishReason: "stop" },
  ];
  for (const draft of events) {
    const event = stamper.stamp(draft);
    tracker.track(event);
    yield event;
  }
  return { status: "completed", finishReason: "stop" };
}

async function collectNormalized(
  frames: readonly SseFrame[],
  context: SourceStreamContext,
): Promise<{ readonly events: CanonicalEvent[]; readonly outcome: RunOutcome | undefined }> {
  const normalized = normalizeAgentCoreFrames(iterableOf(frames), normalizeOptions(context));
  const events: CanonicalEvent[] = [];
  for (;;) {
    const next = await normalized.next();
    if (next.done) {
      return { events, outcome: next.value };
    }
    events.push(next.value);
  }
}

function hasContentEvent(events: readonly CanonicalEvent[]): boolean {
  return events.some(
    (event) =>
      event.type !== "raw" &&
      event.type !== "run-started" &&
      event.type !== "run-finished" &&
      event.type !== "run-error" &&
      event.type !== "run-aborted" &&
      event.type !== "step-started" &&
      event.type !== "step-finished",
  );
}

function* rawResponseTerminal(
  tools: StreamTools,
  parsed: unknown,
): Generator<CanonicalEvent, RunOutcome> {
  const { stamper, tracker } = tools;
  const drafts: CanonicalDraft[] = [
    { type: "run-started", protocolVersion: "1" },
    { type: "step-started", stepId: "agentcore-step-1" },
    { type: "data", name: "strands-response", data: toJsonValue(parsed) },
    { type: "step-finished", stepId: "agentcore-step-1", finishReason: "stop" },
    { type: "run-finished", finishReason: "stop" },
  ];
  for (const draft of drafts) {
    const event = stamper.stamp(draft);
    tracker.track(event);
    yield event;
  }
  return { status: "completed", finishReason: "stop" };
}

/** @internal */
export async function* streamJsonBody(
  result: AgentCoreInvokeResult,
  context: SourceStreamContext,
  tools: StreamTools,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const bytes = await collectBodyBytes(result.body, DEFAULT_MAX_BODY_BYTES, context.signal);
  const text = decodeTextFatal(bytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (thrown) {
    throw new UpstreamProtocolError("AgentCore JSON response is not valid JSON.", {
      cause: thrown,
    });
  }
  context.warn(
    makeWarning("non-streaming-response", "AgentCore returned a non-streaming JSON response."),
  );
  if (typeof parsed === "string") {
    return yield* shorthandTerminal(tools, parsed);
  }
  const { events, outcome } = await collectNormalized([{ data: JSON.stringify(parsed) }], context);
  if (events.some((event) => event.type === "raw") && !hasContentEvent(events)) {
    return yield* rawResponseTerminal(tools, parsed);
  }
  yield* yieldTracked(tools, events);
  const settled = outcome ?? tools.tracker.outcome();
  if (settled === undefined) {
    throw new UpstreamProtocolError("AgentCore stream ended without a terminal event.");
  }
  return settled;
}

/** @internal */
export async function* streamTextBody(
  body: AsyncIterable<Uint8Array>,
  context: SourceStreamContext,
  tools: StreamTools,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const bytes = await collectBodyBytes(body, DEFAULT_MAX_BODY_BYTES, context.signal);
  const text = decodeTextFatal(bytes);
  context.warn(
    makeWarning("non-streaming-response", "AgentCore returned a non-streaming text response."),
  );
  return yield* shorthandTerminal(tools, text);
}
