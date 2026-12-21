import { describe, expect, it } from "vitest";
import { isCanonicalEvent } from "./event-guards.js";
import { CANONICAL_PROTOCOL_VERSION, assertNever } from "./events.js";
import { AdapterInvariantError } from "./errors.js";
import { createEventFactory } from "../test-utils/events.js";

describe("canonical protocol version", () => {
  it('TC-S10: protocol version is "1"', () => {
    expect(CANONICAL_PROTOCOL_VERSION).toBe("1");
  });
});

describe("isCanonicalEvent", () => {
  const factory = createEventFactory();

  it("accepts well-formed events of core variants", () => {
    expect(isCanonicalEvent(factory.runStarted("m-1"))).toBe(true);
    expect(isCanonicalEvent(factory.textDelta("b-1", "hi"))).toBe(true);
    expect(isCanonicalEvent(factory.toolInputAvailable("t-1", "search", { q: "x" }))).toBe(true);
    expect(
      isCanonicalEvent(factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }])),
    ).toBe(true);
    expect(isCanonicalEvent(factory.runFinished())).toBe(true);
    expect(isCanonicalEvent(factory.data("custom-thing", { a: 1 }))).toBe(true);
  });

  it("rejects non-objects and unknown types", () => {
    expect(isCanonicalEvent(null)).toBe(false);
    expect(isCanonicalEvent("text-delta")).toBe(false);
    expect(isCanonicalEvent({ type: "mystery", runId: "r", sequence: 0 })).toBe(false);
  });

  it("rejects events with a bad base", () => {
    expect(isCanonicalEvent({ type: "text-delta", blockId: "b", delta: "x" })).toBe(false);
    expect(
      isCanonicalEvent({ type: "text-delta", runId: "r", sequence: -1, blockId: "b", delta: "x" }),
    ).toBe(false);
    expect(
      isCanonicalEvent({ type: "text-delta", runId: "r", sequence: 1.5, blockId: "b", delta: "x" }),
    ).toBe(false);
    expect(
      isCanonicalEvent({ type: "text-delta", runId: 7, sequence: 0, blockId: "b", delta: "x" }),
    ).toBe(false);
  });

  it("rejects variants with missing or mistyped fields", () => {
    expect(isCanonicalEvent({ type: "text-delta", runId: "r", sequence: 0, blockId: "b" })).toBe(
      false,
    );
    expect(
      isCanonicalEvent({
        type: "tool-input-available",
        runId: "r",
        sequence: 0,
        toolCallId: "t",
        toolName: "search",
      }),
    ).toBe(false);
    expect(
      isCanonicalEvent({
        type: "run-finished",
        runId: "r",
        sequence: 0,
        finishReason: 42,
      }),
    ).toBe(false);
  });

  it("accepts raw events with arbitrary payloads", () => {
    expect(
      isCanonicalEvent({
        type: "raw",
        runId: "r",
        sequence: 0,
        dialect: "strands",
        payload: { anything: true },
      }),
    ).toBe(true);
  });
});

describe("assertNever", () => {
  it("throws AdapterInvariantError when reached", () => {
    expect(() => assertNever("unexpected" as never, "events.test")).toThrow(AdapterInvariantError);
  });
});
