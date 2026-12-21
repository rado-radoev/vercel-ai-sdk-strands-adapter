/**
 * Test-local fake Strands dialect translator implementing the
 * `StrandsDialectPort` seam (SPEC §6.5, FF-1) for E3 tests.
 * Handles the event shapes E3 fixtures use: `modelStreamUpdateEvent`
 * text/tool deltas, `toolResultEvent`, `agentResultEvent`, and
 * `interruptEvent`. The production translator is E2's.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome, StrandsDialectPort } from "../core/ports.js";

type RawRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: RawRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

const STRANDS_TYPES = new Set([
  "modelStreamUpdateEvent",
  "toolResultEvent",
  "agentResultEvent",
  "interruptEvent",
  "beforeInvocationEvent",
  "afterInvocationEvent",
]);

type FakeState = {
  sequence: number;
  currentStep: string;
  textOpen: boolean;
  outcome: RunOutcome;
};

function stamp(state: FakeState, draft: Record<string, unknown>): CanonicalEvent {
  const event: Record<string, unknown> = {
    runId: "strands-run",
    sequence: state.sequence,
    ...draft,
  };
  state.sequence += 1;
  return event as unknown as CanonicalEvent;
}

function textDeltaEvents(state: FakeState, text: string): CanonicalEvent[] {
  const events: CanonicalEvent[] = [];
  if (!state.textOpen) {
    events.push(stamp(state, { type: "text-start", blockId: "txt-1" }));
    state.textOpen = true;
  }
  events.push(stamp(state, { type: "text-delta", blockId: "txt-1", delta: text }));
  return events;
}

function modelDeltaEvents(state: FakeState, delta: RawRecord): CanonicalEvent[] {
  const text = stringField(delta, "text");
  if (text !== undefined) {
    return textDeltaEvents(state, text);
  }
  const toolUse = delta["toolUse"];
  if (isRecord(toolUse)) {
    const input = stringField(toolUse, "input");
    if (input !== undefined) {
      return [
        stamp(state, { type: "tool-input-delta", toolCallId: "tooluse_1", inputTextDelta: input }),
      ];
    }
  }
  return [];
}

function modelStartEvents(state: FakeState, start: RawRecord): CanonicalEvent[] {
  const toolUse = start["toolUse"];
  if (!isRecord(toolUse)) {
    return [];
  }
  return [
    stamp(state, {
      type: "tool-input-start",
      toolCallId: stringField(toolUse, "toolUseId") ?? "tooluse_1",
      toolName: stringField(toolUse, "name") ?? "tool",
      providerExecuted: true,
    }),
  ];
}

function modelUpdateEvents(state: FakeState, event: RawRecord): CanonicalEvent[] {
  const events: CanonicalEvent[] = [];
  const blockDelta = event["contentBlockDelta"];
  if (isRecord(blockDelta) && isRecord(blockDelta["delta"])) {
    events.push(...modelDeltaEvents(state, blockDelta["delta"]));
  }
  const blockStart = event["contentBlockStart"];
  if (isRecord(blockStart) && isRecord(blockStart["start"])) {
    events.push(...modelStartEvents(state, blockStart["start"]));
  }
  if (isRecord(event["contentBlockStop"]) && state.textOpen) {
    events.push(stamp(state, { type: "text-end", blockId: "txt-1" }));
    state.textOpen = false;
  }
  const messageStop = event["messageStop"];
  if (isRecord(messageStop) && stringField(messageStop, "stopReason") === "toolUse") {
    events.push(
      stamp(state, {
        type: "tool-input-available",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        input: { a: 5, b: 3 },
        providerExecuted: true,
      }),
    );
  }
  return events;
}

function toolResultEvents(state: FakeState, result: RawRecord): CanonicalEvent[] {
  const content = Array.isArray(result["content"]) ? result["content"] : [];
  const text = content
    .filter(isRecord)
    .map((block) => stringField(block, "text") ?? "")
    .join("");
  const events: CanonicalEvent[] = [
    stamp(state, {
      type: "tool-output-available",
      toolCallId: stringField(result, "toolUseId") ?? "tooluse_1",
      content: [{ type: "text", text }],
    }),
    stamp(state, { type: "step-finished", stepId: state.currentStep, finishReason: "tool-calls" }),
  ];
  state.currentStep = "step-2";
  events.push(stamp(state, { type: "step-started", stepId: state.currentStep }));
  return events;
}

function applyAgentResult(state: FakeState, raw: RawRecord): void {
  const stopReason = stringField(raw, "stopReason");
  if (stopReason === "cancelled") {
    state.outcome = { status: "aborted" };
    return;
  }
  if (stopReason === "interrupt") {
    state.outcome = { status: "completed", finishReason: "interrupted" };
    return;
  }
  state.outcome = { status: "completed", finishReason: "stop" };
}

function handleRaw(state: FakeState, raw: RawRecord): CanonicalEvent[] {
  const type = stringField(raw, "type");
  if (type === "modelStreamUpdateEvent" && isRecord(raw["event"])) {
    return modelUpdateEvents(state, raw["event"]);
  }
  if (type === "toolResultEvent" && isRecord(raw["result"])) {
    return toolResultEvents(state, raw["result"]);
  }
  if (type === "interruptEvent") {
    state.outcome = { status: "completed", finishReason: "interrupted" };
    return [];
  }
  if (type === "agentResultEvent") {
    applyAgentResult(state, raw);
  }
  return [];
}

function terminalEvents(state: FakeState): CanonicalEvent[] {
  const events: CanonicalEvent[] = [];
  if (state.textOpen) {
    events.push(stamp(state, { type: "text-end", blockId: "txt-1" }));
    state.textOpen = false;
  }
  events.push(
    stamp(state, { type: "step-finished", stepId: state.currentStep, finishReason: "stop" }),
  );
  if (state.outcome.status === "completed") {
    events.push(
      stamp(state, { type: "run-finished", finishReason: state.outcome.finishReason ?? "stop" }),
    );
  } else if (state.outcome.status === "aborted") {
    events.push(stamp(state, { type: "run-aborted" }));
  }
  return events;
}

/**
 * Creates the fake translator with deterministic run id "strands-run".
 *
 * @returns The dialect translator seam implementation.
 */
export function createFakeStrandsTranslator(): StrandsDialectPort {
  return {
    isEvent(value: unknown): boolean {
      return (
        isRecord(value) && typeof value["type"] === "string" && STRANDS_TYPES.has(value["type"])
      );
    },
    async *translate(events: AsyncIterable<unknown>): AsyncGenerator<CanonicalEvent, RunOutcome> {
      const state: FakeState = {
        sequence: 0,
        currentStep: "step-1",
        textOpen: false,
        outcome: { status: "completed", finishReason: "stop" },
      };
      yield stamp(state, { type: "run-started", protocolVersion: "1" });
      yield stamp(state, { type: "step-started", stepId: "step-1" });
      for await (const raw of events) {
        if (isRecord(raw)) {
          yield* handleRaw(state, raw);
        }
      }
      yield* terminalEvents(state);
      return state.outcome;
    },
  };
}
