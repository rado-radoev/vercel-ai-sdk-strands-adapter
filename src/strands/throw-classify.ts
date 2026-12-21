/**
 * Classification of values thrown by a Strands event stream (SPEC
 * §5.2): abort-shaped failures settle as aborts, max-tokens-shaped as
 * length finishes, interrupt-shaped as interrupted finishes, model
 * errors as upstream-protocol errors, and everything else as
 * upstream-transport errors.
 *
 * @packageDocumentation
 */

import { UpstreamProtocolError, UpstreamTransportError } from "../core/errors.js";
import { isRecord, readErrorMessage, readString } from "./guards.js";

function errorNameOf(error: unknown): string {
  if (error instanceof Error) {
    return error.name;
  }
  if (isRecord(error)) {
    return readString(error, "name") ?? "";
  }
  return "";
}

/**
 * Whether a thrown value is shaped like the SDK's `MaxTokensError`:
 * the name matches **and** a `partialMessage` payload is present
 * (SPEC §5.2; a bare name match is not enough, QA2-D49).
 *
 * @param error - The thrown value.
 * @returns True when max-tokens-shaped.
 * @internal
 */
export function isMaxTokensShaped(error: unknown): boolean {
  if (!/maxtokens/i.test(errorNameOf(error))) {
    return false;
  }
  return maxTokensPartialMessage(error) !== undefined;
}

/**
 * Reads the `partialMessage` payload of a max-tokens-shaped throw.
 *
 * @param error - The thrown value.
 * @returns The partial message value, or undefined when absent.
 * @internal
 */
export function maxTokensPartialMessage(error: unknown): unknown {
  if (error instanceof Error) {
    const partial: unknown = Reflect.get(error, "partialMessage");
    return partial === null ? undefined : partial;
  }
  if (isRecord(error)) {
    const partial: unknown = error["partialMessage"];
    return partial === null ? undefined : partial;
  }
  return undefined;
}

/**
 * Whether a thrown value is shaped like the SDK's `InterruptError`.
 *
 * @param error - The thrown value.
 * @returns True when interrupt-shaped.
 * @internal
 */
export function isInterruptShaped(error: unknown): boolean {
  if (/interrupt/i.test(errorNameOf(error))) {
    return true;
  }
  return isRecord(error) && Array.isArray(error["interrupts"]);
}

/**
 * Classifies a thrown stream failure into the adapter error hierarchy.
 *
 * @param error - The thrown value.
 * @returns The classified error (cause preserved).
 * @internal
 */
export function classifyThrown(error: unknown): Error {
  const name = errorNameOf(error);
  const message = readErrorMessage(error) ?? "The Strands agent stream failed.";
  if (/model|throttl|validation|accessdenied|serviceunavailable|internalserver/i.test(name)) {
    return new UpstreamProtocolError(message, { cause: error });
  }
  return new UpstreamTransportError(message, { cause: error });
}
