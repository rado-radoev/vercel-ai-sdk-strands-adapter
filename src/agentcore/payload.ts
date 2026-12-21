/**
 * AgentCore payload contract v1 (SPEC §6.3).
 *
 * Dual-write payload: canonical `messages` for adapter-aware agents plus
 * a `prompt` mirror so existing `{prompt}` agents keep working. The
 * transcript mirror is byte-compatible with the user's current route
 * flattening (ADR-013). Session ids are server-derived only.
 *
 * @packageDocumentation
 */

import { AdapterInputError } from "../core/errors.js";
import { approvalResponseForInterrupt, findFrontier } from "../core/frontier.js";
import { assertValidSessionId, deriveRunSessionId } from "./payload-session.js";

export { assertValidSessionId, deriveRunSessionId, deriveSessionId } from "./payload-session.js";
import type { CanonicalMessage, CanonicalToolCallPart, JsonValue } from "../core/messages.js";
import type { CanonicalRunInput, RunContext } from "../core/ports.js";

/**
 * One interrupt response carried in the payload (SPEC §5.7 shape).
 *
 * @public
 */
export type AgentCoreInterruptResponseData = {
  /** The interrupt response payload. */
  readonly interruptResponse: {
    /** Id of the interrupt being answered. */
    readonly interruptId: string;
    /** The human's response value. */
    readonly response: JsonValue;
  };
};

/**
 * One approval response carried in the payload.
 *
 * @public
 */
export type ApprovalResponseData = {
  /** Id of the approval request being answered. */
  readonly approvalId: string;
  /** Id of the tool call the decision applies to, when attributed. */
  readonly toolCallId?: string | undefined;
  /** True when the human approved execution, false when denied. */
  readonly approved: boolean;
  /** Human-supplied reason for the decision, when given. */
  readonly reason?: string | undefined;
};

/**
 * Payload contract v1 (SPEC §6.3).
 *
 * @public
 */
export type AgentCorePayloadV1 = {
  /** Payload contract version; always `1`. */
  readonly version: 1;
  /** Canonical conversation history for adapter-aware agents. */
  readonly messages: readonly CanonicalMessage[];
  /** Prompt mirror for `{prompt}`-style agents (latest user text or transcript, per options). */
  readonly prompt: string;
  /** Id of the assistant message this run produces, when known. */
  readonly messageId?: string | undefined;
  /** Chat (thread) id, when the request carried one. */
  readonly chatId?: string | undefined;
  /** Server-derived runtime session id. */
  readonly sessionId: string;
  /** What triggered the run: a new submission or a regeneration. */
  readonly trigger: "submit-message" | "regenerate-message";
  /** Interrupt responses resuming paused interrupts, when this turn carries any. */
  readonly interruptResponses?: readonly AgentCoreInterruptResponseData[] | undefined;
  /** Approval decisions resuming paused tool calls, when this turn carries any. */
  readonly approvals?: readonly ApprovalResponseData[] | undefined;
  /** Run metadata forwarded from the request, as JSON values. */
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
};

/**
 * Payload mode (SPEC §6.3).
 *
 * @public
 */
export type PayloadMode = "canonical" | "prompt-only";

/**
 * Prompt mirror strategy (SPEC §6.3).
 *
 * @public
 */
export type PromptMirror = "latest" | "transcript";

/**
 * Options for {@link buildAgentCorePayload} (SPEC §6.3).
 *
 * @public
 */
export type BuildPayloadOptions = {
  /**
   * `canonical` (default) dual-writes messages plus prompt mirror; `prompt-only` sends only the
   * transcript prompt.
   */
  readonly mode?: PayloadMode;
  /**
   * Prompt mirror strategy: `latest` (default) mirrors the latest user text, `transcript` the full
   * transcript.
   */
  readonly promptMirror?: PromptMirror;
  /**
   * `stateless` (default) sends the full history; `sessionful` sends only the new messages for a
   * stateful runtime session.
   */
  readonly history?: "stateless" | "sessionful";
  /** Resolved session id (the source resolves overrides before building). */
  readonly sessionId?: string | undefined;
};

