/**
 * Tool-use block conversion for Strands → canonical history
 * (SPEC §4.4): tool calls become provider-executed canonical
 * tool-call parts; lossy in-process inputs coerce through the JSON
 * channel, with circular inputs recorded as null plus a warning.
 *
 * @packageDocumentation
 */

import { toJsonValue } from "../core/json.js";
import type { CanonicalPart, JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { ClassifiedContentBlock } from "./classify.js";

/**
 * Converts a tool-use block to a canonical tool-call part.
 *
 * @param block - The classified tool-use block.
 * @param toolNames - The run's tool-name registry (updated).
 * @returns The canonical parts.
 * @internal
 */
export function toolUseBlockToParts(
  block: Extract<ClassifiedContentBlock, { kind: "toolUse" }>,
  toolNames: Map<string, string>,
): CanonicalPart[] {
  toolNames.set(block.toolUse.toolUseId, block.toolUse.name);
  return [
    {
      type: "tool-call",
      toolCallId: block.toolUse.toolUseId,
      toolName: block.toolUse.name,
      input: block.toolUse.input,
      providerExecuted: true,
      ...(block.toolUse.reasoningSignature === undefined
        ? {}
        : { reasoningSignature: block.toolUse.reasoningSignature }),
    },
  ];
}

/**
 * Converts a lossy-input tool-use block to a canonical tool-call
 * part, coercing the raw input through the JSON channel.
 *
 * @param block - The classified lossy tool-use block.
 * @param toolNames - The run's tool-name registry (updated).
 * @param onWarning - The warning sink.
 * @returns The canonical parts.
 * @internal
 */
export function lossyToolUseBlockToParts(
  block: Extract<ClassifiedContentBlock, { kind: "toolUseLossyInput" }>,
  toolNames: Map<string, string>,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): CanonicalPart[] {
  let input: JsonValue;
  try {
    input = toJsonValue(block.rawInput, { circular: "throw", onWarning });
  } catch {
    onWarning?.(
      makeWarning(
        "json-lossy-conversion",
        `Tool input for ${block.toolCallId} contained a circular structure; recorded as null in history.`,
        "tool-call",
      ),
    );
    input = null;
  }
  toolNames.set(block.toolCallId, block.name);
  return [
    {
      type: "tool-call",
      toolCallId: block.toolCallId,
      toolName: block.name,
      input,
      providerExecuted: true,
    },
  ];
}
