/**
 * Citations-block conversion for Strands → canonical history
 * (SPEC §4.4): citations attach to the preceding text part; the
 * block's own content text becomes a text part only when it is not
 * already the preceding text (QA2-D38).
 *
 * @packageDocumentation
 */

import type { CanonicalCitation, CanonicalPart } from "../core/messages.js";
import type { CitationMapper } from "./citations.js";
import type { ClassifiedContentBlock } from "./classify.js";

type MappedCitations = {
  readonly sources: CanonicalPart[];
  readonly citations: CanonicalCitation[];
};

function mapCitations(
  block: Extract<ClassifiedContentBlock, { kind: "citations" }>,
  mapper: CitationMapper,
): MappedCitations {
  const sources: CanonicalPart[] = [];
  const citations: CanonicalCitation[] = [];
  for (const citation of block.citations) {
    const mapping = mapper.map(citation);
    if (mapping.source !== undefined) {
      sources.push({
        type: "source",
        sourceId: mapping.source.sourceId,
        source: mapping.source.source,
      });
    }
    if (mapping.data !== undefined) {
      sources.push({ type: "data", name: mapping.data.name, data: mapping.data.data });
    }
    if (mapping.citation !== undefined) {
      citations.push(mapping.citation);
    }
  }
  return { sources, citations };
}

function attachToPreceding(
  preceding: CanonicalPart[],
  citations: readonly CanonicalCitation[],
  contentText: string,
): boolean {
  const last = preceding[preceding.length - 1];
  if (last?.type !== "text") {
    return false;
  }
  if (contentText.length > 0 && contentText !== last.text) {
    return false;
  }
  if (citations.length > 0) {
    preceding[preceding.length - 1] = {
      ...last,
      citations: [...(last.citations ?? []), ...citations],
    };
  }
  return true;
}

/**
 * Converts a citations block to canonical parts, attaching its
 * citations to the preceding text part when one matches.
 *
 * @param block - The classified citations block.
 * @param mapper - The run's citation mapper.
 * @param preceding - Parts already converted for this message.
 * @returns The parts to append.
 * @internal
 */
export function citationsBlockToParts(
  block: Extract<ClassifiedContentBlock, { kind: "citations" }>,
  mapper: CitationMapper,
  preceding: CanonicalPart[],
): CanonicalPart[] {
  const { sources, citations } = mapCitations(block, mapper);
  if (attachToPreceding(preceding, citations, block.contentText)) {
    return sources;
  }
  const parts: CanonicalPart[] = [];
  if (block.contentText.length > 0) {
    parts.push({
      type: "text",
      text: block.contentText,
      ...(citations.length === 0 ? {} : { citations }),
    });
  }
  parts.push(...sources);
  return parts;
}