function messageText(message: CanonicalMessage): string {
  let text = "";
  for (const part of message.parts) {
    if (part.type === "text") {
      text += part.text;
    }
  }
  return text;
}

/**
 * Builds the byte-exact transcript mirror (ADR-013): one
 * `User: {text}` / `Assistant: {text}` line per user/assistant message
 * with non-empty text, joined by `\n`.
 *
 * @param messages - Canonical messages.
 * @returns The transcript text.
 * @internal
 */
export function buildTranscript(messages: readonly CanonicalMessage[]): string {
  const entries: { readonly role: "user" | "assistant"; readonly text: string }[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") {
      continue;
    }
    const text = messageText(message);
    if (text.length === 0) {
      continue;
    }
    entries.push({ role: message.role, text });
  }
  const only = entries[0];
  if (entries.length === 1 && only?.role === "user") {
    // Single-turn leg (TC-H18): a lone user turn sends its bare text,
    // byte-compatible with the user's current route flattening.
    return only.text;
  }
  return entries
    .map((entry) => (entry.role === "user" ? `User: ${entry.text}` : `Assistant: ${entry.text}`))
    .join("\n");
}

function latestUserText(messages: readonly CanonicalMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") {
      return messageText(message);
    }
  }
  return "";
}

function lastUserMessage(messages: readonly CanonicalMessage[]): CanonicalMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      return messages[index];
    }
  }
  return undefined;
}

function sessionfulSlice(messages: readonly CanonicalMessage[]): readonly CanonicalMessage[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      const slice = messages.slice(index);
      const leading = messages[0];
      // The leading system message rides along (ADR-044.3): a
      // sessionful runtime still needs its instructions every turn.
      if (leading?.role === "system" && index > 0) {
        return [leading, ...slice];
      }
      return slice;
    }
  }
  return messages;
}

function withSystemPrompt(input: CanonicalRunInput): readonly CanonicalMessage[] {
  if (input.systemPrompt === undefined) {
    return input.messages;
  }
  // The server system prompt wins (ADR-044.3): client system
  // messages are dropped, never merged.
  return [
    { role: "system", parts: [{ type: "text", text: input.systemPrompt }] },
    ...input.messages.filter((message) => message.role !== "system"),
  ];
}

function frontierCalls(input: CanonicalRunInput): readonly CanonicalToolCallPart[] {
  const frontier = findFrontier(input.messages);
  if (frontier === undefined) {
    return [];
  }
  // A user turn after the frontier means the conversation moved on:
  // the frontier's approvals are stale and must not replay (QA2-D31).
  const movedOn = input.messages
    .slice(frontier.assistantIndex + 1)
    .some((message) => message.role === "user");
  if (movedOn) {
    return [];
  }
  return frontier.calls;
}

function extractApprovals(input: CanonicalRunInput): ApprovalResponseData[] {
  const approvals: ApprovalResponseData[] = [];
  for (const call of frontierCalls(input)) {
    const approval = call.approval;
    if (approval === undefined || approval.status === "requested") {
      continue;
    }
    approvals.push({
      approvalId: approval.approvalId,
      toolCallId: call.toolCallId,
      approved: approval.status === "approved",
      ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
    });
  }
  return approvals;
}

function approvalInterruptResponses(input: CanonicalRunInput): AgentCoreInterruptResponseData[] {
  const responses: AgentCoreInterruptResponseData[] = [];
  for (const call of frontierCalls(input)) {
    const approval = call.approval;
    if (approval?.interruptId !== undefined && approval.status !== "requested") {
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
  }
  return responses;
}

function lastAssistantIndex(messages: readonly CanonicalMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") {
      return index;
    }
  }
  return -1;
}

function parseInterruptResponsePart(
  part: CanonicalMessage["parts"][number],
): AgentCoreInterruptResponseData | undefined {
  if (part.type !== "data" || part.name !== "strands-interrupt-response") {
    return undefined;
  }
  const data = part.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return undefined;
  }
  const record = data as Readonly<Record<string, JsonValue>>;
  const interruptId = record["interruptId"];
  if (typeof interruptId !== "string") {
    return undefined;
  }
  return {
    interruptResponse: {
      interruptId,
      response: record["response"] ?? record,
    },
  };
}

