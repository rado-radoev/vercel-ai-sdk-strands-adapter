/**
 * Transform composition tests (TEST-PLAN §3.5 TC-W) plus property
 * P10 (TEST-PLAN §3.6): sequence gaplessness after transforms.
 *
 * Fixed seeds (gate G9 evidence): P10 = 20261230, 500 runs.
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fromReadableStream, toReadableStream } from "./bridge.js";
import type { CanonicalEvent } from "./events.js";
import type { CanonicalRunInput } from "./ports.js";
import {
  composeTransforms,
  mapEvents,
  restampSequences,
  toTransformStream,
  type TransformContext,
} from "./transforms.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";

function makeContext(): TransformContext {
  const input: CanonicalRunInput = {
    messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
    turn: { kind: "submit" },
  };
  return {
    runId: "run-1",
    signal: new AbortController().signal,
    input,
    warn: () => undefined,
  };
}

describe("composeTransforms", () => {
  it("TC-W01: applies transforms in array order", async () => {
    const factory = createEventFactory();
    const append = (suffix: string) =>
      mapEvents((event) => {
        if (event.type !== "text-delta") {
          return event;
        }
        return { ...event, delta: event.delta + suffix };
      });
    const composed = composeTransforms([append("-a"), append("-b")]);
    const results = await collect(
      composed(iterate([factory.textDelta("b-1", "x")]), makeContext()),
    );
    expect(results[0]?.type).toBe("text-delta");
    const first = results[0];
    if (first?.type === "text-delta") {
      expect(first.delta).toBe("x-a-b");
    }
  });

  it("TC-W02: factories are resolved per run, state never shared", async () => {
    const factory = createEventFactory();
    let resolutions = 0;
    const countingFactory = {
      create: (): ReturnType<typeof mapEvents> => {
        resolutions += 1;
        let seen = 0;
        return mapEvents((event) => {
          seen += 1;
          return { ...event, sequence: seen };
        });
      },
    };
    const composed = composeTransforms([countingFactory]);
    const first = await collect(composed(iterate([factory.textDelta("b", "x")]), makeContext()));
    const second = await collect(composed(iterate([factory.textDelta("b", "y")]), makeContext()));
    expect(resolutions).toBe(2);
    expect(first[0]?.sequence).toBe(1);
    expect(second[0]?.sequence).toBe(1);
  });

  it("TC-W04: empty composition is identity", async () => {
    const factory = createEventFactory();
    const events = [factory.runStarted(), factory.textDelta("b", "x"), factory.runFinished()];
    const results = await collect(composeTransforms([])(iterate(events), makeContext()));
    expect(results).toEqual(events);
  });
});

describe("mapEvents", () => {
  it("TC-W09: drops on undefined and fans out arrays", async () => {
    const factory = createEventFactory();
    const transform = mapEvents((event) => {
      if (event.type === "text-delta" && event.delta === "drop") {
        return undefined;
      }
      if (event.type === "text-delta") {
        return [event, event];
      }
      return event;
    });
    const results = await collect(
      transform(
        iterate([
          factory.textDelta("b", "keep"),
          factory.textDelta("b", "drop"),
          factory.runFinished(),
        ]),
        makeContext(),
      ),
    );
    expect(results.map((event) => event.type)).toEqual([
      "text-delta",
      "text-delta",
      "run-finished",
    ]);
  });
});

describe("restampSequences", () => {
  it("TC-W11: re-stamps gaplessly from 0 without mutating inputs", async () => {
    const factory = createEventFactory();
    const events: CanonicalEvent[] = [
      { ...factory.textDelta("b", "a"), sequence: 40 },
      { ...factory.textDelta("b", "b"), sequence: 7 },
      { ...factory.runFinished(), sequence: 99 },
    ];
    const results = await collect(restampSequences(iterate(events)));
    expect(results.map((event) => event.sequence)).toEqual([0, 1, 2]);
    expect(events[0]?.sequence).toBe(40);
  });

  it("P10: sequence gaplessness after random transform pipelines", async () => {
    type EventSpec = {
      readonly kind: string;
      readonly sequence: number;
      readonly delta: string;
    };
    type OpSpec = {
      readonly kind: "drop" | "duplicate" | "map-delta" | "synthesize";
      readonly target: string;
      readonly suffix: string;
    };
    type ModelEvent = { readonly type: string; readonly delta?: string };

    const eventSpecArb: fc.Arbitrary<EventSpec> = fc.record({
      kind: fc.constantFrom(
        "run-started",
        "step-started",
        "text-start",
        "text-delta",
        "text-end",
        "tool-input-available",
        "tool-output-available",
        "data",
        "run-finished",
      ),
      sequence: fc.oneof(
        fc.integer({ min: -100, max: 1000 }),
        fc.constant(2 ** 53),
        fc.constant(0),
      ),
      delta: fc.constantFrom("", "x", "hello", "😀"),
    });
    const opArb: fc.Arbitrary<OpSpec> = fc.record({
      kind: fc.constantFrom("drop", "duplicate", "map-delta", "synthesize"),
      target: fc.constantFrom("text-delta", "data", "step-started", "tool-output-available"),
      suffix: fc.constantFrom("-a", "-b", ""),
    });

    const buildEvent = (spec: EventSpec): CanonicalEvent => {
      const factory = createEventFactory();
      let event: CanonicalEvent;
      switch (spec.kind) {
        case "run-started":
          event = factory.runStarted("msg-1");
          break;
        case "step-started":
          event = factory.stepStarted("step-1");
          break;
        case "text-start":
          event = factory.textStart("b-1");
          break;
        case "text-end":
          event = factory.textEnd("b-1");
          break;
        case "tool-input-available":
          event = factory.toolInputAvailable("t-1", "calc", { a: 1 });
          break;
        case "tool-output-available":
          event = factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]);
          break;
        case "data":
          event = factory.data("metrics", { value: 1 });
          break;
        case "run-finished":
          event = factory.runFinished("stop");
          break;
        default:
          event = factory.textDelta("b-1", spec.delta);
          break;
      }
      return { ...event, sequence: spec.sequence };
    };

    const syntheticData = (): CanonicalEvent => ({
      runId: "run-1",
      sequence: 9999,
      type: "data",
      name: "metrics",
      data: { synthetic: true },
    });

    const toTransform = (op: OpSpec): ReturnType<typeof mapEvents> =>
      mapEvents((event) => {
        switch (op.kind) {
          case "drop":
            return event.type === op.target ? undefined : event;
          case "duplicate":
            return event.type === op.target ? [event, event] : event;
          case "synthesize":
            return event.type === op.target ? [event, syntheticData()] : event;
          case "map-delta":
            return event.type === "text-delta"
              ? { ...event, delta: event.delta + op.suffix }
              : event;
        }
      });

    const simulate = (events: readonly ModelEvent[], ops: readonly OpSpec[]): ModelEvent[] => {
      let current = [...events];
      for (const op of ops) {
        const next: ModelEvent[] = [];
        for (const event of current) {
          switch (op.kind) {
            case "drop":
              if (event.type !== op.target) {
                next.push(event);
              }
              break;
            case "duplicate":
              next.push(event);
              if (event.type === op.target) {
                next.push(event);
              }
              break;
            case "synthesize":
              next.push(event);
              if (event.type === op.target) {
                next.push({ type: "data" });
              }
              break;
            case "map-delta":
              next.push(
                event.type === "text-delta"
                  ? { type: event.type, delta: (event.delta ?? "") + op.suffix }
                  : event,
              );
              break;
          }
        }
        current = next;
      }
      return current;
    };

    await fc.assert(
      fc.property(
        fc.array(eventSpecArb, { maxLength: 16 }),
        fc.array(opArb, { maxLength: 4 }),
        async (specs, ops) => {
          const events = specs.map(buildEvent);
          const inputSequences = events.map((event) => event.sequence);
          const composed = composeTransforms(ops.map(toTransform));
          const results = await collect(restampSequences(composed(iterate(events), makeContext())));
          const expected = simulate(
            specs.map((spec) => ({
              type: spec.kind,
              ...(spec.kind === "text-delta" ? { delta: spec.delta } : {}),
            })),
            ops,
          );
          expect(results.map((event) => event.sequence)).toEqual(results.map((_, index) => index));
          expect(results.every((event) => event.runId === "run-1")).toBe(true);
          expect(results.map((event) => event.type)).toEqual(expected.map((event) => event.type));
          const resultDeltas = results
            .filter((event) => event.type === "text-delta")
            .map((event) => event.delta);
          const expectedDeltas = expected
            .filter((event) => event.type === "text-delta")
            .map((event) => event.delta ?? "");
          expect(resultDeltas).toEqual(expectedDeltas);
          expect(events.map((event) => event.sequence)).toEqual(inputSequences);
        },
      ),
      { seed: 20261230, numRuns: 500 },
    );
  });
});

describe("composeTransforms factory form and freezing (QA2-D50, ADR-045.5)", () => {
  it("a rest-parameter transform is treated as a transform, never a factory", async () => {
    const factory = createEventFactory();
    const restTransform = (
      ...args: [AsyncIterable<CanonicalEvent>, TransformContext]
    ): AsyncIterable<CanonicalEvent> => args[0];
    const results = await collect(
      composeTransforms([restTransform])(iterate([factory.runFinished()]), makeContext()),
    );
    expect(results.map((event) => event.type)).toEqual(["run-finished"]);
  });

  it("events are shallow-frozen before transforms observe them", async () => {
    const factory = createEventFactory();
    const frozenSeen: boolean[] = [];
    const probe = mapEvents((event) => {
      frozenSeen.push(Object.isFrozen(event));
      return event;
    });
    await collect(
      composeTransforms([probe])(iterate([factory.textDelta("b", "x")]), makeContext()),
    );
    expect(frozenSeen).toEqual([true]);
  });

  it("mapEvents settles promptly on abort during a hanging pull", async () => {
    const controller = new AbortController();
    const context = { ...makeContext(), signal: controller.signal };
    let returned = false;
    const hanging: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<CanonicalEvent>>(() => undefined),
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const collecting = collect(mapEvents((event) => event)(hanging, context));
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await expect(collecting).resolves.toEqual([]);
    expect(returned).toBe(true);
  });
});

describe("toTransformStream", () => {
  it("slow close delivers the transform tail (QA2 V7)", async () => {
    const factory = createEventFactory();
    const tailTransform = async function* (
      events: AsyncIterable<CanonicalEvent>,
    ): AsyncGenerator<CanonicalEvent> {
      for await (const event of events) {
        yield event;
      }
      // Tail emitted only after input ends: flush must await it.
      yield factory.textDelta("tail", "tail");
    };
    const stream = toTransformStream(tailTransform, makeContext());
    const source = toReadableStream(iterate([factory.textDelta("b", "a")]));
    const results = await collect(fromReadableStream(source.pipeThrough(stream)));
    const deltas = results
      .filter((event) => event.type === "text-delta")
      .map((event) => event.delta);
    expect(deltas).toEqual(["a", "tail"]);
  });

  it("immediate close delivers every queued output (QA2 V7)", async () => {
    const factory = createEventFactory();
    const stream = toTransformStream(
      mapEvents((event) => event),
      makeContext(),
    );
    const writer = stream.writable.getWriter();
    const reading = collect(fromReadableStream(stream.readable));
    const writes = [
      writer.write(factory.textDelta("b", "a")),
      writer.write(factory.textDelta("b", "b")),
      writer.write(factory.runFinished()),
    ];
    await writer.close();
    await Promise.all(writes);
    const results = await reading;
    expect(results.map((event) => event.type)).toEqual([
      "text-delta",
      "text-delta",
      "run-finished",
    ]);
  });

  it("cancel returns the transform iterator (QA2 V7)", async () => {
    const factory = createEventFactory();
    let returned = false;
    const hangingTransform = (
      events: AsyncIterable<CanonicalEvent>,
    ): AsyncIterable<CanonicalEvent> =>
      (async function* (): AsyncGenerator<CanonicalEvent> {
        try {
          for await (const event of events) {
            yield event;
          }
        } finally {
          returned = true;
        }
      })();
    const stream = toTransformStream(hangingTransform, makeContext());
    const hangingSource = (async function* (): AsyncGenerator<CanonicalEvent> {
      yield factory.textDelta("b", "a");
      await new Promise(() => undefined);
    })();
    const source = toReadableStream(hangingSource);
    const reader = source.pipeThrough(stream).getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
    expect(returned).toBe(true);
  });

  it("passes events through the transform", async () => {
    const factory = createEventFactory();
    const uppercase = mapEvents((event) => {
      if (event.type !== "text-delta") {
        return event;
      }
      return { ...event, delta: event.delta.toUpperCase() };
    });
    const stream = toTransformStream(uppercase, makeContext());
    const source = toReadableStream(
      iterate([factory.textDelta("b", "abc"), factory.runFinished()]),
    );
    const results = await collect(fromReadableStream(source.pipeThrough(stream)));
    expect(results).toHaveLength(2);
    const first = results[0];
    if (first?.type === "text-delta") {
      expect(first.delta).toBe("ABC");
    }
  });
});
