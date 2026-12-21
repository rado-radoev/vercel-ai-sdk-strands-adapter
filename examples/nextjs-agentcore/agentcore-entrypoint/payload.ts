import { z } from "zod";

/**
 * Adapter payload v1 (SPEC §6.3): the Next.js route sends the full
 * canonical history on every turn, so this entrypoint is stateless —
 * any runtime instance can serve any turn.
 */

const interruptResponseSchema = z.object({
  interruptResponse: z.object({
    interruptId: z.string(),
    response: z.unknown(),
  }),
});

const approvalSchema = z.object({
  approvalId: z.string(),
  toolCallId: z.string().optional(),
  approved: z.boolean(),
  reason: z.string().optional(),
});

export const payloadSchema = z.object({
  version: z.literal(1),
  messages: z.array(z.unknown()),
  prompt: z.string(),
  messageId: z.string().optional(),
  chatId: z.string().optional(),
  sessionId: z.string(),
  trigger: z.enum(["submit-message", "regenerate-message"]),
  interruptResponses: z.array(interruptResponseSchema).optional(),
  approvals: z.array(approvalSchema).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type AdapterPayload = z.infer<typeof payloadSchema>;

export type ApprovedCall = {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly approved: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function approvalIdFor(toolCallId: string): string {
  return `tool:${toolCallId}:approval`;
}

/**
 * Finds tool calls in the history whose approval was decided this
 * turn (via `approvals` or `interruptResponses`) and that have no
 * result yet — the frontier the stateless resume must execute.
 */
export function findFrontierCalls(payload: AdapterPayload): ApprovedCall[] {
  const decisions = new Map<string, boolean>();
  for (const approval of payload.approvals ?? []) {
    if (approval.toolCallId !== undefined) {
      decisions.set(approval.toolCallId, approval.approved);
    }
  }
  for (const entry of payload.interruptResponses ?? []) {
    const response: unknown = entry.interruptResponse.response;
    // Both resume shapes (ADR-052): tool-source interrupts answer
    // `{ approved, reason? }`; hook-source (`hook:beforeToolCall:*`)
    // approvals answer the bare boolean.
    const approved =
      response === true || response === false
        ? response
        : isRecord(response) && typeof response["approved"] === "boolean"
          ? response["approved"]
          : undefined;
    if (approved !== undefined) {
      const interruptId = entry.interruptResponse.interruptId;
      const toolCallId = /^(?:tool|hook:beforeToolCall):([^:]+):/.exec(interruptId)?.[1];
      if (toolCallId !== undefined) {
        decisions.set(toolCallId, approved);
      }
    }
  }
  if (decisions.size === 0) {
    return [];
  }
  const resulted = new Set<string>();
  const calls: ApprovedCall[] = [];
  for (const message of payload.messages) {
    if (!isRecord(message) || !Array.isArray(message["parts"])) {
      continue;
    }
    for (const part of message["parts"] as readonly unknown[]) {
      if (!isRecord(part)) {
        continue;
      }
      if (part["type"] === "tool-result" && typeof part["toolCallId"] === "string") {
        resulted.add(part["toolCallId"]);
      }
      if (part["type"] === "tool-call" && typeof part["toolCallId"] === "string") {
        const toolCallId = part["toolCallId"];
        const approved = decisions.get(toolCallId);
        const toolName = part["toolName"];
        if (approved !== undefined && typeof toolName === "string") {
          calls.push({ toolCallId, toolName, input: part["input"], approved });
        }
      }
    }
  }
  return calls.filter((call) => !resulted.has(call.toolCallId));
}

export { approvalIdFor };