function dataInterruptResponses(input: CanonicalRunInput): AgentCoreInterruptResponseData[] {
  // Frontier-scoped (ADR-038): only responses after the last
  // assistant message belong to the live turn; stale responses in
  // old turns never replay.
  const responses: AgentCoreInterruptResponseData[] = [];
  for (const message of input.messages.slice(lastAssistantIndex(input.messages) + 1)) {
    for (const part of message.parts) {
      const parsed = parseInterruptResponsePart(part);
      if (parsed !== undefined) {
        responses.push(parsed);
      }
    }
  }
  return responses;
}

function extractInterruptResponses(input: CanonicalRunInput): AgentCoreInterruptResponseData[] {
  const seen = new Set<string>();
  const responses: AgentCoreInterruptResponseData[] = [];
  for (const entry of [...approvalInterruptResponses(input), ...dataInterruptResponses(input)]) {
    const interruptId = entry.interruptResponse.interruptId;
    if (seen.has(interruptId)) {
      continue;
    }
    seen.add(interruptId);
    responses.push(entry);
  }
  return responses;
}

function resolvePayloadSessionId(
  input: CanonicalRunInput,
  context: RunContext,
  options?: BuildPayloadOptions,
): string {
  if (options?.sessionId !== undefined) {
    assertValidSessionId(options.sessionId);
    return options.sessionId;
  }
  return deriveRunSessionId(input, context, options?.history);
}

function payloadIdentityFields(
  input: CanonicalRunInput,
  messages: readonly CanonicalMessage[],
  sessionId: string,
): {
  readonly sessionId: string;
  readonly trigger: "submit-message" | "regenerate-message";
  readonly messageId?: string | undefined;
  readonly chatId?: string | undefined;
} {
  const continuation =
    input.turn.kind === "tool-continuation" ||
    input.turn.kind === "approval-continuation" ||
    input.turn.kind === "interrupt-resume";
  const messageId = continuation
    ? (findFrontier(messages)?.message.id ?? lastUserMessage(messages)?.id)
    : lastUserMessage(messages)?.id;
  return {
    ...(messageId !== undefined ? { messageId } : {}),
    ...(input.chatId !== undefined ? { chatId: input.chatId } : {}),
    sessionId,
    trigger: input.turn.kind === "regenerate" ? "regenerate-message" : "submit-message",
  };
}

function payloadContinuationFields(input: CanonicalRunInput): Partial<AgentCorePayloadV1> {
  const approvals = extractApprovals(input);
  const interruptResponses = extractInterruptResponses(input);
  return {
    ...(interruptResponses.length > 0 ? { interruptResponses } : {}),
    ...(approvals.length > 0 ? { approvals } : {}),
  };
}

/**
 * Builds the AgentCore payload (SPEC §6.3).
 *
 * @param input - Canonical run input.
 * @param context - Per-run context (id generation for session fallback).
 * @param options - Mode, prompt mirror, history strategy, session id.
 * @returns The JSON payload to invoke with.
 * @public
 */
export function buildAgentCorePayload(
  input: CanonicalRunInput,
  context: RunContext,
  options?: BuildPayloadOptions,
): JsonValue {
  const messages = withSystemPrompt(input);
  if (options?.mode === "prompt-only") {
    const promptOnly = { prompt: buildTranscript(messages) };
    assertPayloadWithinCap(promptOnly);
    return promptOnly;
  }
  const sessionId = resolvePayloadSessionId(input, context, options);
  const payload: AgentCorePayloadV1 = {
    version: 1,
    messages: options?.history === "sessionful" ? sessionfulSlice(messages) : messages,
    prompt:
      options?.promptMirror === "transcript" ? buildTranscript(messages) : latestUserText(messages),
    ...payloadIdentityFields(input, messages, sessionId),
    ...payloadContinuationFields(input),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };
  assertPayloadWithinCap(payload);
  return payload as JsonValue;
}

const MAX_PAYLOAD_BYTES = 100_000_000;

function assertPayloadWithinCap(payload: unknown): void {
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw new AdapterInputError("AgentCore payload exceeds the 100 MB runtime limit.");
  }
}
