/**
 * Tool-input finalization for the Strands dialect (SPEC §5.4): the
 * assembled `ToolUseBlock` input is authoritative, fragment divergence
 * warns, and unparseable or oversized input settles on the tool-level
 * error channel.
 *
 * @packageDocumentation
 */

import { ToolInputParseError, ToolInputTooLargeError, serializeError } from "../core/errors.js";
import { isJsonDeepEqual, isJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { EmitDraft } from "./draft.js";
import type { ToolBlockState, TrackedTool } from "./tool-blocks.js";

/** The tracker surface finalization writes through. @internal */
export type ToolFinalizeContext = {
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly maxToolInputBytes: number;
  readonly setToolState: (
    toolCallId: string,
    state: TrackedTool["state"],
    input?: JsonValue,
  ) => void;
};

const textEncoder = new TextEncoder();

/**
 * Parses JSON text, returning undefined for empty or invalid input.
 *
 * @param text - The text to parse.
 * @returns The parsed value, or undefined.
 * @internal
 */
export function tryParseJson(text: string): JsonValue | undefined {
  if (text.length === 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    // JSON.parse can still produce non-JSON values (`1e999` →
    // Infinity); validate before the value enters canonical form
    // (QA2-D40).
    return isJsonValue(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Emits `tool-input-available` for a finalized block, settling
 * oversized input on the error channel instead.
 *
 * @param context - The finalize context.
 * @param block - The tool block being finalized.
 * @param input - The finalized input.
 * @param authoritative - True when the input came from an assembled block.
 * @internal
 */
export function emitToolAvailable(
  context: ToolFinalizeContext,
  block: ToolBlockState,
  input: JsonValue,
  authoritative: boolean,
): void {
  // The cap is terminal in every path (SPEC §5.4): a fragment cap
  // trip settles input-error and no assembled or hook-supplied input
  // resurrects the call (QA1-D13, QA2-D33).
  if (block.capTripped) {
    emitToolInputError(
      context,
      block,
      new ToolInputTooLargeError(
        `Tool input for ${block.toolCallId} exceeded the ${String(context.maxToolInputBytes)}-byte cap.`,
      ),
    );
    return;
  }
  if (textEncoder.encode(JSON.stringify(input)).length > context.maxToolInputBytes) {
    emitToolInputError(
      context,
      block,
      new ToolInputTooLargeError(
        `Tool input for ${block.toolCallId} exceeded the ${String(context.maxToolInputBytes)}-byte cap.`,
      ),
    );
    context.onWarning?.(
      makeWarning(
        "tool-input-truncated",
        `Assembled tool input for ${block.toolCallId} exceeded the byte cap.`,
        "tool-input-error",
      ),
    );
    return;
  }
  context.setToolState(block.toolCallId, "available", input);
  if (block.hidden) {
    return;
  }
  if (authoritative) {
    warnFragmentDivergence(context, block, input);
  }
  context.emit({
    type: "tool-input-available",
    toolCallId: block.toolCallId,
    toolName: block.toolName,
    input,
    providerExecuted: true,
    ...(block.reasoningSignature === undefined
      ? {}
      : { reasoningSignature: block.reasoningSignature }),
  });
}

/**
 * Finalizes a tool block from its fragments alone.
 *
 * @param context - The finalize context.
 * @param block - The open tool block.
 * @internal
 */
export function finalizeToolWithoutAssembled(
  context: ToolFinalizeContext,
  block: ToolBlockState,
): void {
  if (block.capTripped) {
    emitToolInputError(
      context,
      block,
      new ToolInputTooLargeError(
        `Tool input for ${block.toolCallId} exceeded the ${String(context.maxToolInputBytes)}-byte cap.`,
      ),
    );
    return;
  }
  if (block.fragments.trim().length === 0) {
    // Zero-argument tools stream no fragments; an empty accumulation
    // parses as `{}` (SPEC §5.4a, QA2-D33).
    emitToolAvailable(context, block, {}, false);
    return;
  }
  const parsed = tryParseJson(block.fragments);
  if (parsed === undefined) {
    emitToolInputError(
      context,
      block,
      new ToolInputParseError(
        `Tool input fragments for ${block.toolCallId} did not parse as JSON.`,
      ),
    );
    context.onWarning?.(
      makeWarning(
        "tool-input-unparseable",
        `Tool input fragments for ${block.toolCallId} did not parse as JSON.`,
        "tool-input-error",
      ),
    );
    return;
  }
  emitToolAvailable(context, block, parsed, false);
}

/**
 * Emits `tool-input-error` for a block.
 *
 * @param context - The finalize context.
 * @param block - The tool block.
 * @param error - The input error.
 * @internal
 */
export function emitToolInputError(
  context: ToolFinalizeContext,
  block: ToolBlockState,
  error: ToolInputParseError | ToolInputTooLargeError,
): void {
  context.setToolState(block.toolCallId, "input-error");
  if (block.hidden) {
    return;
  }
  context.emit({
    type: "tool-input-error",
    toolCallId: block.toolCallId,
    toolName: block.toolName,
    inputText: block.fragments,
    error: serializeError(error),
  });
}

function warnFragmentDivergence(
  context: ToolFinalizeContext,
  block: ToolBlockState,
  input: JsonValue,
): void {
  if (block.fragments.length === 0) {
    return;
  }
  const parsed = tryParseJson(block.fragments);
  if (parsed === undefined) {
    context.onWarning?.(
      makeWarning(
        "tool-input-unparseable",
        `Streamed tool-input fragments for ${block.toolCallId} did not parse; authoritative input forwarded.`,
        "tool-input-available",
      ),
    );
    return;
  }
  if (!isJsonDeepEqual(parsed, input)) {
    context.onWarning?.(
      makeWarning(
        "tool-input-reconciled",
        `Streamed tool-input fragments for ${block.toolCallId} disagreed with the assembled input; assembled input forwarded.`,
        "tool-input-available",
      ),
    );
  }
}
