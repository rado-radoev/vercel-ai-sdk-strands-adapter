/**
 * Tool-call accumulation for `accumulateMessage` (SPEC §3.6).
 *
 * @packageDocumentation
 */

import {
  appendPart,
  appendToolResult,
  upsertToolCallPart,
  type AccumulationState,
} from "./accumulate-state.js";
import type {
  ToolApprovalRequestedEvent,
  ToolApprovalRespondedEvent,
  ToolInputAvailableEvent,
  ToolInputErrorEvent,
  ToolInputStartEvent,
  ToolOutputAvailableEvent,
  ToolOutputDeniedEvent,
  ToolOutputErrorEvent,
} from "./events.js";
import { toJsonValue } from "./json.js";
import type { CanonicalToolCallPart, JsonValue } from "./messages.js";
import { makeWarning } from "./warnings.js";

function sanitizeForAccumulation(
  state: AccumulationState,
  value: unknown,
): { readonly ok: true; readonly value: JsonValue } | { readonly ok: false } {
  try {
    return {
      ok: true,
      value: toJsonValue(value, {
        circular: "throw",
        onWarning: (warning) => {
          state.warn(warning);
        },
      }),
    };
  } catch {
    return { ok: false };
  }
}

export function handleToolInputStart(state: AccumulationState, event: ToolInputStartEvent): void {
  state.pendingToolStarts.set(event.toolCallId, {
    toolName: event.toolName,
    providerExecuted: event.providerExecuted,
    reasoningSignature: event.reasoningSignature,
  });
}

export function handleToolInputAvailable(
  state: AccumulationState,
  event: ToolInputAvailableEvent,
): void {
  const pending = state.pendingToolStarts.get(event.toolCallId);
  const providerExecuted = event.providerExecuted ?? pending?.providerExecuted;
  const reasoningSignature = event.reasoningSignature ?? pending?.reasoningSignature;
  const sanitized = sanitizeForAccumulation(state, event.input);
  if (!sanitized.ok) {
    state.warn(
      makeWarning(
        "json-lossy-conversion",
        `Tool input for call "${event.toolCallId}" could not be serialized as JSON; accumulated as an error result.`,
      ),
    );
    upsertToolCallPart(state, event.toolCallId, (existing) => ({
      type: "tool-call",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      input: {},
      ...(reasoningSignature !== undefined ? { reasoningSignature } : {}),
      ...(providerExecuted !== undefined ? { providerExecuted } : {}),
      ...(existing?.approval !== undefined ? { approval: existing.approval } : {}),
    }));
    appendToolResult(state, {
      type: "tool-result",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      status: "error",
      content: [],
      errorText: "Tool input could not be serialized as JSON.",
    });
    return;
  }
  upsertToolCallPart(state, event.toolCallId, (existing) => ({
    type: "tool-call",
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    input: sanitized.value,
    ...(reasoningSignature !== undefined ? { reasoningSignature } : {}),
    ...(providerExecuted !== undefined ? { providerExecuted } : {}),
    ...(existing?.approval !== undefined ? { approval: existing.approval } : {}),
  }));
}

function buildInputErrorCallPart(
  event: ToolInputErrorEvent,
  pending:
    { reasoningSignature: string | undefined; providerExecuted: boolean | undefined } | undefined,
  existing: CanonicalToolCallPart | undefined,
): CanonicalToolCallPart {
  // D21: signature/providerExecuted stashed at input-start survive an
  // input error even when no tool-call part exists yet.
  const part: CanonicalToolCallPart = {
    type: "tool-call",
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    input: existing?.input ?? {},
    ...stashFields(existing, pending),
    ...(existing?.approval !== undefined ? { approval: existing.approval } : {}),
  };
  return part;
}

function stashFields(
  existing: CanonicalToolCallPart | undefined,
  pending:
    { reasoningSignature: string | undefined; providerExecuted: boolean | undefined } | undefined,
): Partial<CanonicalToolCallPart> {
  const reasoningSignature = existing?.reasoningSignature ?? pending?.reasoningSignature;
  const providerExecuted = existing?.providerExecuted ?? pending?.providerExecuted;
  return {
    ...(reasoningSignature !== undefined ? { reasoningSignature } : {}),
    ...(providerExecuted !== undefined ? { providerExecuted } : {}),
  };
}

export function handleToolInputError(state: AccumulationState, event: ToolInputErrorEvent): void {
  const pending = state.pendingToolStarts.get(event.toolCallId);
  upsertToolCallPart(state, event.toolCallId, (existing) =>
    buildInputErrorCallPart(event, pending, existing),
  );
  appendToolResult(state, {
    type: "tool-result",
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    status: "error",
    content: [],
    errorText: event.error.message,
  });
}

