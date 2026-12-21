/**
 * Property P4 (TEST-PLAN §3.6): id-pairing invariant over random event
 * soup. Two legs share the P4 seed:
 *
 * - Canonical soup through the pure translator core: intents always
 *   pair, close every block, and settle exactly one terminal outcome.
 * - Strands soup through the Strands dialect and the chunk layer: the
 *   outbound chunk stream passes BOTH AI SDK oracles (ai v7.1.16 and
 *   ai v6.0.351) with `terminateOnError: true`, chunk ids pair, and
 *   exactly one terminal outcome settles per ADR-021 (`finish` XOR
 *   `error` XOR `abort` + interrupted `finish`).
 *
 * Fixed seeds (gate G9 evidence): P4 = 20261224, 500 runs per leg.
 */

import * as ai7 from "ai";
import * as ai6 from "ai-v6";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { canonicalToUIMessageChunks } from "../../ai-sdk/chunks.js";
import { toReadableStream } from "../bridge.js";
import type { CanonicalEvent } from "../events.js";
import { collect, iterate } from "../../test-utils/events.js";
import {
  amc,
  are,
  assistantMsg,
  atc,
  blockStart,
  blockStop,
  bmc,
  btc,
  cbe,
  citationsDelta,
  collectCanonical,
  interruptEv,
  metadata,
  mme,
  msgStart,
  msgStop,
  reasoningBlock,
  reasoningDelta,
  redaction,
  textBlock,
  textDelta,
  toolDelta,
  toolResult,
  toolStart,
  toolUseBlock,
  tre,
  tsue,
} from "../../test-utils/strands-events.js";
import { foldEvents } from "../../test-utils/translator.js";

const P4_SEED = 20261224;
const P4_RUNS = 500;

/* ------------------------------------------------------------------ */
/* Shared oracle plumbing (pattern from src/ai-sdk/oracle.test.ts)     */
/* ------------------------------------------------------------------ */

type OracleMajor = {
  readonly name: string;
  readUIMessageStream(options: {
    stream: ReadableStream<unknown>;
    terminateOnError?: boolean;
    onError?: (error: unknown) => void;
  }): AsyncIterable<unknown>;
  readonly uiMessageChunkSchema: unknown;
  asSchema(schema: unknown): {
    validate?: (value: unknown) => Promise<{ success: boolean; error?: unknown }>;
  };
  validateUIMessages(options: { messages: unknown[] }): Promise<unknown>;
};

const majors: readonly OracleMajor[] = [
  { ...(ai7 as unknown as OracleMajor), name: "ai v7.1.16" },
  { ...(ai6 as unknown as OracleMajor), name: "ai v6.0.351" },
];

type ChunkRecord = { readonly type: string; readonly [key: string]: unknown };

function asChunk(value: unknown): ChunkRecord {
  return value as ChunkRecord;
}

function chunkString(chunk: ChunkRecord, key: string): string | undefined {
  const value = chunk[key];
  return typeof value === "string" ? value : undefined;
}

async function assertChunkSchema(major: OracleMajor, chunks: readonly unknown[]): Promise<void> {
  const schema = major.asSchema(major.uiMessageChunkSchema);
  for (const chunk of chunks) {
    const result = await schema.validate?.(chunk);
    expect(result?.success, `${major.name} chunk schema: ${JSON.stringify(chunk)}`).toBe(true);
  }
}

async function readOracle(
  major: OracleMajor,
  chunks: readonly unknown[],
  terminateOnError: boolean,
): Promise<{ message: unknown; errors: unknown[] }> {
  const errors: unknown[] = [];
  let message: unknown;
  for await (const snapshot of major.readUIMessageStream({
    stream: toReadableStream(iterate(chunks as CanonicalEvent[])),
    terminateOnError,
    onError: (error) => {
      errors.push(error);
    },
  })) {
    message = snapshot;
  }
  return { message, errors };
}

