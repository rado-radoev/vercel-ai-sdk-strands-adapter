/**
 * UI tool part → canonical tool-call/result conversion (SPEC §4.1).
 * Split from `messages-in.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import { AdapterInputError } from "../core/errors.js";
import { toJsonValue } from "../core/json.js";
import type {
  CanonicalMessage,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
  JsonValue,
  ToolApprovalState,
} from "../core/messages.js";
import type { TurnClassification } from "../core/ports.js";
import { makeWarning } from "../core/warnings.js";
import {
  isRecord,
  stringField,
  type ConversionContext,
  type UiPartRecord,
} from "./messages-in-parts.js";
import { readReasoningStash } from "./stash.js";
import { uiOutputToContent } from "./tool-output.js";

export type ConvertedToolPart = {
  readonly call: CanonicalToolCallPart;
  readonly result?: CanonicalToolResultPart | undefined;
  readonly state: string;
};

function approvalFromPart(
  part: UiPartRecord,
  status: ToolApprovalState["status"],
  toolCallId: string,
  context: ConversionContext,
): ToolApprovalState | undefined {
  const approval = isRecord(part["approval"]) ? part["approval"] : undefined;
  const approvalId = approval !== undefined ? stringField(approval, "id") : undefined;
  if (approvalId === undefined || approvalId.length === 0) {
    // Never fabricate an approval id from the toolCallId (QA2-D20): a
    // part in an approval state without an approval id carries no
    // approval identity, so the approval state is dropped loudly.
    context.warn(
      makeWarning(
        "history-repaired",
        `Tool part ${toolCallId} is in an approval state without an approval id; approval state dropped.`,
      ),
    );
    return undefined;
  }
  const reason = approval !== undefined ? stringField(approval, "reason") : undefined;
  return {
    approvalId,
    status,
    // ADR-038.1: the UI approval id is never promoted to an interrupt
    // id. `interruptId` is recorded only from an explicit linkage
    // (see `withInterruptId`), never synthesized here.
    ...(reason !== undefined ? { reason } : {}),
  };
}

function parseRawInput(part: UiPartRecord, context: ConversionContext): JsonValue {
  if (part["input"] !== undefined) {
    try {
      return toJsonValue(part["input"], { circular: "throw", onWarning: context.warn });
    } catch (thrown) {
      // Circular tool input is corrupt history (QA1-D11): executing
      // with a stripped input would run the tool on fabricated data.
      throw new AdapterInputError("Tool input is not JSON-serializable.", {
        issues: ["circular tool input"],
        cause: thrown,
      });
    }
  }
  const rawInput = part["rawInput"];
  if (typeof rawInput === "string" && rawInput.length > 0) {
    try {
      return toJsonValue(JSON.parse(rawInput) as unknown, { onWarning: context.warn });
    } catch {
      return {};
    }
  }
  return {};
}

type ToolResultInput = {
  readonly state: string;
  readonly part: UiPartRecord;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly context: ConversionContext;
};

function buildToolResult(input: ToolResultInput): CanonicalToolResultPart | undefined {
  const { state, part, toolCallId, toolName, context } = input;
  if (state === "output-available") {
    try {
      return {
        type: "tool-result",
        toolCallId,
        toolName,
        status: "success",
        content: uiOutputToContent(part["output"], { onWarning: context.warn }),
      };
    } catch {
      // Circular output never becomes a stripped success (QA1-D11):
      // it settles as a tool error with adapter-authored fixed text.
      context.warn(
        makeWarning(
          "json-lossy-conversion",
          `Tool output for ${toolCallId} could not be serialized as JSON; recorded as a tool error.`,
        ),
      );
      return {
        type: "tool-result",
        toolCallId,
        toolName,
        status: "error",
        content: [],
        errorText: "Tool output could not be serialized.",
      };
    }
  }
  if (state === "output-error") {
    return {
      type: "tool-result",
      toolCallId,
      toolName,
      status: "error",
      content: [],
      errorText: stringField(part, "errorText") ?? "Tool execution failed.",
    };
  }
  if (state === "output-denied") {
    return { type: "tool-result", toolCallId, toolName, status: "denied", content: [] };
  }
  return undefined;
}

function buildApproval(
  state: string,
  part: UiPartRecord,
  toolCallId: string,
  context: ConversionContext,
): ToolApprovalState | undefined {
  if (state === "output-denied" || state === "approval-requested") {
    return approvalFromPart(
      part,
      state === "output-denied" ? "denied" : "requested",
      toolCallId,
      context,
    );
  }
  if (state === "approval-responded") {
    const approval = isRecord(part["approval"]) ? part["approval"] : undefined;
    const approved = approval?.["approved"] === true;
    return approvalFromPart(part, approved ? "approved" : "denied", toolCallId, context);
  }
  return undefined;
}

const KNOWN_TOOL_STATES: ReadonlySet<string> = new Set([
  "output-available",
  "output-error",
  "output-denied",
  "approval-requested",
  "approval-responded",
  "input-available",
  "input-streaming",
]);

/**
 * Reads a tool part's reasoning stash (D21 second leg): the repair
 * path (no genuine tool-input-start) can only place the stash on
 * the result-side metadata, so the read falls back to it; call-side
 * wins when both carry a signature (mirrors the SDK's own
 * convertToModelMessages precedence).
 */
