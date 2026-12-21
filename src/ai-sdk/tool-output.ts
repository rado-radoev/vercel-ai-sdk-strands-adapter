/**
 * Tool-output descriptor mapping (SPEC §4.1, §5.6; ADR-023, RC-2).
 *
 * Canonical tool-result content maps to a UI tool `output` value and back,
 * exactly: a single text item becomes a bare string, a single JSON item
 * becomes the bare value (wrapped in a one-element descriptor array when
 * the bare value would be re-read as descriptors or as text — strings
 * wrap, QA2-D19), and anything else becomes a descriptor array.
 * Descriptor recognition is exact-key (F2.2) so arbitrary JSON payloads
 * never collide with descriptors. Circular JSON on tool paths throws
 * (SPEC §3.1); callers map the throw to the tool-error channel.
 *
 * File descriptors carry an additive exact-key S3 `location` field
 * (ADR-034) so location-bearing tool-result files round-trip through
 * UI history losslessly. `resolveFileUrl` is deliberately **not**
 * applied to tool-result descriptors in v1: a signed URL persisted in
 * history would expire and lose the S3 identity, so round-trip
 * fidelity outranks display convenience here (standalone files do go
 * through `resolveFileUrl` at the chunk edge).
 *
 * @packageDocumentation
 */

import { isJsonValue, toJsonValue } from "../core/json.js";
import type {
  CanonicalFile,
  CanonicalFileLocation,
  CanonicalToolResultContent,
  JsonValue,
} from "../core/messages.js";
import type { AdapterWarning } from "../core/warnings.js";

/** Options for the tool-output descriptor mapping (SPEC §4.1/§5.6). */
export type ToolOutputOptions = {
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
};

