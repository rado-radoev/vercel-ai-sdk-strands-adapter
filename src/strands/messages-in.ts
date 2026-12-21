/**
 * Canonical messages → Strands messages (SPEC §4.4, ADR-028).
 *
 * Corrupt history fails fast with {@link AdapterInputError}: duplicate
 * tool-call ids, unpaired non-frontier calls, tool parts in the wrong
 * role. Frontier incompleteness (unresulted calls in the last
 * assistant message containing tool calls, ADR-038.2) is dropped from the
 * Strands form — the agent cannot act on unpaired tool uses — with an
 * `incomplete-tool-call-dropped` warning unless the call is awaiting an
 * approval decision.
 *
 * @packageDocumentation
 */

import { assertNever } from "../core/events.js";
import { AdapterInputError } from "../core/errors.js";
import { findFrontier } from "../core/frontier.js";
import { DEFAULT_MAX_FILE_BYTES } from "../core/limits.js";
import type {
  CanonicalFilePart,
  CanonicalMessage,
  CanonicalPart,
  CanonicalToolCallPart,
} from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import {
  collectSystemTexts,
  mediaBlockToContent,
  reasoningToStrands,
  textPartToBlocks,
} from "./messages-in-parts.js";
import { isBlankUserMessage, validateHistory } from "./messages-validate.js";
import { base64ByteLength, canonicalFileToStrandsMedia, stripDataUrlPrefix } from "./media.js";
import { canonicalToolResultToStrands } from "./tool-result.js";
import type { StrandsContentBlockData, StrandsMessageData } from "./types.js";

/**
 * Options for {@link canonicalToStrandsMessages}.
 *
 * @public
 */
export type CanonicalToStrandsOptions = {
  /** Warning sink for lossy history conversions. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** `"error"` (default) rejects unrepresentable media; `"drop"` drops it with a warning. */
  readonly onUnsupportedMedia?: "error" | "drop" | undefined;
  /** Maximum decoded bytes per inline file. Default 10,000,000. */
  readonly maxFileBytes?: number | undefined;
};

/**
 * The Strands form of a canonical history: messages plus the extracted
 * system prompt, when system messages were present.
 *
 * @public
 */
export type StrandsHistory = {
  /** History in Strands wire form, oldest first. */
  readonly messages: readonly StrandsMessageData[];
  /** System prompt extracted from system messages, when any were present. */
  readonly systemPrompt?: string | undefined;
};

type ConversionContext = {
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly onUnsupportedMedia: "error" | "drop";
  readonly maxFileBytes: number;
  readonly droppedCallIds: ReadonlySet<string>;
};

function filePartToBlock(
  part: CanonicalFilePart,
  context: ConversionContext,
): StrandsContentBlockData | undefined {
  const file = part.file;
  if (file.data !== undefined) {
    const size = base64ByteLength(stripDataUrlPrefix(file.data));
    if (size > context.maxFileBytes) {
      // Over-cap files route through the media policy (SPEC §4.6):
      // `"drop"` drops with a warning instead of throwing (QA2-D39).
      if (context.onUnsupportedMedia === "drop") {
        context.onWarning?.(
          makeWarning(
            "unsupported-media-dropped",
            `File ${file.filename ?? file.mediaType} exceeds the ${String(context.maxFileBytes)}-byte limit; dropped.`,
            "file",
          ),
        );
        return undefined;
      }
      throw new AdapterInputError(
        `File ${file.filename ?? file.mediaType} is ${String(size)} bytes, exceeding the ${String(context.maxFileBytes)}-byte limit.`,
        { statusCode: 413 },
      );
    }
  }
  const media = canonicalFileToStrandsMedia(file);
  if (media === undefined) {
    if (context.onUnsupportedMedia === "error") {
      throw new AdapterInputError(
        `Media type ${file.mediaType} cannot be represented as a Strands content block.`,
        { statusCode: 415 },
      );
    }
    context.onWarning?.(
      makeWarning(
        "unsupported-media-dropped",
        `Unsupported media ${file.mediaType} dropped from history conversion.`,
        "file",
      ),
    );
    return undefined;
  }
  return mediaBlockToContent(media);
}

