/**
 * Part-level helpers for canonical → Strands conversion (citations,
 * reasoning fidelity, media blocks).
 *
 * @packageDocumentation
 */

import { isJsonObject } from "../core/json.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type {
  CanonicalCitation,
  CanonicalMessage,
  CanonicalReasoningPart,
  CanonicalTextPart,
} from "../core/messages.js";
import type { StrandsMediaBlock } from "./media.js";
import type {
  StrandsCitation,
  StrandsContentBlockData,
  StrandsReasoningBlockData,
} from "./types.js";

/**
 * Converts a citation location to Strands form.
 *
 * @param citation - The canonical citation.
 * @returns The Strands location.
 * @internal
 */
export function citationLocationToStrands(
  citation: CanonicalCitation,
): StrandsCitation["location"] {
  const location = citation.location;
  if (location.kind === "web") {
    return location.domain === undefined
      ? { type: "web", url: location.url }
      : { type: "web", url: location.url, domain: location.domain };
  }
  if (location.kind === "document") {
    return {
      type: "documentChar",
      documentIndex: location.documentIndex,
      start: location.start ?? 0,
      end: location.end ?? 0,
    };
  }
  return { type: "searchResult", searchResultIndex: location.searchResultIndex, start: 0, end: 0 };
}

/**
 * Converts a canonical citation to Strands form.
 *
 * @param citation - The canonical citation.
 * @returns The Strands citation.
 * @internal
 */
export function citationToStrands(citation: CanonicalCitation): StrandsCitation {
  const title = citation.title ?? citation.sourceId;
  return {
    location: citationLocationToStrands(citation),
    source: title,
    sourceContent:
      citation.citedText === undefined
        ? [{ text: "" }]
        : citation.citedText.map((text) => ({ text })),
    title,
  };
}

/**
 * Converts a reasoning part to Strands reasoning data.
 *
 * @param part - The reasoning part.
 * @returns The reasoning data, or undefined when empty.
 * @internal
 */
export function reasoningToStrands(
  part: CanonicalReasoningPart,
): StrandsReasoningBlockData | undefined {
  const reasoning: {
    -readonly [K in keyof StrandsReasoningBlockData]: StrandsReasoningBlockData[K];
  } = {};
  if (part.text.length > 0) {
    reasoning.text = part.text;
  }
  if (part.signature !== undefined) {
    reasoning.signature = part.signature;
  }
  if (part.redactedContent !== undefined) {
    reasoning.redactedContent = part.redactedContent;
  }
  if (part.providerData !== undefined) {
    // The SDK requires providerData.data to be a record; non-record
    // values wrap in `{__value}`. A genuine single-key `{__value}`
    // record wraps again so the reverse leg can tell wrapper from
    // payload (QA2-D49).
    const raw = part.providerData.data;
    const data =
      isJsonObject(raw) && !(Object.keys(raw).length === 1 && "__value" in raw)
        ? raw
        : { __value: raw };
    reasoning.providerData = {
      provider: part.providerData.provider,
      modelId: part.providerData.modelId,
      data,
    };
  }
  return Object.keys(reasoning).length === 0 ? undefined : reasoning;
}

/**
 * Wraps a media payload as a content block.
 *
 * @param media - The media payload.
 * @returns The content block.
 * @internal
 */
export function mediaBlockToContent(media: StrandsMediaBlock): StrandsContentBlockData {
  switch (media.kind) {
    case "image":
      return { image: media.image };
    case "audio":
      return { audio: media.audio };
    case "video":
      return { video: media.video };
    case "document":
      return { document: media.document };
  }
}

/**
 * Converts a text part (with citations) to content blocks.
 *
 * @param part - The text part.
 * @returns The content blocks.
 * @internal
 */
export function textPartToBlocks(part: CanonicalTextPart): StrandsContentBlockData[] {
  if (part.citations !== undefined && part.citations.length > 0) {
    // The citations block carries the cited text itself; emitting a
    // separate text block would duplicate the text in model history
    // (QA2-D38).
    return [
      {
        citations: {
          citations: part.citations.map(citationToStrands),
          content: part.text.length > 0 ? [{ text: part.text }] : [],
        },
      },
    ];
  }
  return part.text.length > 0 ? [{ text: part.text }] : [];
}

/**
 * Collects system-message text parts, warning on non-text parts.
 *
 * @param message - The system message.
 * @param systemTexts - The accumulator for system texts.
 * @param onWarning - The warning sink.
 * @internal
 */
export function collectSystemTexts(
  message: CanonicalMessage,
  systemTexts: string[],
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): void {
  for (const part of message.parts) {
    if (part.type === "text" && part.text.length > 0) {
      systemTexts.push(part.text);
    } else if (part.type !== "text") {
      onWarning?.(
        makeWarning(
          "unsupported-part-dropped",
          "Non-text part in a system message dropped during Strands history conversion.",
          part.type,
        ),
      );
    }
  }
}