function sanitizeJson(value: unknown, options?: ToolOutputOptions): JsonValue {
  // Tool paths throw on circular structures (SPEC §3.1): callers map
  // the throw to the tool-error channel instead of stripping content
  // into a false success (QA1-D11).
  return toJsonValue(value, {
    circular: "throw",
    ...(options?.onWarning !== undefined ? { onWarning: options.onWarning } : {}),
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(record: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean {
  const actual = Object.keys(record);
  if (actual.length !== keys.length) {
    return false;
  }
  return keys.every((key) => Object.hasOwn(record, key));
}

function isTextDescriptor(
  value: unknown,
): value is { readonly type: "text"; readonly text: string } {
  return (
    isRecord(value) &&
    value["type"] === "text" &&
    typeof value["text"] === "string" &&
    hasExactKeys(value, ["type", "text"])
  );
}

function isJsonDescriptor(
  value: unknown,
): value is { readonly type: "json"; readonly value: JsonValue } {
  return (
    isRecord(value) &&
    value["type"] === "json" &&
    hasExactKeys(value, ["type", "value"]) &&
    isJsonValue(value["value"])
  );
}

function isS3LocationDescriptor(value: unknown): value is CanonicalFileLocation {
  if (!isRecord(value) || value["kind"] !== "s3") {
    return false;
  }
  const exactKeys =
    hasExactKeys(value, ["kind", "bucket", "key"]) ||
    hasExactKeys(value, ["kind", "bucket", "key", "region"]);
  if (!exactKeys) {
    return false;
  }
  return (
    typeof value["bucket"] === "string" &&
    value["bucket"].length > 0 &&
    typeof value["key"] === "string" &&
    value["key"].length > 0 &&
    (value["region"] === undefined || typeof value["region"] === "string")
  );
}

function isFileDescriptor(value: unknown): value is {
  readonly type: "file";
  readonly mediaType: string;
  readonly url?: string;
  readonly data?: string;
  readonly filename?: string;
  readonly location?: CanonicalFileLocation;
} {
  if (
    !isRecord(value) ||
    value["type"] !== "file" ||
    typeof value["mediaType"] !== "string" ||
    value["mediaType"].length === 0
  ) {
    return false;
  }
  const allowed = new Set(["type", "mediaType", "url", "data", "filename", "location"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key) || !isValidFileDescriptorField(key, value[key])) {
      return false;
    }
  }
  return true;
}

function isValidFileDescriptorField(key: string, fieldValue: unknown): boolean {
  if (key === "location") {
    return isS3LocationDescriptor(fieldValue);
  }
  if (key === "type" || key === "mediaType") {
    return true;
  }
  // url/data/filename must be strings, and url/data non-empty: an
  // empty url or data payload is not a file identity (QA2-D20).
  if (typeof fieldValue !== "string") {
    return false;
  }
  return key === "filename" || fieldValue.length > 0;
}

function isDescriptor(value: unknown): boolean {
  return isTextDescriptor(value) || isJsonDescriptor(value) || isFileDescriptor(value);
}

/**
 * True when `value` is a non-empty array whose every element is a
 * descriptor under exact-key recognition.
 *
 * @param value - The candidate JSON value.
 * @returns Whether the value would be re-read as descriptors inbound.
 * @internal
 */
export function isDescriptorArray(value: JsonValue): boolean {
  return Array.isArray(value) && value.length > 0 && value.every((item) => isDescriptor(item));
}

function fileToDescriptor(file: CanonicalFile): JsonValue {
  const descriptor: Record<string, JsonValue> = { type: "file", mediaType: file.mediaType };
  if (file.url !== undefined) {
    descriptor["url"] = file.url;
  }
  if (file.data !== undefined) {
    descriptor["data"] = file.data;
  }
  if (file.location !== undefined) {
    descriptor["location"] = {
      kind: file.location.kind,
      bucket: file.location.bucket,
      key: file.location.key,
      ...(file.location.region === undefined ? {} : { region: file.location.region }),
    };
  }
  if (file.filename !== undefined) {
    descriptor["filename"] = file.filename;
  }
  return descriptor;
}

function contentItemToDescriptor(
  item: CanonicalToolResultContent,
  options?: ToolOutputOptions,
): JsonValue {
  switch (item.type) {
    case "text":
      return { type: "text", text: item.text };
    case "json":
      return { type: "json", value: sanitizeJson(item.value, options) };
    case "file":
      return fileToDescriptor(item.file);
  }
}

/**
 * Maps canonical tool-result content to the UI tool `output` value
 * (SPEC §5.6 descriptor mapping, incl. the F2.1 collision wrap).
 *
 * @param content - Canonical tool-result content items.
 * @param options - Warning sink for lossy JSON conversions.
 * @returns The UI output value (JSON-safe).
 * @throws `ProtocolViolationError` On circular JSON content (tool paths
 * throw; callers map to the tool-error channel, QA1-D11).
 * @internal
 */
export function contentToUiOutput(
  content: readonly CanonicalToolResultContent[],
  options?: ToolOutputOptions,
): JsonValue {
  if (content.length === 0) {
    return [];
  }
  const first = content[0];
  if (content.length === 1 && first !== undefined) {
    if (first.type === "text") {
      return first.text;
    }
    if (first.type === "json") {
      const value = sanitizeJson(first.value, options);
      // A bare string re-reads as a text item inbound, so a single
      // json string wraps in descriptor form to round-trip exactly
      // (QA2-D19; F2.1 extension).
      const needsWrap =
        typeof value === "string" ||
        (Array.isArray(value) && value.length === 0) ||
        isDescriptorArray(value);
      if (!needsWrap) {
        return value;
      }
      return [{ type: "json", value }];
    }
  }
  return content.map((item) => contentItemToDescriptor(item, options));
}

function descriptorToContentItem(value: unknown): CanonicalToolResultContent | undefined {
  if (isTextDescriptor(value)) {
    return { type: "text", text: value.text };
  }
  if (isJsonDescriptor(value)) {
    return { type: "json", value: value.value };
  }
  if (isFileDescriptor(value)) {
    const file: CanonicalFile = {
      mediaType: value.mediaType,
      ...(value.url !== undefined ? { url: value.url } : {}),
      ...(value.data !== undefined ? { data: value.data } : {}),
      ...(value.location !== undefined
        ? {
            location: {
              kind: value.location.kind,
              bucket: value.location.bucket,
              key: value.location.key,
              ...(value.location.region === undefined ? {} : { region: value.location.region }),
            },
          }
        : {}),
      ...(value.filename !== undefined ? { filename: value.filename } : {}),
    };
    return { type: "file", file };
  }
  return undefined;
}

/**
 * Maps a UI tool `output` value back to canonical tool-result content,
 * inverting {@link contentToUiOutput} exactly (SPEC §4.1).
 *
 * @param output - The UI tool output value (may be undefined).
 * @param options - Warning sink for lossy JSON conversions.
 * @returns Canonical content items.
 * @throws `ProtocolViolationError` On circular output values (tool
 * paths throw; callers map to the tool-error channel, QA1-D11).
 * @internal
 */
export function uiOutputToContent(
  output: unknown,
  options?: ToolOutputOptions,
): CanonicalToolResultContent[] {
  if (output === undefined) {
    return [];
  }
  if (typeof output === "string") {
    return [{ type: "text", text: output }];
  }
  if (Array.isArray(output)) {
    if (output.length === 0) {
      return [];
    }
    const items: CanonicalToolResultContent[] = [];
    let allDescriptors = true;
    for (const element of output) {
      const item = descriptorToContentItem(element);
      if (item === undefined) {
        allDescriptors = false;
        break;
      }
      items.push(item);
    }
    if (allDescriptors) {
      return items;
    }
    return [{ type: "json", value: sanitizeJson(output, options) }];
  }
  return [{ type: "json", value: sanitizeJson(output, options) }];
}
