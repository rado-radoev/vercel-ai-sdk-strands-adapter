/**
 * AgentCore frame classification (SPEC §6.5).
 *
 * Maps one SSE frame to a normalizer action, first match wins:
 * `event: error` frames, `[DONE]` tolerance, JSON parsing with
 * double-encoding tolerance, Strands events, canonical passthrough,
 * legacy WireEvents, `{text}` shorthand, `{data: X}` recursion (one
 * level), `{error}` objects, and the `raw` fallback.
 *
 * @packageDocumentation
 */

import {
  AdapterConfigurationError,
  UpstreamProtocolError,
  serializeError,
} from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import { isCanonicalEvent } from "../core/event-guards.js";
import type { SerializedAdapterError } from "../core/errors.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { isLegacyWireEvent, type LegacyWireEvent } from "./legacy-guard.js";
import type { SseFrame } from "./sse.js";

/** What the normalizer should do with one frame. */
export type FrameAction =
  | { readonly kind: "error"; readonly error: SerializedAdapterError }
  | { readonly kind: "shorthand"; readonly text: string }
  | { readonly kind: "strands"; readonly value: unknown }
  | { readonly kind: "canonical"; readonly event: CanonicalEvent }
  | { readonly kind: "legacy"; readonly event: LegacyWireEvent }
  | { readonly kind: "raw"; readonly payload: unknown }
  | { readonly kind: "ignore" };

/** Classification result: the action plus warnings raised. */
export type Classification = {
  readonly action: FrameAction;
  readonly warnings: readonly AdapterWarning[];
};