function toolCallPartToBlocks(
  part: CanonicalToolCallPart,
  context: ConversionContext,
): StrandsContentBlockData[] {
  if (context.droppedCallIds.has(part.toolCallId)) {
    return [];
  }
  return [
    {
      toolUse: {
        name: part.toolName,
        toolUseId: part.toolCallId,
        input: part.input,
        ...(part.reasoningSignature === undefined
          ? {}
          : { reasoningSignature: part.reasoningSignature }),
      },
    },
  ];
}

function partToBlocks(
  part: CanonicalPart,
  context: ConversionContext,
  role: CanonicalMessage["role"],
): StrandsContentBlockData[] {
  switch (part.type) {
    case "text":
      return textPartToBlocks(part);
    case "reasoning":
      return reasoningPartToBlocks(part, context, role);
    case "tool-call":
      return toolCallPartToBlocks(part, context);
    case "tool-result":
      return [
        {
          toolResult: canonicalToolResultToStrands(part, context.onWarning, {
            maxFileBytes: context.maxFileBytes,
            onUnsupportedMedia: context.onUnsupportedMedia,
          }),
        },
      ];
    case "file": {
      const block = filePartToBlock(part, context);
      return block === undefined ? [] : [block];
    }
    case "source":
      // Source parts are dropped inbound (SPEC §4.4): converting them
      // to citations fabricated locations and duplicated text
      // (QA2-D38).
      warnDroppedPart(context, "Source part dropped during Strands history conversion.", "source");
      return [];
    case "data":
      return part.name === "strands-json" ? [{ json: part.data }] : [];
    case "step-start":
      return [];
    default:
      return assertNever(part, "partToBlocks");
  }
}

function warnDroppedPart(context: ConversionContext, message: string, eventType: string): void {
  context.onWarning?.(makeWarning("unsupported-part-dropped", message, eventType));
}

function reasoningPartToBlocks(
  part: Extract<CanonicalPart, { type: "reasoning" }>,
  context: ConversionContext,
  role: CanonicalMessage["role"],
): StrandsContentBlockData[] {
  if (role === "user") {
    warnDroppedPart(
      context,
      "Reasoning part in a user message dropped; Strands user messages cannot carry reasoning blocks.",
      "reasoning",
    );
    return [];
  }
  const reasoning = reasoningToStrands(part);
  return reasoning === undefined ? [] : [{ reasoning }];
}

function trackingIdOf(message: CanonicalMessage): string | undefined {
  // The SDK accepts any non-empty trackingId (QA2-D49).
  return message.id !== undefined && message.id.length > 0 ? message.id : undefined;
}

/**
 * Converts canonical history to Strands messages. System messages are
 * extracted into `systemPrompt` (joined with blank lines). Corrupt
 * history throws {@link AdapterInputError} before any conversion.
 *
 * @param messages - The canonical history.
 * @param options - Warning sink, media policy, and size cap.
 * @returns The Strands messages and extracted system prompt.
 * @throws {@link AdapterInputError} On corrupt history, a blank latest
 * user turn, oversized files, or (in `"error"` media mode)
 * unrepresentable media.
 * @public
 */
export function canonicalToStrandsMessages(
  messages: readonly CanonicalMessage[],
  options?: CanonicalToStrandsOptions,
): StrandsHistory {
  const onWarning = options?.onWarning;
  const frontier = validateHistory(messages);
  const context: ConversionContext = {
    onWarning,
    onUnsupportedMedia: options?.onUnsupportedMedia ?? "error",
    maxFileBytes: options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    droppedCallIds: frontier.droppedCallIds,
  };
  warnFrontierDrops(messages, frontier.droppedCallIds, onWarning);
  const latestUserIndex = findLatestUserIndex(messages);
  const systemTexts: string[] = [];
  const converted: StrandsMessageData[] = [];
  messages.forEach((message, index) => {
    convertMessage({ message, index, latestUserIndex, context, systemTexts, converted });
  });
  return systemTexts.length === 0
    ? { messages: converted }
    : { messages: converted, systemPrompt: systemTexts.join("\n\n") };
}

