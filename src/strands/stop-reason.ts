/**
 * Strands stop-reason normalization (SPEC §5.3).
 *
 * @packageDocumentation
 */

import type { CanonicalFinishReason } from "../core/events.js";

/**
 * The outcome a Strands stop reason maps to: a canonical finish reason,
 * an abort outcome, or an interrupted (paused) finish.
 *
 * @public
 */
export type NormalizedStopReason =
  | {
      /** Discriminant: the run finished with a canonical finish reason. */
      readonly kind: "finished";
      /** Canonical finish reason the stop reason maps to. */
      readonly finishReason: CanonicalFinishReason;
    }
  | {
      /** Discriminant: the run was aborted. */
      readonly kind: "aborted";
    }
  | {
      /** Discriminant: the run paused on an interrupt. */
      readonly kind: "interrupted";
    };

const FINISH_REASON_BY_STOP_REASON: Readonly<Record<string, CanonicalFinishReason>> = {
  endTurn: "stop",
  stopSequence: "stop",
  toolUse: "tool-calls",
  maxTokens: "length",
  limitOutputTokens: "length",
  limitTotalTokens: "length",
  // Structured-output exhaustion is a failure to produce valid output,
  // not token-length exhaustion (SPEC §5.3, ADR-035).
  limitStructuredOutputAttempts: "error",
  limitTurns: "length",
  modelContextWindowExceeded: "length",
  contentFiltered: "content-filter",
  guardrailIntervened: "content-filter",
  refusal: "content-filter",
  pauseTurn: "other",
};

/**
 * Normalizes a Strands stop reason to its canonical outcome. Unknown
 * future stop reasons map to a finished `other` outcome (the union is
 * open by design in the SDK); `cancelled` is an abort outcome, never an
 * error; `interrupt` and `checkpoint` pause the run as `interrupted`.
 *
 * @param stopReason - The raw Strands stop reason.
 * @returns The normalized outcome.
 * @public
 */
export function normalizeStopReason(stopReason: string): NormalizedStopReason {
  if (stopReason === "cancelled") {
    return { kind: "aborted" };
  }
  if (stopReason === "interrupt" || stopReason === "checkpoint") {
    return { kind: "interrupted" };
  }
  const finishReason = Object.hasOwn(FINISH_REASON_BY_STOP_REASON, stopReason)
    ? FINISH_REASON_BY_STOP_REASON[stopReason]
    : undefined;
  return { kind: "finished", finishReason: finishReason ?? "other" };
}
