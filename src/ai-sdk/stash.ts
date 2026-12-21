/**
 * Reasoning fidelity stash (SPEC §4.5).
 *
 * The UI protocol cannot carry reasoning signatures natively, so the AI SDK
 * edge stashes them in `providerMetadata` under the single namespaced key
 * `"strands-ai-sdk-adapter"`. Outbound, `reasoning-end` and
 * `tool-input-available` chunks carry the stash; inbound,
 * `uiMessagesToCanonical` restores the canonical fields from it. All stash
 * values are JSON-safe and contain no secrets.
 *
 * @packageDocumentation
 */

import type { ProviderMetadata } from "ai";

import { isJsonValue } from "../core/json.js";
import type { JsonValue, ReasoningProviderData } from "../core/messages.js";

/** Provider-metadata key under which the adapter stashes reasoning fidelity. */
export const STASH_KEY = "strands-ai-sdk-adapter";

/**
 * The stash payload shape (SPEC §4.5).
 *
 * @internal
 */
export type ReasoningStash = {
  readonly signature?: string | undefined;
  readonly redactedContent?: string | undefined;
  readonly providerData?: ReasoningProviderData | undefined;
  readonly reasoningSignature?: string | undefined;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readProviderData(value: unknown): ReasoningProviderData | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const provider = value["provider"];
  const modelId = value["modelId"];
  const data = value["data"];
  if (typeof provider !== "string" || typeof modelId !== "string" || !isJsonValue(data)) {
    return undefined;
  }
  return { provider, modelId, data };
}

/**
 * Reads the adapter stash out of an unknown `providerMetadata` value.
 * Malformed stashes degrade to an empty stash; signatures are never
 * fabricated.
 *
 * @param metadata - The `providerMetadata` value from a UI part or chunk.
 * @returns The parsed stash (possibly empty).
 * @internal
 */
export function readReasoningStash(metadata: unknown): ReasoningStash {
  if (!isRecord(metadata)) {
    return {};
  }
  const stash = metadata[STASH_KEY];
  if (!isRecord(stash)) {
    return {};
  }
  const signature = stash["signature"];
  const redactedContent = stash["redactedContent"];
  const reasoningSignature = stash["reasoningSignature"];
  const providerData = readProviderData(stash["providerData"]);
  return {
    ...(typeof signature === "string" ? { signature } : {}),
    ...(typeof redactedContent === "string" ? { redactedContent } : {}),
    ...(providerData !== undefined ? { providerData } : {}),
    ...(typeof reasoningSignature === "string" ? { reasoningSignature } : {}),
  };
}

function stashToMetadata(stash: ReasoningStash): ProviderMetadata | undefined {
  const record: Record<string, JsonValue> = {};
  if (stash.signature !== undefined) {
    record["signature"] = stash.signature;
  }
  if (stash.redactedContent !== undefined) {
    record["redactedContent"] = stash.redactedContent;
  }
  if (stash.providerData !== undefined) {
    record["providerData"] = {
      provider: stash.providerData.provider,
      modelId: stash.providerData.modelId,
      data: stash.providerData.data,
    };
  }
  if (stash.reasoningSignature !== undefined) {
    record["reasoningSignature"] = stash.reasoningSignature;
  }
  if (Object.keys(record).length === 0) {
    return undefined;
  }
  const metadata: ProviderMetadata = { [STASH_KEY]: record };
  return metadata;
}

/**
 * Builds the `providerMetadata` stash for a `reasoning-end` chunk or a
 * reasoning UI part, or `undefined` when no fidelity fields are present.
 *
 * @param fields - The canonical reasoning fidelity fields.
 * @returns Provider metadata carrying the stash, or undefined.
 * @internal
 */
export function buildReasoningStashMetadata(fields: {
  readonly signature?: string | undefined;
  readonly redactedContent?: string | undefined;
  readonly providerData?: ReasoningProviderData | undefined;
}): ProviderMetadata | undefined {
  return stashToMetadata({
    ...(fields.signature !== undefined ? { signature: fields.signature } : {}),
    ...(fields.redactedContent !== undefined ? { redactedContent: fields.redactedContent } : {}),
    ...(fields.providerData !== undefined ? { providerData: fields.providerData } : {}),
  });
}

/**
 * Builds the `providerMetadata` stash carrying a tool call's
 * `reasoningSignature` (SPEC §4.5), or `undefined` when absent.
 *
 * @param reasoningSignature - The tool call's reasoning signature.
 * @returns Provider metadata carrying the stash, or undefined.
 * @internal
 */
export function buildToolStashMetadata(
  reasoningSignature: string | undefined,
): ProviderMetadata | undefined {
  if (reasoningSignature === undefined) {
    return undefined;
  }
  return stashToMetadata({ reasoningSignature });
}

/**
 * Best-effort parse of accumulated tool input text for error chunks.
 *
 * @internal
 */
export function parseInputText(inputText: string): unknown {
  try {
    return JSON.parse(inputText) as unknown;
  } catch {
    return inputText;
  }
}
