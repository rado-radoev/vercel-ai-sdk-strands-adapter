/**
 * Per-variant `UIMessageChunk` builders (SPEC §5.6).
 *
 * Each builder returns its exact `UIMessageChunk` variant
 * (`Extract<…, { type: … }>`) built with conditional spreads, so a
 * misspelled or mistyped field fails compilation instead of reaching
 * the wire (QA2-D44). Optional fields are conditionally assigned with
 * named intermediates (`exactOptionalPropertyTypes` discipline,
 * DECISIONS D-R5-5) and only the v6∩v7 chunk subset is emitted: no
 * v7-only fields (`file.filename`, approval `reason`,
 * `text-end.citations`) ever appear.
 *
 * @packageDocumentation
 */

import type { FinishReason, ProviderMetadata, UIMessageChunk } from "ai";

import type { JsonValue } from "../core/messages.js";

/** A UI message chunk in the v6∩v7 subset this adapter emits. */
export type UiChunk = UIMessageChunk;

type ChunkVariant<Type extends UIMessageChunk["type"]> = Extract<UIMessageChunk, { type: Type }>;

/**
 * Builds the `start` chunk.
 *
 * @param messageId - The UI message id for this run.
 * @param messageMetadata - Optional start metadata.
 * @returns The start chunk.
 * @internal
 */
export function startChunk(messageId: string, messageMetadata: unknown): ChunkVariant<"start"> {
  return {
    type: "start",
    messageId,
    ...(messageMetadata !== undefined ? { messageMetadata } : {}),
  };
}

/**
 * Builds the `start-step` chunk.
 *
 * @returns The start-step chunk.
 * @internal
 */
export function startStepChunk(): ChunkVariant<"start-step"> {
  return { type: "start-step" };
}

/**
 * Builds the `finish-step` chunk.
 *
 * @returns The finish-step chunk.
 * @internal
 */
export function finishStepChunk(): ChunkVariant<"finish-step"> {
  return { type: "finish-step" };
}

/**
 * Builds the `finish` chunk.
 *
 * @param finishReason - Normalized AI SDK finish reason.
 * @param messageMetadata - Optional finish metadata.
 * @returns The finish chunk.
 * @internal
 */
export function finishChunk(
  finishReason: FinishReason,
  messageMetadata: unknown,
): ChunkVariant<"finish"> {
  return {
    type: "finish",
    finishReason,
    ...(messageMetadata !== undefined ? { messageMetadata } : {}),
  };
}

/**
 * Builds the `abort` chunk.
 *
 * @param reason - Optional abort reason.
 * @returns The abort chunk.
 * @internal
 */
export function abortChunk(reason: string | undefined): ChunkVariant<"abort"> {
  return {
    type: "abort",
    ...(reason !== undefined ? { reason } : {}),
  };
}

/**
 * Builds the `error` chunk with already-masked text.
 *
 * @param errorText - Client-visible error text.
 * @returns The error chunk.
 * @internal
 */
export function errorChunk(errorText: string): ChunkVariant<"error"> {
  return { type: "error", errorText };
}

/**
 * Builds the `text-start` chunk.
 *
 * @param id - Chunk id (resolved block id).
 * @returns The text-start chunk.
 * @internal
 */
export function textStartChunk(id: string): ChunkVariant<"text-start"> {
  return { type: "text-start", id };
}

/**
 * Builds the `text-delta` chunk.
 *
 * @param id - Chunk id.
 * @param delta - Text fragment.
 * @returns The text-delta chunk.
 * @internal
 */
export function textDeltaChunk(id: string, delta: string): ChunkVariant<"text-delta"> {
  return { type: "text-delta", id, delta };
}

/**
 * Builds the `text-end` chunk.
 *
 * @param id - Chunk id.
 * @returns The text-end chunk.
 * @internal
 */
export function textEndChunk(id: string): ChunkVariant<"text-end"> {
  return { type: "text-end", id };
}

/**
 * Builds the `reasoning-start` chunk.
 *
 * @param id - Chunk id.
 * @returns The reasoning-start chunk.
 * @internal
 */
export function reasoningStartChunk(id: string): ChunkVariant<"reasoning-start"> {
  return { type: "reasoning-start", id };
}

