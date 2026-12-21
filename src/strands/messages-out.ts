/**
 * Strands messages → canonical messages (SPEC §4.4), plus interrupt
 * response extraction for stateful resume (§5.7). Unknown blocks are
 * skipped with a warning; tool results move to canonical `tool`
 * messages (mixed user messages split).
 *
 * @packageDocumentation
 */

import { assertNever } from "../core/events.js";
import { isJsonObject } from "../core/json.js";
import type {
  CanonicalMessage,
  CanonicalPart,
  CanonicalReasoningPart,
  CanonicalToolResultPart,
  JsonValue,
} from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { DocumentRegistryEntry } from "../core/documents.js";
import { CitationMapper } from "./citations.js";
import { citationsBlockToParts } from "./messages-out-citations.js";
import { lossyToolUseBlockToParts, toolUseBlockToParts } from "./messages-out-tooluse.js";
import { classifyContentBlockData, type ClassifiedContentBlock } from "./classify.js";
import { parseStrandsMessage } from "./parse-blocks.js";
import {
  mediaFormatOf,
  mediaLocationOf,
  strandsMediaToCanonicalFile,
  type StrandsMediaBlock,
} from "./media.js";
import { strandsToolResultToCanonical } from "./tool-result.js";

/** Options for {@link strandsMessagesToCanonical}. @public */
export type StrandsMessagesToCanonicalOptions = {
  /** Warning sink for lossy history conversions. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Registry resolving document citation indexes to document sources. */
  readonly documents?: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
};

type ConversionState = {
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly citations: CitationMapper;
  readonly toolNames: Map<string, string>;
};

function reasoningPart(
  block: Extract<ClassifiedContentBlock, { kind: "reasoning" }>,
): CanonicalReasoningPart {
  const reasoning = block.reasoning;
  const part: { -readonly [K in keyof CanonicalReasoningPart]: CanonicalReasoningPart[K] } = {
    type: "reasoning",
    text: reasoning.text ?? "",
  };
  if (reasoning.signature !== undefined) {
    part.signature = reasoning.signature;
  }
  if (reasoning.redactedContent !== undefined) {
    part.redactedContent = reasoning.redactedContent;
  }
  if (reasoning.providerData !== undefined) {
    const data: JsonValue = reasoning.providerData.data;
    // Unwrap only the exact single-key wrapper shape; a genuine
    // `{__value, other}` record is payload, not a wrapper (QA2-D49).
    const unwrapped =
      isJsonObject(data) && Object.keys(data).length === 1 && "__value" in data
        ? data["__value"]
        : data;
    part.providerData = {
      provider: reasoning.providerData.provider,
      modelId: reasoning.providerData.modelId,
      data: unwrapped,
    };
  }
  return part;
}

function filePart(media: StrandsMediaBlock, state: ConversionState): CanonicalPart | undefined {
  const file = strandsMediaToCanonicalFile(media);
  if (file !== undefined) {
    return { type: "file", file };
  }
  const location = mediaLocationOf(media);
  if (location !== undefined) {
    // Unknown format: no media type is invented (ADR-034); the S3
    // location survives as a data part with a loud warning.
    state.onWarning?.(
      makeWarning(
        "unsupported-media-dropped",
        `Media block with unknown format "${mediaFormatOf(media)}" degraded to strands-file-location data.`,
        "file",
      ),
    );
    return {
      type: "data",
      name: "strands-file-location",
      data: {
        bucket: location.bucket,
        key: location.key,
        ...(location.region === undefined ? {} : { region: location.region }),
        format: mediaFormatOf(media),
      },
    };
  }
  state.onWarning?.(
    makeWarning("unknown-event", "Media block with unknown format skipped.", "file"),
  );
  return undefined;
}

function mediaToParts(media: StrandsMediaBlock, state: ConversionState): CanonicalPart[] {
  const part = filePart(media, state);
  return part === undefined ? [] : [part];
}

function mediaBlockOf(
  block: Extract<ClassifiedContentBlock, { kind: "image" | "audio" | "video" | "document" }>,
): StrandsMediaBlock {
  switch (block.kind) {
    case "image":
      return { kind: "image", image: block.image };
    case "audio":
      return { kind: "audio", audio: block.audio };
    case "video":
      return { kind: "video", video: block.video };
    case "document":
      return { kind: "document", document: block.document };
  }
}

function isTextLikeBlock(
  block: ClassifiedContentBlock,
): block is Extract<ClassifiedContentBlock, { kind: "text" | "injected" | "summary" }> {
  return block.kind === "text" || block.kind === "injected" || block.kind === "summary";
}

function isMediaBlock(
  block: ClassifiedContentBlock,
): block is Extract<ClassifiedContentBlock, { kind: "image" | "audio" | "video" | "document" }> {
  return (
    block.kind === "image" ||
    block.kind === "audio" ||
    block.kind === "video" ||
    block.kind === "document"
  );
}

