/**
 * `CanonicalMessage[] → UIMessage[]` (SPEC §4.2).
 *
 * Inverse of `uiMessagesToCanonical`: `tool` role messages fold their
 * results into the preceding assistant message's tool parts, and
 * consecutive assistant segments separated only by `tool` messages merge
 * into one UI message (ADR-030 merge rule). Used for persistence
 * rehydration and by the route handler's `onFinish`.
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";

import { validateDataName } from "../core/data-names.js";
import { AdapterInputError } from "../core/errors.js";
import { defaultGenerateId } from "../core/ids.js";
import type {
  CanonicalFile,
  CanonicalMessage,
  CanonicalPart,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
  JsonValue,
} from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import {
  applyApprovalState,
  applyResult,
  fileLocationData,
  fileUrl,
  interruptLinkagePart,
  sourcePart,
  toolPartSkeleton,
  type UiPartRecord,
} from "./messages-out-parts.js";
import { buildReasoningStashMetadata } from "./stash.js";

/**
 * Options for {@link canonicalToUIMessages} (SPEC §4.2).
 *
 * @public
 */
export type CanonicalToUiOptions = {
  /** Tool names the client declares statically; others render dynamic. */
  readonly staticTools?: readonly string[];
  /** Id generator for messages and parts that need fresh ids. */
  readonly generateId?: () => string;
  /** Additive warning sink for degradations (invalid data names, dropped media). */
  readonly onWarning?: (warning: AdapterWarning) => void;
};

type AssistantBuilder = {
  readonly id: string;
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
  readonly parts: UiPartRecord[];
  readonly toolPartsByCallId: Map<
    string,
    { readonly part: UiPartRecord; readonly call: CanonicalToolCallPart }
  >;
};

type OutContext = {
  readonly staticTools: ReadonlySet<string>;
  readonly generateId: () => string;
  readonly warn: (warning: AdapterWarning) => void;
};

function convertFilePart(file: CanonicalFile, context: OutContext): UiPartRecord | undefined {
  const url = fileUrl(file);
  if (url === undefined) {
    context.warn(
      makeWarning(
        "unsupported-media-dropped",
        "Canonical file has neither url nor data; degraded to strands-file-location data.",
      ),
    );
    // ADR-034: a location-only file degrades to persistent location data
    // (S3 identity preserved) rather than vanishing from UI history.
    if (file.location !== undefined) {
      return { type: "data-strands-file-location", data: fileLocationData(file) };
    }
    return undefined;
  }
  return {
    type: "file",
    mediaType: file.mediaType,
    url,
    ...(file.filename !== undefined ? { filename: file.filename } : {}),
  };
}

function convertDataPart(
  part: Extract<CanonicalPart, { type: "data" }>,
  context: OutContext,
): UiPartRecord | undefined {
  const validation = validateDataName(part.name);
  for (const warning of validation.warnings) {
    context.warn(warning);
  }
  if (validation.name === undefined) {
    return undefined;
  }
  return {
    type: `data-${validation.name}`,
    data: part.data,
    ...(part.id !== undefined ? { id: part.id } : {}),
  };
}

function convertAssistantPart(
  part: CanonicalPart,
  builder: AssistantBuilder,
  context: OutContext,
): void {
  switch (part.type) {
    case "text":
      builder.parts.push({ type: "text", text: part.text });
      return;
    case "reasoning": {
      const stash = buildReasoningStashMetadata(part);
      builder.parts.push({
        type: "reasoning",
        text: part.text,
        ...(stash !== undefined ? { providerMetadata: stash } : {}),
      });
      return;
    }
    case "tool-call":
      convertToolCallPart(part, builder, context);
      return;
    case "tool-result": {
      // Tolerated transitional form (pre-ADR-030 accumulate output): fold
      // inline results exactly like `tool` message results.
      foldResult(part, builder, context);
      return;
    }
    case "source":
      builder.parts.push(sourcePart(part.sourceId, part.source));
      return;
    case "file": {
      const filePart = convertFilePart(part.file, context);
      if (filePart !== undefined) {
        builder.parts.push(filePart);
      }
      return;
    }
    case "data": {
      const dataPart = convertDataPart(part, context);
      if (dataPart !== undefined) {
        builder.parts.push(dataPart);
      }
      return;
    }
    case "step-start":
      builder.parts.push({ type: "step-start" });
      return;
  }
}

function convertToolCallPart(
  part: CanonicalToolCallPart,
  builder: AssistantBuilder,
  context: OutContext,
): void {
  const toolPart = toolPartSkeleton(part, context.staticTools);
  applyApprovalState(toolPart, part);
  builder.parts.push(toolPart);
  const linkagePart = interruptLinkagePart(part);
  if (linkagePart !== undefined) {
    builder.parts.push(linkagePart);
  }
  builder.toolPartsByCallId.set(part.toolCallId, { part: toolPart, call: part });
}

function foldResult(
  result: CanonicalToolResultPart,
  builder: AssistantBuilder,
  context: OutContext,
): void {
  const entry = builder.toolPartsByCallId.get(result.toolCallId);
  if (entry === undefined) {
    throw new AdapterInputError(
      `Tool result for unknown toolCallId "${result.toolCallId}" in canonical history.`,
      { issues: [`tool result without call: ${result.toolCallId}`] },
    );
  }
  applyResult(entry.part, entry.call, result, context.warn);
}

