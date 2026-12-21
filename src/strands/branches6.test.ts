import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  bmc,
  cbe,
  collectCanonical,
  metadata,
  mme,
  msgStart,
  msgStop,
  streamOf,
  textBlock,
  textDelta,
} from "../test-utils/strands-events.js";
import { strandsEventsToCanonical } from "./events.js";

describe("translator terminal branches", () => {
  it("generates a runId when none is provided", async () => {
    const events: CanonicalEvent[] = [];
    for await (const event of strandsEventsToCanonical(streamOf([]), {})) {
      events.push(event);
    }
    expect(events[0]?.runId).toBeTruthy();
  });

  it("events after the terminal are ignored", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStopEvent" } },
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
      {
        type: "modelStreamUpdateEvent",
        event: { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: "late" } },
      },
    ]);
    expect(events.filter((event) => event.type === "text-delta")).toHaveLength(1);
  });

  it("unknown outer event types become raw events", async () => {
    const { events, warnings } = await collectCanonical([
      { type: "futureOuterEvent", x: 1 },
      bmc,
      msgStart,
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "raw")).toBe(true);
    expect(warnings.map((warning) => warning.code)).toContain("unknown-event");
  });

  it("malformed agentResultEvent settles run-error upstream-protocol (QA2-D49)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      { type: "modelStreamUpdateEvent", event: { type: "modelContentBlockStopEvent" } },
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      { type: "agentResultEvent", result: { nope: true } },
    ]);
    const terminal = events[events.length - 1];
    expect(terminal?.type).toBe("run-error");
    if (terminal?.type === "run-error") {
      expect(terminal.error.code).toBe("upstream-protocol");
    }
    // Partial content is flushed before the error.
    expect(events.some((event) => event.type === "text-end")).toBe(true);
  });

  it("cancelled runs carry accumulated usage on run-aborted", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Partial"),
      metadata({ inputTokens: 7, outputTokens: 3, totalTokens: 10 }),
      are({ stopReason: "cancelled", lastMessage: assistantMsg([]) }),
    ]);
    const last = events[events.length - 1];
    expect(last?.type).toBe("run-aborted");
    if (last?.type === "run-aborted") {
      expect(last.usage).toEqual({ inputTokens: 7, outputTokens: 3, totalTokens: 10 });
    }
  });

  it("a throw during a failed-step flush warns text-truncated", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Draft"),
      { type: "afterModelCallEvent", error: { message: "throttled" }, attemptCount: 1 },
      { __throw: { name: "ThrottlingException", message: "slow down" } },
    ]);
    expect(events[events.length - 1]?.type).toBe("run-error");
    expect(warnings.map((warning) => warning.code)).toContain("text-truncated");
  });
});
