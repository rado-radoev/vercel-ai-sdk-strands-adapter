/**
 * Legacy WireEvent value mapping helpers (SPEC §6.5.2): tool-output
 * content conversion, stop-reason mapping, and usage mapping. Split
 * from `legacy-wire.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type { TokenUsage } from "../core/events.js";
import { isJsonValue, toJsonValue } from "../core/json.js";
import type { CanonicalToolResultContent, JsonValue } from "../core/messages.js";
import { isRecord } from "./legacy-guard.js";
import type { LegacyTerminal } from "./legacy-wire.js";

function isDescriptor(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (value["type"] === "text") {
    return keys.length === 2 && typeof value["text"] === "string";
  }
  if (value["type"] === "json") {
    return keys.length === 2 && "value" in value && isJsonValue(value["value"]);
  }
  if (value["type"] === "file" && typeof value["mediaType"] === "string") {
    return keys.every(
      (key) =>
        key === "type" ||
        key === "mediaType" ||
        ((key === "url" || key === "data" || key === "filename") && typeof value[key] === "string"),
    );
  }
  return false;
}

function descriptorToContent(value: unknown): CanonicalToolResultContent {
  const record = value as Readonly<Record<string, unknown>>;
  if (record["type"] === "text") {
    return { type: "text", text: record["text"] as string };
  }
  if (record["type"] === "json") {
    return { type: "json", value: record["value"] as JsonValue };
  }
  return {
    type: "file",
    file: {
      mediaType: record["mediaType"] as string,
      ...(typeof record["url"] === "string" ? { url: record["url"] } : {}),
      ...(typeof record["data"] === "string" ? { data: record["data"] } : {}),
      ...(typeof record["filename"] === "string" ? { filename: record["filename"] } : {}),
    },
  };
}

export function legacyOutputToContent(output: unknown): CanonicalToolResultContent[] {
  if (output === undefined) {
    return [];
  }
  if (typeof output === "string") {
    return [{ type: "text", text: output }];
  }
  if (Array.isArray(output)) {
    if (output.length === 0) {
      return [];
    }
    if (output.every((item) => isDescriptor(item))) {
      return output.map((item) => descriptorToContent(item));
    }
    return [{ type: "json", value: toJsonValue(output) }];
  }
  return [{ type: "json", value: toJsonValue(output) }];
}

/**
 * Maps a legacy `done` stop reason with the amended SPEC §5.3 table:
 * `endTurn` → `stop`, `maxTokens` → `length`, `toolUse` →
 * `tool-calls`, `contentFiltered`/`refusal` → `content-filter`,
 * `interrupt`/`checkpoint` → `interrupted`, `cancelled` → aborted,
 * `limitStructuredOutputAttempts` → `error`, `pauseTurn`/unknown →
 * `other`. An absent stop reason is a plain end of turn (`stop`).
 */
export function mapStopReason(stopReason: unknown): LegacyTerminal {
  switch (stopReason) {
    case undefined:
    case "endTurn":
      return { kind: "finished", finishReason: "stop" };
    case "maxTokens":
      return { kind: "finished", finishReason: "length" };
    case "contentFiltered":
    case "refusal":
      return { kind: "finished", finishReason: "content-filter" };
    case "toolUse":
      return { kind: "finished", finishReason: "tool-calls" };
    case "interrupt":
    case "checkpoint":
      return { kind: "finished", finishReason: "interrupted" };
    case "limitStructuredOutputAttempts":
      return { kind: "finished", finishReason: "error" };
    case "cancelled":
      return { kind: "aborted" };
    default:
      return { kind: "finished", finishReason: "other" };
  }
}

export function mapUsage(usage: Readonly<Record<string, unknown>>): TokenUsage {
  const result: Record<string, number> = {};
  for (const key of [
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "cacheReadInputTokens",
    "cacheWriteInputTokens",
    "reasoningTokens",
  ]) {
    const value = usage[key];
    if (typeof value === "number") {
      result[key] = value;
    }
  }
  return result;
}
