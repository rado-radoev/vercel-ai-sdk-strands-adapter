/**
 * Runtime guards and classifiers for Strands wire values (SPEC §5.1).
 *
 * Every function here is total over `unknown`: malformed or future
 * shapes classify as `unknown`, never throw. Both the wire form
 * (key-presence unions, base64 strings) and the in-process class form
 * (`{ type: "textBlock", ... }`, `Uint8Array` bytes) are accepted and
 * normalized to the wire form at this edge.
 *
 * @packageDocumentation
 */

import { isJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import type { StrandsToolUseData, StrandsUsage } from "./types.js";
import type { StrandsModelStreamEvent, StrandsStreamEvent } from "./types-events.js";

/**
 * Checks whether a value is a plain record the guards can read fields from.
 *
 * @param value - The value to check.
 * @returns True for non-null, non-array objects.
 * @internal
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads a string field from a record.
 *
 * @param record - The record to read.
 * @param key - The field name.
 * @returns The string value, or undefined when absent or not a string.
 * @internal
 */
export function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value: unknown = record[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads a finite-number field from a record.
 *
 * @param record - The record to read.
 * @param key - The field name.
 * @returns The number value, or undefined when absent or not finite.
 * @internal
 */
export function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value: unknown = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 8192;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Normalizes a binary field to base64: strings pass through, byte arrays
 * are encoded.
 *
 * @param value - The raw field value.
 * @returns The base64 string, or undefined for other shapes.
 * @internal
 */
export function normalizeBase64(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Uint8Array) {
    return encodeBase64(value);
  }
  return undefined;
}

const STREAM_EVENT_TYPES: ReadonlySet<string> = new Set([
  "modelStreamUpdateEvent",
  "contentBlockEvent",
  "modelMessageEvent",
  "toolStreamUpdateEvent",
  "toolResultEvent",
  "beforeInvocationEvent",
  "afterInvocationEvent",
  "beforeModelCallEvent",
  "afterModelCallEvent",
  "beforeToolsEvent",
  "afterToolsEvent",
  "beforeToolCallEvent",
  "afterToolCallEvent",
  "messageAddedEvent",
  "interruptEvent",
  "agentResultEvent",
]);

const MODEL_STREAM_EVENT_TYPES: ReadonlySet<string> = new Set([
  "modelMessageStartEvent",
  "modelContentBlockStartEvent",
  "modelContentBlockDeltaEvent",
  "modelContentBlockStopEvent",
  "modelMessageStopEvent",
  "modelMetadataEvent",
  "modelRedactionEvent",
]);

/**
 * Checks whether a value is a recognized Strands agent stream event.
 * Objects with an unrecognized `type` are not Strands events for this
 * guard; the dialect routes them to canonical `raw` events instead.
 *
 * @param value - The value to check.
 * @returns True when the value carries a known Strands event type.
 * @public
 */
export function isStrandsStreamEvent(value: unknown): value is StrandsStreamEvent {
  if (!isRecord(value)) {
    return false;
  }
  const type = readString(value, "type");
  if (type === undefined || !STREAM_EVENT_TYPES.has(type)) {
    return false;
  }
  // Payload-bearing variants must carry their payload record; a bare
  // `{type:"toolResultEvent"}` is malformed, not a Strands event
  // (QA2-D49).
  switch (type) {
    case "modelStreamUpdateEvent":
      return isRecord(value["event"]);
    case "contentBlockEvent":
      return value["contentBlock"] !== undefined;
    case "modelMessageEvent":
      return isRecord(value["message"]);
    case "toolResultEvent":
      return isRecord(value["result"]);
    case "interruptEvent":
      return isRecord(value["interrupt"]);
    case "agentResultEvent":
      return isRecord(value["result"]);
    case "beforeToolCallEvent":
      return isRecord(value["toolUse"]);
    default:
      return true;
  }
}

/**
 * Checks whether a value is a recognized Strands model stream event
 * (the inner payload of `modelStreamUpdateEvent`).
 *
 * @param value - The value to check.
 * @returns True when the value carries a known model event type.
 * @public
 */
export function isStrandsModelStreamEvent(value: unknown): value is StrandsModelStreamEvent {
  if (!isRecord(value)) {
    return false;
  }
  const type = readString(value, "type");
  return type !== undefined && MODEL_STREAM_EVENT_TYPES.has(type);
}

/**
 * Parses a usage object, requiring the three core counts.
 *
 * @param value - The raw usage value.
 * @returns The parsed usage, or undefined when malformed.
 * @internal
 */
export function parseStrandsUsage(value: unknown): StrandsUsage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const inputTokens = readNumber(value, "inputTokens");
  const outputTokens = readNumber(value, "outputTokens");
  const totalTokens = readNumber(value, "totalTokens");
  if (inputTokens === undefined || outputTokens === undefined || totalTokens === undefined) {
    return undefined;
  }
  const usage: { -readonly [K in keyof StrandsUsage]: StrandsUsage[K] } = {
    inputTokens,
    outputTokens,
    totalTokens,
  };
  const cacheRead = readNumber(value, "cacheReadInputTokens");
  if (cacheRead !== undefined) {
    usage.cacheReadInputTokens = cacheRead;
  }
  const cacheWrite = readNumber(value, "cacheWriteInputTokens");
  if (cacheWrite !== undefined) {
    usage.cacheWriteInputTokens = cacheWrite;
  }
  return usage;
}

/**
 * Parses a tool-use object, requiring a JSON-safe input.
 *
 * @param value - The raw tool-use value.
 * @returns The parsed tool use, or undefined when malformed.
 * @internal
 */
export function parseStrandsToolUse(value: unknown): StrandsToolUseData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const name = readString(value, "name");
  const toolUseId = readString(value, "toolUseId");
  const input: unknown = value["input"];
  if (name === undefined || toolUseId === undefined || !isJsonValue(input)) {
    return undefined;
  }
  const reasoningSignature = readString(value, "reasoningSignature");
  return reasoningSignature === undefined
    ? { name, toolUseId, input }
    : { name, toolUseId, input, reasoningSignature };
}

/**
 * Extracts a human-readable error message from an unknown error value
 * (Error instance, `{ message }` record, or string).
 *
 * @param value - The raw error value.
 * @returns The message, or undefined when none is readable.
 * @internal
 */
export function readErrorMessage(value: unknown): string | undefined {
  if (value instanceof Error) {
    return value.message;
  }
  if (typeof value === "string") {
    return value;
  }
  if (isRecord(value)) {
    return readString(value, "message");
  }
  return undefined;
}

/**
 * Reads a JSON value field, returning it only when JSON-safe.
 *
 * @param value - The raw field value.
 * @returns The JSON value, or undefined when not JSON-safe.
 * @internal
 */
export function readJsonValue(value: unknown): JsonValue | undefined {
  return isJsonValue(value) ? value : undefined;
}
