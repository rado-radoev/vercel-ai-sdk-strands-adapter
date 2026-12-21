/**
 * Properties P7 and P11 (TEST-PLAN §3.6):
 *
 * - P7 abort totality: aborting a random valid stream at a random
 *   event index (including 0 and past the end) always terminates the
 *   chunk stream, runs the upstream `finally` exactly once, emits no
 *   chunk after settlement, and never attributes an `error` chunk to
 *   the abort.
 * - P11 redaction accumulation: a `strands-redaction` data event with
 *   `replaceContent` removes the targeted block's streamed text from
 *   the accumulated message and leaves every other block unchanged
 *   (ADR-024), while the streamed chunks retain the original text.
 *
 * Fixed seeds (gate G9 evidence): P7 = 20261227, P11 = 20261231;
 * 500 runs per property. (P8 lives in
 * `src/agentcore/session-id-property.test.ts`.)
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { canonicalToUIMessageChunks } from "../ai-sdk/chunks.js";
import { accumulateMessage } from "./accumulate.js";
import type { CanonicalEvent } from "./events.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";

const RUNS = 500;

type ChunkRecord = { readonly type: string; readonly [key: string]: unknown };

function asChunk(value: unknown): ChunkRecord {
  return value as ChunkRecord;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(label));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/* ------------------------------------------------------------------ */
/* P7: abort totality                                                  */
/* ------------------------------------------------------------------ */

type StepSpec =
  | { readonly kind: "text"; readonly deltas: readonly string[] }
  | { readonly kind: "tool"; readonly output: string };

const textDeltaArb = fc.constantFrom(
  "",
  "x",
  "hello",
  "😀",
  "\uD83D",
  "\uDE00",
  "x".repeat(10_000),
);

