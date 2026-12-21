/**
 * Tool-result conversion between Strands blocks and canonical tool
 * results (SPEC §4.4, §5.2).
 *
 * @packageDocumentation
 */

import { AdapterInputError } from "../core/errors.js";
import { toJsonValue } from "../core/json.js";
import { DEFAULT_MAX_FILE_BYTES } from "../core/limits.js";
import type { CanonicalToolResultContent, CanonicalToolResultPart } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { ClassifiedToolResult, ClassifiedToolResultContent } from "./classify.js";
import {
  base64ByteLength,
  canonicalFileToStrandsMedia,
  strandsMediaToCanonicalFile,
  stripDataUrlPrefix,
  type StrandsMediaBlock,
} from "./media.js";
import type { StrandsToolResultContentData, StrandsToolResultData } from "./types.js";

/**
 * The standard denial text fed back to the model for denied tool
 * executions. The dialect maps an exact match back to
 * `tool-output-denied`; a `: <reason>` suffix carries the denial
 * reason (QA2-D49).
 *
 * @public
 */
export const DENIED_TOOL_RESULT_TEXT = "Tool execution denied by user";

/**
 * The canonical form of one Strands tool result.
 *
 * @internal
 */
export type CanonicalToolResult = {
  readonly status: "success" | "error" | "denied";
  readonly content: readonly CanonicalToolResultContent[];
  readonly errorText?: string | undefined;
};

function contentToCanonical(
  item: ClassifiedToolResultContent,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): CanonicalToolResultContent | undefined {
  switch (item.kind) {
    case "text":
      return { type: "text", text: item.text };
    case "json":
      return { type: "json", value: item.value };
    case "jsonLossy":
      return lossyJsonToCanonical(item.raw, onWarning);
    case "image":
      return mediaContentToCanonical(
        { kind: "image", image: item.image },
        "image",
        item.image.format,
        onWarning,
      );
    case "video":
      return mediaContentToCanonical(
        { kind: "video", video: item.video },
        "video",
        item.video.format,
        onWarning,
      );
    case "document":
      return mediaContentToCanonical(
        { kind: "document", document: item.document },
        "document",
        item.document.format,
        onWarning,
      );
    case "toolReference":
      return { type: "json", value: { toolReference: { name: item.name } } };
    case "unknown":
      onWarning?.(
        makeWarning(
          "unknown-event",
          "Unrecognized tool-result content item skipped.",
          "tool-output-available",
        ),
      );
      return undefined;
  }
}

function lossyJsonToCanonical(
  raw: unknown,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): CanonicalToolResultContent | undefined {
  try {
    return { type: "json", value: toJsonValue(raw, { circular: "throw", onWarning }) };
  } catch {
    return undefined;
  }
}

function mediaContentToCanonical(
  media: StrandsMediaBlock,
  kind: "image" | "video" | "document",
  format: string,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): CanonicalToolResultContent | undefined {
  const file = strandsMediaToCanonicalFile(media);
  if (file === undefined) {
    dropUnrepresentableMedia(kind, format, onWarning);
    return undefined;
  }
  return { type: "file", file };
}

function dropUnrepresentableMedia(
  kind: "image" | "video" | "document",
  format: string,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): void {
  // No media type is invented for an unmapped format (ADR-034); the
  // item is dropped loudly instead of fabricating a file.
  onWarning?.(
    makeWarning(
      "unsupported-media-dropped",
      `Tool-result ${kind} with unknown format "${format}" cannot be represented canonically; dropped.`,
      "tool-output-available",
    ),
  );
}

/**
 * Converts a classified Strands tool result to canonical form. For
 * error results, `errorText` is derived from the text content (the
 * structured `afterToolCallEvent` message, when available, is applied
 * by the caller as an override).
 *
 * @param result - The classified tool result.
 * @param onWarning - The run's warning sink.
 * @returns The canonical tool result.
 * @internal
 */
export function strandsToolResultToCanonical(
  result: ClassifiedToolResult,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): CanonicalToolResult {
  const content: CanonicalToolResultContent[] = [];
  let circular = false;
  for (const item of result.content) {
    if (item.kind === "jsonLossy") {
      try {
        content.push({
          type: "json",
          value: toJsonValue(item.raw, { circular: "throw", onWarning }),
        });
      } catch {
        circular = true;
      }
      continue;
    }
    const converted = contentToCanonical(item, onWarning);
    if (converted !== undefined) {
      content.push(converted);
    }
  }
  if (circular) {
    // Circular tool output settles on the tool-error channel; it is
    // never stripped into a success (QA1-D11).
    onWarning?.(
      makeWarning(
        "json-lossy-conversion",
        `Tool result ${result.toolUseId} contained a circular structure; settled as a tool error.`,
        "tool-output-error",
      ),
    );
    return {
      status: "error",
      content,
      errorText: "Tool output contained a circular structure.",
    };
  }
  if (result.status === "success") {
    return { status: "success", content };
  }
  const texts = content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text);
  const errorText =
    result.error ?? (texts.length === 0 ? "Tool execution failed" : texts.join("\n"));
  if (errorText === DENIED_TOOL_RESULT_TEXT) {
    return { status: "denied", content };
  }
  if (errorText.startsWith(`${DENIED_TOOL_RESULT_TEXT}: `)) {
    return {
      status: "denied",
      content,
      errorText: errorText.slice(DENIED_TOOL_RESULT_TEXT.length + 2),
    };
  }
  return { status: "error", content, errorText };
}

