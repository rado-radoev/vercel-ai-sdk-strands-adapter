/**
 * Properties P2, P5, P6 (TEST-PLAN §3.6):
 *
 * - P2 tool-JSON split invariance: any JSON value (depth ≤ 4),
 *   serialized and split at arbitrary offsets, forwards verbatim and
 *   parses to the original value.
 * - P5 tool-id non-contamination: 1–6 parallel tool calls with
 *   interleaved fragments and shuffled results never cross inputs or
 *   outputs.
 * - P6 duplicate-suppression: text delivered as deltas + assembled
 *   block + assembled message renders exactly once.
 *
 * Fixed seeds (gate G9 evidence): P2 = 20261222, P5 = 20261225,
 * P6 = 20261226; 500 runs per property.
 */

import * as ai7 from "ai";
import * as ai6 from "ai-v6";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { canonicalToUIMessageChunks } from "../ai-sdk/chunks.js";
import { toReadableStream } from "./bridge.js";
import type { CanonicalEvent } from "./events.js";
import type { JsonValue } from "./messages.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";
import {
  are,
  assistantMsg,
  blockStart,
  blockStop,
  cbe,
  collectCanonical,
  mme,
  msgStart,
  msgStop,
  textBlock,
  textDelta,
  toolDelta,
  toolResult,
  toolStart,
  toolUseBlock,
  tre,
} from "../test-utils/strands-events.js";

const RUNS = 500;

/* ------------------------------------------------------------------ */
/* Oracle plumbing (pattern from src/ai-sdk/oracle.test.ts)            */
/* ------------------------------------------------------------------ */

type OracleMajor = {
  readonly name: string;
  readUIMessageStream(options: {
    stream: ReadableStream<unknown>;
    terminateOnError?: boolean;
    onError?: (error: unknown) => void;
  }): AsyncIterable<unknown>;
};

const majors: readonly OracleMajor[] = [
  { ...(ai7 as unknown as OracleMajor), name: "ai v7.1.16" },
  { ...(ai6 as unknown as OracleMajor), name: "ai v6.0.351" },
];

type ChunkRecord = { readonly type: string; readonly [key: string]: unknown };
type PartRecord = { readonly type: string; readonly [key: string]: unknown };

function asChunk(value: unknown): ChunkRecord {
  return value as ChunkRecord;
}

function chunkString(chunk: ChunkRecord, key: string): string | undefined {
  const value = chunk[key];
  return typeof value === "string" ? value : undefined;
}

async function oracleParts(
  canonical: readonly CanonicalEvent[],
): Promise<{ readonly name: string; readonly parts: PartRecord[] }[]> {
  const results: { name: string; parts: PartRecord[] }[] = [];
  for (const major of majors) {
    const leg = major.name.startsWith("ai v6") ? { interruptedFinishReason: "other" as const } : {};
    const errors: unknown[] = [];
    let message: unknown;
    for await (const snapshot of major.readUIMessageStream({
      stream: toReadableStream(canonicalToUIMessageChunks(iterate(canonical), leg)),
      terminateOnError: true,
      onError: (error) => {
        errors.push(error);
      },
    })) {
      message = snapshot;
    }
    expect(errors, `${major.name}: zero oracle errors`).toEqual([]);
    const parts = (message as { parts: PartRecord[] }).parts;
    results.push({ name: major.name, parts });
  }
  return results;
}

async function collectChunks(canonical: readonly CanonicalEvent[]): Promise<ChunkRecord[]> {
  const chunks: unknown[] = await collect(canonicalToUIMessageChunks(iterate(canonical)));
  return chunks.map(asChunk);
}

/* ------------------------------------------------------------------ */
/* Generators                                                          */
/* ------------------------------------------------------------------ */

const jsonStringArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 24 }),
  fc.constantFrom(
    "",
    "__proto__",
    'quote " and \\ backslash',
    "line\nbreak",
    "😀",
    "\uD83D",
    "\uDE00",
    "e\u0301",
    "x".repeat(10_000),
  ),
);

const jsonNumberArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }).filter((value) => !Object.is(value, -0)),
);

