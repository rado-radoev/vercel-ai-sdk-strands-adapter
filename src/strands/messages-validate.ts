/**
 * Canonical history validation (ADR-028): corrupt history fails fast.
 *
 * @packageDocumentation
 */

import { AdapterInputError } from "../core/errors.js";
import { findFrontierToolCalls } from "../core/frontier.js";
import type { CanonicalMessage } from "../core/messages.js";

/**
 * Frontier analysis: unresulted tool calls at the history frontier
 * (the last assistant message containing tool calls, ADR-038.2).
 *
 * @internal
 */
export type FrontierInfo = {
  readonly droppedCallIds: ReadonlySet<string>;
};

/**
 * Validates tool-call/result pairing across the history.
 *
 * @param messages - The canonical history.
 * @returns The frontier analysis.
 * @internal
 */
export function validateHistory(messages: readonly CanonicalMessage[]): FrontierInfo {
  const calls = new Set<string>();
  const results = new Set<string>();
  messages.forEach((message) => {
    for (const part of message.parts) {
      if (part.type === "tool-call") {
        if (message.role !== "assistant") {
          throw new AdapterInputError(
            `Tool-call part ${part.toolCallId} appears in a ${message.role} message; tool calls belong to assistant messages.`,
          );
        }
        if (calls.has(part.toolCallId)) {
          throw new AdapterInputError(`Duplicate toolCallId ${part.toolCallId} in history.`);
        }
        calls.add(part.toolCallId);
      }
      if (part.type === "tool-result") {
        if (message.role !== "tool") {
          throw new AdapterInputError(
            `Tool-result part ${part.toolCallId} appears in a ${message.role} message; tool results belong to tool messages.`,
          );
        }
        if (results.has(part.toolCallId)) {
          throw new AdapterInputError(`Duplicate tool result for toolCallId ${part.toolCallId}.`);
        }
        results.add(part.toolCallId);
      }
    }
  });
  for (const toolCallId of results) {
    if (!calls.has(toolCallId)) {
      throw new AdapterInputError(`Tool result references unknown toolCallId ${toolCallId}.`);
    }
  }
  const frontierCallIds = new Set(findFrontierToolCalls(messages).map((call) => call.toolCallId));
  const droppedCallIds = new Set<string>();
  for (const toolCallId of calls) {
    if (results.has(toolCallId)) {
      continue;
    }
    if (!frontierCallIds.has(toolCallId)) {
      throw new AdapterInputError(
        `Tool call ${toolCallId} has no result and is not at the history frontier; history is corrupt.`,
      );
    }
    droppedCallIds.add(toolCallId);
  }
  return { droppedCallIds };
}

/**
 * Whether a user message carries no sendable content.
 *
 * @param message - The message to check.
 * @returns True when blank.
 * @internal
 */
export function isBlankUserMessage(message: CanonicalMessage): boolean {
  return !message.parts.some(
    (part) => part.type === "file" || (part.type === "text" && part.text.trim().length > 0),
  );
}
