import { describe, expect, it } from "vitest";

import { collect, createCanonicalEventFactory } from "strands-ai-sdk-adapter/testing";
import type { TransformContext } from "strands-ai-sdk-adapter/core";

import { redactText, redactionTransform } from "./redact";

const CONTEXT: TransformContext = {
  runId: "test-run",
  signal: new AbortController().signal,
  input: { messages: [], turn: { kind: "submit" } },
  warn: () => undefined,
};

describe("redactText", () => {
  it("redacts emails and phone numbers", () => {
    expect(redactText("mail ada@example.com or 555-123-4567")).toBe(
      "mail [redacted-email] or [redacted-phone]",
    );
  });

  it("leaves ordinary text untouched", () => {
    expect(redactText("The answer is 8.")).toBe("The answer is 8.");
  });
});

describe("redactionTransform", () => {
  it("redacts an email split across deltas", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [
      factory.runStarted(),
      factory.textStart("t1"),
      factory.textDelta("t1", "Reach me at ada@"),
      factory.textDelta("t1", "example.com please"),
      factory.textEnd("t1"),
      factory.runFinished(),
    ];
    async function* source() {
      yield* events;
    }
    const output = await collect(redactionTransform()(source(), CONTEXT));
    const deltas = output.filter((event) => event.type === "text-delta");
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.type === "text-delta" ? deltas[0].delta : "").toBe(
      "Reach me at [redacted-email] please",
    );
    expect(output.map((event) => event.type)).toEqual([
      "run-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-finished",
    ]);
  });

  it("flushes buffered text when the stream ends without text-end", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [factory.textStart("t1"), factory.textDelta("t1", "ada@example.com")];
    async function* source() {
      yield* events;
    }
    const output = await collect(redactionTransform()(source(), CONTEXT));
    expect(output.map((event) => event.type)).toEqual(["text-start", "text-delta", "text-end"]);
    const delta = output[1];
    expect(delta?.type === "text-delta" ? delta.delta : "").toBe("[redacted-email]");
  });

  it("passes non-text events through untouched", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [factory.runStarted(), factory.runFinished()];
    async function* source() {
      yield* events;
    }
    const output = await collect(redactionTransform()(source(), CONTEXT));
    expect(output).toEqual(events);
  });

  it("redacts reasoning deltas split across a block", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [
      factory.runStarted(),
      factory.reasoningStart("r1"),
      factory.reasoningDelta("r1", "The user wrote ada@"),
      factory.reasoningDelta("r1", "example.com earlier"),
      factory.reasoningEnd("r1"),
      factory.runFinished(),
    ];
    async function* source() {
      yield* events;
    }
    const output = await collect(redactionTransform()(source(), CONTEXT));
    const deltas = output.filter((event) => event.type === "reasoning-delta");
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.type === "reasoning-delta" ? deltas[0].delta : "").toBe(
      "The user wrote [redacted-email] earlier",
    );
    expect(output.map((event) => event.type)).toEqual([
      "run-started",
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "run-finished",
    ]);
  });

  it("flushes buffered blocks before a terminal, not after it", async () => {
    const factory = createCanonicalEventFactory({ runId: "test-run" });
    const events = [
      factory.runStarted(),
      factory.textStart("t1"),
      factory.textDelta("t1", "partial ada@example.com"),
      factory.runError("boom"),
    ];
    async function* source() {
      yield* events;
    }
    const output = await collect(redactionTransform()(source(), CONTEXT));
    expect(output.map((event) => event.type)).toEqual([
      "run-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-error",
    ]);
    const delta = output[2];
    expect(delta?.type === "text-delta" ? delta.delta : "").toBe("partial [redacted-email]");
  });

  it("email pattern stays fast on long non-matching input", () => {
    const adversarial = `${"a".repeat(5000)}@${"b.".repeat(5000)}`;
    const started = Date.now();
    expect(redactText(adversarial)).toBe(adversarial);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