/**
 * Asserts the ADR-021 terminal accounting and the chunk id-pairing
 * invariant on one outbound chunk stream.
 */
function assertChunkPairing(chunks: readonly unknown[], majorName: string): void {
  const records = chunks.map(asChunk);
  expect(records.length, `${majorName}: chunk stream is non-empty`).toBeGreaterThan(0);
  expect(records[0]?.type, `${majorName}: first chunk is start`).toBe("start");
  expect(
    records.filter((chunk) => chunk.type === "start"),
    `${majorName}: exactly one start chunk`,
  ).toHaveLength(1);

  const openText = new Set<string>();
  const seenText = new Set<string>();
  const openReasoning = new Set<string>();
  const seenReasoning = new Set<string>();
  const toolStates = new Map<string, "input" | "available" | "settled">();
  let stepOpen = false;
  let finishCount = 0;
  let errorCount = 0;
  let abortIndex = -1;
  let finishReason: string | undefined;

  records.forEach((chunk, index) => {
    const label = `${majorName} chunk ${String(index)} (${chunk.type})`;
    switch (chunk.type) {
      case "start-step":
        expect(stepOpen, `${label}: start-step while a step is open`).toBe(false);
        stepOpen = true;
        break;
      case "finish-step":
        expect(stepOpen, `${label}: finish-step without an open step`).toBe(true);
        stepOpen = false;
        break;
      case "text-start": {
        const id = chunkString(chunk, "id") ?? "";
        expect(seenText.has(id), `${label}: duplicate text-start id`).toBe(false);
        seenText.add(id);
        openText.add(id);
        break;
      }
      case "text-delta":
        expect(openText.has(chunkString(chunk, "id") ?? ""), `${label}: delta without start`).toBe(
          true,
        );
        break;
      case "text-end":
        expect(openText.delete(chunkString(chunk, "id") ?? ""), `${label}: end without start`).toBe(
          true,
        );
        break;
      case "reasoning-start": {
        const id = chunkString(chunk, "id") ?? "";
        expect(seenReasoning.has(id), `${label}: duplicate reasoning-start id`).toBe(false);
        seenReasoning.add(id);
        openReasoning.add(id);
        break;
      }
      case "reasoning-delta":
        expect(
          openReasoning.has(chunkString(chunk, "id") ?? ""),
          `${label}: delta without start`,
        ).toBe(true);
        break;
      case "reasoning-end":
        expect(
          openReasoning.delete(chunkString(chunk, "id") ?? ""),
          `${label}: end without start`,
        ).toBe(true);
        break;
      case "tool-input-start": {
        const id = chunkString(chunk, "toolCallId") ?? "";
        const state = toolStates.get(id);
        expect(
          state === undefined || state === "settled",
          `${label}: duplicate tool-input-start while active`,
        ).toBe(true);
        toolStates.set(id, "input");
        break;
      }
      case "tool-input-delta":
        expect(
          toolStates.get(chunkString(chunk, "toolCallId") ?? ""),
          `${label}: tool delta outside input phase`,
        ).toBe("input");
        break;
      case "tool-input-available": {
        const id = chunkString(chunk, "toolCallId") ?? "";
        expect(toolStates.get(id), `${label}: available outside input phase`).toBe("input");
        toolStates.set(id, "available");
        break;
      }
      case "tool-input-error": {
        const id = chunkString(chunk, "toolCallId") ?? "";
        expect(toolStates.get(id), `${label}: input-error outside input phase`).toBe("input");
        toolStates.set(id, "settled");
        break;
      }
      case "tool-output-available":
      case "tool-output-error":
      case "tool-output-denied": {
        const id = chunkString(chunk, "toolCallId") ?? "";
        const state = toolStates.get(id);
        expect(
          state === "input" || state === "available",
          `${label}: output without an active invocation`,
        ).toBe(true);
        if (chunk["preliminary"] !== true) {
          toolStates.set(id, "settled");
        }
        break;
      }
      case "tool-approval-request":
        expect(
          toolStates.get(chunkString(chunk, "toolCallId") ?? ""),
          `${label}: approval request without available input`,
        ).toBe("available");
        break;
      case "abort":
        expect(abortIndex, `${label}: duplicate abort chunk`).toBe(-1);
        abortIndex = index;
        break;
      case "finish":
        finishCount += 1;
        finishReason = chunkString(chunk, "finishReason");
        expect(index, `${label}: finish is the last chunk`).toBe(records.length - 1);
        break;
      case "error":
        errorCount += 1;
        expect(index, `${label}: error is the last chunk`).toBe(records.length - 1);
        break;
      default:
        break;
    }
  });

  expect(openText.size, `${majorName}: every text block closed`).toBe(0);
  expect(openReasoning.size, `${majorName}: every reasoning block closed`).toBe(0);

  // ADR-021: exactly one terminal outcome.
  if (errorCount === 1) {
    expect(finishCount, `${majorName}: error outcome has no finish`).toBe(0);
    expect(abortIndex, `${majorName}: error outcome has no abort`).toBe(-1);
    return;
  }
  expect(errorCount, `${majorName}: at most one error chunk`).toBe(0);
  expect(finishCount, `${majorName}: exactly one finish chunk`).toBe(1);
  if (abortIndex >= 0) {
    expect(abortIndex, `${majorName}: abort immediately precedes finish`).toBe(records.length - 2);
    const expectedReason = majorName.startsWith("ai v6") ? "other" : "interrupted";
    expect(finishReason, `${majorName}: abort finish reason`).toBe(expectedReason);
    return;
  }
  expect(stepOpen, `${majorName}: plain finish leaves no step open`).toBe(false);
}