const jsonArb: fc.Arbitrary<JsonValue> = fc.letrec<{ json: JsonValue }>((tie) => ({
  json: fc.oneof(
    { depthSize: "small", maxDepth: 4 },
    fc.constant(null),
    fc.boolean(),
    jsonNumberArb,
    jsonStringArb,
    fc.array(tie("json"), { maxLength: 4 }),
    fc
      .array(fc.tuple(jsonStringArb, tie("json")), { maxLength: 4 })
      .map((entries) => Object.fromEntries(entries) as Record<string, JsonValue>),
    fc.constant<JsonValue>([[[[[[["deep"]]]]]]]),
  ),
})).json;

function splitAt(serialized: string, splits: readonly number[]): string[] {
  const points = [0, ...[...splits].sort((a, b) => a - b), serialized.length];
  const fragments: string[] = [];
  for (let index = 0; index + 1 < points.length; index += 1) {
    fragments.push(serialized.slice(points[index], points[index + 1]));
  }
  return fragments;
}

const toolIdArb = fc.constantFrom("tooluse_1", "__proto__", "");

/* ------------------------------------------------------------------ */
/* P2: tool-JSON split invariance                                      */
/* ------------------------------------------------------------------ */

describe("P2: tool-JSON split invariance", () => {
  it(
    "P2: fragments forward verbatim and the parsed input equals the original value",
    { timeout: 180_000 },
    async () => {
      const caseArb = fc
        .record({ value: jsonArb, toolCallId: toolIdArb })
        .chain(({ value, toolCallId }) => {
          const serialized = JSON.stringify(value);
          return fc.record({
            value: fc.constant(value),
            toolCallId: fc.constant(toolCallId),
            serialized: fc.constant(serialized),
            splits: fc.array(fc.integer({ min: 0, max: serialized.length }), {
              maxLength: 12,
            }),
          });
        });

      await fc.assert(
        fc.property(caseArb, async ({ toolCallId, serialized, splits }) => {
          const fragments = splitAt(serialized, splits);
          const expected = JSON.parse(serialized) as JsonValue;
          const events: unknown[] = [
            msgStart,
            toolStart("calc", toolCallId),
            ...fragments.map((fragment) => toolDelta(fragment)),
            blockStop,
            msgStop("toolUse"),
            tre(toolResult(toolCallId, "success", [textBlock("ok")])),
            msgStart,
            blockStart(),
            textDelta("done"),
            blockStop,
            msgStop("endTurn"),
            mme(assistantMsg([textBlock("done")])),
            are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("done")]) }),
          ];
          const { events: canonical } = await collectCanonical(events);

          const canonicalDeltas = canonical
            .filter((event) => event.type === "tool-input-delta")
            .map((event) => event.inputTextDelta);
          expect(canonicalDeltas).toEqual(fragments.filter((fragment) => fragment !== ""));
          expect(canonicalDeltas.join("")).toBe(serialized);

          const available = canonical.filter((event) => event.type === "tool-input-available");
          expect(available).toHaveLength(1);
          expect(available[0]?.input).toEqual(expected);
          expect(canonical.some((event) => event.type === "tool-input-error")).toBe(false);

          const chunks = await collectChunks(canonical);
          const chunkDeltas = chunks
            .filter((chunk) => chunk.type === "tool-input-delta")
            .map((chunk) => chunkString(chunk, "inputTextDelta") ?? "");
          expect(chunkDeltas).toEqual(canonicalDeltas);
          const availableChunk = chunks.find((chunk) => chunk.type === "tool-input-available");
          expect(availableChunk?.["input"]).toEqual(expected);
          expect(chunks.some((chunk) => chunk.type === "tool-input-error")).toBe(false);

          for (const { name, parts } of await oracleParts(canonical)) {
            const toolPart = parts.find((part) => part.type === "dynamic-tool");
            expect(toolPart?.["toolCallId"], `${name}: tool part id`).toBe(toolCallId);
            expect(toolPart?.["input"], `${name}: tool part input`).toEqual(expected);
            expect(toolPart?.["output"], `${name}: tool part output`).toBe("ok");
          }
        }),
        { seed: 20261222, numRuns: RUNS },
      );
    },
  );
});

/* ------------------------------------------------------------------ */
/* P5: tool-id non-contamination                                       */
/* ------------------------------------------------------------------ */

