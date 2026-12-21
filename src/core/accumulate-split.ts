/**
 * History-form splitting for `accumulateMessage` (SPEC §3.6, §4.3;
 * ADR-030).
 *
 * Accumulation folds parts in stream order; this pure assembly step
 * splits that flat part list into canonical history form: assistant
 * segments, each followed by a `tool` message carrying the segment's
 * `tool-result` parts. A pending tool message flushes when a
 * non-`tool-result` part arrives and every tool call in the current
 * segment has a result, or at the end of the stream. Results are
 * ordered by their calls' order in the segment. Calls still unpaired
 * at the end stay in their segment (honest frontier state).
 *
 * @packageDocumentation
 */

import type { CanonicalMessage, CanonicalPart, CanonicalToolResultPart } from "./messages.js";

type Segment = {
  parts: CanonicalPart[];
  callOrder: string[];
  results: Map<string, CanonicalToolResultPart>;
};

function createSegment(): Segment {
  return { parts: [], callOrder: [], results: new Map() };
}

function segmentComplete(segment: Segment): boolean {
  if (segment.results.size === 0) {
    return false;
  }
  return segment.callOrder.every((toolCallId) => segment.results.has(toolCallId));
}

function orderedResults(segment: Segment): CanonicalToolResultPart[] {
  const ordered: CanonicalToolResultPart[] = [];
  const emitted = new Set<string>();
  for (const toolCallId of segment.callOrder) {
    const result = segment.results.get(toolCallId);
    if (result !== undefined) {
      ordered.push(result);
      emitted.add(toolCallId);
    }
  }
  for (const [toolCallId, result] of segment.results) {
    if (!emitted.has(toolCallId)) {
      ordered.push(result);
    }
  }
  return ordered;
}

/**
 * Splits accumulated parts into canonical history form.
 *
 * @param parts - Accumulated parts in stream order (tool results inline).
 * @param messageId - `run-started.messageId`, placed on the first
 * assistant segment only.
 * @returns The message sequence: assistant segments interleaved with
 * `tool` messages. Empty when no parts accumulated.
 * @internal
 */
export function splitAccumulatedParts(
  parts: readonly CanonicalPart[],
  messageId: string | undefined,
): CanonicalMessage[] {
  const messages: CanonicalMessage[] = [];
  let segment = createSegment();
  let firstSegment = true;

  const flushSegment = (): void => {
    const results = orderedResults(segment);
    if (segment.parts.length > 0) {
      const assistant: CanonicalMessage = {
        role: "assistant",
        parts: segment.parts,
        ...(firstSegment && messageId !== undefined ? { id: messageId } : {}),
      };
      messages.push(assistant);
      firstSegment = false;
    }
    if (results.length > 0) {
      messages.push({ role: "tool", parts: results });
    }
    segment = createSegment();
  };

  for (const part of parts) {
    if (part.type === "tool-result") {
      if (!segment.results.has(part.toolCallId)) {
        segment.results.set(part.toolCallId, part);
      }
      continue;
    }
    if (segmentComplete(segment)) {
      flushSegment();
    }
    segment.parts.push(part);
    if (part.type === "tool-call" && !segment.callOrder.includes(part.toolCallId)) {
      segment.callOrder.push(part.toolCallId);
    }
  }
  flushSegment();
  return messages;
}
