/**
 * Turn classification for `useChat` requests (SPEC §7.3).
 *
 * Uses the AI SDK's exported continuation predicates where they exist
 * (R1 §7.3) rather than reimplementing them.
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";
import {
  lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls,
} from "ai";

import type { TurnClassification } from "../core/ports.js";

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function partRecords(message: UIMessage): readonly Readonly<Record<string, unknown>>[] {
  return message.parts.filter(isRecord);
}

function approvalIdsOf(message: UIMessage): string[] {
  const ids: string[] = [];
  for (const part of partRecords(message)) {
    if (part["state"] === "approval-responded" && isRecord(part["approval"])) {
      const id = part["approval"]["id"];
      if (typeof id === "string") {
        ids.push(id);
      }
    }
  }
  return ids;
}

function terminalToolCallIdsOf(message: UIMessage): string[] {
  const ids: string[] = [];
  for (const part of partRecords(message)) {
    const state = part["state"];
    if (state === "output-available" || state === "output-error" || state === "output-denied") {
      const toolCallId = part["toolCallId"];
      if (typeof toolCallId === "string") {
        ids.push(toolCallId);
      }
    }
  }
  return ids;
}

function interruptIdsOf(messages: readonly UIMessage[]): string[] | undefined {
  const last = messages[messages.length - 1];
  const previous = messages[messages.length - 2];
  if (last === undefined || previous === undefined || last.role !== "user") {
    return undefined;
  }
  const responseIds: string[] = [];
  for (const part of partRecords(last)) {
    if (part["type"] === "data-strands-interrupt-response" && isRecord(part["data"])) {
      const interruptId = part["data"]["interruptId"];
      if (typeof interruptId === "string") {
        responseIds.push(interruptId);
      }
    }
  }
  if (responseIds.length === 0) {
    return undefined;
  }
  const hasInterrupt = partRecords(previous).some(
    (part) => part["type"] === "data-strands-interrupt",
  );
  return hasInterrupt ? responseIds : undefined;
}

function isToolPartRecord(part: Readonly<Record<string, unknown>>): boolean {
  const type = part["type"];
  return typeof type === "string" && (type === "dynamic-tool" || type.startsWith("tool-"));
}

function frontierAssistantMessage(messages: readonly UIMessage[]): UIMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "assistant" && partRecords(message).some(isToolPartRecord)) {
      return message;
    }
  }
  return undefined;
}

/**
 * Whether the frontier assistant message is complete with approval
 * responses: at least one `approval-responded` part and no tool
 * part still awaiting input or a decision. Trailing user text does
 * not change the classification — a mixed approval + submit turn is
 * an approval continuation (ADR-038.8).
 */
function frontierCompleteWithApprovalResponses(
  messages: readonly UIMessage[],
): UIMessage | undefined {
  const frontier = frontierAssistantMessage(messages);
  if (frontier === undefined) {
    return undefined;
  }
  let hasResponse = false;
  for (const part of partRecords(frontier)) {
    if (!isToolPartRecord(part)) {
      continue;
    }
    const state = part["state"];
    if (state === "approval-responded") {
      hasResponse = true;
      continue;
    }
    if (state === "output-available" || state === "output-error" || state === "output-denied") {
      continue;
    }
    return undefined;
  }
  return hasResponse ? frontier : undefined;
}

/**
 * Classifies the turn from the message history and trigger (SPEC §7.3).
 *
 * @param messages - The UI message history.
 * @param trigger - The `useChat` trigger.
 * @returns The turn classification.
 * @public
 */
export function classifyTurn(
  messages: readonly UIMessage[],
  trigger: "submit-message" | "regenerate-message",
): TurnClassification {
  if (trigger === "regenerate-message") {
    return { kind: "regenerate" };
  }
  const interruptIds = interruptIdsOf(messages);
  if (interruptIds !== undefined) {
    return { kind: "interrupt-resume", interruptIds };
  }
  const last = messages[messages.length - 1];
  if (last?.role === "assistant") {
    const mutable = [...messages];
    if (lastAssistantMessageIsCompleteWithApprovalResponses({ messages: mutable })) {
      return { kind: "approval-continuation", approvalIds: approvalIdsOf(last) };
    }
    if (lastAssistantMessageIsCompleteWithToolCalls({ messages: mutable })) {
      return { kind: "tool-continuation", toolCallIds: terminalToolCallIdsOf(last) };
    }
  }
  const frontier = frontierCompleteWithApprovalResponses(messages);
  if (frontier !== undefined) {
    return { kind: "approval-continuation", approvalIds: approvalIdsOf(frontier) };
  }
  return { kind: "submit" };
}
