/**
 * Tool payload sanitization for the translator (SPEC §5.3, QA1-D11):
 * lossy conversions warn; circular payloads fail so callers can
 * terminalize the call with a tool error. Split from
 * `tool-common.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type { ToolOutputAvailableEvent } from "../events.js";
import { toJsonValue } from "../json.js";
import type { JsonValue } from "../messages.js";
import type { AdapterWarning } from "../warnings.js";

/**
 * Outcome of sanitizing a tool input/output JSON payload.
 *
 * @internal
 */
export type SanitizeOutcome =
  | { readonly ok: true; readonly value: JsonValue; readonly warnings: readonly AdapterWarning[] }
  | { readonly ok: false; readonly warnings: readonly AdapterWarning[] };

/**
 * Sanitizes a tool payload for the wire (QA1-D11/QA2-D40): lossy
 * conversions warn `json-lossy-conversion`; circular structures fail
 * (`ok: false`) so callers can terminalize the call with a tool error
 * instead of letting serialization throw downstream.
 *
 * @param value - The payload to sanitize.
 * @returns The sanitized value or a failure outcome.
 * @internal
 */
export function sanitizeToolPayload(value: unknown): SanitizeOutcome {
  const warnings: AdapterWarning[] = [];
  try {
    const sanitized = toJsonValue(value, {
      circular: "throw",
      onWarning: (warning) => {
        warnings.push(warning);
      },
    });
    return { ok: true, value: sanitized, warnings };
  } catch {
    return { ok: false, warnings };
  }
}

export type ContentSanitizeOutcome =
  | {
      readonly ok: true;
      readonly content: ToolOutputAvailableEvent["content"];
      readonly warnings: readonly AdapterWarning[];
    }
  | { readonly ok: false; readonly warnings: readonly AdapterWarning[] };

export function sanitizeOutputContent(
  content: ToolOutputAvailableEvent["content"],
): ContentSanitizeOutcome {
  const warnings: AdapterWarning[] = [];
  const sanitized: ToolOutputAvailableEvent["content"][number][] = [];
  for (const item of content) {
    if (item.type === "json") {
      const outcome = sanitizeToolPayload(item.value);
      warnings.push(...outcome.warnings);
      if (!outcome.ok) {
        return { ok: false, warnings };
      }
      sanitized.push({ type: "json", value: outcome.value });
      continue;
    }
    if (item.type === "file") {
      const file = item.file;
      const dataOk = file.data === undefined || typeof file.data === "string";
      const locationOk =
        file.location === undefined ||
        (typeof file.location.bucket === "string" && typeof file.location.key === "string");
      if (!dataOk || !locationOk || typeof file.mediaType !== "string") {
        return { ok: false, warnings };
      }
      sanitized.push(item);
      continue;
    }
    sanitized.push(item);
  }
  return { ok: true, content: sanitized, warnings };
}
