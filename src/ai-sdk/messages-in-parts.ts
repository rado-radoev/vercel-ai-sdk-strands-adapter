/**
 * UI part → canonical part converters for `uiMessagesToCanonical`
 * (SPEC §4.1). Split from `messages-in.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import { validateDataName } from "../core/data-names.js";
import { toJsonValue } from "../core/json.js";
import type { CanonicalFile, CanonicalPart, JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { readReasoningStash } from "./stash.js";

/** Structural record view of a UI part. */
export type UiPartRecord = Readonly<Record<string, unknown>>;

/**
 * Checks whether an unknown value is a plain record.
 *
 * @param value - The value to check.
 * @returns True for non-null, non-array objects.
 * @internal
 */
export function isRecord(value: unknown): value is UiPartRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads a string field from a part record.
 *
 * @param record - The part record.
 * @param key - The field name.
 * @returns The string value, or undefined.
 * @internal
 */
export function stringField(record: UiPartRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function base64EncodeUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function sanitizeMetadata(
  metadata: unknown,
  warn: (warning: AdapterWarning) => void,
): Readonly<Record<string, JsonValue>> | undefined {
  if (metadata === undefined) {
    return undefined;
  }
  const sanitized = toJsonValue(metadata, { onWarning: warn });
  if (typeof sanitized === "object" && sanitized !== null && !Array.isArray(sanitized)) {
    return sanitized as Readonly<Record<string, JsonValue>>;
  }
  // Never drop metadata silently (QA2-D24).
  warn(makeWarning("json-lossy-conversion", "Message metadata is not a JSON object; dropped."));
  return undefined;
}

function parseDataUrl(url: string, mediaType: string, filename: string | undefined): CanonicalFile {
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(url);
  if (match === null) {
    return { mediaType, url, ...(filename !== undefined ? { filename } : {}) };
  }
  const payload = match[3] ?? "";
  if (match[2] === ";base64") {
    return { mediaType, data: payload, ...(filename !== undefined ? { filename } : {}) };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(payload);
  } catch {
    decoded = payload;
  }
  const data = base64EncodeUtf8(decoded);
  return { mediaType, data, ...(filename !== undefined ? { filename } : {}) };
}

export function convertFilePart(
  part: UiPartRecord,
  context: ConversionContext,
): CanonicalPart | undefined {
  const mediaType = stringField(part, "mediaType");
  const url = stringField(part, "url");
  if (mediaType === undefined || mediaType.length === 0 || url === undefined || url.length === 0) {
    // Missing required fields drop loudly; a fabricated
    // application/octet-stream binary must never reach the provider
    // (QA2-D20).
    context.warn(
      makeWarning(
        "unsupported-part-dropped",
        "File part is missing a mediaType or url; dropped instead of fabricating defaults.",
        "file",
      ),
    );
    return undefined;
  }
  const filename = stringField(part, "filename");
  const file = url.startsWith("data:")
    ? parseDataUrl(url, mediaType, filename)
    : { mediaType, url, ...(filename !== undefined ? { filename } : {}) };
  return { type: "file", file };
}

/**
 * Structural view of a UI data part, as handed to `convertDataPart`.
 *
 * @public
 */
export type UiDataPartLike = {
  /** Data part type (`data-*`); the suffix is the data name. */
  readonly type: `data-${string}`;
  /** The part's data payload, not yet validated. */
  readonly data: unknown;
  /** Stable part id, when the client assigned one. */
  readonly id?: string | undefined;
};

export type ConversionContext = {
  /**
   * Emits a conversion warning.
   *
   * @param warning - The warning to emit.
   */
  readonly warn: (warning: AdapterWarning) => void;
  /** Converts one UI data part to canonical parts; return `undefined` to drop it. */
  readonly convertDataPart?: (part: UiDataPartLike) => readonly CanonicalPart[] | undefined;
  /** Tool call ids already seen in this conversion, for duplicate detection. */
  readonly seenToolCallIds: Set<string>;
};

export function convertDataPart(
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): readonly CanonicalPart[] {
  const name = partType.slice("data-".length);
  const id = stringField(part, "id");
  const like: UiDataPartLike = {
    type: partType as `data-${string}`,
    data: part["data"],
    ...(id !== undefined ? { id } : {}),
  };
  const converted = context.convertDataPart?.(like);
  if (converted !== undefined) {
    return converted;
  }
  const validation = validateDataName(name);
  for (const warning of validation.warnings) {
    context.warn(warning);
  }
  if (validation.name === undefined) {
    return [];
  }
  return [
    {
      type: "data",
      name: validation.name,
      data: toJsonValue(part["data"], { onWarning: context.warn }),
      ...(id !== undefined ? { id } : {}),
    },
  ];
}

export function convertReasoningPart(part: UiPartRecord): CanonicalPart | undefined {
  const text = stringField(part, "text") ?? "";
  const stash = readReasoningStash(part["providerMetadata"]);
  const hasFidelity =
    stash.signature !== undefined ||
    stash.redactedContent !== undefined ||
    stash.providerData !== undefined;
  if (text.length === 0 && !hasFidelity) {
    return undefined;
  }
  return {
    type: "reasoning",
    text,
    ...(stash.signature !== undefined ? { signature: stash.signature } : {}),
    ...(stash.redactedContent !== undefined ? { redactedContent: stash.redactedContent } : {}),
    ...(stash.providerData !== undefined ? { providerData: stash.providerData } : {}),
  };
}

export function convertSourcePart(
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): CanonicalPart | undefined {
  const sourceId = stringField(part, "sourceId");
  const drop = (missing: string): undefined => {
    context.warn(
      makeWarning(
        "unsupported-part-dropped",
        `Source part is missing ${missing}; dropped instead of fabricating defaults.`,
        partType,
      ),
    );
    return undefined;
  };
  if (sourceId === undefined || sourceId.length === 0) {
    drop("a sourceId");
    return undefined;
  }
  if (partType === "source-url") {
    const url = stringField(part, "url");
    if (url === undefined || url.length === 0) {
      drop("a url");
      return undefined;
    }
    const title = stringField(part, "title");
    return {
      type: "source",
      sourceId,
      source: {
        kind: "url",
        url,
        ...(title !== undefined ? { title } : {}),
      },
    };
  }
  const title = stringField(part, "title");
  const mediaType = stringField(part, "mediaType");
  if (title === undefined || title.length === 0) {
    drop("a title");
    return undefined;
  }
  if (mediaType === undefined || mediaType.length === 0) {
    drop("a mediaType");
    return undefined;
  }
  const filename = stringField(part, "filename");
  return {
    type: "source",
    sourceId,
    source: {
      kind: "document",
      title,
      mediaType,
      ...(filename !== undefined ? { filename } : {}),
    },
  };
}

/**
 * Converts one non-tool assistant UI part to canonical parts.
 *
 * @param part - The UI part record.
 * @param partType - The part's `type` discriminator.
 * @param context - Conversion context (warnings, data hook).
 * @returns Converted parts plus the missing-stash flag for reasoning.
 * @internal
 */
export function convertAssistantContentPart(
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): { readonly parts: readonly CanonicalPart[]; readonly reasoningMissingStash: boolean } {
  switch (partType) {
    case "text": {
      const text = stringField(part, "text") ?? "";
      return {
        parts: text.length > 0 ? [{ type: "text", text }] : [],
        reasoningMissingStash: false,
      };
    }
    case "reasoning":
      return convertReasoningContentPart(part);
    case "source-url":
    case "source-document": {
      const sourcePart = convertSourcePart(part, partType, context);
      return { parts: sourcePart === undefined ? [] : [sourcePart], reasoningMissingStash: false };
    }
    case "file": {
      const filePart = convertFilePart(part, context);
      return { parts: filePart === undefined ? [] : [filePart], reasoningMissingStash: false };
    }
    case "step-start":
      return { parts: [{ type: "step-start" }], reasoningMissingStash: false };
    default:
      return { parts: convertFallbackPart(part, partType, context), reasoningMissingStash: false };
  }
}

function convertReasoningContentPart(part: UiPartRecord): {
  readonly parts: readonly CanonicalPart[];
  readonly reasoningMissingStash: boolean;
} {
  const reasoning = convertReasoningPart(part);
  if (reasoning === undefined) {
    return { parts: [], reasoningMissingStash: false };
  }
  const missingStash = reasoning.type === "reasoning" && reasoning.signature === undefined;
  return { parts: [reasoning], reasoningMissingStash: missingStash };
}

function convertFallbackPart(
  part: UiPartRecord,
  partType: string,
  context: ConversionContext,
): readonly CanonicalPart[] {
  if (partType.startsWith("data-")) {
    return convertDataPart(part, partType, context);
  }
  context.warn(
    makeWarning(
      "unsupported-part-dropped",
      `UI part type "${partType}" has no canonical equivalent; dropped.`,
      partType,
    ),
  );
  return [];
}
