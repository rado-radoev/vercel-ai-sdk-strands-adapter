/**
 * Runtime guards for canonical events (SPEC §3.3).
 *
 * `isCanonicalEvent` is the structural guard the AgentCore normalizer uses
 * to recognize canonical passthrough frames. Discrimination is by fields,
 * never by the `type` string alone: the base fields `runId: string` and
 * `sequence: number` plus the variant's required fields must all be present
 * and well-typed. A bare `type` match is never sufficient.
 *
 * @packageDocumentation
 */

import { isAdapterErrorCode } from "./errors.js";
import {
  CANONICAL_PROTOCOL_VERSION,
  type CanonicalEvent,
  type CanonicalEventType,
} from "./events.js";
import { isJsonValue } from "./json.js";

type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringField(record: UnknownRecord, key: string): boolean {
  return typeof record[key] === "string";
}

function isOptionalStringField(record: UnknownRecord, key: string): boolean {
  const field = record[key];
  return field === undefined || typeof field === "string";
}

function isOptionalBooleanField(record: UnknownRecord, key: string): boolean {
  const field = record[key];
  return field === undefined || typeof field === "boolean";
}

function isOptionalNumberField(record: UnknownRecord, key: string): boolean {
  const field = record[key];
  return field === undefined || (typeof field === "number" && Number.isFinite(field));
}

function isSerializedError(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isStringField(value, "name") &&
    isAdapterErrorCode(value["code"]) &&
    isStringField(value, "message") &&
    typeof value["retryable"] === "boolean" &&
    isOptionalNumberField(value, "statusCode")
  );
}

function isTokenUsage(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  const numericKeys = [
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "cacheReadInputTokens",
    "cacheWriteInputTokens",
    "reasoningTokens",
  ];
  return numericKeys.every((key) => isOptionalNumberField(value, key));
}

function isReasoningProviderData(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  return (
    isStringField(value, "provider") &&
    isStringField(value, "modelId") &&
    isJsonValue(value["data"])
  );
}

function isFileLocation(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  // Exact-key S3 descriptor (ADR-034): no extra keys, bucket/key are
  // non-empty strings, region optional. A malformed location must fail
  // the guard rather than flow into descriptor mapping (QA2-D40).
  const allowedKeys = new Set(["kind", "bucket", "key", "region"]);
  if (!Object.keys(value).every((key) => allowedKeys.has(key))) {
    return false;
  }
  return (
    value["kind"] === "s3" &&
    typeof value["bucket"] === "string" &&
    value["bucket"] !== "" &&
    typeof value["key"] === "string" &&
    value["key"] !== "" &&
    isOptionalStringField(value, "region")
  );
}

function isCanonicalFile(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isStringField(value, "mediaType") &&
    isOptionalStringField(value, "url") &&
    isOptionalStringField(value, "data") &&
    isOptionalStringField(value, "filename") &&
    isFileLocation(value["location"])
  );
}

function isCanonicalSource(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (value["kind"] === "url") {
    return isStringField(value, "url") && isOptionalStringField(value, "title");
  }
  if (value["kind"] === "document") {
    return (
      isStringField(value, "title") &&
      isStringField(value, "mediaType") &&
      isOptionalStringField(value, "filename") &&
      isOptionalStringField(value, "url")
    );
  }
  return false;
}

function isCitationLocation(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (value["kind"] === "web") {
    return isStringField(value, "url") && isOptionalStringField(value, "domain");
  }
  if (value["kind"] === "document") {
    return (
      typeof value["documentIndex"] === "number" &&
      isOptionalNumberField(value, "start") &&
      isOptionalNumberField(value, "end")
    );
  }
  if (value["kind"] === "search-result") {
    return typeof value["searchResultIndex"] === "number";
  }
  return false;
}

function isCitation(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const citedText = value["citedText"];
  const citedTextValid =
    citedText === undefined ||
    (Array.isArray(citedText) && citedText.every((item) => typeof item === "string"));
  return (
    isStringField(value, "sourceId") &&
    isOptionalStringField(value, "title") &&
    isCitationLocation(value["location"]) &&
    citedTextValid
  );
}

function isToolResultContent(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (value["type"] === "text") {
    return isStringField(value, "text");
  }
  if (value["type"] === "json") {
    return isJsonValue(value["value"]);
  }
  if (value["type"] === "file") {
    return isCanonicalFile(value["file"]);
  }
  return false;
}

type VariantValidator = (record: UnknownRecord) => boolean;