function blockToParts(
  block: ClassifiedContentBlock,
  state: ConversionState,
  preceding: CanonicalPart[],
): CanonicalPart[] {
  if (isTextLikeBlock(block)) {
    return block.text.length === 0 ? [] : [{ type: "text", text: block.text }];
  }
  if (block.kind === "cachePoint" || block.kind === "guard" || block.kind === "toolResult") {
    return [];
  }
  if (isMediaBlock(block)) {
    return mediaToParts(mediaBlockOf(block), state);
  }
  return blockKindToParts(block, state, preceding);
}

function blockKindToParts(
  block: Exclude<
    ClassifiedContentBlock,
    {
      kind:
        | "text"
        | "injected"
        | "summary"
        | "cachePoint"
        | "guard"
        | "toolResult"
        | "image"
        | "audio"
        | "video"
        | "document";
    }
  >,
  state: ConversionState,
  preceding: CanonicalPart[],
): CanonicalPart[] {
  switch (block.kind) {
    case "reasoning":
      return [reasoningPart(block)];
    case "json":
      return [{ type: "data", name: "strands-json", data: block.value }];
    case "toolUse":
      return toolUseBlockToParts(block, state.toolNames);
    case "toolUseLossyInput":
      return lossyToolUseBlockToParts(block, state.toolNames, state.onWarning);
    case "citations":
      return citationsBlockToParts(block, state.citations, preceding);
    case "interruptResponse":
      return [interruptResponsePart(block)];
    case "unknown":
      state.onWarning?.(
        makeWarning("unknown-event", "Unrecognized Strands content block skipped.", "message"),
      );
      return [];
    default:
      return assertNever(block, "blockToParts");
  }
}

function interruptResponsePart(
  block: Extract<ClassifiedContentBlock, { kind: "interruptResponse" }>,
): CanonicalPart {
  return {
    type: "data",
    name: "strands-interrupt-response",
    data: {
      interruptId: block.interruptResponse.interruptId,
      response: block.interruptResponse.response,
    },
  };
}

function toolResultPart(
  block: Extract<ClassifiedContentBlock, { kind: "toolResult" }>,
  state: ConversionState,
): CanonicalToolResultPart {
  const converted = strandsToolResultToCanonical(block.result, state.onWarning);
  const toolName = state.toolNames.get(block.result.toolUseId);
  return {
    type: "tool-result",
    toolCallId: block.result.toolUseId,
    ...(toolName === undefined ? {} : { toolName }),
    status: converted.status,
    content: converted.content,
    ...(converted.errorText === undefined ? {} : { errorText: converted.errorText }),
  };
}

/**
 * Converts Strands messages (wire or in-process class form) to
 * canonical history. Accepts `unknown` items so transport payloads can
 * pass through directly; malformed messages are skipped with a warning.
 *
 * @param messages - The Strands messages.
 * @param options - Warning sink and document registry.
 * @returns The canonical messages.
 * @public
 */
export function strandsMessagesToCanonical(
  messages: readonly unknown[],
  options?: StrandsMessagesToCanonicalOptions,
): CanonicalMessage[] {
  const state: ConversionState = {
    onWarning: options?.onWarning,
    citations: new CitationMapper(options?.documents, options?.onWarning),
    toolNames: new Map(),
  };
  const converted: CanonicalMessage[] = [];
  for (const raw of messages) {
    convertMessage(raw, state, converted);
  }
  return converted;
}

function convertMessage(raw: unknown, state: ConversionState, converted: CanonicalMessage[]): void {
  const parsed = parseStrandsMessage(raw, state.onWarning);
  if (parsed === undefined) {
    state.onWarning?.(
      makeWarning("unknown-event", "Malformed Strands message skipped.", "message"),
    );
    return;
  }
  const blocks = parsed.content.map((item) => classifyContentBlockData(item));
  const resultParts: CanonicalToolResultPart[] = [];
  const otherParts: CanonicalPart[] = [];
  for (const block of blocks) {
    if (block.kind === "toolResult") {
      resultParts.push(toolResultPart(block, state));
    } else {
      otherParts.push(...blockToParts(block, state, otherParts));
    }
  }
  const id = parsed.trackingId;
  if (otherParts.length > 0) {
    converted.push({
      role: parsed.role,
      parts: otherParts,
      ...(id === undefined ? {} : { id }),
      ...(parsed.metadata === undefined ? {} : { metadata: parsed.metadata }),
    });
  }
  if (resultParts.length > 0) {
    // A pure tool-result message keeps its trackingId (QA2-D49).
    converted.push({
      role: "tool",
      parts: resultParts,
      ...(otherParts.length === 0 && id !== undefined ? { id } : {}),
    });
  }
}
