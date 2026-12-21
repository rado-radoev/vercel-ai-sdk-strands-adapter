/**
 * Legacy citation mapping (SPEC §5.3 via §6.5.2): web citations dedupe
 * by url+title into `source` (url) events, document citations resolve
 * through the documents registry into `source` (document) events, and
 * unresolved citations travel as `strands-citation` data with a
 * `citation-document-unresolved` warning. Resolved citations attach
 * to the open text block at `text-end`. Split from `legacy-wire.ts`
 * for the module-size cap.
 *
 * @packageDocumentation
 */

import type { DocumentRegistryEntry } from "../core/documents.js";
import { toJsonValue } from "../core/json.js";
import type { CanonicalCitation, CanonicalSource } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { isRecord, type LegacyWireEvent } from "./legacy-guard.js";
import type { CanonicalDraft } from "./legacy-wire.js";

/** Citation-mapping state carried by the legacy mapper. @internal */
export type LegacyCitationState = {
  sourceCounter: number;
  readonly seenCitations: Set<string>;
  textCitations: CanonicalCitation[];
  /**
   * Citations resolved while no text block was open: held and attached
   * to the next text block's `text-end`; their `source` events already
   * stand alone if no text block ever opens.
   */
  pendingCitations: CanonicalCitation[];
  readonly documents: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
  readonly textOpen: () => boolean;
};

type CitationArgs = {
  readonly state: LegacyCitationState;
  readonly citation: Readonly<Record<string, unknown>>;
  readonly location: Readonly<Record<string, unknown>>;
  readonly drafts: CanonicalDraft[];
  readonly warnings: AdapterWarning[];
};

function readStringField(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readNumberField(
  record: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function citedTextOf(citation: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const generated = citation["generatedContent"];
  const text = isRecord(generated) ? readStringField(generated, "text") : undefined;
  return text === undefined || text.length === 0 ? undefined : [text];
}

function attachCitation(state: LegacyCitationState, citation: CanonicalCitation): void {
  if (state.textOpen()) {
    state.textCitations.push(citation);
    return;
  }
  state.pendingCitations.push(citation);
}

function nextSourceId(state: LegacyCitationState): string {
  state.sourceCounter += 1;
  return `src-${String(state.sourceCounter)}`;
}

function pushWebCitation(args: CitationArgs & { readonly url: string }): void {
  const { state, citation, location, drafts, warnings, url } = args;
  const title = readStringField(location, "title") ?? readStringField(citation, "title");
  const dedupKey = `web:${url}\n${title ?? ""}`;
  if (state.seenCitations.has(dedupKey)) {
    warnings.push(makeWarning("source-deduped", "Duplicate web citation dropped."));
    return;
  }
  state.seenCitations.add(dedupKey);
  const sourceId = nextSourceId(state);
  drafts.push({
    type: "source",
    sourceId,
    source: { kind: "url", url, ...(title !== undefined ? { title } : {}) },
  });
  const citedText = citedTextOf(citation);
  attachCitation(state, {
    sourceId,
    ...(title !== undefined ? { title } : {}),
    location: { kind: "web", url },
    ...(citedText !== undefined ? { citedText } : {}),
  });
}

function pushDocumentCitation(args: CitationArgs): boolean {
  const { state, citation, location, drafts, warnings } = args;
  const documentIndex = readNumberField(location, "documentIndex");
  const entry = documentIndex === undefined ? undefined : state.documents?.[documentIndex];
  if (documentIndex === undefined || entry === undefined) {
    return false;
  }
  const start = readNumberField(location, "start");
  const end = readNumberField(location, "end");
  const dedupKey = `doc:${String(documentIndex)}:${String(start ?? "")}:${String(end ?? "")}`;
  if (state.seenCitations.has(dedupKey)) {
    warnings.push(makeWarning("source-deduped", "Duplicate document citation dropped."));
    return true;
  }
  state.seenCitations.add(dedupKey);
  const sourceId = nextSourceId(state);
  drafts.push({ type: "source", sourceId, source: documentSource(entry) });
  const citedText = citedTextOf(citation);
  attachCitation(state, {
    sourceId,
    title: entry.title,
    location: {
      kind: "document",
      documentIndex,
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
    },
    ...(citedText !== undefined ? { citedText } : {}),
  });
  return true;
}

function documentSource(entry: DocumentRegistryEntry): CanonicalSource {
  return {
    kind: "document",
    title: entry.title,
    mediaType: entry.mediaType,
    ...(entry.filename !== undefined ? { filename: entry.filename } : {}),
    ...(entry.url !== undefined ? { url: entry.url } : {}),
  };
}

const DOCUMENT_LOCATION_TYPES: ReadonlySet<string> = new Set([
  "document",
  "documentChar",
  "documentPage",
  "documentChunk",
]);

/**
 * Maps one legacy citation frame.
 *
 * @param state - Citation state (registry, dedupe, pending citations).
 * @param event - The citation WireEvent.
 * @param drafts - Draft sink.
 * @param warnings - Warning sink.
 * @internal
 */
export function pushLegacyCitation(
  state: LegacyCitationState,
  event: LegacyWireEvent,
  drafts: CanonicalDraft[],
  warnings: AdapterWarning[],
): void {
  const citation = event["citation"] as Readonly<Record<string, unknown>>;
  const location = isRecord(citation["location"]) ? citation["location"] : undefined;
  const locationType = location !== undefined ? readStringField(location, "type") : undefined;
  const url = location !== undefined ? readStringField(location, "url") : undefined;
  if (location !== undefined && locationType === "web" && url !== undefined) {
    pushWebCitation({ state, citation, location, drafts, warnings, url });
    return;
  }
  if (
    location !== undefined &&
    locationType !== undefined &&
    DOCUMENT_LOCATION_TYPES.has(locationType) &&
    pushDocumentCitation({ state, citation, location, drafts, warnings })
  ) {
    return;
  }
  warnings.push(
    makeWarning(
      "citation-document-unresolved",
      "Legacy citation has no resolvable location; emitted as strands-citation data.",
    ),
  );
  drafts.push({ type: "data", name: "strands-citation", data: toJsonValue(citation) });
}