const ID_POOL = ["__proto__", "tooluse_2", "", "tooluse_4", "tooluse_5", "tooluse_6"] as const;

type CallSpec = {
  readonly value: JsonValue;
  readonly splits: readonly number[];
  readonly output: string;
  readonly weights: readonly number[];
};

const callSpecArb: fc.Arbitrary<CallSpec> = fc
  .record({ value: jsonArb, output: jsonStringArb })
  .chain(({ value, output }) => {
    const serialized = JSON.stringify(value);
    return fc.record({
      value: fc.constant(value),
      output: fc.constant(output),
      splits: fc.array(fc.integer({ min: 0, max: serialized.length }), { maxLength: 4 }),
      weights: fc
        .array(fc.float({ min: 0, max: 1, noNaN: true }), { maxLength: 6 })
        .map((weights) => [...weights].sort((a, b) => a - b)),
    });
  });

function fragmentsFor(spec: CallSpec): string[] {
  return splitAt(JSON.stringify(spec.value), spec.splits).filter((fragment) => fragment !== "");
}

describe("P5: tool-id non-contamination", () => {
  it(
    "P5: interleaved canonical fragments and shuffled outputs stay with their own call",
    { timeout: 180_000 },
    async () => {
      const caseArb = fc.array(callSpecArb, { minLength: 1, maxLength: 6 }).chain((calls) =>
        fc.record({
          calls: fc.constant(calls),
          outputOrder: fc.shuffledSubarray(
            calls.map((_, index) => index),
            { minLength: calls.length, maxLength: calls.length },
          ),
        }),
      );

      await fc.assert(
        fc.property(caseArb, async ({ calls, outputOrder }) => {
          const factory = createEventFactory();
          const events: CanonicalEvent[] = [
            factory.runStarted("msg-1"),
            factory.stepStarted("step-1"),
          ];
          calls.forEach((_, index) => {
            events.push(
              factory.toolInputStartExecuted(
                ID_POOL[index] ?? `tooluse_${String(index)}`,
                `tool-${String(index)}`,
              ),
            );
          });
          const merged: { callIndex: number; fragment: string; weight: number; order: number }[] =
            [];
          calls.forEach((spec, callIndex) => {
            fragmentsFor(spec).forEach((fragment, fragmentIndex) => {
              merged.push({
                callIndex,
                fragment,
                weight: spec.weights[fragmentIndex] ?? fragmentIndex,
                order: fragmentIndex,
              });
            });
          });
          merged.sort(
            (a, b) => a.weight - b.weight || a.callIndex - b.callIndex || a.order - b.order,
          );
          for (const item of merged) {
            events.push(factory.toolInputDelta(ID_POOL[item.callIndex] ?? "", item.fragment));
          }
          calls.forEach((spec, index) => {
            events.push(
              factory.toolInputAvailable(
                ID_POOL[index] ?? "",
                `tool-${String(index)}`,
                JSON.parse(JSON.stringify(spec.value)) as JsonValue,
              ),
            );
          });
          events.push(factory.stepFinished("tool-calls"));
          for (const index of outputOrder) {
            const spec = calls[index];
            events.push(
              factory.toolOutputAvailable(ID_POOL[index] ?? "", [
                { type: "text", text: spec?.output ?? "" },
              ]),
            );
          }
          events.push(factory.stepStarted("step-2"));
          events.push(factory.textStart("txt-1"));
          events.push(factory.textDelta("txt-1", "done"));
          events.push(factory.textEnd("txt-1"));
          events.push(factory.stepFinished("stop"));
          events.push(factory.runFinished("stop"));

          const chunks = await collectChunks(events);
          calls.forEach((spec, index) => {
            const id = ID_POOL[index] ?? "";
            const deltas = chunks
              .filter(
                (chunk) =>
                  chunk.type === "tool-input-delta" && chunkString(chunk, "toolCallId") === id,
              )
              .map((chunk) => chunkString(chunk, "inputTextDelta") ?? "");
            expect(deltas.join(""), `call ${String(index)} fragment concatenation`).toBe(
              JSON.stringify(spec.value),
            );
            const availableChunks = chunks.filter(
              (chunk) =>
                chunk.type === "tool-input-available" && chunkString(chunk, "toolCallId") === id,
            );
            expect(availableChunks, `call ${String(index)} available count`).toHaveLength(1);
            expect(availableChunks[0]?.["input"], `call ${String(index)} input`).toEqual(
              JSON.parse(JSON.stringify(spec.value)) as JsonValue,
            );
            const outputChunks = chunks.filter(
              (chunk) =>
                chunk.type === "tool-output-available" && chunkString(chunk, "toolCallId") === id,
            );
            expect(outputChunks, `call ${String(index)} output count`).toHaveLength(1);
            expect(outputChunks[0]?.["output"], `call ${String(index)} output`).toBe(spec.output);
          });

          for (const { name, parts } of await oracleParts(events)) {
            const toolParts = parts.filter((part) => part.type === "dynamic-tool");
            expect(toolParts, `${name}: tool part count`).toHaveLength(calls.length);
            calls.forEach((spec, index) => {
              const part = toolParts[index];
              expect(part?.["toolCallId"], `${name}: part ${String(index)} id`).toBe(
                ID_POOL[index],
              );
              expect(part?.["input"], `${name}: part ${String(index)} input`).toEqual(
                JSON.parse(JSON.stringify(spec.value)) as JsonValue,
              );
              expect(part?.["output"], `${name}: part ${String(index)} output`).toBe(spec.output);
            });
          }
        }),
        { seed: 20261225, numRuns: RUNS },
      );
    },
  );

  it(
    "P5: Strands sequential tool blocks with shuffled results attach outputs to their own call",
    { timeout: 180_000 },
    async () => {
      const caseArb = fc.array(callSpecArb, { minLength: 1, maxLength: 6 }).chain((calls) =>
        fc.record({
          calls: fc.constant(calls),
          resultOrder: fc.shuffledSubarray(
            calls.map((_, index) => index),
            { minLength: calls.length, maxLength: calls.length },
          ),
        }),
      );

      await fc.assert(
        fc.property(caseArb, async ({ calls, resultOrder }) => {
          const events: unknown[] = [msgStart];
          calls.forEach((spec, index) => {
            const id = ID_POOL[index] ?? "";
            events.push(toolStart(`tool-${String(index)}`, id));
            for (const fragment of fragmentsFor(spec)) {
              events.push(toolDelta(fragment));
            }
            events.push(blockStop);
            events.push(
              cbe(
                toolUseBlock(
                  `tool-${String(index)}`,
                  id,
                  JSON.parse(JSON.stringify(spec.value)) as JsonValue,
                ),
              ),
            );
          });
          events.push(msgStop("toolUse"));
          events.push(
            mme(
              assistantMsg(
                calls.map((spec, index) =>
                  toolUseBlock(
                    `tool-${String(index)}`,
                    ID_POOL[index] ?? "",
                    JSON.parse(JSON.stringify(spec.value)) as JsonValue,
                  ),
                ),
              ),
            ),
          );
          for (const index of resultOrder) {
            const spec = calls[index];
            events.push(
              tre(toolResult(ID_POOL[index] ?? "", "success", [textBlock(spec?.output ?? "")])),
            );
          }
          events.push(msgStart);
          events.push(blockStart());
          events.push(textDelta("done"));
          events.push(blockStop);
          events.push(msgStop("endTurn"));
          events.push(mme(assistantMsg([textBlock("done")])));
          events.push(
            are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("done")]) }),
          );

          const { events: canonical } = await collectCanonical(events);
          calls.forEach((spec, index) => {
            const id = ID_POOL[index] ?? "";
            const available = canonical.flatMap((event) =>
              event.type === "tool-input-available" && event.toolCallId === id ? [event] : [],
            );
            expect(available, `call ${String(index)} canonical available`).toHaveLength(1);
            expect(available[0]?.input, `call ${String(index)} canonical input`).toEqual(
              JSON.parse(JSON.stringify(spec.value)) as JsonValue,
            );
            const outputs = canonical.flatMap((event) =>
              event.type === "tool-output-available" && event.toolCallId === id ? [event] : [],
            );
            expect(outputs, `call ${String(index)} canonical outputs`).toHaveLength(1);
            expect(outputs[0]?.content, `call ${String(index)} canonical content`).toEqual([
              { type: "text", text: spec.output },
            ]);
          });

          for (const { name, parts } of await oracleParts(canonical)) {
            const toolParts = parts.filter((part) => part.type === "dynamic-tool");
            expect(toolParts, `${name}: tool part count`).toHaveLength(calls.length);
            calls.forEach((spec, index) => {
              const part = toolParts[index];
              expect(part?.["toolCallId"], `${name}: part ${String(index)} id`).toBe(
                ID_POOL[index],
              );
              expect(part?.["input"], `${name}: part ${String(index)} input`).toEqual(
                JSON.parse(JSON.stringify(spec.value)) as JsonValue,
              );
              expect(part?.["output"], `${name}: part ${String(index)} output`).toBe(spec.output);
            });
          }
        }),
        { seed: 20261225, numRuns: RUNS },
      );
    },
  );
});

