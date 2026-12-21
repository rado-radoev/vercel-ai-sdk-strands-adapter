/**
 * Fixture loaders for tests (SPEC §10.8).
 *
 * Loaders validate already-parsed JSON values (read from disk by the
 * test itself) into typed fixture data, failing fast with the index
 * of the first invalid entry instead of letting a malformed fixture
 * surface as a confusing downstream assertion failure.
 *
 * @packageDocumentation
 */

import { AdapterInputError } from "../core/errors.js";
import { isCanonicalEvent } from "../core/event-guards.js";
import type { CanonicalEvent } from "../core/events.js";

/**
 * Validates a parsed JSON value as a canonical event fixture
 * (`*.canonical.json` in the TEST-PLAN fixture catalogue).
 *
 * @param value - The parsed fixture value.
 * @returns The validated canonical events.
 * @throws {@link core.AdapterInputError} When the value is not an array of
 * canonical events; the message names the first invalid index.
 * @public
 */
export function parseCanonicalEventsFixture(value: unknown): CanonicalEvent[] {
  if (!Array.isArray(value)) {
    throw new AdapterInputError("Canonical events fixture must be a JSON array.");
  }
  const events: CanonicalEvent[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    if (!isCanonicalEvent(entry)) {
      throw new AdapterInputError(
        `Canonical events fixture entry ${String(index)} is not a valid canonical event.`,
      );
    }
    events.push(entry);
  }
  return events;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/**
 * Validates a parsed JSON value as a Strands wire-event fixture
 * (`*.events.json`). Wire events are untrusted `unknown` values by
 * design (the Strands dialect guard-validates them), so this loader
 * only checks the array shape and that every entry is an object with
 * a string `type` discriminator.
 *
 * @param value - The parsed fixture value.
 * @returns The wire events.
 * @throws {@link core.AdapterInputError} When the shape is wrong.
 * @public
 */
export function parseStrandsEventsFixture(value: unknown): unknown[] {
  if (!isUnknownArray(value)) {
    throw new AdapterInputError("Strands events fixture must be a JSON array.");
  }
  const entries: readonly unknown[] = value;
  const events: unknown[] = [];
  for (const [index, entry] of entries.entries()) {
    const isRecord = typeof entry === "object" && entry !== null;
    const typeValue: unknown = isRecord ? Reflect.get(entry, "type") : undefined;
    if (typeof typeValue !== "string") {
      throw new AdapterInputError(
        `Strands events fixture entry ${String(index)} has no string "type" discriminator.`,
      );
    }
    events.push(entry);
  }
  return events;
}

/**
 * Parses fixture JSON text, converting syntax errors into
 * {@link core.AdapterInputError} with the fixture name attached.
 *
 * @param text - The fixture file contents.
 * @param name - Fixture name for error messages. Default `"fixture"`.
 * @returns The parsed JSON value.
 * @throws {@link core.AdapterInputError} When the text is not valid JSON.
 * @public
 */
export function parseJsonFixture(text: string, name = "fixture"): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new AdapterInputError(`Fixture "${name}" is not valid JSON: ${detail}`, {
      cause: error,
    });
  }
}
