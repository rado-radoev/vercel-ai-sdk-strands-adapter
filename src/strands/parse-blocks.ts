/**
 * Parsers for Strands block payloads (media, reasoning, interrupts,
 * messages, agent results). Every parser is total over `unknown` and
 * normalizes in-process forms (`Uint8Array` bytes) to wire form.
 *
 * @packageDocumentation
 */

import { isJsonObject, isJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { CanonicalEventDraft } from "./draft.js";
import { isRecord, normalizeBase64, readString } from "./guards.js";
import type {
  StrandsAudioBlockData,
  StrandsDocumentBlockData,
  StrandsImageBlockData,
  StrandsReasoningBlockData,
  StrandsS3Location,
} from "./types.js";
import type { StrandsAgentResultData, StrandsInterruptData } from "./types-events.js";

function parseS3Location(value: unknown): StrandsS3Location | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const bucket = readString(value, "bucket");
  const key = readString(value, "key");
  if (bucket === undefined || key === undefined) {
    return undefined;
  }
  const region = readString(value, "region");
  return region === undefined ? { bucket, key } : { bucket, key, region };
}

function parseMediaSource(
  value: unknown,
  allowUrl: boolean,
): StrandsImageBlockData["source"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const bytes = normalizeBase64(value["bytes"]);
  if (bytes !== undefined) {
    return { bytes };
  }
  if (allowUrl) {
    const url = readString(value, "url");
    if (url !== undefined) {
      return { url };
    }
  }
  const location = parseS3Location(value["location"]);
  return location === undefined ? undefined : { location };
}

/**
 * Parses an image block payload.
 *
 * @param value - The raw image value.
 * @returns The parsed image block, or undefined when malformed.
 * @internal
 */
export function parseStrandsImage(value: unknown): StrandsImageBlockData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const format = readString(value, "format");
  const source = parseMediaSource(value["source"], true);
  if (format === undefined || source === undefined) {
    return undefined;
  }
  return { format, source };
}

/**
 * Parses an audio or video block payload (bytes/S3 sources only).
 *
 * @param value - The raw media value.
 * @returns The parsed block, or undefined when malformed.
 * @internal
 */
export function parseStrandsBytesMedia(value: unknown): StrandsAudioBlockData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const format = readString(value, "format");
  const source = parseMediaSource(value["source"], false);
  if (format === undefined || source === undefined || "url" in source) {
    return undefined;
  }
  return { format, source };
}

/**
 * Parses a document block payload.
 *
 * @param value - The raw document value.
 * @returns The parsed document block, or undefined when malformed.
 * @internal
 */
export function parseStrandsDocument(value: unknown): StrandsDocumentBlockData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const name = readString(value, "name");
  const format = readString(value, "format");
  const source = parseMediaSource(value["source"], false);
  if (name === undefined || format === undefined || source === undefined || "url" in source) {
    return undefined;
  }
  return { name, format, source };
}

/**
 * Parses reasoning block data (wire or in-process field placement).
 *
 * @param value - The raw reasoning value.
 * @returns The parsed reasoning data (possibly empty), or undefined
 * when the value is not a record.
 * @internal
 */
export function parseStrandsReasoning(value: unknown): StrandsReasoningBlockData | undefined {
  if (!isRecord(value) || !reasoningFieldsValid(value)) {
    return undefined;
  }
  const reasoning: {
    -readonly [K in keyof StrandsReasoningBlockData]: StrandsReasoningBlockData[K];
  } = {};
  const text = readString(value, "text");
  if (text !== undefined) {
    reasoning.text = text;
  }
  const signature = readString(value, "signature");
  if (signature !== undefined) {
    reasoning.signature = signature;
  }
  const redactedContent = normalizeBase64(value["redactedContent"]);
  if (redactedContent !== undefined) {
    reasoning.redactedContent = redactedContent;
  }
  const providerData = parseReasoningProviderData(value["providerData"]);
  if (providerData === "invalid") {
    return undefined;
  }
  if (providerData !== undefined) {
    reasoning.providerData = providerData;
  }
  return Object.keys(reasoning).length === 0 ? undefined : reasoning;
}

function reasoningFieldsValid(value: Record<string, unknown>): boolean {
  // Present-but-wrong-typed fidelity fields are corrupt, not empty:
  // classify unknown so the caller warns instead of silently
  // producing an empty reasoning part (QA2-D49).
  if ("text" in value && typeof value["text"] !== "string") {
    return false;
  }
  if ("signature" in value && typeof value["signature"] !== "string") {
    return false;
  }
  if ("redactedContent" in value && normalizeBase64(value["redactedContent"]) === undefined) {
    return false;
  }
  return true;
}

export function parseReasoningProviderData(
  providerData: unknown,
): StrandsReasoningBlockData["providerData"] | "invalid" | undefined {
  if (providerData === undefined) {
    return undefined;
  }
  if (!isRecord(providerData)) {
    return "invalid";
  }
  const provider = readString(providerData, "provider");
  const modelId = readString(providerData, "modelId");
  const data: unknown = providerData["data"];
  if (
    provider === undefined ||
    modelId === undefined ||
    !isJsonValue(data) ||
    !isJsonObject(data)
  ) {
    return "invalid";
  }
  return { provider, modelId, data };
}

/**
 * Parses an interrupt object.
 *
 * @param value - The raw interrupt value.
 * @returns The parsed interrupt, or undefined when malformed.
 * @internal
 */
export function parseStrandsInterrupt(value: unknown): StrandsInterruptData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = readString(value, "id");
  const name = readString(value, "name");
  const source = readString(value, "source");
  if (id === undefined || name === undefined || source === undefined) {
    return undefined;
  }
  const reason: unknown = value["reason"];
  return isJsonValue(reason) ? { id, name, reason, source } : { id, name, source };
}