/* ------------------------------------------------------------------ */
/* Leg 1: canonical soup through the pure translator core              */
/* ------------------------------------------------------------------ */

const blockIdArb = fc.constantFrom("b-1", "b-2", "__proto__", "");
const toolCallIdArb = fc.constantFrom("t-1", "t-2", "__proto__", "");
const deltaArb = fc.constantFrom(
  "",
  "x",
  "hello",
  "😀",
  "\uD83D",
  "\uDE00",
  "__proto__",
  "x".repeat(10_000),
);
const fragmentArb = fc.constantFrom("{}", '{"q":', '"x"}', "", '{"a":5}', "\\uD83D", "garbage");

const serializedError = {
  name: "UpstreamProtocolError",
  code: "upstream-protocol",
  message: "boom",
  retryable: false,
} as const;

function eventArb(sequence: number): fc.Arbitrary<CanonicalEvent> {
  const base = { runId: "run-1", sequence };
  return fc.oneof(
    fc
      .record({ blockId: blockIdArb })
      .map((fields): CanonicalEvent => ({ ...base, type: "text-start", blockId: fields.blockId })),
    fc.record({ blockId: blockIdArb, delta: deltaArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "text-delta",
      blockId: fields.blockId,
      delta: fields.delta,
    })),
    fc
      .record({ blockId: blockIdArb })
      .map((fields): CanonicalEvent => ({ ...base, type: "text-end", blockId: fields.blockId })),
    fc.record({ blockId: blockIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "reasoning-start",
      blockId: fields.blockId,
    })),
    fc.record({ blockId: blockIdArb, delta: deltaArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "reasoning-delta",
      blockId: fields.blockId,
      delta: fields.delta,
    })),
    fc.record({ blockId: blockIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "reasoning-end",
      blockId: fields.blockId,
      signature: "sig-1",
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-input-start",
      toolCallId: fields.toolCallId,
      toolName: "search",
    })),
    fc.record({ toolCallId: toolCallIdArb, delta: fragmentArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-input-delta",
      toolCallId: fields.toolCallId,
      inputTextDelta: fields.delta,
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-input-available",
      toolCallId: fields.toolCallId,
      toolName: "search",
      input: {},
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-input-error",
      toolCallId: fields.toolCallId,
      toolName: "search",
      inputText: "{bad",
      error: { ...serializedError, code: "tool-input-parse" },
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-output-available",
      toolCallId: fields.toolCallId,
      content: [{ type: "text", text: "ok" }],
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-output-error",
      toolCallId: fields.toolCallId,
      errorText: "tool exploded",
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-output-denied",
      toolCallId: fields.toolCallId,
      reason: "denied",
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-progress",
      toolCallId: fields.toolCallId,
      data: { progress: 50 },
    })),
    fc.record({ toolCallId: toolCallIdArb }).map((fields): CanonicalEvent => ({
      ...base,
      type: "tool-approval-requested",
      approvalId: `tool:${fields.toolCallId}:approval`,
      toolCallId: fields.toolCallId,
      interruptId: `tool:${fields.toolCallId}:approval`,
    })),
    fc.constant<CanonicalEvent>({ ...base, type: "step-started", stepId: "s-1" }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "step-finished",
      stepId: "s-1",
      finishReason: "stop",
    }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "step-finished",
      stepId: "s-1",
      finishReason: "tool-calls",
    }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "source",
      sourceId: "src-1",
      source: { kind: "url", url: "https://example.com", title: "Example" },
    }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "file",
      file: { mediaType: "image/png", data: "aGk=" },
    }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "data",
      name: "metrics",
      data: { value: 1 },
    }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "data",
      name: "strands-redaction",
      data: { replaceContent: "[redacted]" },
      transient: true,
    }),
    fc.constant<CanonicalEvent>({
      ...base,
      type: "interrupt-requested",
      interruptId: "int-1",
      name: "approval",
    }),
    fc.constant<CanonicalEvent>({ ...base, type: "raw", dialect: "strands", payload: { x: 1 } }),
    fc.constant<CanonicalEvent>({ ...base, type: "run-error", error: { ...serializedError } }),
    fc.constant<CanonicalEvent>({ ...base, type: "run-aborted" }),
    fc.constant<CanonicalEvent>({ ...base, type: "run-finished", finishReason: "stop" }),
  );
}

