/**
 * Citation parsing for Strands wire values.
 *
 * @packageDocumentation
 */

import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { isRecord, readNumber, readString } from "./guards.js";
import type { StrandsCitation, StrandsCitationLocation } from "./types.js";

function parseWebCitationLocation(
  value: Record<string, unknown>,
): StrandsCitationLocation | undefined {
  const url = readString(value, "url");
  if (url === undefined) {
    return undefined;
  }
  const domain = readString(value, "domain");
  return domain === undefined ? { type: "web", url } : { type: "web", url, domain };
}

function parseDocumentCitationLocation(
  type: "documentChar" | "documentPage" | "documentChunk",
  value: Record<string, unknown>,
): StrandsCitationLocation | undefined {
  const documentIndex = readNumber(value, "documentIndex");
  const start = readNumber(value, "start");
  const end = readNumber(value, "end");
  if (documentIndex === undefined || start === undefined || end === undefined) {
    return undefined;
  }
  return { type, documentIndex, start, end };
}

function parseSearchCitationLocation(
  value: Record<string, unknown>,
): StrandsCitationLocation | undefined {
  const searchResultIndex = readNumber(value, "searchResultIndex");
  const start = readNumber(value, "start");
  const end = readNumber(value, "end");
  if (searchResultIndex === undefined || start === undefined || end === undefined) {
    return undefined;
  }
  return { type: "searchResult", searchResultIndex, start, end };
}

function parseCitationLocation(value: unknown): StrandsCitationLocation | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const type = readString(value, "type");
  if (type === "web") {
    return parseWebCitationLocation(value);
  }
  if (type === "documentChar" || type === "documentPage" || type === "documentChunk") {
    return parseDocumentCitationLocation(type, value);
  }
  if (type === "searchResult") {
    return parseSearchCitationLocation(value);
  }
  return undefined;
}

/**
 * Parses one citation object.
 *
 * @param value - The raw citation value.
 * @returns The parsed citation, or undefined when malformed.
 * @internal
 */
export function parseStrandsCitation(value: unknown): StrandsCitation | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const location = parseCitationLocation(value["location"]);
  const source = readString(value, "source");
  const title = readString(value, "title");
  if (location === undefined || source === undefined || title === undefined) {
    return undefined;
  }
  const rawContent: unknown = value["sourceContent"];
  const sourceContent: { text: string }[] = [];
  if (Array.isArray(rawContent)) {
    for (const item of rawContent) {
      if (isRecord(item)) {
        const text = readString(item, "text");
        if (text !== undefined) {
          sourceContent.push({ text });
        }
      }
    }
  }
  return { location, source, sourceContent, title };
}

/**
 * Parses a citation array, dropping malformed entries.
 *
 * @param value - The raw citations value.
 * @returns The parsed citations (possibly empty).
 * @internal
 */
export function parseStrandsCitations(
  value: unknown,
  onWarning?: (warning: AdapterWarning) => void,
): StrandsCitation[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const citations: StrandsCitation[] = [];
  for (const item of value) {
    const citation = parseStrandsCitation(item);
    if (citation !== undefined) {
      citations.push(citation);
    } else {
      onWarning?.(
        makeWarning("unknown-event", "Malformed citation dropped during parsing.", "source"),
      );
    }
  }
  return citations;
}
