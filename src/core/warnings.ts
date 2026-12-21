/**
 * Warning registry for the canonical layer (SPEC §3.5).
 *
 * Warnings report tolerated degradations: the adapter repaired, dropped, or
 * degraded something instead of failing. They are delivered to observers and
 * transform contexts, never thrown, and never sent to the browser. The code
 * registry is closed for v1 and is public API: every warning named anywhere
 * in the SPEC or test plan exists here (fitness function FF-10).
 *
 * @packageDocumentation
 */

/**
 * Closed registry of adapter warning codes (SPEC §3.5, ADR-029).
 *
 * @public
 */
export type AdapterWarningCode =
  | "duplicate-block-start"
  | "block-not-open"
  | "delta-without-start"
  | "event-after-terminal"
  | "unknown-event"
  | "unknown-envelope"
  | "double-encoded-payload"
  | "non-streaming-response"
  | "assembled-text-mismatch"
  | "tool-input-reconciled"
  | "tool-input-truncated"
  | "tool-input-unparseable"
  | "incomplete-tool-call-dropped"
  | "history-repaired"
  | "unsupported-media-dropped"
  | "unsupported-part-dropped"
  | "citation-document-unresolved"
  | "unattributed-tool-progress"
  | "id-collision"
  | "data-name-invalid"
  | "data-name-reserved"
  | "json-lossy-conversion"
  | "output-redacted"
  | "input-redacted"
  | "source-deduped"
  | "model-retry-restream"
  | "text-truncated"
  | "system-prompt-overridden"
  | "step-id-mismatch"
  | "repair-synthesized-start"
  | "event-restamped";

/**
 * Runtime list of every warning code, in registry order.
 *
 * @public
 */
export const ADAPTER_WARNING_CODES: readonly AdapterWarningCode[] = [
  "duplicate-block-start",
  "block-not-open",
  "delta-without-start",
  "event-after-terminal",
  "unknown-event",
  "unknown-envelope",
  "double-encoded-payload",
  "non-streaming-response",
  "assembled-text-mismatch",
  "tool-input-reconciled",
  "tool-input-truncated",
  "tool-input-unparseable",
  "incomplete-tool-call-dropped",
  "history-repaired",
  "unsupported-media-dropped",
  "unsupported-part-dropped",
  "citation-document-unresolved",
  "unattributed-tool-progress",
  "id-collision",
  "data-name-invalid",
  "data-name-reserved",
  "json-lossy-conversion",
  "output-redacted",
  "input-redacted",
  "source-deduped",
  "model-retry-restream",
  "text-truncated",
  "system-prompt-overridden",
  "step-id-mismatch",
  "repair-synthesized-start",
  "event-restamped",
];

const WARNING_CODE_SET: ReadonlySet<string> = new Set(ADAPTER_WARNING_CODES);

/**
 * A single tolerated-degradation report.
 *
 * The `message` is human-readable and server-side only; it must never embed
 * redacted content, secrets, or payload excerpts.
 *
 * @public
 */
export type AdapterWarning = {
  /** Literal warning code classifying the degradation. */
  readonly code: AdapterWarningCode;
  /** Human-readable warning detail; server-side only. */
  readonly message: string;
  /** Canonical event type the warning relates to, when tied to one event. */
  readonly eventType?: string | undefined;
};

/**
 * Checks whether an unknown value is a registered warning code.
 *
 * @param value - The value to check.
 * @returns True when `value` is a registered {@link AdapterWarningCode}.
 * @public
 */
export function isAdapterWarningCode(value: unknown): value is AdapterWarningCode {
  return typeof value === "string" && WARNING_CODE_SET.has(value);
}

/**
 * Builds an {@link AdapterWarning} with the optional event type attached only
 * when provided (absent, never present-as-undefined).
 *
 * @param code - The warning code.
 * @param message - Human-readable, content-free explanation.
 * @param eventType - The canonical or dialect event type that prompted it.
 * @returns The warning object.
 * @internal
 */
export function makeWarning(
  code: AdapterWarningCode,
  message: string,
  eventType?: string,
): AdapterWarning {
  if (eventType === undefined) {
    return { code, message };
  }
  return { code, message, eventType };
}
