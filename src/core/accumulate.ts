/**
 * Message accumulation (SPEC §3.6).
 *
 * `accumulateMessage` folds a canonical event stream into the final
 * message sequence in canonical history form (SPEC §4.3) plus the
 * {@link RunOutcome}. It is pure with respect to its input (events are
 * never mutated) and is used by finish hooks and persistence. Redaction
 * applies here: a `strands-redaction` data event replaces the affected
 * text block's content in the accumulated messages, so server-side
 * persistence never retains redacted content even though streamed deltas
 * cannot be retracted.
 *
 * The returned sequence is history form (ADR-030): assistant segments
 * interleaved with `tool` messages carrying each segment's
 * `tool-result` parts — the same shape `canonicalToStrandsMessages`
 * consumes, so an accumulated run re-enters history without loss. The
 * AI SDK edge merges the sequence into one UI message (§4.2).
 *
 * @packageDocumentation
 */

import { createAbortRace, pullWithAbort, returnIteratorBounded } from "./abort.js";
import { ProtocolViolationError, serializeError } from "./errors.js";
import { assertNever } from "./events.js";
import { makeWarning, type AdapterWarning } from "./warnings.js";
import {
  handleData,
  handleInterruptRequested,
  handleSource,
  handleTerminal,
} from "./accumulate-framing.js";
import {
  handleReasoningDelta,
  handleReasoningEnd,
  handleReasoningStart,
  handleTextDelta,
  handleTextEnd,
  handleTextStart,
} from "./accumulate-text.js";
import type { CanonicalEvent } from "./events.js";
import type { CanonicalMessage, CanonicalPart } from "./messages.js";
import { appendPart, createAccumulationState, type AccumulationState } from "./accumulate-state.js";
import { splitAccumulatedParts } from "./accumulate-split.js";
import {
  handleApprovalRequested,
  handleApprovalResponded,
  handleToolInputAvailable,
  handleToolInputError,
  handleToolInputStart,
  handleToolOutputAvailable,
  handleToolOutputDenied,
  handleToolOutputError,
} from "./accumulate-tools.js";
import type { RunOutcome } from "./ports.js";

type TextReasoningEvent = Extract<
  CanonicalEvent,
  {
    type:
      | "text-start"
      | "text-delta"
      | "text-end"
      | "reasoning-start"
      | "reasoning-delta"
      | "reasoning-end";
  }
>;

type ToolEvent = Extract<
  CanonicalEvent,
  {
    type:
      | "tool-input-start"
      | "tool-input-delta"
      | "tool-input-available"
      | "tool-input-error"
      | "tool-output-available"
      | "tool-output-error"
      | "tool-output-denied"
      | "tool-approval-requested"
      | "tool-approval-responded"
      | "tool-progress";
  }
>;

function isTextReasoningEvent(event: CanonicalEvent): event is TextReasoningEvent {
  return (
    event.type === "text-start" ||
    event.type === "text-delta" ||
    event.type === "text-end" ||
    event.type === "reasoning-start" ||
    event.type === "reasoning-delta" ||
    event.type === "reasoning-end"
  );
}

const TOOL_TYPES: ReadonlySet<CanonicalEvent["type"]> = new Set([
  "tool-input-start",
  "tool-input-delta",
  "tool-input-available",
  "tool-input-error",
  "tool-output-available",
  "tool-output-error",
  "tool-output-denied",
  "tool-approval-requested",
  "tool-approval-responded",
  "tool-progress",
]);

function isToolEvent(event: CanonicalEvent): event is ToolEvent {
  // Explicit set, never a prefix test (QA2-D52): unknown variants warn
  // and are ignored instead of reaching an exhaustive switch.
  return TOOL_TYPES.has(event.type);
}

const FRAMING_TYPES: ReadonlySet<CanonicalEvent["type"]> = new Set([
  "run-started",
  "run-finished",
  "run-error",
  "run-aborted",
  "step-started",
  "step-finished",
  "source",
  "file",
  "interrupt-requested",
  "data",
  "raw",
]);

function foldTextReasoning(state: AccumulationState, event: TextReasoningEvent): void {
  switch (event.type) {
    case "text-start":
      handleTextStart(state, event.blockId);
      return;
    case "text-delta":
      handleTextDelta(state, event.blockId, event.delta);
      return;
    case "text-end":
      handleTextEnd(state, event);
      return;
    case "reasoning-start":
      handleReasoningStart(state, event.blockId);
      return;
    case "reasoning-delta":
      handleReasoningDelta(state, event.blockId, event.delta);
      return;
    case "reasoning-end":
      handleReasoningEnd(state, event.blockId, event);
      return;
  }
}

function foldTool(state: AccumulationState, event: ToolEvent): void {
  switch (event.type) {
    case "tool-input-start":
      handleToolInputStart(state, event);
      return;
    case "tool-input-delta":
    case "tool-progress":
      return;
    case "tool-input-available":
      handleToolInputAvailable(state, event);
      return;
    case "tool-input-error":
      handleToolInputError(state, event);
      return;
    case "tool-output-available":
      handleToolOutputAvailable(state, event);
      return;
    case "tool-output-error":
      handleToolOutputError(state, event);
      return;
    case "tool-output-denied":
      handleToolOutputDenied(state, event);
      return;
    case "tool-approval-requested":
      handleApprovalRequested(state, event);
      return;
    case "tool-approval-responded":
      handleApprovalResponded(state, event);
      return;
  }
}

