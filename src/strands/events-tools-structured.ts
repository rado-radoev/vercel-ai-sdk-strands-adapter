/**
 * Structured-output capture from the hidden synthetic tool result
 * (SPEC §5.3): JSON content is the value; text-only content parses
 * as JSON when possible and otherwise forwards as raw text data.
 *
 * @packageDocumentation
 */

import type { CanonicalToolResultContent, JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { tryParseJson } from "./tool-finalize.js";

/**
 * Extracts the structured-output value from hidden tool content.
 *
 * @param content - The canonical tool-result content.
 * @param onWarning - The run's warning sink.
 * @returns The captured value, or undefined when nothing captures.
 * @internal
 */
export function captureStructuredOutputValue(
  content: readonly CanonicalToolResultContent[],
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): JsonValue | undefined {
  const jsonContent = content.find((item) => item.type === "json");
  if (jsonContent?.type === "json") {
    return jsonContent.value;
  }
  const text = content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map((item) => item.text)
    .join("");
  if (text.length === 0) {
    return undefined;
  }
  const parsed = tryParseJson(text);
  if (parsed !== undefined) {
    return parsed;
  }
  onWarning?.(
    makeWarning(
      "unknown-event",
      "Structured-output tool returned non-JSON text; forwarded as raw text data.",
      "data",
    ),
  );
  return text;
}