function findLatestUserIndex(messages: readonly CanonicalMessage[]): number {
  let latest = -1;
  messages.forEach((message, index) => {
    if (message.role === "user") {
      latest = index;
    }
  });
  return latest;
}

function warnFrontierDrops(
  messages: readonly CanonicalMessage[],
  droppedCallIds: ReadonlySet<string>,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): void {
  const frontierMessage = findFrontier(messages)?.message;
  if (frontierMessage === undefined) {
    return;
  }
  for (const part of frontierMessage.parts) {
    if (part.type !== "tool-call" || !droppedCallIds.has(part.toolCallId)) {
      continue;
    }
    if (part.approval?.status === "requested") {
      continue;
    }
    onWarning?.(
      makeWarning(
        "incomplete-tool-call-dropped",
        `Tool call ${part.toolCallId} has no result at the history frontier; dropped from the Strands form.`,
        "tool-call",
      ),
    );
  }
}

type ConvertMessageArgs = {
  readonly message: CanonicalMessage;
  readonly index: number;
  readonly latestUserIndex: number;
  readonly context: ConversionContext;
  readonly systemTexts: string[];
  readonly converted: StrandsMessageData[];
};

function convertMessage(args: ConvertMessageArgs): void {
  const { message, context } = args;
  if (message.role === "system") {
    collectSystemTexts(message, args.systemTexts, context.onWarning);
    return;
  }
  if (skipUserMessage(args)) {
    return;
  }
  const blocks: StrandsContentBlockData[] = [];
  for (const part of message.parts) {
    blocks.push(...partToBlocks(part, context, message.role));
  }
  if (blocks.length === 0) {
    warnZeroBlockMessage(message, context);
    return;
  }
  const trackingId = trackingIdOf(message);
  args.converted.push({
    role: message.role === "tool" ? "user" : message.role,
    content: blocks,
    ...(trackingId === undefined ? {} : { trackingId }),
    ...(message.metadata === undefined ? {} : { metadata: { custom: message.metadata } }),
  });
}

function warnZeroBlockMessage(message: CanonicalMessage, context: ConversionContext): void {
  // Approval-requested frontier calls drop by design (ADR-028);
  // only genuinely unconvertible messages warn (QA2-D47).
  const frontierOnly =
    message.parts.length > 0 &&
    message.parts.every(
      (part) => part.type === "tool-call" && context.droppedCallIds.has(part.toolCallId),
    );
  if (frontierOnly) {
    return;
  }
  if (message.role === "user") {
    context.onWarning?.(
      makeWarning(
        "history-repaired",
        "User message with no convertible content dropped.",
        "message",
      ),
    );
    return;
  }
  warnDroppedPart(context, "Assistant message with no convertible content dropped.", "message");
}

/**
 * Handles user messages that convert to no blocks: interrupt-response
 * turns (never "blank" — they resume through interruptResponses) and
 * blank turns (error when latest, dropped with a warning otherwise).
 *
 * @param args - The conversion arguments.
 * @returns True when the message was handled and must not convert.
 */
function skipUserMessage(args: ConvertMessageArgs): boolean {
  const { message } = args;
  if (message.role !== "user") {
    return false;
  }
  if (hasInterruptResponsePart(message)) {
    return true;
  }
  if (isBlankUserMessage(message)) {
    handleBlankUserMessage(args);
    return true;
  }
  return false;
}

function hasInterruptResponsePart(message: CanonicalMessage): boolean {
  return message.parts.some(
    (part) => part.type === "data" && part.name === "strands-interrupt-response",
  );
}

function handleBlankUserMessage(args: ConvertMessageArgs): void {
  if (args.index === args.latestUserIndex) {
    throw new AdapterInputError("The latest user turn is blank; nothing to send to the agent.");
  }
  args.context.onWarning?.(
    makeWarning("history-repaired", "Blank historical user message dropped.", "message"),
  );
}
