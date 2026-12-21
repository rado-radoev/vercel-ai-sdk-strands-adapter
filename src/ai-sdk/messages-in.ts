/**
 * `UIMessage[] → CanonicalMessage[]` (SPEC §4.1, §4.3).
 *
 * Pure conversion of client-submitted UI history into canonical history
 * form: tool results split into following `tool` messages, reasoning
 * fidelity restored from the §4.5 stash, corrupt history fails fast with
 * {@link AdapterInputError}, and incomplete calls at the live frontier are
 * kept only on continuation turns.
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";

import { AdapterInputError } from "../core/errors.js";
import { findFrontier } from "../core/frontier.js";
import type {
  CanonicalMessage,
  CanonicalPart,
  CanonicalToolResultPart,
  JsonValue,
} from "../core/messages.js";
import type { TurnClassification } from "../core/ports.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import {
  convertAssistantContentPart,
  convertDataPart,
  convertFilePart,
  isRecord,
  sanitizeMetadata,
  stringField,
  type ConversionContext,
  type UiDataPartLike,
  type UiPartRecord,
} from "./messages-in-parts.js";
import {
  convertToolPart,
  dropUnpairedCalls,
  interruptLinkagesByApproval,
  type InterruptLinkage,
  keepsFrontierCalls,
  withInterruptId,
} from "./messages-in-tool.js";

export type { UiDataPartLike } from "./messages-in-parts.js";

/**
 * Options for {@link uiMessagesToCanonical} (SPEC §4.1).
 *
 * @public
 */
export type UiToCanonicalOptions = {
  /** Map a UI data part to canonical parts; return undefined to preserve it as a data part. */
  readonly convertDataPart?: (part: UiDataPartLike) => readonly CanonicalPart[] | undefined;
  /** Warning sink for lossy history conversions. */
  readonly onWarning?: (warning: AdapterWarning) => void;
  /**
   * The classified turn (SPEC §4.3 frontier rules). Additive to the §4.1
   * option list: the route handler passes its `classifyTurn` result so
   * incomplete frontier calls are kept on continuation turns. Absent means
   * no continuation classification (incomplete frontier calls are dropped).
   */
  readonly turn?: TurnClassification | undefined;
};

function isToolPartType(partType: string): boolean {
  return partType === "dynamic-tool" || partType.startsWith("tool-");
}

type AssistantConversion = {
  readonly messages: CanonicalMessage[];
  readonly unpaired: readonly { readonly toolCallId: string; readonly state: string }[];
};

type AssistantState = {
  readonly messageId: string;
  readonly metadata: Readonly<Record<string, JsonValue>> | undefined;
  readonly interruptIds: ReadonlyMap<string, InterruptLinkage>;
  readonly messages: CanonicalMessage[];
  readonly unpaired: { toolCallId: string; state: string }[];
  currentParts: CanonicalPart[];
  pendingResults: CanonicalToolResultPart[];
  inToolRun: boolean;
  firstSegment: boolean;
  reasoningMissingStash: boolean;
  toolExpectsSignature: boolean;
};

function flushSegment(state: AssistantState): void {
  state.messages.push({
    ...(state.firstSegment ? { id: state.messageId } : {}),
    role: "assistant",
    parts: state.currentParts,
    ...(state.firstSegment && state.metadata !== undefined ? { metadata: state.metadata } : {}),
  });
  state.firstSegment = false;
  state.currentParts = [];
}

function flushToolRun(state: AssistantState): void {
  if (state.pendingResults.length === 0) {
    return;
  }
  flushSegment(state);
  state.messages.push({ role: "tool", parts: state.pendingResults });
  state.pendingResults = [];
}

function handleAssistantToolPart(
  state: AssistantState,
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): void {
  state.inToolRun = true;
  const converted = convertToolPart(part, partType, context);
  if (context.seenToolCallIds.has(converted.call.toolCallId)) {
    throw new AdapterInputError(`Duplicate toolCallId "${converted.call.toolCallId}" in history.`, {
      issues: [`duplicate toolCallId: ${converted.call.toolCallId}`],
    });
  }
  context.seenToolCallIds.add(converted.call.toolCallId);
  const call = withInterruptId(converted.call, state.interruptIds);
  if (call.reasoningSignature !== undefined) {
    state.toolExpectsSignature = true;
  }
  state.currentParts.push(call);
  if (converted.result !== undefined) {
    state.pendingResults.push(converted.result);
  } else {
    state.unpaired.push({ toolCallId: call.toolCallId, state: converted.state });
  }
}

function handleAssistantContentPart(
  state: AssistantState,
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): void {
  if (state.inToolRun) {
    flushToolRun(state);
    state.inToolRun = false;
  }
  const converted = convertAssistantContentPart(part, partType, context);
  if (converted.reasoningMissingStash) {
    state.reasoningMissingStash = true;
  }
  state.currentParts.push(...converted.parts);
}

