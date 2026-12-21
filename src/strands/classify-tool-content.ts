/**
 * Tool-result content classification (wire and class forms).
 *
 * @packageDocumentation
 */

import { isJsonValue } from "../core/json.js";
import { isRecord, readErrorMessage, readString } from "./guards.js";
import { parseStrandsBytesMedia, parseStrandsDocument, parseStrandsImage } from "./parse-blocks.js";
import type { ClassifiedToolResult, ClassifiedToolResultContent } from "./classify.js";

type RecordHandler = (record: Record<string, unknown>) => ClassifiedToolResultContent;

function textOf(record: Record<string, unknown>): ClassifiedToolResultContent {
  const text = readString(record, "text");
  return text === undefined ? { kind: "unknown" } : { kind: "text", text };
}

function jsonOf(record: Record<string, unknown>): ClassifiedToolResultContent {
  const json: unknown = record["json"];
  return isJsonValue(json) ? { kind: "json", value: json } : { kind: "jsonLossy", raw: json };
}

function imageOf(payload: unknown): ClassifiedToolResultContent {
  const image = parseStrandsImage(payload);
  return image === undefined ? { kind: "unknown" } : { kind: "image", image };
}

function videoOf(payload: unknown): ClassifiedToolResultContent {
  const video = parseStrandsBytesMedia(payload);
  return video === undefined ? { kind: "unknown" } : { kind: "video", video };
}

function documentOf(payload: unknown): ClassifiedToolResultContent {
  const document = parseStrandsDocument(payload);
  return document === undefined ? { kind: "unknown" } : { kind: "document", document };
}

function toolReferenceOf(record: Record<string, unknown>): ClassifiedToolResultContent {
  const reference: unknown = record["toolReference"];
  if (isRecord(reference)) {
    const name = readString(reference, "name");
    if (name !== undefined) {
      return { kind: "toolReference", name };
    }
  }
  return { kind: "unknown" };
}

const TOOL_CONTENT_BY_CLASS: Readonly<Record<string, RecordHandler>> = {
  textBlock: textOf,
  jsonBlock: jsonOf,
  imageBlock: imageOf,
  videoBlock: videoOf,
  documentBlock: documentOf,
};

const TOOL_CONTENT_BY_KEY: Readonly<Record<string, RecordHandler>> = {
  text: textOf,
  json: jsonOf,
  image: (record) => imageOf(record["image"]),
  video: (record) => videoOf(record["video"]),
  document: (record) => documentOf(record["document"]),
  toolReference: toolReferenceOf,
};

/**
 * Classifies one tool-result content item (wire or class form).
 *
 * @param value - The raw content item.
 * @returns The classified content item.
 * @public
 */
export function classifyToolResultContent(value: unknown): ClassifiedToolResultContent {
  if (!isRecord(value)) {
    return { kind: "unknown" };
  }
  const type = readString(value, "type");
  if (type !== undefined) {
    const handler = Object.hasOwn(TOOL_CONTENT_BY_CLASS, type)
      ? TOOL_CONTENT_BY_CLASS[type]
      : undefined;
    return handler === undefined ? { kind: "unknown" } : handler(value);
  }
  for (const [key, handler] of Object.entries(TOOL_CONTENT_BY_KEY)) {
    if (Object.hasOwn(value, key)) {
      return handler(value);
    }
  }
  return { kind: "unknown" };
}

/**
 * Classifies a tool-result object.
 *
 * @param value - The raw tool-result value.
 * @returns The classified result, or undefined when malformed.
 * @internal
 */
export function classifyToolResult(value: unknown): ClassifiedToolResult | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  // Wire form: `ToolResultBlock` serializes as `{toolResult: {...}}`
  // (its `JSONSerializable` shape), so JSON-transported
  // `toolResultEvent`/`afterToolCallEvent` results arrive wrapped one
  // level; in-process class instances carry the fields directly.
  // Accept both (B7 real-SDK fixture re-recording finding).
  const wrapped = value["toolResult"];
  const record =
    isRecord(wrapped) && readString(value, "toolUseId") === undefined ? wrapped : value;
  const toolUseId = readString(record, "toolUseId");
  const status = readString(record, "status");
  const rawContent: unknown = record["content"];
  // Missing or non-array content is malformed, never an empty
  // success (QA2-D49).
  if (
    toolUseId === undefined ||
    (status !== "success" && status !== "error") ||
    !Array.isArray(rawContent)
  ) {
    return undefined;
  }
  const content: ClassifiedToolResultContent[] = [];
  for (const item of rawContent) {
    content.push(classifyToolResultContent(item));
  }
  const error = readErrorMessage(record["error"]);
  return error === undefined
    ? { toolUseId, status, content }
    : { toolUseId, status, content, error };
}
