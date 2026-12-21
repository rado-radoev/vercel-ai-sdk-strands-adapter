/**
 * Canonical messages → structural Strands wire data (SPEC §10.5).
 *
 * The result is plain `MessageData[]` data, not SDK `Message`
 * instances: the SDK accepts the data form for both `stream()`
 * input and constructor seeding (ADR-047), so this module needs no
 * runtime SDK import.
 *
 * @packageDocumentation
 */

import type { CanonicalMessage } from "../core/messages.js";
import {
  canonicalToStrandsMessages,
  type CanonicalToStrandsOptions,
} from "../strands/messages-in.js";
import type { StrandsMessageData } from "../strands/types.js";

/**
 * The structural form of a canonical history, ready to pass to an
 * SDK `Agent` as `MessageData[]` (stream input or constructor
 * `messages` seed).
 *
 * @beta
 */
export type StrandsSdkMessagesResult = {
  /** History in SDK wire form, ready to pass to an `Agent`. */
  readonly messages: readonly StrandsMessageData[];
  /** System prompt extracted from system messages, when any were present. */
  readonly systemPrompt?: string | undefined;
};

/**
 * Converts canonical history to structural Strands wire data,
 * extracting system messages into `systemPrompt` (pass it as the
 * agent's `systemPrompt` constructor option, or let
 * `toStrandsAgentLike` apply the per-run prompt). Conversion rules
 * and failure modes match {@link canonicalToStrandsMessages}.
 *
 * @param messages - The canonical history.
 * @param options - Warning sink, media policy, and size cap.
 * @returns The wire messages and extracted system prompt.
 * @beta
 */
export function toStrandsSdkMessages(
  messages: readonly CanonicalMessage[],
  options?: CanonicalToStrandsOptions,
): StrandsSdkMessagesResult {
  const converted = canonicalToStrandsMessages(messages, options);
  return converted.systemPrompt === undefined
    ? { messages: converted.messages }
    : { messages: converted.messages, systemPrompt: converted.systemPrompt };
}