function convertAssistantMessage(
  message: UIMessage,
  parts: readonly UiPartRecord[],
  context: ConversionContext,
): AssistantConversion {
  const state: AssistantState = {
    messageId: message.id,
    metadata: sanitizeMetadata(message.metadata, context.warn),
    interruptIds: interruptLinkagesByApproval(parts),
    messages: [],
    unpaired: [],
    currentParts: [],
    pendingResults: [],
    inToolRun: false,
    firstSegment: true,
    reasoningMissingStash: false,
    toolExpectsSignature: false,
  };
  for (const part of parts) {
    const partType = stringField(part, "type") ?? "";
    if (isToolPartType(partType)) {
      handleAssistantToolPart(state, part, partType, context);
    } else {
      handleAssistantContentPart(state, part, partType, context);
    }
  }
  flushToolRun(state);
  if (state.currentParts.length > 0 || state.messages.length === 0) {
    flushSegment(state);
  }
  if (state.reasoningMissingStash && state.toolExpectsSignature) {
    context.warn(
      makeWarning(
        "history-repaired",
        "A reasoning part is missing its fidelity stash while a sibling tool call carries a reasoningSignature; signatures may be lost.",
      ),
    );
  }
  return { messages: state.messages, unpaired: state.unpaired };
}

function convertSimplePart(
  message: UIMessage,
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): readonly CanonicalPart[] {
  if (isToolPartType(partType)) {
    throw new AdapterInputError(`Tool part found in a ${message.role} message.`, {
      issues: [`tool part in ${message.role} message`],
    });
  }
  if (partType === "text") {
    const text = stringField(part, "text") ?? "";
    return text.length > 0 ? [{ type: "text", text }] : [];
  }
  if (message.role === "user" && partType === "file") {
    const filePart = convertFilePart(part, context);
    return filePart === undefined ? [] : [filePart];
  }
  if (message.role === "user" && partType.startsWith("data-")) {
    return convertDataPart(part, partType, context);
  }
  context.warn(
    makeWarning(
      "unsupported-part-dropped",
      `UI part type "${partType}" is not supported in a ${message.role} message; dropped.`,
      partType,
    ),
  );
  return [];
}

function convertSimpleMessage(
  message: UIMessage,
  parts: readonly UiPartRecord[],
  context: ConversionContext,
): CanonicalMessage {
  const metadata = sanitizeMetadata(message.metadata, context.warn);
  const canonicalParts: CanonicalPart[] = [];
  for (const part of parts) {
    const partType = stringField(part, "type") ?? "";
    canonicalParts.push(...convertSimplePart(message, part, partType, context));
  }
  return {
    id: message.id,
    role: message.role,
    parts: canonicalParts,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

type UnpairedEntry = { readonly toolCallId: string; readonly state: string };

function rejectNonFrontierUnpaired(
  unpaired: readonly UnpairedEntry[],
  frontierIds: ReadonlySet<string>,
): void {
  const corrupt = unpaired.filter((entry) => !frontierIds.has(entry.toolCallId));
  if (corrupt.length === 0) {
    return;
  }
  const ids = corrupt.map((entry) => entry.toolCallId).join(", ");
  throw new AdapterInputError(`Assistant history has tool calls without results: ${ids}.`, {
    issues: corrupt.map((entry) => `unpaired tool call: ${entry.toolCallId}`),
  });
}

/**
 * Converts UI history to canonical history (SPEC §4.1, §4.3).
 *
 * Corrupt history (duplicate toolCallIds, tool parts outside assistant
 * messages, unpaired calls outside the approval frontier, system
 * messages after non-system turns) throws {@link AdapterInputError}.
 * The frontier is the last assistant message containing tool calls,
 * regardless of trailing user turns (ADR-038): its incomplete calls
 * are kept on continuation turns and dropped with a warning otherwise,
 * so an abandoned call followed by a fresh user message repairs
 * instead of bricking the chat.
 *
 * @param messages - The UI messages to convert.
 * @param options - Conversion options (data-part hook, warnings, turn).
 * @returns Canonical messages in history form.
 * @public
 */
export function uiMessagesToCanonical(
  messages: readonly UIMessage[],
  options?: UiToCanonicalOptions,
): CanonicalMessage[] {
  const context: ConversionContext = {
    warn: (warning) => {
      options?.onWarning?.(warning);
    },
    ...(options?.convertDataPart !== undefined ? { convertDataPart: options.convertDataPart } : {}),
    seenToolCallIds: new Set<string>(),
  };
  const converted: CanonicalMessage[] = [];
  const unpaired: UnpairedEntry[] = [];
  let seenNonSystem = false;
  for (const message of messages) {
    const parts = message.parts.filter(isRecord);
    if (message.role === "system" && seenNonSystem) {
      // ADR-044: system messages are a leading block only; a later
      // system message is a prompt-injection channel, not history.
      throw new AdapterInputError(
        "System message found after user, assistant, or tool turns; system messages must form a leading block.",
        { issues: ["system message after non-system turns"] },
      );
    }
    if (message.role !== "system") {
      seenNonSystem = true;
    }
    if (message.role !== "assistant") {
      converted.push(convertSimpleMessage(message, parts, context));
      continue;
    }
    const result = convertAssistantMessage(message, parts, context);
    unpaired.push(...result.unpaired);
    converted.push(...result.messages);
  }
  if (unpaired.length === 0) {
    return converted;
  }
  return settleUnpairedCalls(converted, unpaired, options?.turn, context);
}

function settleUnpairedCalls(
  converted: CanonicalMessage[],
  unpaired: readonly UnpairedEntry[],
  turn: TurnClassification | undefined,
  context: ConversionContext,
): CanonicalMessage[] {
  const frontier = findFrontier(converted);
  const frontierIds = new Set((frontier?.calls ?? []).map((call) => call.toolCallId));
  rejectNonFrontierUnpaired(unpaired, frontierIds);
  const frontierUnpaired = unpaired.filter((entry) => frontierIds.has(entry.toolCallId));
  if (keepsFrontierCalls(turn)) {
    return converted;
  }
  return dropUnpairedCalls(converted, frontierUnpaired, context);
}