export function handleToolOutputAvailable(
  state: AccumulationState,
  event: ToolOutputAvailableEvent,
): void {
  if (event.preliminary === true) {
    return;
  }
  const content: ToolOutputAvailableEvent["content"][number][] = [];
  for (const item of event.content) {
    if (item.type !== "json") {
      content.push(item);
      continue;
    }
    const sanitized = sanitizeForAccumulation(state, item.value);
    if (!sanitized.ok) {
      state.warn(
        makeWarning(
          "json-lossy-conversion",
          `Tool output for call "${event.toolCallId}" could not be serialized as JSON; accumulated as an error result.`,
        ),
      );
      appendToolResult(state, {
        type: "tool-result",
        toolCallId: event.toolCallId,
        ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
        status: "error",
        content: [],
        errorText: "Tool output could not be serialized as JSON.",
      });
      return;
    }
    content.push({ type: "json", value: sanitized.value });
  }
  appendToolResult(state, {
    type: "tool-result",
    toolCallId: event.toolCallId,
    ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
    status: "success",
    content,
  });
}

export function handleToolOutputError(state: AccumulationState, event: ToolOutputErrorEvent): void {
  appendToolResult(state, {
    type: "tool-result",
    toolCallId: event.toolCallId,
    status: "error",
    content: [],
    errorText: event.errorText,
  });
}

export function handleToolOutputDenied(
  state: AccumulationState,
  event: ToolOutputDeniedEvent,
): void {
  appendToolResult(state, {
    type: "tool-result",
    toolCallId: event.toolCallId,
    status: "denied",
    content: [],
    ...(event.reason !== undefined ? { errorText: event.reason } : {}),
  });
}

export function handleApprovalRequested(
  state: AccumulationState,
  event: ToolApprovalRequestedEvent,
): void {
  const toolCallId = event.toolCallId;
  if (toolCallId !== undefined) {
    const known = state.toolCalls.has(toolCallId);
    if (!known && event.input !== undefined) {
      const sanitized = sanitizeForAccumulation(state, event.input);
      if (sanitized.ok) {
        upsertToolCallPart(state, toolCallId, () => ({
          type: "tool-call",
          toolCallId,
          toolName: event.name ?? "unknown",
          input: sanitized.value,
        }));
      } else {
        state.warn(
          makeWarning(
            "json-lossy-conversion",
            `Approval input for call "${toolCallId}" could not be serialized as JSON; tool-call synthesis skipped.`,
          ),
        );
      }
    }
    if (state.toolCalls.has(toolCallId)) {
      upsertToolCallPart(state, toolCallId, (existing) => {
        const base: CanonicalToolCallPart = existing ?? {
          type: "tool-call",
          toolCallId,
          toolName: event.name ?? "unknown",
          input: {},
        };
        return {
          ...base,
          approval: {
            approvalId: event.approvalId,
            status: "requested",
            ...(typeof event.reason === "string" ? { reason: event.reason } : {}),
            ...(event.interruptId !== undefined ? { interruptId: event.interruptId } : {}),
          },
        };
      });
      return;
    }
  }
  const data: Record<string, JsonValue> = { approvalId: event.approvalId };
  if (event.toolCallId !== undefined) {
    data["toolCallId"] = event.toolCallId;
  }
  if (event.name !== undefined) {
    data["name"] = event.name;
  }
  if (event.reason !== undefined) {
    data["reason"] = event.reason;
  }
  appendPart(state, { type: "data", name: "strands-interrupt", data, id: event.approvalId });
}

export function handleApprovalResponded(
  state: AccumulationState,
  event: ToolApprovalRespondedEvent,
): void {
  const toolCallId = event.toolCallId;
  if (toolCallId === undefined || !state.toolCalls.has(toolCallId)) {
    return;
  }
  upsertToolCallPart(state, toolCallId, (existing) => {
    const base: CanonicalToolCallPart = existing ?? {
      type: "tool-call",
      toolCallId,
      toolName: "unknown",
      input: {},
    };
    return {
      ...base,
      approval: {
        approvalId: event.approvalId,
        status: event.approved ? "approved" : "denied",
        ...(event.reason !== undefined ? { reason: event.reason } : {}),
        ...(base.approval?.interruptId !== undefined
          ? { interruptId: base.approval.interruptId }
          : {}),
      },
    };
  });
  if (!event.approved) {
    appendToolResult(state, {
      type: "tool-result",
      toolCallId,
      status: "denied",
      content: [],
      ...(event.reason !== undefined ? { errorText: event.reason } : {}),
    });
  }
}