const VARIANT_VALIDATORS: Readonly<Record<CanonicalEventType, VariantValidator>> = {
  "run-started": (record) =>
    record["protocolVersion"] === CANONICAL_PROTOCOL_VERSION &&
    isOptionalStringField(record, "threadId") &&
    isOptionalStringField(record, "messageId"),
  "run-finished": (record) =>
    isStringField(record, "finishReason") && isTokenUsage(record["usage"]),
  "run-error": (record) => isSerializedError(record["error"]) && isTokenUsage(record["usage"]),
  "run-aborted": (record) =>
    isOptionalStringField(record, "reason") && isTokenUsage(record["usage"]),
  "step-started": (record) =>
    isStringField(record, "stepId") && isOptionalNumberField(record, "attempt"),
  "step-finished": (record) =>
    isStringField(record, "stepId") &&
    isOptionalStringField(record, "finishReason") &&
    isTokenUsage(record["usage"]),
  "text-start": (record) => isStringField(record, "blockId"),
  "text-delta": (record) => isStringField(record, "blockId") && isStringField(record, "delta"),
  "text-end": (record) => {
    if (!isStringField(record, "blockId")) {
      return false;
    }
    const citations = record["citations"];
    return citations === undefined || (Array.isArray(citations) && citations.every(isCitation));
  },
  "reasoning-start": (record) => isStringField(record, "blockId"),
  "reasoning-delta": (record) => isStringField(record, "blockId") && isStringField(record, "delta"),
  "reasoning-end": (record) =>
    isStringField(record, "blockId") &&
    isOptionalStringField(record, "signature") &&
    isOptionalStringField(record, "redactedContent") &&
    isReasoningProviderData(record["providerData"]),
  "tool-input-start": (record) =>
    isStringField(record, "toolCallId") &&
    isStringField(record, "toolName") &&
    isOptionalStringField(record, "reasoningSignature") &&
    isOptionalBooleanField(record, "providerExecuted"),
  "tool-input-delta": (record) =>
    isStringField(record, "toolCallId") && isStringField(record, "inputTextDelta"),
  "tool-input-available": (record) =>
    isStringField(record, "toolCallId") &&
    isStringField(record, "toolName") &&
    isJsonValue(record["input"]) &&
    isOptionalStringField(record, "reasoningSignature") &&
    isOptionalBooleanField(record, "providerExecuted"),
  "tool-input-error": (record) =>
    isStringField(record, "toolCallId") &&
    isStringField(record, "toolName") &&
    isStringField(record, "inputText") &&
    isSerializedError(record["error"]),
  "tool-output-available": (record) => {
    if (!isStringField(record, "toolCallId")) {
      return false;
    }
    const content = record["content"];
    return (
      Array.isArray(content) &&
      content.every(isToolResultContent) &&
      isOptionalBooleanField(record, "preliminary") &&
      isOptionalStringField(record, "toolName")
    );
  },
  "tool-output-error": (record) =>
    isStringField(record, "toolCallId") && isStringField(record, "errorText"),
  "tool-output-denied": (record) =>
    isStringField(record, "toolCallId") && isOptionalStringField(record, "reason"),
  "tool-approval-requested": (record) =>
    isStringField(record, "approvalId") &&
    isOptionalStringField(record, "toolCallId") &&
    isOptionalStringField(record, "interruptId") &&
    isOptionalStringField(record, "name") &&
    (record["reason"] === undefined || isJsonValue(record["reason"])) &&
    (record["input"] === undefined || isJsonValue(record["input"])),
  "tool-approval-responded": (record) =>
    isStringField(record, "approvalId") &&
    isOptionalStringField(record, "toolCallId") &&
    typeof record["approved"] === "boolean" &&
    isOptionalStringField(record, "reason"),
  "tool-progress": (record) =>
    isOptionalStringField(record, "toolCallId") && isJsonValue(record["data"]),
  source: (record) => isStringField(record, "sourceId") && isCanonicalSource(record["source"]),
  file: (record) => isCanonicalFile(record["file"]),
  "interrupt-requested": (record) =>
    isStringField(record, "interruptId") &&
    isStringField(record, "name") &&
    (record["reason"] === undefined || isJsonValue(record["reason"])) &&
    isOptionalStringField(record, "source"),
  data: (record) =>
    isStringField(record, "name") &&
    isJsonValue(record["data"]) &&
    isOptionalStringField(record, "id") &&
    isOptionalBooleanField(record, "transient"),
  raw: (record) => isStringField(record, "dialect"),
};

const VARIANT_VALIDATOR_MAP: ReadonlyMap<string, VariantValidator> = new Map(
  Object.entries(VARIANT_VALIDATORS),
);

function hasValidBase(record: UnknownRecord): boolean {
  const sequence = record["sequence"];
  return (
    typeof record["runId"] === "string" &&
    typeof sequence === "number" &&
    Number.isInteger(sequence) &&
    sequence >= 0 &&
    isOptionalStringField(record, "traceId")
  );
}

/**
 * Checks whether an unknown value is a well-formed {@link CanonicalEvent}.
 *
 * Requires the base fields (`runId: string`, integer `sequence >= 0`) plus
 * the variant's required fields, all well-typed. Unknown extra fields are
 * tolerated for forward compatibility.
 *
 * @param value - The value to check.
 * @returns True when `value` is a canonical event.
 * @public
 */
export function isCanonicalEvent(value: unknown): value is CanonicalEvent {
  if (!isRecord(value) || !hasValidBase(value)) {
    return false;
  }
  const type = value["type"];
  if (typeof type !== "string") {
    return false;
  }
  const validator = VARIANT_VALIDATOR_MAP.get(type);
  if (validator === undefined) {
    return false;
  }
  return validator(value);
}