const streamArb: fc.Arbitrary<CanonicalEvent[]> = fc
  .array(fc.integer({ min: 0, max: 12 }), { maxLength: 24 })
  .chain((picks) =>
    fc.tuple(...picks.map((_, index) => eventArb(index))).map((events) => [...events]),
  );

function assertIntentPairing(events: readonly CanonicalEvent[]): void {
  const { intents } = foldEvents([
    { runId: "run-1", sequence: 0, type: "run-started", protocolVersion: "1" },
    ...events,
    { runId: "run-1", sequence: 9999, type: "run-finished", finishReason: "stop" },
  ]);
  const openText = new Set<string>();
  const openReasoning = new Set<string>();
  const seenTextStarts = new Set<string>();
  const seenReasoningStarts = new Set<string>();
  let stepOpen = false;
  let terminals = 0;
  let terminalKind: string | undefined;
  for (const intent of intents) {
    if (terminals > 0) {
      throw new Error(`intent ${intent.type} after terminal`);
    }
    switch (intent.type) {
      case "text-start":
        if (seenTextStarts.has(intent.blockId)) {
          throw new Error(`duplicate text start ${intent.blockId}`);
        }
        seenTextStarts.add(intent.blockId);
        openText.add(intent.blockId);
        break;
      case "text-delta":
        if (!openText.has(intent.blockId)) {
          throw new Error(`text delta without start ${intent.blockId}`);
        }
        break;
      case "text-end":
        if (!openText.has(intent.blockId)) {
          throw new Error(`text end without start ${intent.blockId}`);
        }
        openText.delete(intent.blockId);
        break;
      case "reasoning-start":
        if (seenReasoningStarts.has(intent.blockId)) {
          throw new Error(`duplicate reasoning start ${intent.blockId}`);
        }
        seenReasoningStarts.add(intent.blockId);
        openReasoning.add(intent.blockId);
        break;
      case "reasoning-delta":
        if (!openReasoning.has(intent.blockId)) {
          throw new Error(`reasoning delta without start ${intent.blockId}`);
        }
        break;
      case "reasoning-end":
        if (!openReasoning.has(intent.blockId)) {
          throw new Error(`reasoning end without start ${intent.blockId}`);
        }
        openReasoning.delete(intent.blockId);
        break;
      case "run-finished":
      case "run-error":
      case "run-aborted":
        terminals += 1;
        terminalKind = intent.type;
        break;
      case "step-started":
        if (stepOpen) {
          throw new Error("step-started while a step is already open");
        }
        stepOpen = true;
        break;
      case "step-finished":
        if (!stepOpen) {
          throw new Error("step-finished without an open step");
        }
        stepOpen = false;
        break;
      case "run-started":
      case "tool-input-start":
      case "tool-input-delta":
      case "tool-input-available":
      case "tool-input-error":
      case "tool-output-available":
      case "tool-output-error":
      case "tool-output-denied":
      case "tool-approval-requested":
      case "tool-approval-responded":
      case "tool-progress":
      case "source":
      case "file":
      case "interrupt-requested":
      case "data":
      case "raw":
        break;
    }
  }
  expect(terminals).toBe(1);
  expect(openText.size).toBe(0);
  expect(openReasoning.size).toBe(0);
  // Error and abort terminals legitimately leave the step unclosed at
  // intent level (F12/F14 emit no finish-step before error/abort);
  // a finished run must close every step it opened.
  if (terminalKind === "run-finished") {
    expect(stepOpen).toBe(false);
  }
}

