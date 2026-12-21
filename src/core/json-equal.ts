/**
 * Structural equality for {@link JsonValue}s (SPEC §3.1).
 *
 * Split from `json.ts` for the module-size cap. Iterative with an
 * explicit stack so deeply nested values cannot overflow the call
 * stack (QA2-D40); object comparison is own-key based, never
 * prototype-resolved.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "./messages.js";

function isJsonObjectValue(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Pair = readonly [JsonValue, JsonValue];

function pushArrayPairs(
  stack: Pair[],
  left: readonly JsonValue[],
  right: readonly JsonValue[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    const leftItem = left[index];
    const rightItem = right[index];
    if (leftItem === undefined || rightItem === undefined) {
      return false;
    }
    stack.push([leftItem, rightItem]);
  }
  return true;
}

function pushObjectPairs(
  stack: Pair[],
  left: Readonly<Record<string, JsonValue>>,
  right: Readonly<Record<string, JsonValue>>,
): boolean {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) {
    return false;
  }
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) {
      return false;
    }
    const leftEntry = left[key];
    const rightEntry = right[key];
    if (leftEntry === undefined || rightEntry === undefined) {
      return false;
    }
    stack.push([leftEntry, rightEntry]);
  }
  return true;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

/**
 * Deep equality for {@link JsonValue}s (object key order insensitive).
 *
 * @param left - First value.
 * @param right - Second value.
 * @returns True when the values are structurally equal.
 * @internal
 */
export function isJsonDeepEqual(left: JsonValue, right: JsonValue): boolean {
  const stack: Pair[] = [[left, right]];
  for (;;) {
    const pair = stack.pop();
    if (pair === undefined) {
      return true;
    }
    const [leftValue, rightValue] = pair;
    if (leftValue === rightValue) {
      continue;
    }
    if (isJsonArray(leftValue) && isJsonArray(rightValue)) {
      if (!pushArrayPairs(stack, leftValue, rightValue)) {
        return false;
      }
      continue;
    }
    if (isJsonObjectValue(leftValue) && isJsonObjectValue(rightValue)) {
      if (!pushObjectPairs(stack, leftValue, rightValue)) {
        return false;
      }
      continue;
    }
    return false;
  }
}