/**
 * Builds the `reasoning-delta` chunk.
 *
 * @param id - Chunk id.
 * @param delta - Reasoning fragment.
 * @returns The reasoning-delta chunk.
 * @internal
 */
export function reasoningDeltaChunk(id: string, delta: string): ChunkVariant<"reasoning-delta"> {
  return { type: "reasoning-delta", id, delta };
}

/**
 * Builds the `reasoning-end` chunk, carrying the §4.5 stash when present.
 *
 * @param id - Chunk id.
 * @param providerMetadata - Stash metadata, when fidelity fields exist.
 * @returns The reasoning-end chunk.
 * @internal
 */
export function reasoningEndChunk(
  id: string,
  providerMetadata: ProviderMetadata | undefined,
): ChunkVariant<"reasoning-end"> {
  return {
    type: "reasoning-end",
    id,
    ...(providerMetadata !== undefined ? { providerMetadata } : {}),
  };
}

/**
 * Builds the `tool-input-start` chunk. Carries the §4.5 stash so the
 * assembled part's `callProviderMetadata` preserves the reasoning
 * signature through input errors (QA2-D21).
 *
 * @param fields - Tool call identity, execution flag, stash.
 * @returns The tool-input-start chunk.
 * @internal
 */
export function toolInputStartChunk(fields: {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly providerExecuted: boolean | undefined;
  readonly dynamic: boolean;
  readonly providerMetadata: ProviderMetadata | undefined;
}): ChunkVariant<"tool-input-start"> {
  return {
    type: "tool-input-start",
    toolCallId: fields.toolCallId,
    toolName: fields.toolName,
    ...(fields.providerExecuted !== undefined ? { providerExecuted: fields.providerExecuted } : {}),
    ...(fields.dynamic ? { dynamic: true } : {}),
    ...(fields.providerMetadata !== undefined ? { providerMetadata: fields.providerMetadata } : {}),
  };
}

/**
 * Builds the `tool-input-delta` chunk.
 *
 * @param toolCallId - Tool call id.
 * @param inputTextDelta - Raw JSON fragment.
 * @returns The tool-input-delta chunk.
 * @internal
 */
export function toolInputDeltaChunk(
  toolCallId: string,
  inputTextDelta: string,
): ChunkVariant<"tool-input-delta"> {
  return { type: "tool-input-delta", toolCallId, inputTextDelta };
}

/**
 * Builds the `tool-input-available` chunk.
 *
 * @param fields - Tool call identity, parsed input, locked execution flag, stash.
 * @returns The tool-input-available chunk.
 * @internal
 */
export function toolInputAvailableChunk(fields: {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: JsonValue;
  readonly providerExecuted: boolean | undefined;
  readonly dynamic: boolean;
  readonly providerMetadata: ProviderMetadata | undefined;
}): ChunkVariant<"tool-input-available"> {
  return {
    type: "tool-input-available",
    toolCallId: fields.toolCallId,
    toolName: fields.toolName,
    input: fields.input,
    ...(fields.providerExecuted !== undefined ? { providerExecuted: fields.providerExecuted } : {}),
    ...(fields.dynamic ? { dynamic: true } : {}),
    ...(fields.providerMetadata !== undefined ? { providerMetadata: fields.providerMetadata } : {}),
  };
}

/**
 * Builds the `tool-input-error` chunk. Carries the §4.5 stash so the
 * errored part keeps its reasoning signature (QA2-D21).
 *
 * @param fields - Tool call identity, best-effort input, error text, stash.
 * @returns The tool-input-error chunk.
 * @internal
 */
export function toolInputErrorChunk(fields: {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly errorText: string;
  readonly providerExecuted: boolean | undefined;
  readonly dynamic: boolean;
  readonly providerMetadata: ProviderMetadata | undefined;
}): ChunkVariant<"tool-input-error"> {
  return {
    type: "tool-input-error",
    toolCallId: fields.toolCallId,
    toolName: fields.toolName,
    input: fields.input,
    errorText: fields.errorText,
    ...(fields.providerExecuted !== undefined ? { providerExecuted: fields.providerExecuted } : {}),
    ...(fields.dynamic ? { dynamic: true } : {}),
    ...(fields.providerMetadata !== undefined ? { providerMetadata: fields.providerMetadata } : {}),
  };
}