/* ------------------------------------------------------------------ */
/* Leg 2: Strands soup through dialect + chunk layer + both oracles    */
/* ------------------------------------------------------------------ */

const soupTextArb = fc.constantFrom(
  "",
  "x",
  "hello",
  "😀",
  "\uD83D",
  "\uDE00",
  "__proto__",
  "a b",
  "x".repeat(10_000),
);
const soupIdArb = fc.constantFrom("tooluse_1", "tooluse_2", "__proto__", "");

const soupEventArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(msgStart),
  fc.constant(blockStart()),
  soupIdArb.map((id) => toolStart("calc", id)),
  soupTextArb.map((text) => textDelta(text)),
  fragmentArb.map((fragment) => toolDelta(fragment)),
  fc.constant(blockStop),
  fc.constantFrom("endTurn", "toolUse", "maxTokens", "checkpoint").map((r) => msgStop(r)),
  soupTextArb.map((text) => cbe(textBlock(text))),
  fc
    .tuple(soupIdArb, fc.jsonValue({ maxDepth: 2 }))
    .map(([id, input]) => cbe(toolUseBlock("calc", id, input))),
  soupTextArb.map((text) => cbe(reasoningBlock({ text, signature: "sig" }))),
  fc.constant(cbe({ futureBlock: { y: 2 } })),
  soupTextArb.map((text) => mme(assistantMsg([textBlock(text)]))),
  fc.constantFrom("endTurn", "cancelled", "interrupt", "checkpoint").map((stopReason) =>
    are({
      stopReason,
      lastMessage: assistantMsg([textBlock("final")]),
      ...(stopReason === "checkpoint"
        ? { checkpoint: { position: "afterTools", cycleIndex: 1 } }
        : {}),
    }),
  ),
  fc.constant(bmc),
  fc.constant(amc()),
  fc.constant(amc({ name: "ModelThrottledError", message: "slow down" })),
  soupIdArb.map((id) => btc({ name: "calc", toolUseId: id, input: {} })),
  soupIdArb.map((id) => atc({ name: "calc", toolUseId: id, input: {} })),
  fc
    .tuple(soupIdArb, fc.constantFrom("success", "error"))
    .map(([id, status]) => tre(toolResult(id, status, [textBlock("out")]))),
  fc.constant(tsue({ type: "toolStreamEvent", data: { progress: 50 } })),
  fc.constant(tsue({ type: "toolStreamEvent", event: { type: "toolStreamEvent", data: "half" } })),
  soupIdArb.map((id) =>
    interruptEv({ id: `tool:${id}:approval`, name: "approval", source: "tool" }),
  ),
  fc.constant(
    citationsDelta(
      [
        {
          location: { type: "web", url: "https://example.com", title: "Example" },
          generatedContent: { text: "found" },
        },
      ],
      [{ text: "found" }],
    ),
  ),
  fc.constant({ type: "modelFutureEvent", payload: { x: 1 } }),
  fc.constant(null),
  fc.constant(42),
  fc.constant("text"),
  fc.constant({ type: 123 }),
  fc.constant(metadata({ inputTokens: 3, outputTokens: 2, totalTokens: 5 })),
  soupTextArb.map((text) => reasoningDelta({ text })),
  fc.constant(reasoningDelta({ signature: "sig" })),
  fc.constant(redaction({ outputRedaction: { replaceContent: "[redacted]" } })),
  fc.constant(redaction({ inputRedaction: { replaceContent: "[redacted input]" } })),
  fc.constant({ __throw: { name: "ModelError", message: "boom" } }),
  fc.constant({ __throw: { name: "MaxTokensError", message: "too long" } }),
);

