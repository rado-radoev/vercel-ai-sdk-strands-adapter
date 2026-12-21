/**
 * Interrupt-response extraction from canonical history (SPEC §5.7,
 * ADR-038.7).
 *
 * Extraction is scoped to the live frontier: interrupt-linked
 * approval decisions convert to responses only for unresulted
 * frontier calls, and `strands-interrupt-response` data parts pass
 * through only from the new-turn region (messages after the last
 * assistant message). Resolved approvals in older history are never
 * re-extracted.
 *
 * @packageDocumentation
 */

import { approvalResponseForInterrupt, findFrontier } from "../core/frontier.js";
import { isJsonObject, isJsonValue } from "../core/json.js";
import type { CanonicalMessage, JsonValue } from "../core/messages.js";
import type { StrandsInterruptResponseData } from "./types.js";

function interruptResponseFromData(data: JsonValue): StrandsInterruptResponseData | undefined {
  if (!isJsonObject(data)) {
    return undefined;
  }
  const interruptId = data["interruptId"];
  const response = data["response"];
  if (typeof interruptId !== "string" || response === undefined || !isJsonValue(response)) {
    return undefined;
  }
  return { interruptResponse: { interruptId, response } };
}

function lastAssistantIndex(messages: readonly CanonicalMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") {
      return index;
    }
  }
  return -1;
}

function frontierApprovalResponses(
  messages: readonly CanonicalMessage[],
): StrandsInterruptResponseData[] {
  const frontier = findFrontier(messages);
  if (frontier === undefined) {
    return [];
  }
  const responses: StrandsInterruptResponseData[] = [];
  for (const call of frontier.calls) {
    const approval = call.approval;
    if (approval?.interruptId === undefined) {
      continue;
    }
    if (approval.status !== "approved" && approval.status !== "denied") {
      continue;
    }
    responses.push({
      interruptResponse: {
        interruptId: approval.interruptId,
        response: approvalResponseForInterrupt(
          approval.interruptId,
          approval.status === "approved",
          approval.reason,
        ),
      },
    });
  }
  return responses;
}

function newTurnDataResponses(
  messages: readonly CanonicalMessage[],
): StrandsInterruptResponseData[] {
  const responses: StrandsInterruptResponseData[] = [];
  for (let index = lastAssistantIndex(messages) + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message === undefined) {
      continue;
    }
    for (const part of message.parts) {
      if (part.type !== "data" || part.name !== "strands-interrupt-response") {
        continue;
      }
      const response = interruptResponseFromData(part.data);
      if (response !== undefined) {
        responses.push(response);
      }
    }
  }
  return responses;
}

/**
 * Extracts Strands interrupt responses from canonical history for
 * stateful resume: decided interrupt-linked approvals on unresulted
 * frontier calls become responses split by id grammar (ADR-052:
 * `tool:*` → `{ approved, reason? }`, `hook:beforeToolCall:*` →
 * bare boolean), and `strands-interrupt-response` data parts in the
 * new-turn region (after the last assistant message) pass through.
 *
 * @param messages - The canonical history.
 * @returns The interrupt responses, frontier approvals first, then
 * new-turn data responses in history order.
 * @public
 */
export function extractInterruptResponses(
  messages: readonly CanonicalMessage[],
): StrandsInterruptResponseData[] {
  return [...frontierApprovalResponses(messages), ...newTurnDataResponses(messages)];
}
