/**
 * Shared approval-frontier definition (SPEC §5.7, ADR-038).
 *
 * One definition serves message conversion, approval execution, payload
 * building, and interrupt-response extraction: the frontier is the set of
 * unresulted tool calls in the **last assistant message containing tool
 * calls**, regardless of trailing user or tool messages. Trailing turns
 * never move the frontier — an abandoned call followed by a fresh user
 * message is still the frontier (QA2-D18).
 *
 * @packageDocumentation
 */

import type {
  CanonicalMessage,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
  JsonValue,
} from "./messages.js";

/**
 * The located approval frontier: the assistant message carrying the
 * frontier calls, its index in history, and its unresulted calls in
 * history order.
 *
 * @internal
 */
export type ToolCallFrontier = {
  readonly assistantIndex: number;
  readonly message: CanonicalMessage;
  readonly calls: readonly CanonicalToolCallPart[];
};

/**
 * Collects every tool call id that already has a result anywhere in
 * history.
 *
 * @param messages - The canonical history.
 * @returns The set of resulted tool call ids.
 * @internal
 */
export function resultedToolCallIds(messages: readonly CanonicalMessage[]): ReadonlySet<string> {
  const resultedIds = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "tool-result") {
        resultedIds.add(part.toolCallId);
      }
    }
  }
  return resultedIds;
}

function hasToolCall(message: CanonicalMessage): boolean {
  return message.parts.some((part) => part.type === "tool-call");
}

/**
 * Locates the approval frontier in a canonical history.
 *
 * The frontier assistant message is the last assistant message containing
 * at least one tool call, even when every one of its calls is already
 * resulted (then `calls` is empty but the message is still the frontier
 * for result placement). Trailing user, tool, or call-free assistant
 * messages do not move it.
 *
 * @param messages - The canonical history.
 * @returns The frontier, or `undefined` when no assistant message carries
 * a tool call.
 * @internal
 */
export function findFrontier(messages: readonly CanonicalMessage[]): ToolCallFrontier | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined) {
      continue;
    }
    if (message.role !== "assistant" || !hasToolCall(message)) {
      continue;
    }
    const resultedIds = resultedToolCallIds(messages);
    const calls: CanonicalToolCallPart[] = [];
    for (const part of message.parts) {
      if (part.type === "tool-call" && !resultedIds.has(part.toolCallId)) {
        calls.push(part);
      }
    }
    return { assistantIndex: index, message, calls };
  }
  return undefined;
}

/**
 * Returns the frontier's unresulted tool calls in history order.
 *
 * @param messages - The canonical history.
 * @returns The unresulted calls of the last assistant message containing
 * tool calls, or an empty list when there is no frontier.
 * @internal
 */
export function findFrontierToolCalls(
  messages: readonly CanonicalMessage[],
): readonly CanonicalToolCallPart[] {
  const frontier = findFrontier(messages);
  if (frontier === undefined) {
    return [];
  }
  return frontier.calls;
}

function isFrontierResultMessage(
  message: CanonicalMessage,
  frontierCallIds: ReadonlySet<string>,
): boolean {
  if (message.role !== "tool" || message.parts.length === 0) {
    return false;
  }
  return message.parts.every(
    (part) => part.type === "tool-result" && frontierCallIds.has(part.toolCallId),
  );
}

/**
 * Inserts frontier execution results into history as one `tool` message.
 *
 * Placement (ADR-038.2): immediately after the last existing tool-result
 * message for the frontier assistant turn, or directly after the
 * assistant message when none exists. Trailing user messages stay after
 * the inserted results. With no frontier or no results the history is
 * returned unchanged.
 *
 * @param messages - The canonical history.
 * @param results - The tool results produced by frontier execution.
 * @returns A new history with the results inserted, or the input history
 * when there is nothing to insert.
 * @internal
 */
export function insertFrontierToolResults(
  messages: readonly CanonicalMessage[],
  results: readonly CanonicalToolResultPart[],
): readonly CanonicalMessage[] {
  if (results.length === 0) {
    return messages;
  }
  const frontier = findFrontier(messages);
  if (frontier === undefined) {
    return messages;
  }
  const frontierCallIds = new Set<string>();
  for (const part of frontier.message.parts) {
    if (part.type === "tool-call") {
      frontierCallIds.add(part.toolCallId);
    }
  }
  let insertIndex = frontier.assistantIndex + 1;
  for (let index = frontier.assistantIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === undefined || message.role === "assistant") {
      break;
    }
    if (isFrontierResultMessage(message, frontierCallIds)) {
      insertIndex = index + 1;
    }
  }
  const resultMessage: CanonicalMessage = { role: "tool", parts: [...results] };
  return [...messages.slice(0, insertIndex), resultMessage, ...messages.slice(insertIndex)];
}

const TOOL_INTERRUPT_ID = /^tool:([^:]+):(.+)$/;
const HOOK_INTERRUPT_ID = /^hook:beforeToolCall:([^:]+):(.+)$/;

/**
 * Extracts the tool call id a tool-linked interrupt id names, under
 * either tool-linked grammar (ADR-052): tool-source
 * `tool:<toolUseId>:<name>` and hook-source
 * `hook:beforeToolCall:<toolUseId>:<name>`. Interrupts without a
 * single tool call (`beforeModelCall`, `beforeTools`, multi-agent
 * hooks) return `undefined` and stay generic.
 *
 * @param interruptId - The Strands interrupt id.
 * @returns The named tool call id, or `undefined`.
 * @internal
 */
export function toolCallIdOfInterruptId(interruptId: string): string | undefined {
  return TOOL_INTERRUPT_ID.exec(interruptId)?.[1] ?? HOOK_INTERRUPT_ID.exec(interruptId)?.[1];
}

/**
 * Builds the resume response for a decided tool-linked approval,
 * split by interrupt-id grammar (ADR-052): tool-source interrupts
 * receive `{ approved, reason? }`; hook-source
 * (`hook:beforeToolCall:*`) approvals receive the bare boolean the
 * SDK interventions `defaultEvaluate` contract accepts (only bare
 * `true`/`false` — an `{ approved: true }` object would evaluate
 * as denied). Denial reasons are not forwarded to hooks.
 *
 * @param interruptId - The Strands interrupt id being answered.
 * @param approved - Whether the approval was granted.
 * @param reason - The denial reason, when one was given.
 * @returns The response value to resume with.
 * @internal
 */
export function approvalResponseForInterrupt(
  interruptId: string,
  approved: boolean,
  reason: string | undefined,
): JsonValue {
  if (HOOK_INTERRUPT_ID.test(interruptId)) {
    return approved;
  }
  return { approved, ...(reason === undefined ? {} : { reason }) };
}