async function assertSoupRun(soup: readonly unknown[]): Promise<void> {
  const { events: canonical } = await collectCanonical([...soup]);
  for (const major of majors) {
    const leg = major.name.startsWith("ai v6") ? { interruptedFinishReason: "other" as const } : {};
    const chunks: unknown[] = await collect(canonicalToUIMessageChunks(iterate(canonical), leg));
    assertChunkPairing(chunks, major.name);
    await assertChunkSchema(major, chunks);
    const hasError = chunks.some((chunk) => asChunk(chunk).type === "error");
    if (hasError) {
      // The error terminal is legitimate: terminateOnError:true must
      // reject, and the non-terminating read surfaces exactly one
      // masked onError with the partial message retained.
      let rejected = false;
      try {
        await readOracle(major, chunks, true);
      } catch {
        rejected = true;
      }
      expect(rejected, `${major.name}: error stream rejects under terminateOnError`).toBe(true);
      const { message, errors } = await readOracle(major, chunks, false);
      expect(errors, `${major.name}: exactly one oracle error`).toHaveLength(1);
      expect((errors[0] as Error).message).toBe("An error occurred.");
      expect(message, `${major.name}: partial message retained`).toBeDefined();
    } else {
      const { message, errors } = await readOracle(major, chunks, true);
      expect(errors, `${major.name}: zero oracle errors`).toEqual([]);
      expect(message, `${major.name}: final message defined`).toBeDefined();
      await major.validateUIMessages({ messages: [message] });
    }
  }
}

describe("P4: id-pairing invariant over random event soup", () => {
  it("P4: canonical soup intents always pair, terminate exactly once, and close every block", async () => {
    await fc.assert(
      fc.property(streamArb, (events) => {
        assertIntentPairing(events);
      }),
      { seed: P4_SEED, numRuns: P4_RUNS },
    );
  });

  it(
    "P4: Strands soup passes both oracles with terminateOnError and one terminal outcome",
    { timeout: 180_000 },
    async () => {
      await fc.assert(fc.property(fc.array(soupEventArb, { maxLength: 20 }), assertSoupRun), {
        seed: P4_SEED,
        numRuns: P4_RUNS,
      });
    },
  );
});
