// #region redaction-transform
import type {
  CanonicalEvent,
  CanonicalEventTransform,
  ReasoningDeltaEvent,
  ReasoningEndEvent,
  ReasoningStartEvent,
  TextDeltaEvent,
  TextEndEvent,
  TextStartEvent,
} from "strands-ai-sdk-adapter/core";

/**
 * Hard redaction for streamed text and reasoning.
 *
 * A per-delta regex cannot redact reliably: an email address can be
 * split across two deltas ("ada@" + "example.com"), and by the time
 * the second half arrives the first half is already on the wire.
 * This transform therefore buffers each text/reasoning block until
 * its end event, redacts the complete text, and re-emits it as one
 * delta. The trade-off is latency: content appears block-by-block
 * instead of token-by-token. That is the price of a guarantee —
 * see the README for when to pay it.
 *
 * Buffered blocks flush before a terminal event (`run-finished`,
 * `run-error`, `run-aborted`) so redacted content is never stranded
 * behind the run's end, and again at stream end as a backstop.
 */

// Bounded quantifiers throughout: an unbounded email pattern
// backtracks quadratically on long non-matching input, and this
// regex runs over model output.
const EMAIL_PATTERN =
  /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z]{2,24}/g;
const PHONE_PATTERN = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/g;

export function redactText(text: string): string {
  return text.replace(EMAIL_PATTERN, "[redacted-email]").replace(PHONE_PATTERN, "[redacted-phone]");
}

type OpenBlock =
  | { readonly kind: "text"; readonly start: TextStartEvent; text: string }
  | { readonly kind: "reasoning"; readonly start: ReasoningStartEvent; text: string };

function flushBlock(block: OpenBlock, end: TextEndEvent | ReasoningEndEvent): CanonicalEvent[] {
  const redacted = redactText(block.text);
  const events: CanonicalEvent[] = [block.start];
  if (redacted !== "") {
    if (block.kind === "text") {
      const delta: TextDeltaEvent = {
        runId: block.start.runId,
        sequence: block.start.sequence,
        type: "text-delta",
        blockId: block.start.blockId,
        delta: redacted,
      };
      events.push(delta);
    } else {
      const delta: ReasoningDeltaEvent = {
        runId: block.start.runId,
        sequence: block.start.sequence,
        type: "reasoning-delta",
        blockId: block.start.blockId,
        delta: redacted,
      };
      events.push(delta);
    }
  }
  events.push(end);
  return events;
}

function synthesizedEnd(block: OpenBlock): TextEndEvent | ReasoningEndEvent {
  if (block.kind === "text") {
    return {
      runId: block.start.runId,
      sequence: block.start.sequence,
      type: "text-end",
      blockId: block.start.blockId,
    };
  }
  return {
    runId: block.start.runId,
    sequence: block.start.sequence,
    type: "reasoning-end",
    blockId: block.start.blockId,
  };
}

function isTerminal(event: CanonicalEvent): boolean {
  return (
    event.type === "run-finished" || event.type === "run-error" || event.type === "run-aborted"
  );
}

/** Buffers text/reasoning blocks and redacts emails/phone numbers per block. */
export function redactionTransform(): CanonicalEventTransform {
  return async function* redact(events) {
    const open = new Map<string, OpenBlock>();
    const flushAll = function* (): Generator<CanonicalEvent> {
      for (const block of open.values()) {
        yield* flushBlock(block, synthesizedEnd(block));
      }
      open.clear();
    };
    for await (const event of events) {
      if (event.type === "text-start") {
        open.set(event.blockId, { kind: "text", start: event, text: "" });
        continue;
      }
      if (event.type === "reasoning-start") {
        open.set(event.blockId, { kind: "reasoning", start: event, text: "" });
        continue;
      }
      if (event.type === "text-delta" || event.type === "reasoning-delta") {
        const block = open.get(event.blockId);
        if (block !== undefined) {
          block.text += event.delta;
          continue;
        }
        yield { ...event, delta: redactText(event.delta) };
        continue;
      }
      if (event.type === "text-end" || event.type === "reasoning-end") {
        const block = open.get(event.blockId);
        if (block !== undefined) {
          open.delete(event.blockId);
          yield* flushBlock(block, event);
          continue;
        }
      }
      if (isTerminal(event)) {
        yield* flushAll();
      }
      yield event;
    }
    // Stream ended with blocks still open (abort/error upstream):
    // flush what was buffered, redacted, before closing.
    yield* flushAll();
  };
}
// #endregion redaction-transform
