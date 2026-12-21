/**
 * Id minting defaults (SPEC §10.9).
 *
 * Every id the adapter mints goes through an injectable `generateId`
 * function; this module provides the default. Tests inject deterministic
 * counters instead.
 *
 * @packageDocumentation
 */

let fallbackCounter = 0;

function fallbackId(): string {
  fallbackCounter += 1;
  const randomPart = Math.floor(Math.random() * 0xffffffff).toString(16);
  return `id-${fallbackCounter.toString(36)}-${Date.now().toString(36)}-${randomPart}`;
}

function hasRandomUUID(value: unknown): value is { randomUUID(): string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "randomUUID") === "function"
  );
}

/**
 * Default id generator: `crypto.randomUUID` when available, with a
 * counter-based fallback for exotic runtimes without Web Crypto.
 *
 * @returns A fresh id string.
 * @beta
 */
export function defaultGenerateId(): string {
  const cryptoObject: unknown = Reflect.get(globalThis, "crypto");
  if (hasRandomUUID(cryptoObject)) {
    return cryptoObject.randomUUID();
  }
  return fallbackId();
}
