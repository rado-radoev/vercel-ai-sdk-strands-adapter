/**
 * Citation mapping from Strands citations to canonical source events
 * and text citations (SPEC §5.3).
 *
 * Web citations become `source` events keyed by URL. Document
 * citations become document `source` events only when the caller's
 * document registry resolves the `documentIndex` — the adapter never
 * invents a media type; unresolved document citations travel as
 * transient `strands-citation` data events with a warning. Repeats
 * dedupe by source id with a `source-deduped` warning.
 *
 * @packageDocumentation
 */

import type { DocumentRegistryEntry } from "../core/documents.js";
import type { CanonicalCitation, CanonicalSource, JsonValue } from "../core/messages.js";
import { toJsonValue } from "../core/json.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { StrandsCitation } from "./types.js";

/**
 * The mapping outcome for one citation: at most one source payload,
 * one data payload, and one text citation to attach at block end.
 *
 * @internal
 */
export type CitationMapping = {
  readonly source?: { readonly sourceId: string; readonly source: CanonicalSource } | undefined;
  readonly data?: { readonly name: string; readonly data: JsonValue } | undefined;
  readonly citation?: CanonicalCitation | undefined;
};

function citationToJson(citation: StrandsCitation): JsonValue {
  return toJsonValue({
    location: citation.location,
    source: citation.source,
    sourceContent: citation.sourceContent,
    title: citation.title,
  });
}

function citationKey(citation: StrandsCitation): string {
  // Dedupe by (source, span, citedText): a repeat citation carrying
  // new cited text is a new citation, not a duplicate (QA2-D38).
  const citedText = (citedTextOf(citation) ?? []).join("\u0000");
  const location = citation.location;
  if (location.type === "web") {
    return `web:${location.url}:${citedText}`;
  }
  if (location.type === "searchResult") {
    return `search:${String(location.searchResultIndex)}:${String(location.start)}:${String(location.end)}:${citedText}`;
  }
  return `doc:${String(location.documentIndex)}:${String(location.start)}:${String(location.end)}:${citedText}`;
}

function citedTextOf(citation: StrandsCitation): readonly string[] | undefined {
  const texts = citation.sourceContent.map((item) => item.text).filter((text) => text.length > 0);
  return texts.length === 0 ? undefined : texts;
}

/**
 * Stateful citation mapper for one run: tracks emitted source ids for
 * dedupe and resolves document citations through the registry.
 *
 * @internal
 */
export class CitationMapper {
  readonly #documents: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #seenSourceIds = new Set<string>();
  readonly #seenCitationKeys = new Set<string>();

  /**
   * @param documents - The document registry, when provided.
   * @param onWarning - The run's warning sink.
   */
  constructor(
    documents: Readonly<Record<number, DocumentRegistryEntry>> | undefined,
    onWarning: ((warning: AdapterWarning) => void) | undefined,
  ) {
    this.#documents = documents;
    this.#onWarning = onWarning;
  }

  /**
   * Maps one citation. Repeat sources dedupe with a warning; repeat
   * citations (same source and span) are dropped silently after the
   * first. Assembled-block repeats (the SDK's triple emission) dedupe
   * silently in full: they are finalization, not new citations.
   *
   * @param citation - The Strands citation.
   * @param assembled - True when mapping from an assembled block.
   * @returns The mapping outcome.
   */
  map(citation: StrandsCitation, assembled = false): CitationMapping {
    const key = citationKey(citation);
    if (assembled && this.#seenCitationKeys.has(key)) {
      return {};
    }
    const location = citation.location;
    if (location.type === "web") {
      return this.#mapWeb(citation, location.url, location.domain);
    }
    if (location.type === "searchResult") {
      return this.#mapSearchResult(citation, location.searchResultIndex);
    }
    return this.#mapDocument(citation, location.documentIndex, location.start, location.end);
  }

  #dedupeSource(sourceId: string): boolean {
    if (this.#seenSourceIds.has(sourceId)) {
      this.#onWarning?.(
        makeWarning(
          "source-deduped",
          `Citation source ${sourceId} was already emitted; repeat dropped.`,
          "source",
        ),
      );
      return true;
    }
    this.#seenSourceIds.add(sourceId);
    return false;
  }

  #dedupeCitation(key: string): boolean {
    if (this.#seenCitationKeys.has(key)) {
      return true;
    }
    this.#seenCitationKeys.add(key);
    return false;
  }

  #mapWeb(citation: StrandsCitation, url: string, domain: string | undefined): CitationMapping {
    const sourceId = url;
    const duplicateCitation = this.#dedupeCitation(citationKey(citation));
    const duplicateSource = this.#dedupeSource(sourceId);
    const citedText = citedTextOf(citation);
    const canonicalCitation: CanonicalCitation = {
      sourceId,
      title: citation.title,
      location: domain === undefined ? { kind: "web", url } : { kind: "web", url, domain },
      ...(citedText === undefined ? {} : { citedText }),
    };
    return {
      ...(duplicateSource
        ? {}
        : { source: { sourceId, source: { kind: "url" as const, url, title: citation.title } } }),
      ...(duplicateCitation ? {} : { citation: canonicalCitation }),
    };
  }

  #mapSearchResult(citation: StrandsCitation, searchResultIndex: number): CitationMapping {
    const sourceId = `citation-search-${String(searchResultIndex)}`;
    const duplicateCitation = this.#dedupeCitation(citationKey(citation));
    if (duplicateCitation) {
      return {};
    }
    const citedText = citedTextOf(citation);
    const canonicalCitation: CanonicalCitation = {
      sourceId,
      title: citation.title,
      location: { kind: "search-result", searchResultIndex },
      ...(citedText === undefined ? {} : { citedText }),
    };
    // Search-result citations have no canonical source form; they
    // travel as persistent strands-citation data beside the attached
    // citation instead of vanishing (QA2-D38).
    return {
      data: { name: "strands-citation", data: citationToJson(citation) },
      citation: canonicalCitation,
    };
  }

  #mapDocument(
    citation: StrandsCitation,
    documentIndex: number,
    start: number,
    end: number,
  ): CitationMapping {
    const sourceId = `citation-${String(documentIndex)}-${String(start)}`;
    const entry = this.#documents?.[documentIndex];
    if (entry === undefined) {
      if (this.#dedupeCitation(citationKey(citation))) {
        return {};
      }
      this.#onWarning?.(
        makeWarning(
          "citation-document-unresolved",
          `Document citation for documentIndex ${String(documentIndex)} has no registry entry; forwarded as strands-citation data.`,
          "data",
        ),
      );
      return { data: { name: "strands-citation", data: citationToJson(citation) } };
    }
    const duplicateCitation = this.#dedupeCitation(citationKey(citation));
    const duplicateSource = this.#dedupeSource(sourceId);
    const citedText = citedTextOf(citation);
    const canonicalCitation: CanonicalCitation = {
      sourceId,
      title: citation.title,
      location: { kind: "document", documentIndex, start, end },
      ...(citedText === undefined ? {} : { citedText }),
    };
    const source: CanonicalSource = {
      kind: "document",
      title: entry.title,
      mediaType: entry.mediaType,
      ...(entry.filename === undefined ? {} : { filename: entry.filename }),
      ...(entry.url === undefined ? {} : { url: entry.url }),
    };
    return {
      ...(duplicateSource ? {} : { source: { sourceId, source } }),
      ...(duplicateCitation ? {} : { citation: canonicalCitation }),
    };
  }
}
