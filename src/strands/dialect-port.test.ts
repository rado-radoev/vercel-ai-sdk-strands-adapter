/**
 * Dialect seam port tests (ADR-037): `strandsDialectTranslator`
 * implements the core `StrandsDialectPort`, forwards run identity,
 * and derives `RunOutcome` from the terminal canonical event.
 */

import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome } from "../core/ports.js";
import { streamOf } from "../test-utils/strands-events.js";
import { strandsDialectTranslator } from "./events.js";

async function translate(
  events: readonly unknown[],
  options?: Parameters<typeof strandsDialectTranslator.translate>[1],
): Promise<{ events: CanonicalEvent[]; outcome: RunOutcome }> {
  return translateStream(streamOf(events), options);
}

async function translateStream(
  events: AsyncIterable<unknown>,
  options?: Parameters<typeof strandsDialectTranslator.translate>[1],
): Promise<{ events: CanonicalEvent[]; outcome: RunOutcome }> {
  const canonical: CanonicalEvent[] = [];
  const generator = strandsDialectTranslator.translate(events, options);
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      return { events: canonical, outcome: next.value };
    }
    canonical.push(next.value);
  }
}

const TEXT_RUN: readonly unknown[] = [
  { type: "beforeModelCallEvent" },
  {
    type: "modelStreamUpdateEvent",
    event: { type: "modelMessageStartEvent", role: "assistant" },
  },
  { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStartEvent" } },
  {
    type: "modelStreamUpdateEvent",
    event: { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: "Hi" } },
  },
  { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStopEvent" } },
  { type: "contentBlockEvent", contentBlock: { text: "Hi" } },
  {
    type: "modelStreamUpdateEvent",
    event: { type: "modelMessageStopEvent", stopReason: "endTurn" },
  },
  { type: "modelMessageEvent", message: { role: "assistant", content: [{ text: "Hi" }] } },
  { type: "afterModelCallEvent" },
  {
    type: "agentResultEvent",
    result: {
      stopReason: "endTurn",
      lastMessage: { role: "assistant", content: [{ text: "Hi" }] },
    },
  },
];

describe("strandsDialectTranslator (StrandsDialectPort)", () => {
  it("isEvent is isStrandsStreamEvent", () => {
    expect(
      strandsDialectTranslator.isEvent({
        type: "agentResultEvent",
        result: { stopReason: "endTurn" },
      }),
    ).toBe(true);
    expect(strandsDialectTranslator.isEvent({ type: "agentResultEvent" })).toBe(false);
    expect(strandsDialectTranslator.isEvent({ type: "text-delta", text: "x" })).toBe(false);
    expect(strandsDialectTranslator.isEvent(null)).toBe(false);
  });

  it("completed runs derive status/finishReason and forward runId/messageId", async () => {
    const { events, outcome } = await translate(TEXT_RUN, { runId: "run-9", messageId: "msg-9" });
    expect(outcome).toMatchObject({ status: "completed", finishReason: "stop" });
    expect(events.every((event) => event.runId === "run-9")).toBe(true);
    expect(events[0]).toMatchObject({ type: "run-started", messageId: "msg-9" });
    expect(events.at(-1)?.type).toBe("run-finished");
  });

  it("cancelled runs derive an aborted outcome", async () => {
    const { outcome } = await translate([
      {
        type: "agentResultEvent",
        result: { stopReason: "cancelled", lastMessage: { role: "assistant", content: [] } },
      },
    ]);
    expect(outcome.status).toBe("aborted");
  });

  it("upstream throws derive an error outcome with the serialized error", async () => {
    async function* failing(): AsyncGenerator {
      yield { type: "beforeModelCallEvent" };
      throw new Error("dialect exploded");
    }
    const { outcome } = await translateStream(failing());
    expect(outcome.status).toBe("error");
    expect(outcome.error?.message).toContain("dialect exploded");
  });

  it("an aborted signal derives an aborted outcome", async () => {
    const controller = new AbortController();
    controller.abort();
    const { outcome } = await translate(TEXT_RUN, { signal: controller.signal });
    expect(outcome.status).toBe("aborted");
  });
});