function readToolStash(part: UiPartRecord): ReturnType<typeof readReasoningStash> {
  const callStash = readReasoningStash(part["callProviderMetadata"]);
  return callStash.reasoningSignature !== undefined
    ? callStash
    : readReasoningStash(part["resultProviderMetadata"]);
}

export function convertToolPart(
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): ConvertedToolPart {
  const toolCallId = stringField(part, "toolCallId");
  // "" is a present id: the outbound leg emits it and the canonical
  // round-trip must accept it back (P1 finding); only a missing or
  // non-string toolCallId is malformed.
  if (toolCallId === undefined) {
    throw new AdapterInputError("Tool part in history is missing its toolCallId.", {
      issues: ["tool part without toolCallId"],
    });
  }
  const toolName =
    partType === "dynamic-tool"
      ? (stringField(part, "toolName") ?? "unknown")
      : partType.slice("tool-".length);
  const state = stringField(part, "state") ?? "input-available";
  if (!KNOWN_TOOL_STATES.has(state)) {
    throw new AdapterInputError(`Tool part ${toolCallId} has unknown state "${state}".`, {
      issues: [`unknown tool part state: ${state}`],
    });
  }
  const stash = readToolStash(part);
  const providerExecuted =
    typeof part["providerExecuted"] === "boolean" ? part["providerExecuted"] : undefined;
  const approval = buildApproval(state, part, toolCallId, context);
  const call: CanonicalToolCallPart = {
    type: "tool-call",
    toolCallId,
    toolName,
    input: parseRawInput(part, context),
    ...(stash.reasoningSignature !== undefined
      ? { reasoningSignature: stash.reasoningSignature }
      : {}),
    ...(providerExecuted !== undefined ? { providerExecuted } : {}),
    ...(approval !== undefined ? { approval } : {}),
  };
  const result = buildToolResult({ state, part, toolCallId, toolName, context });
  return {
    call,
    state,
    ...(result !== undefined ? { result } : {}),
  };
}
/** A recorded approval→interrupt linkage from a `data-strands-interrupt` part. */
export type InterruptLinkage = {
  readonly interruptId: string;
  readonly toolCallId?: string | undefined;
};

/**
 * Collects recorded approval linkages from an assistant message's
 * `data-strands-interrupt` parts (ADR-038.1). Only an explicit
 * `interruptId` links: a linkage part without one, and the UI approval
 * id on its own, never synthesize an interrupt id.
 */
export function interruptLinkagesByApproval(
  parts: readonly UiPartRecord[],
): ReadonlyMap<string, InterruptLinkage> {
  const map = new Map<string, InterruptLinkage>();
  for (const part of parts) {
    if (part["type"] !== "data-strands-interrupt" || !isRecord(part["data"])) {
      continue;
    }
    const approvalId = stringField(part["data"], "approvalId");
    const interruptId = stringField(part["data"], "interruptId");
    if (approvalId === undefined || interruptId === undefined || interruptId.length === 0) {
      continue;
    }
    const toolCallId = stringField(part["data"], "toolCallId");
    map.set(approvalId, {
      interruptId,
      ...(toolCallId !== undefined ? { toolCallId } : {}),
    });
  }
  return map;
}

export function withInterruptId(
  call: CanonicalToolCallPart,
  linkages: ReadonlyMap<string, InterruptLinkage>,
): CanonicalToolCallPart {
  if (call.approval === undefined) {
    return call;
  }
  const linkage = linkages.get(call.approval.approvalId);
  if (linkage === undefined) {
    return call;
  }
  if (linkage.toolCallId !== undefined && linkage.toolCallId !== call.toolCallId) {
    return call;
  }
  return { ...call, approval: { ...call.approval, interruptId: linkage.interruptId } };
}

export function keepsFrontierCalls(turn: TurnClassification | undefined): boolean {
  return (
    turn?.kind === "tool-continuation" ||
    turn?.kind === "approval-continuation" ||
    turn?.kind === "interrupt-resume"
  );
}

export function dropUnpairedCalls(
  messages: CanonicalMessage[],
  unpaired: readonly { readonly toolCallId: string; readonly state: string }[],
  context: ConversionContext,
): CanonicalMessage[] {
  const dropIds = new Set(unpaired.map((entry) => entry.toolCallId));
  for (const entry of unpaired) {
    context.warn(
      entry.state === "input-streaming"
        ? makeWarning(
            "incomplete-tool-call-dropped",
            `Incomplete tool call ${entry.toolCallId} at history end dropped (no continuation turn).`,
          )
        : makeWarning(
            "history-repaired",
            `Unpaired tool call ${entry.toolCallId} at history end dropped (no continuation turn).`,
          ),
    );
  }
  const result: CanonicalMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      result.push(message);
      continue;
    }
    const parts = message.parts.filter(
      (part) => !(part.type === "tool-call" && dropIds.has(part.toolCallId)),
    );
    if (parts.length === 0 && message.parts.length > 0) {
      continue;
    }
    result.push({ ...message, parts });
  }
  return result;
}