const stepSpecArb: fc.Arbitrary<StepSpec> = fc.oneof(
  fc.record({
    kind: fc.constant("text" as const),
    deltas: fc.array(textDeltaArb, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({ kind: fc.constant("tool" as const), output: textDeltaArb }),
);

function buildValidStream(steps: readonly StepSpec[]): CanonicalEvent[] {
  const factory = createEventFactory();
  const events: CanonicalEvent[] = [factory.runStarted("msg-1")];
  steps.forEach((step, index) => {
    const stepId = `step-${String(index + 1)}`;
    events.push(factory.stepStarted(stepId));
    if (step.kind === "text") {
      const blockId = `txt-${String(index + 1)}`;
      events.push(factory.textStart(blockId));
      for (const delta of step.deltas) {
        events.push(factory.textDelta(blockId, delta));
      }
      events.push(factory.textEnd(blockId));
      events.push(factory.stepFinished("stop"));
      return;
    }
    const toolCallId = `tooluse_${String(index + 1)}`;
    events.push(factory.toolInputStartExecuted(toolCallId, "calc"));
    events.push(factory.toolInputDelta(toolCallId, '{"a":'));
    events.push(factory.toolInputDelta(toolCallId, "1}"));
    events.push(factory.toolInputAvailable(toolCallId, "calc", { a: 1 }));
    events.push(factory.stepFinished("tool-calls"));
    events.push(factory.toolOutputAvailable(toolCallId, [{ type: "text", text: step.output }]));
  });
  events.push(factory.runFinished("stop"));
  return events;
}

async function runAbortCase(
  events: readonly CanonicalEvent[],
  abortIndex: number,
): Promise<{ chunks: ChunkRecord[]; status: string; finallyCount: number }> {
  const controller = new AbortController();
  let finallyCount = 0;
  async function* source(): AsyncGenerator<CanonicalEvent> {
    try {
      for (let index = 0; index < events.length; index += 1) {
        if (index === abortIndex) {
          controller.abort();
        }
        const event = events[index];
        if (event !== undefined) {
          yield event;
        }
      }
      if (abortIndex >= events.length) {
        controller.abort();
      }
    } finally {
      finallyCount += 1;
    }
  }
  const generator = canonicalToUIMessageChunks(source(), {
    signal: controller.signal,
    interruptedFinishReason: "interrupted",
  });
  const collectAll = async (): Promise<{ chunks: ChunkRecord[]; status: string }> => {
    const chunks: ChunkRecord[] = [];
    let result = await generator.next();
    while (result.done !== true) {
      chunks.push(asChunk(result.value));
      result = await generator.next();
    }
    const after = await generator.next();
    expect(after.done, "no chunk is emitted after the stream settles").toBe(true);
    return { chunks, status: result.value.status };
  };
  const { chunks, status } = await withTimeout(
    collectAll(),
    10_000,
    `stream did not terminate (abortIndex=${String(abortIndex)})`,
  );
  return { chunks, status, finallyCount };
}

describe("P7: abort totality", () => {
  it(
    "P7: abort at any event index terminates, runs upstream finally once, and emits no error",
    { timeout: 180_000 },
    async () => {
      const caseArb = fc.array(stepSpecArb, { minLength: 1, maxLength: 3 }).chain((steps) => {
        const events = buildValidStream(steps);
        return fc.record({
          events: fc.constant(events),
          abortIndex: fc.integer({ min: 0, max: events.length + 2 }),
        });
      });
      await fc.assert(
        fc.property(caseArb, async ({ events, abortIndex }) => {
          const { chunks, status, finallyCount } = await runAbortCase(events, abortIndex);
          expect(finallyCount, "upstream finally runs exactly once").toBe(1);
          expect(status).toBe(abortIndex < events.length ? "aborted" : "completed");
          expect(chunks[0]?.type).toBe("start");
          expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
          const finishes = chunks.filter((chunk) => chunk.type === "finish");
          expect(finishes).toHaveLength(1);
          expect(chunks[chunks.length - 1]?.type).toBe("finish");
          expect(finishes[0]?.["finishReason"]).toBe(
            abortIndex < events.length ? "interrupted" : "stop",
          );
        }),
        { seed: 20261227, numRuns: RUNS },
      );
    },
  );

  it(
    "P7: abort during a hanging upstream pull still settles as aborted",
    { timeout: 180_000 },
    async () => {
      const caseArb = fc.array(stepSpecArb, { minLength: 1, maxLength: 3 }).chain((steps) => {
        const events = buildValidStream(steps);
        return fc.record({
          events: fc.constant(events),
          abortIndex: fc.integer({ min: 0, max: events.length - 1 }),
        });
      });
      await fc.assert(
        fc.property(caseArb, async ({ events, abortIndex }) => {
          const controller = new AbortController();
          async function* hangingSource(): AsyncGenerator<CanonicalEvent> {
            for (let index = 0; index < abortIndex; index += 1) {
              const event = events[index];
              if (event !== undefined) {
                yield event;
              }
            }
            controller.abort();
            // Park forever: only the abort race can settle the run.
            await new Promise<void>(() => undefined);
          }
          const generator = canonicalToUIMessageChunks(hangingSource(), {
            signal: controller.signal,
            interruptedFinishReason: "interrupted",
          });
          const collectAll = async (): Promise<{ chunks: ChunkRecord[]; status: string }> => {
            const chunks: ChunkRecord[] = [];
            let result = await generator.next();
            while (result.done !== true) {
              chunks.push(asChunk(result.value));
              result = await generator.next();
            }
            return { chunks, status: result.value.status };
          };
          const { chunks, status } = await withTimeout(
            collectAll(),
            10_000,
            `hanging stream did not terminate (abortIndex=${String(abortIndex)})`,
          );
          expect(status).toBe("aborted");
          expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
          expect(chunks[chunks.length - 1]?.["finishReason"]).toBe("interrupted");
        }),
        { seed: 20261227, numRuns: RUNS },
      );
    },
  );
});

/* ------------------------------------------------------------------ */
/* P11: redaction accumulation                                         */
/* ------------------------------------------------------------------ */

const blockTextArb: fc.Arbitrary<string> = fc
  .array(
    fc
      .integer({ min: 0, max: 35 })
      .map((code) => "abcdefghijklmnopqrstuvwxyz0123456789".charAt(code)),
    { minLength: 1, maxLength: 12 },
  )
  .map((chars) => chars.join(""));

describe("P11: redaction accumulation", () => {
  it(
    "P11: accumulated text never contains the redacted span and other blocks are unchanged",
    { timeout: 180_000 },
    async () => {
      const caseArb = fc
        .array(blockTextArb, { minLength: 1, maxLength: 5 })
        .chain((randomParts) => {
          const texts = randomParts.map(
            (part, index) => `SECRET-${String(index)}-${part}-END-${String(index)}`,
          );
          return fc.record({
            texts: fc.constant(texts),
            targetIndex: fc.integer({ min: 0, max: texts.length - 1 }),
            replacement: fc.constantFrom("[redacted]", "[gone]", ""),
            afterClose: fc.boolean(),
            splitAt: fc.integer({ min: 0, max: 40 }),
          });
        });

      await fc.assert(
        fc.property(caseArb, async ({ texts, targetIndex, replacement, afterClose, splitAt }) => {
          const factory = createEventFactory();
          const events: CanonicalEvent[] = [
            factory.runStarted("msg-1"),
            factory.stepStarted("step-1"),
          ];
          const pushBlock = (index: number, withRedaction: boolean): void => {
            const blockId = `b-${String(index)}`;
            const text = texts[index] ?? "";
            const cut = Math.min(splitAt, text.length);
            events.push(factory.textStart(blockId));
            events.push(factory.textDelta(blockId, text.slice(0, cut)));
            events.push(factory.textDelta(blockId, text.slice(cut)));
            if (withRedaction && !afterClose) {
              events.push(
                factory.data(
                  "strands-redaction",
                  { replaceContent: replacement },
                  { transient: true },
                ),
              );
            }
            events.push(factory.textEnd(blockId));
            if (withRedaction && afterClose) {
              events.push(
                factory.data(
                  "strands-redaction",
                  { replaceContent: replacement },
                  { transient: true },
                ),
              );
            }
          };
          texts.forEach((_, index) => {
            pushBlock(index, index === targetIndex);
          });
          events.push(factory.stepFinished("stop"));
          events.push(factory.runFinished("stop"));

          const span = texts[targetIndex] ?? "";
          const { messages } = await accumulateMessage(iterate(events));
          const accumulatedTexts = messages
            .flatMap((message) => message.parts)
            .filter((part) => part.type === "text")
            .map((part) => part.text);
          // Empty replacement: redaction while the block is open
          // leaves an empty block that text-end drops; redaction
          // after close rewrites the kept part to "" in place.
          const expectedTexts = texts.flatMap((text, index) => {
            if (index !== targetIndex) {
              return [text];
            }
            if (replacement !== "") {
              return [replacement];
            }
            return afterClose ? [""] : [];
          });
          expect(accumulatedTexts).toEqual(expectedTexts);
          expect(accumulatedTexts.join("")).not.toContain(span);

          // Streamed chunks cannot be retracted: the original span
          // remains visible on the wire (F21), only persistence is
          // repaired.
          const chunks: unknown[] = await collect(canonicalToUIMessageChunks(iterate(events)));
          const streamedText = chunks
            .map(asChunk)
            .filter((chunk) => chunk.type === "text-delta")
            .map((chunk) => (typeof chunk["delta"] === "string" ? chunk["delta"] : ""))
            .join("");
          expect(streamedText).toContain(span);
        }),
        { seed: 20261231, numRuns: RUNS },
      );
    },
  );
});
