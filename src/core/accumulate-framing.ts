/**
 * Framing accumulation for `accumulateMessage` (SPEC §3.6): terminals,
 * sources, interrupts, data parts, and redaction replacement.
 *
 * @packageDocumentation
 */

import {
  appendPart,
  type AccumulationState,
  type TextBlockAccumulation,
} from "./accumulate-state.js";
import { replaceTextPart } from "./accumulate-text.js";
import type {
  CanonicalEvent,
  DataEvent,
  RunAbortedEvent,
  RunErrorEvent,
  RunFinishedEvent,
} from "./events.js";
import { isJsonObject, toJsonValue } from "./json.js";
import type { CanonicalDataPart, JsonValue } from "./messages.js";
import { makeWarning } from "./warnings.js";

export function handleRedaction(state: AccumulationState, event: DataEvent): void {
  const payload = event.data;
  if (!isJsonObject(payload) || !Object.hasOwn(payload, "replaceContent")) {
    return;
  }
  const replaceContent = payload["replaceContent"];
  if (typeof replaceContent !== "string") {
    return;
  }
  let target: TextBlockAccumulation | undefined;
  for (const block of state.textBlocks.values()) {
    if (block.open) {
      target = block;
    }
  }
  if (target === undefined) {
    for (const block of state.textBlocks.values()) {
      if (block.stepIndex === state.stepIndex) {
        target = block;
      }
    }
  }
  if (target !== undefined) {
    replaceTextPart(state, target, replaceContent);
  }
}

export function handleData(state: AccumulationState, event: DataEvent): void {
  if (event.name === "strands-redaction") {
    handleRedaction(state, event);
  }
  if (event.transient === true) {
    return;
  }
  let data: JsonValue;
  try {
    data = toJsonValue(event.data, {
      circular: "throw",
      onWarning: (warning) => {
        state.warn(warning);
      },
    });
  } catch {
    state.warn(
      makeWarning(
        "json-lossy-conversion",
        `Data event "${event.name}" could not be serialized as JSON; part dropped.`,
      ),
    );
    return;
  }
  const part: CanonicalDataPart = {
    type: "data",
    name: event.name,
    data,
    ...(event.id !== undefined ? { id: event.id } : {}),
  };
  if (event.id !== undefined) {
    const existingIndex = state.parts.findIndex(
      (candidate) =>
        candidate?.type === "data" && candidate.id === event.id && candidate.name === event.name,
    );
    if (existingIndex >= 0) {
      state.parts[existingIndex] = part;
      return;
    }
  }
  appendPart(state, part);
}

export function handleTerminal(
  state: AccumulationState,
  event: RunFinishedEvent | RunErrorEvent | RunAbortedEvent,
): void {
  if (event.type === "run-finished") {
    state.outcome = {
      status: "completed",
      finishReason: event.finishReason,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
    return;
  }
  if (event.type === "run-error") {
    state.outcome = {
      status: "error",
      error: event.error,
      ...(event.usage !== undefined ? { usage: event.usage } : {}),
    };
    return;
  }
  state.outcome = {
    status: "aborted",
    ...(event.usage !== undefined ? { usage: event.usage } : {}),
  };
}

export function handleSource(
  state: AccumulationState,
  event: Extract<CanonicalEvent, { type: "source" }>,
): void {
  if (!state.seenSourceIds.has(event.sourceId)) {
    state.seenSourceIds.add(event.sourceId);
    appendPart(state, { type: "source", sourceId: event.sourceId, source: event.source });
  }
}

export function handleInterruptRequested(
  state: AccumulationState,
  event: Extract<CanonicalEvent, { type: "interrupt-requested" }>,
): void {
  const data: Record<string, JsonValue> = { interruptId: event.interruptId, name: event.name };
  if (event.reason !== undefined) {
    data["reason"] = event.reason;
  }
  if (event.source !== undefined) {
    data["source"] = event.source;
  }
  appendPart(state, { type: "data", name: "strands-interrupt", data, id: event.interruptId });
}
