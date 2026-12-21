/**
 * Legacy WireEvent guard (SPEC §6.5.2, RC-12): field-based
 * discrimination between the legacy dialect and canonical events.
 *
 * @packageDocumentation
 */

/**
 * A legacy WireEvent frame (structural; fields validated by the guard).
 *
 * @beta
 */
export type LegacyWireEvent = {
  /** Legacy WireEvent type discriminator. */
  readonly type: string;
  /** Open tail: legacy frame fields, validated by the guard. */
  readonly [key: string]: unknown;
};

const LEGACY_TYPES: ReadonlySet<string> = new Set([
  "text-delta",
  "reasoning-delta",
  "tool-input-start",
  "tool-input-delta",
  "tool-call",
  "tool-output",
  "tool-output-error",
  "tool-progress",
  "citation",
  "usage",
  "error",
  "done",
]);

/**
 * Checks whether an unknown value is a plain record.
 *
 * @param value - The value to check.
 * @returns True for non-null, non-array objects.
 * @internal
 */
export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type FieldChecker = (record: Readonly<Record<string, unknown>>) => boolean;

const FIELD_CHECKERS: Readonly<Record<string, FieldChecker>> = {
  "text-delta": (record) =>
    typeof record["text"] === "string" && !("delta" in record) && !("blockId" in record),
  "reasoning-delta": (record) =>
    typeof record["text"] === "string" && !("delta" in record) && !("blockId" in record),
  "tool-input-start": (record) =>
    typeof record["toolCallId"] === "string" && typeof record["toolName"] === "string",
  "tool-input-delta": (record) =>
    typeof record["toolCallId"] === "string" && typeof record["inputTextDelta"] === "string",
  "tool-call": (record) =>
    typeof record["toolCallId"] === "string" &&
    typeof record["toolName"] === "string" &&
    "input" in record,
  "tool-output": (record) => typeof record["toolCallId"] === "string" && "output" in record,
  "tool-output-error": (record) =>
    typeof record["toolCallId"] === "string" && typeof record["errorText"] === "string",
  "tool-progress": (record) => typeof record["toolCallId"] === "string" && "data" in record,
  citation: (record) => isRecord(record["citation"]),
  usage: (record) => isRecord(record["usage"]),
  error: (record) => typeof record["error"] === "string" || isRecord(record["error"]),
  done: () => true,
};

function hasLegacyFields(record: Readonly<Record<string, unknown>>): boolean {
  const checker = FIELD_CHECKERS[record["type"] as string];
  return checker?.(record) ?? false;
}

/**
 * Field-based legacy WireEvent guard (SPEC §6.5.2, RC-12).
 *
 * @param value - The parsed frame payload.
 * @returns True when the value is a legacy WireEvent.
 * @beta
 */
export function isLegacyWireEvent(value: unknown): value is LegacyWireEvent {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value["runId"] === "string" && typeof value["sequence"] === "number") {
    return false;
  }
  const type = value["type"];
  return typeof type === "string" && LEGACY_TYPES.has(type) && hasLegacyFields(value);
}
