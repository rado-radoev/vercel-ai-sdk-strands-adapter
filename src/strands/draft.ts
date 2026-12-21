/**
 * Canonical event drafting for the Strands dialect: dialect code builds
 * events without `runId`/`sequence`; the translator stamps both.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent, CanonicalEventOf, CanonicalEventType } from "../core/events.js";

/**
 * A canonical event before run stamping.
 *
 * @internal
 */
export type CanonicalEventDraft = {
  [K in CanonicalEventType]: Omit<CanonicalEventOf<K>, "runId" | "sequence">;
}[CanonicalEventType];

/**
 * Sink for drafted canonical events.
 *
 * @internal
 */
export type EmitDraft = (draft: CanonicalEventDraft) => void;

/**
 * Stamps a draft with the run id and next sequence number.
 *
 * @param draft - The drafted event.
 * @param runId - The run id.
 * @param sequence - The sequence number to assign.
 * @returns The stamped canonical event.
 * @internal
 */
export function stampDraft(
  draft: CanonicalEventDraft,
  runId: string,
  sequence: number,
): CanonicalEvent {
  // Canonical events are shallow-frozen at emission so downstream
  // transforms/observers cannot mutate them in place (ADR-045.5).
  const stamped: CanonicalEvent = Object.freeze({ ...draft, runId, sequence });
  return stamped;
}
