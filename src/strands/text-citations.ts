/**
 * Citation mapping emission for streamed text blocks (SPEC §5.2):
 * sources emit immediately, unresolved citation data is persistent,
 * and citations attach to the block for its `text-end`.
 *
 * @packageDocumentation
 */

import type { CitationMapper } from "./citations.js";
import type { EmitDraft } from "./draft.js";
import type { TextBlockState } from "./text-blocks.js";

/**
 * Maps one citation and emits its source/data events.
 *
 * @param deps - The event sink and citation mapper.
 * @param citation - The parsed Strands citation.
 * @param block - The text block collecting citations.
 * @param assembled - True when mapping from an assembled block.
 * @internal
 */
export type CitationEmissionDeps = {
  readonly emit: EmitDraft;
  readonly mapper: CitationMapper;
};

export function emitCitationMapping(
  deps: CitationEmissionDeps,
  citation: Parameters<CitationMapper["map"]>[0],
  block: TextBlockState,
  assembled = false,
): void {
  const { emit, mapper } = deps;
  const mapping = mapper.map(citation, assembled);
  if (mapping.source !== undefined) {
    emit({
      type: "source",
      sourceId: mapping.source.sourceId,
      source: mapping.source.source,
    });
  }
  if (mapping.data !== undefined) {
    // Unresolved citation data is persistent: it must survive into
    // accumulated history like the messages-out leg (QA2-D38).
    emit({
      type: "data",
      name: mapping.data.name,
      data: mapping.data.data,
      transient: false,
    });
  }
  if (mapping.citation !== undefined) {
    block.citations.push(mapping.citation);
  }
}