/* ------------------------------------------------------------------ */
/* P6: duplicate-suppression                                           */
/* ------------------------------------------------------------------ */

const p6TextArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.constantFrom(
    "",
    "   ",
    "😀😀",
    "__proto__",
    "héllo 🌍",
    "\uD83D\uDE00",
    "line1\nline2",
    "e\u0301",
    "x".repeat(10_000),
  ),
);

async function assertTextOnce(canonical: readonly CanonicalEvent[], text: string): Promise<void> {
  const canonicalText = canonical
    .filter((event) => event.type === "text-delta")
    .map((event) => event.delta)
    .join("");
  expect(canonicalText).toBe(text);
  expect(canonical.filter((event) => event.type === "text-start").length).toBeLessThanOrEqual(1);

  const chunks = await collectChunks(canonical);
  const chunkText = chunks
    .filter((chunk) => chunk.type === "text-delta")
    .map((chunk) => chunkString(chunk, "delta") ?? "")
    .join("");
  expect(chunkText).toBe(text);
  expect(chunks.filter((chunk) => chunk.type === "text-start")).toHaveLength(text === "" ? 0 : 1);

  for (const { name, parts } of await oracleParts(canonical)) {
    const textParts = parts.filter((part) => part.type === "text");
    expect(textParts, `${name}: text part count`).toHaveLength(text === "" ? 0 : 1);
    expect(textParts.map((part) => part["text"]).join(""), `${name}: final oracle text`).toBe(text);
  }
}