function foldFraming(
  state: AccumulationState,
  event: Exclude<CanonicalEvent, TextReasoningEvent | ToolEvent>,
): void {
  switch (event.type) {
    case "run-started":
      state.messageId = event.messageId;
      return;
    case "run-finished":
    case "run-error":
    case "run-aborted":
      handleTerminal(state, event);
      return;
    case "step-started":
      state.stepIndex += 1;
      appendPart(state, { type: "step-start" });
      return;
    case "step-finished":
    case "raw":
      return;
    case "source":
      handleSource(state, event);
      return;
    case "file":
      appendPart(state, { type: "file", file: event.file });
      return;
    case "interrupt-requested":
      handleInterruptRequested(state, event);
      return;
    case "data":
      handleData(state, event);
      return;
    default:
      assertNever(event, "accumulateMessage framing");
  }
}

function foldEvent(state: AccumulationState, event: CanonicalEvent): void {
  if (state.outcome !== undefined) {
    return;
  }
  if (isTextReasoningEvent(event)) {
    foldTextReasoning(state, event);
    return;
  }
  if (isToolEvent(event)) {
    foldTool(state, event);
    return;
  }
  if (FRAMING_TYPES.has(event.type)) {
    foldFraming(state, event);
    return;
  }
  state.warn(
    makeWarning(
      "unknown-event",
      `Unknown canonical event "${event.type}" ignored in accumulation.`,
    ),
  );
}

function buildMessages(state: AccumulationState): CanonicalMessage[] {
  const parts = state.parts.filter((part): part is CanonicalPart => part !== undefined);
  return splitAccumulatedParts(parts, state.messageId);
}

/**
 * Result of {@link accumulateMessage}: the accumulated message sequence
 * in canonical history form plus the settled run outcome (whose
 * `messages` field carries the same sequence).
 *
 * @public
 */
export type AccumulateMessageResult = {
  /** The accumulated message sequence in canonical history form. */
  readonly messages: readonly CanonicalMessage[];
  /** The settled run outcome; its `messages` field carries the same sequence. */
  readonly outcome: RunOutcome;
};

/**
 * Options for {@link accumulateMessage}.
 *
 * @public
 */
export type AccumulateMessageOptions = {
  /** Aborting settles accumulation promptly with an aborted outcome. */
  readonly signal?: AbortSignal | undefined;
  /** Receives warnings for ignored unknown variants and lossy payloads. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
};

/**
 * Folds a canonical event stream into the final message sequence
 * (canonical history form, SPEC §4.3) and the run outcome.
 *
 * Rules beyond plain part assembly (SPEC §3.6): redaction `replaceContent`
 * replaces the open (or most recent in-step) text block; tool parts carry
 * `providerExecuted` from the available event, else the start event; an
 * output without input accumulates as a tool-call part with `input: {}` and
 * `toolName` from the event or `"unknown"` (the wire repair never
 * synthesizes input, but a persisted message must stay valid); `raw` events
 * are skipped; `data` events become parts unless transient. Assembly
 * splits the folded parts into assistant segments and `tool` messages:
 * a pending tool message flushes when a non-`tool-result` part arrives
 * and every tool call in the current segment has a result, or at the
 * run terminal; results are ordered by their calls' order;
 * `run-started.messageId` goes on the first assistant segment only. A
 * stream that ends without a terminal event settles as a
 * protocol-violation error outcome. Pulling stops at the terminal event
 * (QA2-D48); with a `signal`, every pull races abort (ADR-039) and an
 * abort settles as an aborted outcome over the parts folded so far.
 * Unknown event variants warn `unknown-event` and are ignored.
 *
 * @param events - The canonical event stream.
 * @param options - Optional abort signal and warning sink.
 * @returns The accumulated messages and the run outcome (with
 * `messages` set).
 * @public
 */
export async function accumulateMessage(
  events: AsyncIterable<CanonicalEvent>,
  options?: AccumulateMessageOptions,
): Promise<AccumulateMessageResult> {
  const state = createAccumulationState(options?.onWarning);
  const iterator = events[Symbol.asyncIterator]();
  const race = options?.signal === undefined ? undefined : createAbortRace(options.signal);
  let thrown: unknown;
  let aborted = false;
  try {
    for (;;) {
      const pull = await pullWithAbort(iterator, race);
      if (pull.kind === "aborted") {
        aborted = true;
        break;
      }
      if (pull.kind === "done") {
        break;
      }
      if (pull.kind === "threw") {
        thrown = pull.error;
        break;
      }
      foldEvent(state, pull.value);
      if (state.outcome !== undefined) {
        break;
      }
    }
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
  const messages = buildMessages(state);
  const settled = settleOutcome(state, aborted, thrown);
  const outcome: RunOutcome = { ...settled, messages };
  return { messages, outcome };
}

function settleOutcome(state: AccumulationState, aborted: boolean, thrown: unknown): RunOutcome {
  if (state.outcome !== undefined) {
    return state.outcome;
  }
  if (aborted) {
    return { status: "aborted" };
  }
  return {
    status: "error",
    error: serializeError(
      thrown !== undefined
        ? thrown
        : new ProtocolViolationError("Canonical stream ended without a terminal event."),
    ),
  };
}