/**
 * Converts a canonical tool-result part to Strands wire form. Denied
 * results become error results carrying the standard denial text when
 * they have no content of their own.
 *
 * @param part - The canonical tool-result part.
 * @param onWarning - The run's warning sink.
 * @returns The Strands tool result.
 * @internal
 */
export function canonicalToolResultToStrands(
  part: CanonicalToolResultPart,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
  options?: {
    readonly maxFileBytes?: number | undefined;
    readonly onUnsupportedMedia?: "error" | "drop" | undefined;
  },
): StrandsToolResultData {
  const content: StrandsToolResultContentData[] = [];
  for (const item of part.content) {
    const converted = canonicalContentToStrands(item, onWarning, options);
    if (converted !== undefined) {
      content.push(converted);
    }
  }
  if (part.status === "success") {
    return { toolUseId: part.toolCallId, status: "success", content };
  }
  if (content.length === 0) {
    content.push({ text: emptyResultFallbackText(part) });
  }
  return { toolUseId: part.toolCallId, status: "error", content };
}

function emptyResultFallbackText(part: CanonicalToolResultPart): string {
  if (part.status === "denied") {
    return part.errorText === undefined
      ? DENIED_TOOL_RESULT_TEXT
      : `${DENIED_TOOL_RESULT_TEXT}: ${part.errorText}`;
  }
  return part.errorText ?? "Tool execution failed";
}

type ToolResultFileOptions = {
  readonly maxFileBytes?: number | undefined;
  readonly onUnsupportedMedia?: "error" | "drop" | undefined;
};

function canonicalContentToStrands(
  item: CanonicalToolResultContent,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
  options?: ToolResultFileOptions,
): StrandsToolResultContentData | undefined {
  switch (item.type) {
    case "text":
      return { text: item.text };
    case "json":
      return { json: item.value };
    case "file":
      return fileContentToStrands(item, onWarning, options);
  }
}

function fileContentToStrands(
  item: Extract<CanonicalToolResultContent, { type: "file" }>,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
  options?: ToolResultFileOptions,
): StrandsToolResultContentData | undefined {
  if (!fileWithinCap(item, onWarning, options)) {
    return undefined;
  }
  const media = canonicalFileToStrandsMedia(item.file);
  if (media === undefined) {
    onWarning?.(
      makeWarning(
        "unsupported-media-dropped",
        `Tool-result file ${item.file.mediaType} cannot be represented as a Strands media block; dropped.`,
        "tool-output-available",
      ),
    );
    return undefined;
  }
  return mediaBlockToToolContent(media, onWarning);
}

function fileWithinCap(
  item: Extract<CanonicalToolResultContent, { type: "file" }>,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
  options?: ToolResultFileOptions,
): boolean {
  const maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (item.file.data === undefined) {
    return true;
  }
  const size = base64ByteLength(stripDataUrlPrefix(item.file.data));
  if (size <= maxFileBytes) {
    return true;
  }
  if (options?.onUnsupportedMedia === "drop") {
    onWarning?.(
      makeWarning(
        "unsupported-media-dropped",
        `Tool-result file ${item.file.filename ?? item.file.mediaType} exceeds the ${String(maxFileBytes)}-byte limit; dropped.`,
        "tool-output-available",
      ),
    );
    return false;
  }
  throw new AdapterInputError(
    `File ${item.file.filename ?? item.file.mediaType} is ${String(size)} bytes, exceeding the ${String(maxFileBytes)}-byte limit.`,
    { statusCode: 413 },
  );
}

function mediaBlockToToolContent(
  media: StrandsMediaBlock,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): StrandsToolResultContentData | undefined {
  switch (media.kind) {
    case "image":
      return { image: media.image };
    case "video":
      return { video: media.video };
    case "document":
      return { document: media.document };
    case "audio":
      onWarning?.(
        makeWarning(
          "unsupported-media-dropped",
          "Audio tool-result content has no Strands tool-result form; dropped.",
          "tool-output-available",
        ),
      );
      return undefined;
  }
}