/**
 * Parses a message object's role, raw content array, and tracking id.
 *
 * @param value - The raw message value.
 * @returns The parsed fields, or undefined when malformed.
 * @internal
 */
export function parseStrandsMessage(
  value: unknown,
  onWarning?: (warning: AdapterWarning) => void,
):
  | {
      role: "user" | "assistant";
      content: readonly unknown[];
      trackingId?: string;
      metadata?: Readonly<Record<string, JsonValue>>;
    }
  | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const role = readString(value, "role");
  const content: unknown = value["content"];
  if ((role !== "user" && role !== "assistant") || !Array.isArray(content)) {
    return undefined;
  }
  const trackingId = readString(value, "trackingId");
  const metadata = customMetadataOf(value, onWarning);
  return {
    role,
    content,
    ...(trackingId === undefined ? {} : { trackingId }),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function customMetadataOf(
  value: Record<string, unknown>,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): Readonly<Record<string, JsonValue>> | undefined {
  const metadata: unknown = value["metadata"];
  if (!isRecord(metadata)) {
    return undefined;
  }
  const custom: unknown = metadata["custom"];
  if (!isRecord(custom)) {
    return undefined;
  }
  // Non-JSON metadata values (Date, bigint, circular) never enter
  // canonical form (QA2-D40); valid entries survive, drops warn.
  const validated: Record<string, JsonValue> = {};
  let dropped = false;
  for (const [key, entry] of Object.entries(custom)) {
    if (isJsonValue(entry)) {
      validated[key] = entry;
    } else {
      dropped = true;
    }
  }
  if (dropped) {
    onWarning?.(
      makeWarning(
        "json-lossy-conversion",
        "Non-JSON message metadata entries dropped during conversion.",
        "message",
      ),
    );
  }
  return Object.keys(validated).length === 0 ? undefined : validated;
}

/**
 * The parsed state of an agent result's `checkpoint` payload
 * (ADR-035): absent, a valid JSON-object resume token, or present but
 * malformed (non-object / non-JSON).
 *
 * @internal
 */
export type ParsedCheckpoint =
  | { readonly kind: "absent" }
  | { readonly kind: "valid"; readonly value: JsonValue }
  | { readonly kind: "malformed" };

function checkpointJson(value: unknown): JsonValue | undefined {
  if (isJsonValue(value) && isJsonObject(value)) {
    return value;
  }
  // In-process SDK checkpoint objects serialize through `toJSON()`
  // (the dialect accepts both wire and in-process forms).
  if (isRecord(value) && typeof value["toJSON"] === "function") {
    try {
      const json: unknown = (value["toJSON"] as () => unknown).call(value);
      if (isJsonValue(json) && isJsonObject(json)) {
        return json;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Parses an agent result `checkpoint` payload. Only JSON objects are
 * valid resume tokens; anything else present is malformed.
 *
 * @param value - The raw `checkpoint` value (`undefined` when absent).
 * @returns The parsed checkpoint state.
 * @internal
 */
export function parseStrandsCheckpoint(value: unknown): ParsedCheckpoint {
  if (value === undefined) {
    return { kind: "absent" };
  }
  const json = checkpointJson(value);
  return json === undefined ? { kind: "malformed" } : { kind: "valid", value: json };
}

/**
 * Builds the checkpoint data-event draft for an agent result
 * (ADR-035): a persistent `strands-checkpoint` draft carrying the
 * resume token on checkpoint stops with a valid payload, the
 * `"malformed"` marker for a present-but-invalid payload, or
 * undefined when nothing should be emitted.
 *
 * @param stopReason - The result's raw stop reason.
 * @param rawResult - The raw agent result value.
 * @returns The draft, the malformed marker, or undefined.
 * @internal
 */
export function checkpointDraftOf(
  stopReason: string,
  rawResult: unknown,
): CanonicalEventDraft | "malformed" | undefined {
  if (stopReason !== "checkpoint") {
    return undefined;
  }
  const rawCheckpoint: unknown = isRecord(rawResult) ? rawResult["checkpoint"] : undefined;
  const checkpoint = parseStrandsCheckpoint(rawCheckpoint);
  if (checkpoint.kind === "valid") {
    // Persistent (transient: false) so the opaque resume token
    // survives into accumulated UI history.
    return { type: "data", name: "strands-checkpoint", data: checkpoint.value, transient: false };
  }
  return checkpoint.kind === "malformed" ? "malformed" : undefined;
}

/**
 * Parses an agent result object.
 *
 * @param value - The raw result value.
 * @returns The parsed result, or undefined when malformed.
 * @internal
 */
export function parseStrandsAgentResult(value: unknown): StrandsAgentResultData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const stopReason = readString(value, "stopReason");
  if (stopReason === undefined) {
    return undefined;
  }
  const result: { -readonly [K in keyof StrandsAgentResultData]: StrandsAgentResultData[K] } = {
    stopReason,
  };
  const lastMessage: unknown = value["lastMessage"];
  if (parseStrandsMessage(lastMessage) !== undefined && isRecord(lastMessage)) {
    result.lastMessage = lastMessage as StrandsAgentResultData["lastMessage"];
  }
  const structuredOutput: unknown = value["structuredOutput"];
  if (isJsonValue(structuredOutput)) {
    result.structuredOutput = structuredOutput;
  }
  const checkpoint = parseStrandsCheckpoint(value["checkpoint"]);
  if (checkpoint.kind === "valid") {
    result.checkpoint = checkpoint.value;
  }
  return result;
}
