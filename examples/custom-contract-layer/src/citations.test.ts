import { describe, expect, it } from "vitest";

import { composeTransforms } from "strands-ai-sdk-adapter/core";
import type { TransformContext } from "strands-ai-sdk-adapter/core";
import { collect, createCanonicalEventFactory } from "strands-ai-sdk-adapter/testing";

import { citationTransform } from "./citations";

const CONTEXT: TransformContext = {
  runId: "test-run",
  signal: new AbortController().signal,
  input: { messages: [], turn: { kind: "submit" } },
  warn: () => undefined,
};

describe("citationTransform", () => {
  it("numbers sources in arrival order as citation data events", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [
      factory.source("src-1", { kind: "url", url: "https://a.example", title: "A" }),
      factory.source("src-2", { kind: "document", title: "Doc", mediaType: "application/pdf" }),
      factory.source("src-1", { kind: "url", url: "https://a.example", title: "A" }),
    ];
    async function* source() {
      yield* events;
    }
    const output = await collect(citationTransform().create()(source(), CONTEXT));
    expect(output.map((event) => event.type)).toEqual(["data", "data", "data"]);
    const numbers = output.map((event) =>
      event.type === "data" ? (event.data as { number: number }).number : -1,
    );
    expect(numbers).toEqual([1, 2, 1]);
    const first = output[0];
    expect(first?.type === "data" ? first.name : "").toBe("citation");
    expect(first?.type === "data" ? first.id : "").toBe("src-1");
  });

  it("passes other events through", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [factory.runStarted(), factory.textStart("t1"), factory.textDelta("t1", "hi")];
    async function* source() {
      yield* events;
    }
    const output = await collect(citationTransform().create()(source(), CONTEXT));
    expect(output).toEqual(events);
  });

  it("numbering restarts per run through one composed transform (QA2-D32)", async () => {
    const composed = composeTransforms([citationTransform()]);
    const runOnce = async (sourceId: string): Promise<number> => {
      const factory = createCanonicalEventFactory({ runId: "test-run" });
      const events = [factory.source(sourceId, { kind: "url", url: "https://a.example" })];
      async function* source() {
        yield* events;
      }
      const output = await collect(composed(source(), CONTEXT));
      const first = output[0];
      return first?.type === "data" ? (first.data as { number: number }).number : -1;
    };
    // Same transform instance, two runs: run 2 must not continue
    // run 1's numbering.
    await expect(runOnce("src-1")).resolves.toBe(1);
    await expect(runOnce("src-2")).resolves.toBe(1);
  });
});
