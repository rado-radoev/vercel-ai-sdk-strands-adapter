/**
 * JSON-safety normalization (SPEC §3.1).
 *
 * Sanitization happens at dialect edges only. Coerce mode converts lossy
 * values (`bigint` to string, `Date` to ISO string, `Map` to object, `Set`
 * to array, `Uint8Array` to base64, non-finite numbers to `null`,
 * `undefined`/function/symbol object fields dropped) and warns
 * `json-lossy-conversion` for every conversion. Circular structures are
 * never stringified: by default the cyclic field is dropped with a warning
 * (non-tool data path); tool input/output paths pass `circular: "throw"`
 * so the caller can take the tool-error path. Strict mode throws
 * {@link ProtocolViolationError} on any non-JSON value.
 *
 * @packageDocumentation
 */

import { ProtocolViolationError } from "./errors.js";
import type { JsonValue } from "./messages.js";
import { makeWarning, type AdapterWarning } from "./warnings.js";

/**
 * Options for {@link toJsonValue}.
 *
 * @public
 */
export type ToJsonValueOptions = {
  /**
   * `coerce` (default) converts lossy values with warnings; `strict` throws on any non-JSON value.
   */
  readonly mode?: "coerce" | "strict" | undefined;
  /**
   * Circular-structure handling: `drop` (default) drops the cyclic field with a warning; `throw`
   * fails the conversion.
   */
  readonly circular?: "drop" | "throw" | undefined;
  /** Warning sink for lossy conversions. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
};

const MAX_DEPTH = 256;
const DROP: unique symbol = Symbol("strands-ai-sdk-adapter.drop");

type ConvertResult = JsonValue | typeof DROP;

type ConvertContext = {
  readonly mode: "coerce" | "strict";
  readonly circular: "drop" | "throw";
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
};

function warnLossy(context: ConvertContext, what: string): void {
  context.onWarning?.(
    makeWarning("json-lossy-conversion", `Lossy JSON conversion applied: ${what}.`),
  );
}

function strictFail(what: string): never {
  throw new ProtocolViolationError(`Value is not JSON-safe in strict mode: ${what}.`);
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 8192;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function convertNumber(value: number, context: ConvertContext): ConvertResult {
  if (Number.isFinite(value)) {
    // JSON has no negative zero: normalize so values round-trip identically.
    return value === 0 ? 0 : value;
  }
  if (context.mode === "strict") {
    strictFail("non-finite number");
  }
  warnLossy(context, "non-finite number converted to null");
  return null;
}

function convertArray(
  value: readonly unknown[],
  context: ConvertContext,
  seen: Set<object>,
  depth: number,
): JsonValue {
  const items: JsonValue[] = [];
  for (const item of value) {
    const converted = convertValue(item, context, seen, depth + 1);
    if (converted === DROP) {
      items.push(null);
    } else {
      items.push(converted);
    }
  }
  return items;
}

function convertRecord(
  entries: Iterable<readonly [string, unknown]>,
  context: ConvertContext,
  seen: Set<object>,
  depth: number,
): JsonValue {
  const record: Record<string, JsonValue> = {};
  for (const [key, entryValue] of entries) {
    const converted = convertValue(entryValue, context, seen, depth + 1);
    if (converted !== DROP) {
      // defineProperty (not assignment) so a "__proto__" key becomes an own
      // property instead of mutating the record's prototype.
      Object.defineProperty(record, key, {
        value: converted,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return record;
}

function convertObject(
  value: object,
  context: ConvertContext,
  seen: Set<object>,
  depth: number,
): ConvertResult {
  if (seen.has(value)) {
    if (context.mode === "strict" || context.circular === "throw") {
      throw new ProtocolViolationError("Circular structure cannot be represented as JSON.");
    }
    warnLossy(context, "circular field dropped");
    return DROP;
  }
  seen.add(value);
  try {
    return convertObjectInner(value, context, seen, depth);
  } finally {
    seen.delete(value);
  }
}

function convertKnownInstance(
  value: object,
  context: ConvertContext,
  seen: Set<object>,
  depth: number,
): ConvertResult | undefined {
  if (value instanceof Date) {
    if (context.mode === "strict") {
      strictFail("Date instance");
    }
    if (Number.isNaN(value.getTime())) {
      // toISOString() throws RangeError on invalid dates; drop instead
      // of letting serialization throw downstream (QA2-D40).
      warnLossy(context, "invalid Date dropped");
      return DROP;
    }
    warnLossy(context, "Date converted to ISO string");
    return value.toISOString();
  }
  if (value instanceof Uint8Array) {
    if (context.mode === "strict") {
      strictFail("Uint8Array instance");
    }
    warnLossy(context, "Uint8Array converted to base64 string");
    return encodeBase64(value);
  }
  if (value instanceof Map) {
    if (context.mode === "strict") {
      strictFail("Map instance");
    }
    warnLossy(context, "Map converted to object");
    const entries: [string, unknown][] = [];
    for (const [mapKey, mapValue] of value.entries()) {
      if (typeof mapKey !== "string") {
        warnLossy(context, "non-string Map key converted to string");
      }
      entries.push([String(mapKey), mapValue]);
    }
    return convertRecord(entries, context, seen, depth);
  }
  if (value instanceof Set) {
    if (context.mode === "strict") {
      strictFail("Set instance");
    }
    warnLossy(context, "Set converted to array");
    return convertArray([...value.values()], context, seen, depth);
  }
  return undefined;
}

function convertObjectInner(
  value: object,
  context: ConvertContext,
  seen: Set<object>,
  depth: number,
): ConvertResult {
  if (Array.isArray(value)) {
    return convertArray(value, context, seen, depth);
  }
  const known = convertKnownInstance(value, context, seen, depth);
  if (known !== undefined) {
    return known;
  }
  const prototype: unknown = Reflect.getPrototypeOf(value);
  const isPlain = prototype === Object.prototype || prototype === null;
  if (!isPlain && context.mode === "strict") {
    strictFail("non-plain object instance");
  }
  if (!isPlain) {
    warnLossy(context, "class instance converted to plain object");
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    if (context.mode === "strict") {
      strictFail("symbol-keyed fields");
    }
    warnLossy(context, "symbol-keyed fields dropped");
  }
  return convertRecord(Object.entries(value), context, seen, depth);
}

function convertValue(
  value: unknown,
  context: ConvertContext,
  seen: Set<object>,
  depth: number,
): ConvertResult {
  if (depth > MAX_DEPTH) {
    if (context.mode === "strict") {
      strictFail("nesting deeper than 256 levels");
    }
    warnLossy(context, "value nested deeper than 256 levels dropped");
    return DROP;
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return convertNumber(value, context);
  }
  if (typeof value === "bigint") {
    if (context.mode === "strict") {
      strictFail("bigint value");
    }
    warnLossy(context, "bigint converted to string");
    return value.toString();
  }
  if (typeof value === "object") {
    return convertObject(value, context, seen, depth);
  }
  if (context.mode === "strict") {
    strictFail(`${typeof value} value`);
  }
  warnLossy(context, `${typeof value} field dropped`);
  return DROP;
}

/**
 * Converts an unknown value to a {@link JsonValue}.
 *
 * In coerce mode (default) lossy conversions are applied and each one warns
 * `json-lossy-conversion`; a top-level droppable value (`undefined`,
 * function, symbol) becomes `null`. In strict mode any non-JSON value
 * throws {@link ProtocolViolationError}.
 *
 * @param value - The value to convert.
 * @param options - Mode, circular handling, and warning sink.
 * @returns The JSON-safe value.
 * @throws {@link ProtocolViolationError} In strict mode, or for circular
 * structures when `circular: "throw"` is set.
 * @public
 */
export function toJsonValue(value: unknown, options?: ToJsonValueOptions): JsonValue {
  const context: ConvertContext = {
    mode: options?.mode ?? "coerce",
    circular: options?.circular ?? "drop",
    onWarning: options?.onWarning,
  };
  const converted = convertValue(value, context, new Set(), 0);
  if (converted === DROP) {
    return null;
  }
  return converted;
}

function isJsonValueInner(value: unknown, seen: Set<object>, depth: number): boolean {
  if (depth > MAX_DEPTH) {
    return false;
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.every((item) => isJsonValueInner(item, seen, depth + 1));
    }
    const prototype: unknown = Reflect.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
    return Object.values(value).every((entry) => isJsonValueInner(entry, seen, depth + 1));
  } finally {
    seen.delete(value);
  }
}

/**
 * Checks whether an unknown value is already a {@link JsonValue}
 * (plain objects/arrays/scalars only, finite numbers, no cycles).
 *
 * @param value - The value to check.
 * @returns True when `value` is JSON-safe as-is.
 * @public
 */
export function isJsonValue(value: unknown): value is JsonValue {
  return isJsonValueInner(value, new Set(), 0);
}

/**
 * Checks whether a JSON value is a plain object (not an array).
 *
 * @param value - The value to check.
 * @returns True when the value is a JSON object.
 * @internal
 */
export function isJsonObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export { isJsonDeepEqual } from "./json-equal.js";
