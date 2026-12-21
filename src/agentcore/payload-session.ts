/**
 * AgentCore session-id derivation and validation (SPEC §6.3). Split
 * from `payload.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import { AdapterConfigurationError } from "../core/errors.js";
import type { CanonicalRunInput, RunContext } from "../core/ports.js";

const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$/;

function fnv1a64Hex(value: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  // Hash UTF-16 code units, not TextEncoder bytes: TextEncoder
  // replaces lone surrogates with U+FFFD, so distinct chat ids
  // differing only in lone surrogates would collide (P8 finding).
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    hash ^= BigInt(unit & 0xff);
    hash = (hash * prime) & mask;
    hash ^= BigInt(unit >> 8);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Derives the AgentCore runtime session id for a chat (SPEC §6.3):
 * sanitized, `chat-` prefixed, always FNV-1a-64 suffixed, always
 * matching `^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$`. Deterministic per
 * chat (warm microVM); server-derived only.
 *
 * @param chatId - The chat id to derive from.
 * @returns The runtime session id (33–256 chars).
 * @public
 */
export function deriveSessionId(chatId: string): string {
  const sanitized = chatId.replace(/[^A-Za-z0-9-_]/g, "-");
  const hash = fnv1a64Hex(chatId);
  // The hash suffix is unconditional (QA2-D50): a sanitized-only form
  // lets a crafted chatId collide with another chat's derived id.
  let candidate = `chat-${sanitized}-${hash}`;
  while (candidate.length < 33) {
    candidate = `${candidate}-${hash}`;
  }
  if (candidate.length > 256) {
    const headLength = 256 - hash.length - 1;
    candidate = `${candidate.slice(0, headLength)}-${hash}`;
  }
  return candidate;
}

/**
 * Validates an explicit session-id override.
 *
 * @param sessionId - The override to validate.
 * @throws {@link AdapterConfigurationError} When the id is not 33–256 chars of the allowed set.
 * @internal
 */
export function assertValidSessionId(sessionId: string): void {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new AdapterConfigurationError(
      "AgentCore sessionId must be 33-256 characters matching ^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$.",
    );
  }
}

/**
 * Derives the run session id when no explicit override applies:
 * from `chatId` when present; a fresh mint for stateless runs; a
 * configuration error for sessionful runs (a fresh session per run
 * would silently defeat session pinning and dedupe, TC-N07b).
 *
 * @param input - Canonical run input.
 * @param context - Per-run context (id generation for stateless mints).
 * @param history - History strategy.
 * @returns The runtime session id.
 * @throws {@link AdapterConfigurationError} For sessionful runs without a chatId.
 * @internal
 */
export function deriveRunSessionId(
  input: CanonicalRunInput,
  context: RunContext,
  history: "stateless" | "sessionful" | undefined,
): string {
  if (input.chatId !== undefined) {
    return deriveSessionId(input.chatId);
  }
  if (history === "sessionful") {
    throw new AdapterConfigurationError(
      "Sessionful AgentCore history requires a chatId (or an explicit sessionId override) to pin the runtime session.",
    );
  }
  return deriveSessionId(context.generateId());
}
