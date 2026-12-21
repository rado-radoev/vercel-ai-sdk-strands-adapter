/**
 * Canonical event base fields (SPEC §3.3).
 *
 * @packageDocumentation
 */

/**
 * Fields shared by every canonical event.
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- SPEC §2.1 named interface exception (port/base contracts use interface)
export interface CanonicalEventBase {
  /** Id of the run this event belongs to. */
  readonly runId: string;
  /**
   * Monotonic per-run sequence assigned by the emitting dialect at emission
   * (real values, never placeholder zeros). The pipeline re-stamps sequences
   * gaplessly after transforms, so downstream consumers see a gapless
   * cursor.
   */
  readonly sequence: number;
  /** Trace correlation id, when the emitting dialect carries one. */
  readonly traceId?: string | undefined;
}
