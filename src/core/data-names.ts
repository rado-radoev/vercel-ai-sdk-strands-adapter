/**
 * Canonical data-name rules (SPEC §3.2, ADR-025).
 *
 * Data names are dash form: exactly the suffix after `data-` in the AI SDK
 * part/chunk type. There is no dot-to-dash conversion anywhere (it caused
 * round-trip name drift). Names beginning `strands-` are reserved for the
 * adapter; the registered reserved names are listed in
 * {@link RESERVED_DATA_NAMES}.
 *
 * @packageDocumentation
 */

import { makeWarning, type AdapterWarning } from "./warnings.js";

/**
 * Valid data-name shape.
 *
 * @beta
 */
// eslint-disable-next-line @typescript-eslint/no-inferrable-types -- isolatedDeclarations requires the explicit RegExp annotation
export const DATA_NAME_PATTERN: RegExp = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Data names reserved for the adapter (SPEC §3.2).
 *
 * @beta
 */
export const RESERVED_DATA_NAMES: readonly string[] = [
  "strands-usage",
  "strands-lifecycle",
  "strands-tool-progress",
  "strands-structured-output",
  "strands-citation",
  "strands-redaction",
  "strands-interrupt",
  "strands-interrupt-response",
  "strands-file-location",
  "strands-checkpoint",
  "strands-response",
];

const RESERVED_SET: ReadonlySet<string> = new Set(RESERVED_DATA_NAMES);

/**
 * Checks whether a data name matches the dash-form pattern.
 *
 * @param name - The candidate name.
 * @returns True when the name is valid as-is.
 * @beta
 */
export function isValidDataName(name: string): boolean {
  return DATA_NAME_PATTERN.test(name);
}

/**
 * Checks whether a data name is one of the adapter's registered reserved
 * names.
 *
 * @param name - The candidate name.
 * @returns True when the name is registered as reserved.
 * @beta
 */
export function isReservedDataName(name: string): boolean {
  return RESERVED_SET.has(name);
}

/**
 * Sanitizes a data name by replacing each invalid character with `-` and
 * collapsing repeats (also trimming leading/trailing dashes produced by the
 * replacement).
 *
 * @param name - The raw name.
 * @returns The sanitized name, or `undefined` when nothing valid remains
 * (the caller drops the event/part with a `data-name-invalid` warning).
 * @beta
 */
export function sanitizeDataName(name: string): string | undefined {
  const replaced = name.replace(/[^a-z0-9-]+/g, "-");
  const collapsed = replaced.replace(/-{2,}/g, "-");
  const trimmed = collapsed.replace(/^-+|-+$/g, "");
  if (trimmed === "") {
    return undefined;
  }
  return trimmed;
}

/**
 * Result of validating a data name for emission.
 *
 * @beta
 */
export type DataNameValidation = {
  /** The name to emit, or `undefined` when the event/part must be dropped. */
  readonly name: string | undefined;
  /** Warnings raised while validating (invalid or reserved names). */
  readonly warnings: readonly AdapterWarning[];
};

/**
 * Validates a data name for emission per SPEC §3.2: valid names pass;
 * invalid names are sanitized with a `data-name-invalid` warning (dropped
 * when empty after sanitization); unregistered `strands-*` names are
 * forwarded with a `data-name-reserved` warning.
 *
 * @param name - The raw name.
 * @returns The emission name (or drop signal) plus any warnings.
 * @beta
 */
export function validateDataName(name: string): DataNameValidation {
  if (isValidDataName(name)) {
    if (name.startsWith("strands-") && !isReservedDataName(name)) {
      return {
        name,
        warnings: [
          makeWarning(
            "data-name-reserved",
            `Data name "${name}" uses the reserved "strands-" namespace but is not registered.`,
          ),
        ],
      };
    }
    return { name, warnings: [] };
  }
  const sanitized = sanitizeDataName(name);
  const invalidWarning = makeWarning(
    "data-name-invalid",
    `Data name "${name}" is not valid dash form.`,
  );
  if (sanitized === undefined) {
    return { name: undefined, warnings: [invalidWarning] };
  }
  return { name: sanitized, warnings: [invalidWarning] };
}