describe("P6: duplicate-suppression", () => {
  it(
    "P6: deltas plus assembled block plus assembled message render the text exactly once",
    { timeout: 180_000 },
    async () => {
      const caseArb = p6TextArb.chain((text) =>
        fc.record({
          text: fc.constant(text),
          splits: fc.array(fc.integer({ min: 0, max: text.length }), { maxLength: 8 }),
        }),
      );
      await fc.assert(
        fc.property(caseArb, async ({ text, splits }) => {
          const deltas = splitAt(text, splits);
          const events: unknown[] = [
            msgStart,
            blockStart(),
            ...deltas.map((delta) => textDelta(delta)),
            blockStop,
            cbe(textBlock(text)),
            msgStop("endTurn"),
            mme(assistantMsg([textBlock(text)])),
            { type: "messageAddedEvent", message: assistantMsg([textBlock(text)]) },
            are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock(text)]) }),
          ];
          const { events: canonical } = await collectCanonical(events);
          await assertTextOnce(canonical, text);
        }),
        { seed: 20261226, numRuns: RUNS },
      );
    },
  );

  it(
    "P6: block-only text (assembled block and message, no deltas) renders exactly once",
    { timeout: 180_000 },
    async () => {
      await fc.assert(
        fc.property(p6TextArb, async (text) => {
          const events: unknown[] = [
            msgStart,
            blockStart(),
            blockStop,
            cbe(textBlock(text)),
            msgStop("endTurn"),
            mme(assistantMsg([textBlock(text)])),
            are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock(text)]) }),
          ];
          const { events: canonical } = await collectCanonical(events);
          await assertTextOnce(canonical, text);
        }),
        { seed: 20261226, numRuns: RUNS },
      );
    },
  );
});