/**
 * Builds the `tool-output-available` chunk.
 *
 * @param fields - Tool call id, mapped output, execution flag, preliminary flag.
 * @returns The tool-output-available chunk.
 * @internal
 */
export function toolOutputAvailableChunk(fields: {
  readonly toolCallId: string;
  readonly output: JsonValue;
  readonly providerExecuted: boolean | undefined;
  readonly dynamic: boolean;
  readonly preliminary: boolean;
}): ChunkVariant<"tool-output-available"> {
  return {
    type: "tool-output-available",
    toolCallId: fields.toolCallId,
    output: fields.output,
    ...(fields.providerExecuted !== undefined ? { providerExecuted: fields.providerExecuted } : {}),
    ...(fields.dynamic ? { dynamic: true } : {}),
    ...(fields.preliminary ? { preliminary: true } : {}),
  };
}

/**
 * Builds the `tool-output-error` chunk.
 *
 * @param fields - Tool call id and (possibly masked) error text.
 * @returns The tool-output-error chunk.
 * @internal
 */
export function toolOutputErrorChunk(fields: {
  readonly toolCallId: string;
  readonly errorText: string;
  readonly providerExecuted: boolean | undefined;
  readonly dynamic: boolean;
}): ChunkVariant<"tool-output-error"> {
  return {
    type: "tool-output-error",
    toolCallId: fields.toolCallId,
    errorText: fields.errorText,
    ...(fields.providerExecuted !== undefined ? { providerExecuted: fields.providerExecuted } : {}),
    ...(fields.dynamic ? { dynamic: true } : {}),
  };
}

/**
 * Builds the `tool-output-denied` chunk.
 *
 * @param toolCallId - Tool call id.
 * @returns The tool-output-denied chunk.
 * @internal
 */
export function toolOutputDeniedChunk(toolCallId: string): ChunkVariant<"tool-output-denied"> {
  return { type: "tool-output-denied", toolCallId };
}

/**
 * Builds the `tool-approval-request` chunk.
 *
 * @param approvalId - Approval id.
 * @param toolCallId - Tool call id.
 * @returns The tool-approval-request chunk.
 * @internal
 */
export function toolApprovalRequestChunk(
  approvalId: string,
  toolCallId: string,
): ChunkVariant<"tool-approval-request"> {
  return { type: "tool-approval-request", approvalId, toolCallId };
}

/**
 * Builds the `source-url` chunk.
 *
 * @param sourceId - Source id.
 * @param url - Source URL.
 * @param title - Optional title.
 * @returns The source-url chunk.
 * @internal
 */
export function sourceUrlChunk(
  sourceId: string,
  url: string,
  title: string | undefined,
): ChunkVariant<"source-url"> {
  return {
    type: "source-url",
    sourceId,
    url,
    ...(title !== undefined ? { title } : {}),
  };
}

/**
 * Builds the `source-document` chunk.
 *
 * @param fields - Source identity fields.
 * @returns The source-document chunk.
 * @internal
 */
export function sourceDocumentChunk(fields: {
  readonly sourceId: string;
  readonly mediaType: string;
  readonly title: string;
  readonly filename: string | undefined;
}): ChunkVariant<"source-document"> {
  return {
    type: "source-document",
    sourceId: fields.sourceId,
    mediaType: fields.mediaType,
    title: fields.title,
    ...(fields.filename !== undefined ? { filename: fields.filename } : {}),
  };
}

/**
 * Builds the `file` chunk (filename omitted for the v6 peer floor).
 *
 * @param url - Hosted URL or data URL.
 * @param mediaType - MIME type.
 * @returns The file chunk.
 * @internal
 */
export function fileChunk(url: string, mediaType: string): ChunkVariant<"file"> {
  return { type: "file", url, mediaType };
}

/**
 * Builds a `data-{name}` chunk.
 *
 * @param fields - Validated data name, payload, optional id and transient flag.
 * @returns The data chunk.
 * @internal
 */
export function dataChunk(fields: {
  readonly name: string;
  readonly data: JsonValue;
  readonly id: string | undefined;
  readonly transient: boolean;
}): Extract<UIMessageChunk, { type: `data-${string}` }> {
  return {
    type: `data-${fields.name}`,
    data: fields.data,
    ...(fields.id !== undefined ? { id: fields.id } : {}),
    ...(fields.transient ? { transient: true } : {}),
  };
}