function buildUiMessage(builder: AssistantBuilder): UIMessage {
  const message: Record<string, unknown> = {
    id: builder.id,
    role: "assistant",
    parts: builder.parts,
    ...(builder.metadata !== undefined ? { metadata: builder.metadata } : {}),
  };
  // Boundary cast (SPEC §13 Q1 fallback): parts are built structurally
  // against the v6∩v7 subset; the AI SDK's generic part union cannot
  // express the dynamic tool-name template without per-tool generics.
  return message as unknown as UIMessage;
}

function convertSimplePart(
  message: CanonicalMessage,
  part: CanonicalPart,
  context: OutContext,
): UiPartRecord | undefined {
  if (part.type === "tool-call" || part.type === "tool-result") {
    throw new AdapterInputError(`Tool part found in a canonical ${message.role} message.`, {
      issues: [`tool part in canonical ${message.role} message`],
    });
  }
  if (part.type === "text") {
    return { type: "text", text: part.text };
  }
  if (message.role === "user" && part.type === "file") {
    return convertFilePart(part.file, context);
  }
  if (message.role === "user" && part.type === "data") {
    return convertDataPart(part, context);
  }
  context.warn(
    makeWarning(
      "unsupported-part-dropped",
      `Canonical part type "${part.type}" is not supported in a ${message.role} UI message; dropped.`,
      part.type,
    ),
  );
  return undefined;
}

function convertSimpleMessage(message: CanonicalMessage, context: OutContext): UIMessage {
  const parts: UiPartRecord[] = [];
  for (const part of message.parts) {
    const converted = convertSimplePart(message, part, context);
    if (converted !== undefined) {
      parts.push(converted);
    }
  }
  const uiMessage: Record<string, unknown> = {
    id: message.id ?? context.generateId(),
    role: message.role,
    parts,
    ...(message.metadata !== undefined ? { metadata: message.metadata } : {}),
  };
  return uiMessage as unknown as UIMessage;
}

/**
 * Converts canonical history to UI messages (SPEC §4.2, ADR-030 merge rule).
 *
 * @param messages - Canonical messages in history form.
 * @param options - Static tool names, id generator, warning sink.
 * @returns UI messages with tool results folded into assistant tool parts.
 * @public
 */
type MergeState = {
  readonly result: UIMessage[];
  builder: AssistantBuilder | undefined;
  mergeChainOpen: boolean;
};

function closeBuilder(state: MergeState): void {
  if (state.builder !== undefined) {
    state.result.push(buildUiMessage(state.builder));
    state.builder = undefined;
  }
  state.mergeChainOpen = false;
}

function handleToolMessage(
  state: MergeState,
  message: CanonicalMessage,
  context: OutContext,
): void {
  if (state.builder === undefined) {
    throw new AdapterInputError("Tool message with no preceding assistant message.", {
      issues: ["tool message without preceding assistant message"],
    });
  }
  for (const part of message.parts) {
    if (part.type !== "tool-result") {
      throw new AdapterInputError("Non-result part found in a canonical tool message.", {
        issues: [`unexpected part in tool message: ${part.type}`],
      });
    }
    foldResult(part, state.builder, context);
  }
  state.mergeChainOpen = true;
}

function handleAssistantMessage(
  state: MergeState,
  message: CanonicalMessage,
  context: OutContext,
): void {
  if (state.builder === undefined || !state.mergeChainOpen) {
    closeBuilder(state);
    state.builder = {
      id: message.id ?? context.generateId(),
      ...(message.metadata !== undefined ? { metadata: message.metadata } : {}),
      parts: [],
      toolPartsByCallId: new Map(),
    };
  }
  state.mergeChainOpen = false;
  for (const part of message.parts) {
    convertAssistantPart(part, state.builder, context);
  }
}

/**
 * Converts canonical messages to UI messages (SPEC §4.2), folding
 * assistant/tool/assistant sequences into single UI messages per the
 * ADR-030 merge rule. Location-only files degrade to persistent
 * `strands-file-location` data parts (ADR-034).
 *
 * @param messages - Canonical messages in history form.
 * @param options - Conversion options.
 * @returns UI messages ready for `useChat` state or persistence.
 * @public
 */
export function canonicalToUIMessages(
  messages: readonly CanonicalMessage[],
  options?: CanonicalToUiOptions,
): UIMessage[] {
  const context: OutContext = {
    staticTools: new Set(options?.staticTools ?? []),
    generateId: options?.generateId ?? defaultGenerateId,
    warn: (warning) => {
      options?.onWarning?.(warning);
    },
  };
  const state: MergeState = { result: [], builder: undefined, mergeChainOpen: false };
  for (const message of messages) {
    if (message.role === "tool") {
      handleToolMessage(state, message, context);
    } else if (message.role === "assistant") {
      handleAssistantMessage(state, message, context);
    } else {
      closeBuilder(state);
      state.result.push(convertSimpleMessage(message, context));
    }
  }
  closeBuilder(state);
  return state.result;
}