/** Options controlling classification. */
export type ClassifyOptions = {
  readonly strictEnvelopes: boolean;
  readonly isStrandsEvent: ((value: unknown) => boolean) | undefined;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function streamError(detail: string): FrameAction {
  // ADR-045.2: serialized message is fixed adapter text; the upstream
  // detail (truncated) travels in `cause` for server-side observers.
  const truncated = detail.length > 500 ? detail.slice(0, 500) : detail;
  return {
    kind: "error",
    error: serializeError(
      new UpstreamProtocolError("AgentCore stream reported an error.", {
        cause: new Error(truncated),
      }),
    ),
  };
}

function errorDetailFromData(data: string): string {
  try {
    const parsed: unknown = JSON.parse(data);
    if (isRecord(parsed)) {
      // {error_type, message} shapes carry the human detail in message;
      // {error: string} carries it in error. Prefer message when both.
      if (typeof parsed["message"] === "string") {
        return parsed["message"];
      }
      if (typeof parsed["error"] === "string") {
        return parsed["error"];
      }
    }
  } catch {
    // Fall through to the raw text.
  }
  return data;
}

function unknownEnvelope(
  payload: unknown,
  options: ClassifyOptions,
  warnings: AdapterWarning[],
): FrameAction {
  if (options.strictEnvelopes) {
    throw new UpstreamProtocolError("Unknown AgentCore envelope (strict mode).");
  }
  warnings.push(
    makeWarning("unknown-envelope", "Unrecognized AgentCore frame; emitted as raw event."),
  );
  return { kind: "raw", payload };
}

/**
 * Strands TypeScript stream-event discriminators, recognized only to
 * fail loudly when Strands frames arrive without a dialect translator
 * wired (ADR-037): silently completing an empty run would hide a
 * wiring mistake. Recognition is by discriminator name only — no
 * dialect translation logic lives in this layer (FF-1).
 */
const STRANDS_WIRE_TYPES: ReadonlySet<string> = new Set([
  "modelStreamUpdateEvent",
  "contentBlockEvent",
  "modelMessageEvent",
  "toolStreamUpdateEvent",
  "toolResultEvent",
  "beforeInvocationEvent",
  "afterInvocationEvent",
  "beforeModelCallEvent",
  "afterModelCallEvent",
  "beforeToolsEvent",
  "afterToolsEvent",
  "beforeToolCallEvent",
  "afterToolCallEvent",
  "messageAddedEvent",
  "interruptEvent",
  "agentResultEvent",
]);

function missingTranslatorError(): FrameAction {
  return {
    kind: "error",
    error: serializeError(
      new AdapterConfigurationError(
        "Strands stream frames received, but no strandsTranslator is configured. " +
          "Pass strandsTranslator: strandsDialectTranslator from " +
          "'strands-ai-sdk-adapter/strands', or use the pre-wired root agentCoreSource.",
      ),
    ),
  };
}

function classifyStringValue(
  value: string,
  options: ClassifyOptions,
  warnings: AdapterWarning[],
): FrameAction {
  if (value.length === 0) {
    return { kind: "ignore" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return { kind: "shorthand", text: value };
  }
  if (typeof parsed === "object" && parsed !== null) {
    warnings.push(
      makeWarning("double-encoded-payload", "Double-encoded JSON payload decoded once more."),
    );
    if (options.strictEnvelopes) {
      return { kind: "raw", payload: value };
    }
    return classifyValue(parsed, options, warnings, 1);
  }
  return { kind: "shorthand", text: value };
}

function classifyValue(
  value: unknown,
  options: ClassifyOptions,
  warnings: AdapterWarning[],
  depth: number,
): FrameAction {
  if (options.isStrandsEvent?.(value) === true) {
    return { kind: "strands", value };
  }
  if (
    options.isStrandsEvent === undefined &&
    isRecord(value) &&
    typeof value["type"] === "string" &&
    STRANDS_WIRE_TYPES.has(value["type"])
  ) {
    return missingTranslatorError();
  }
  if (isCanonicalEvent(value)) {
    return { kind: "canonical", event: value };
  }
  if (isLegacyWireEvent(value)) {
    return { kind: "legacy", event: value };
  }
  if (!isRecord(value)) {
    return unknownEnvelope(value, options, warnings);
  }
  return classifyRecord(value, options, warnings, depth);
}

function classifyRecord(
  value: Readonly<Record<string, unknown>>,
  options: ClassifyOptions,
  warnings: AdapterWarning[],
  depth: number,
): FrameAction {
  if (typeof value["text"] === "string" && !("type" in value)) {
    return value["text"].length === 0
      ? { kind: "ignore" }
      : { kind: "shorthand", text: value["text"] };
  }
  if ("data" in value && depth === 0) {
    const inner = value["data"];
    if (typeof inner === "string") {
      return classifyStringValue(inner, options, warnings);
    }
    return classifyValue(inner, options, warnings, 1);
  }
  if (typeof value["message"] === "string" && "error_type" in value) {
    return streamError(value["message"]);
  }
  if (typeof value["error"] === "string") {
    return streamError(value["error"]);
  }
  return unknownEnvelope(value, options, warnings);
}

/**
 * Classifies one SSE frame (SPEC §6.5 order).
 *
 * @param frame - The SSE frame.
 * @param options - Strictness and the Strands guard.
 * @returns The action and any warnings.
 * @throws {@link UpstreamProtocolError} For unknown envelopes in strict mode.
 * @internal
 */
export function classifyFrame(frame: SseFrame, options: ClassifyOptions): Classification {
  const warnings: AdapterWarning[] = [];
  if (frame.event === "error") {
    return { action: streamError(errorDetailFromData(frame.data)), warnings };
  }
  if (frame.data.trim() === "[DONE]") {
    warnings.push(
      makeWarning("unknown-envelope", "data: [DONE] is not an AgentCore sentinel; ignored."),
    );
    return { action: { kind: "ignore" }, warnings };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame.data) as unknown;
  } catch {
    return {
      action:
        frame.data.length === 0 ? { kind: "ignore" } : { kind: "shorthand", text: frame.data },
      warnings,
    };
  }
  if (typeof parsed === "string") {
    return { action: classifyStringValue(parsed, options, warnings), warnings };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { action: unknownEnvelope(parsed, options, warnings), warnings };
  }
  return { action: classifyValue(parsed, options, warnings, 0), warnings };
}
