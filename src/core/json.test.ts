/**
 * JSON value handling tests (SPEC §3.7) plus property P9 (TEST-PLAN
 * §3.6): canonical events are JSON-serializable (ADR-005).
 *
 * Fixed seeds (gate G9 evidence): P9 = 20261229, 500 runs per leg.
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "./events.js";
import { isJsonDeepEqual, isJsonValue, toJsonValue } from "./json.js";
import type { CanonicalFile, CanonicalSource, JsonValue } from "./messages.js";
import type { AdapterWarning } from "./warnings.js";

describe("toJsonValue (SPEC §3.7)", () => {
  it("passes JSON values through", () => {
    expect(toJsonValue(null)).toBeNull();
    expect(toJsonValue(true)).toBe(true);
    expect(toJsonValue(42)).toBe(42);
    expect(toJsonValue("text")).toBe("text");
    expect(toJsonValue([1, "a", null])).toEqual([1, "a", null]);
    expect(toJsonValue({ a: 1, b: [true] })).toEqual({ a: 1, b: [true] });
  });

  it("drops undefined object fields and nulls undefined array entries", () => {
    expect(toJsonValue({ a: 1, b: undefined })).toEqual({ a: 1 });
    expect(toJsonValue([undefined, 1])).toEqual([null, 1]);
    expect(toJsonValue(undefined)).toBeNull();
  });

  it("coerces bigint, Date, Map, Set, Uint8Array with warnings", () => {
    const warnings: AdapterWarning[] = [];
    const collect = (warning: AdapterWarning): void => {
      warnings.push(warning);
    };
    expect(toJsonValue(10n, { onWarning: collect })).toBe("10");
    expect(toJsonValue(new Date("2026-12-21T00:00:00.000Z"), { onWarning: collect })).toBe(
      "2026-12-21T00:00:00.000Z",
    );
    expect(toJsonValue(new Map([["k", 1]]), { onWarning: collect })).toEqual({ k: 1 });
    expect(toJsonValue(new Set([1, 2]), { onWarning: collect })).toEqual([1, 2]);
    expect(toJsonValue(new Uint8Array([104, 105]), { onWarning: collect })).toBe("aGk=");
    expect(warnings.length).toBeGreaterThanOrEqual(5);
    expect(warnings.every((warning) => warning.code === "json-lossy-conversion")).toBe(true);
  });

  it("normalizes -0 to 0 so values round-trip through JSON", () => {
    expect(Object.is(toJsonValue(-0), 0)).toBe(true);
    expect(Object.is(toJsonValue(-0), -0)).toBe(false);
  });

  it("coerces non-finite numbers to null with a warning", () => {
    const warnings: AdapterWarning[] = [];
    expect(
      toJsonValue(Number.POSITIVE_INFINITY, { onWarning: (w) => warnings.push(w) }),
    ).toBeNull();
    expect(warnings[0]?.code).toBe("json-lossy-conversion");
  });

  it("drops circular references in coerce mode", () => {
    const warnings: AdapterWarning[] = [];
    const value: Record<string, unknown> = { name: "root" };
    value["self"] = value;
    const result = toJsonValue(value, { onWarning: (w) => warnings.push(w) });
    expect(result).toEqual({ name: "root" });
    expect(warnings.some((warning) => warning.code === "json-lossy-conversion")).toBe(true);
  });

  it("throws on circular references when circular: throw", () => {
    const value: Record<string, unknown> = {};
    value["self"] = value;
    expect(() => toJsonValue(value, { circular: "throw" })).toThrow();
  });

  it("throws on unserializable values in strict mode", () => {
    expect(() => toJsonValue(10n, { mode: "strict" })).toThrow();
    expect(() => toJsonValue(() => 1, { mode: "strict" })).toThrow();
  });

  it("is __proto__-safe", () => {
    const parsed = JSON.parse('{"__proto__": {"polluted": true}, "a": 1}') as unknown;
    const result = toJsonValue(parsed);
    expect(result).toEqual({ ["__proto__"]: { polluted: true }, a: 1 });
    const probe: Record<string, unknown> = {};
    expect(probe["polluted"]).toBeUndefined();
  });

  it("caps depth", () => {
    let deep: unknown = "leaf";
    for (let index = 0; index < 300; index += 1) {
      deep = { next: deep };
    }
    const result = toJsonValue(deep);
    expect(isJsonValue(result)).toBe(true);
  });
});

describe("isJsonValue", () => {
  it("accepts JSON values and rejects non-JSON", () => {
    expect(isJsonValue({ a: [1, null, "x"] })).toBe(true);
    expect(isJsonValue(undefined)).toBe(false);
    expect(isJsonValue(10n)).toBe(false);
    expect(isJsonValue(Number.NaN)).toBe(false);
    expect(isJsonValue(new Date())).toBe(false);
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(isJsonValue(circular)).toBe(false);
  });
});

describe("isJsonDeepEqual", () => {
  it("compares structurally", () => {
    expect(isJsonDeepEqual({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
    expect(isJsonDeepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(isJsonDeepEqual([1, 2], [2, 1])).toBe(false);
    expect(isJsonDeepEqual(null, null)).toBe(true);
    expect(isJsonDeepEqual("x", "x")).toBe(true);
  });
});

describe("toJsonValue hardening (QA2-D40)", () => {
  it("invalid Date drops with a warning instead of throwing RangeError", () => {
    const warnings: string[] = [];
    const result = toJsonValue(
      { when: new Date(Number.NaN) },
      {
        onWarning: (warning) => {
          warnings.push(warning.message);
        },
      },
    );
    expect(result).toEqual({});
    expect(warnings.join(" ")).toContain("invalid Date");
  });

  it("invalid Date at the top level becomes null", () => {
    expect(toJsonValue(new Date("not a date"))).toBeNull();
  });

  it("symbol-keyed fields drop with a warning", () => {
    const warnings: string[] = [];
    const value: Record<string | symbol, unknown> = { visible: 1 };
    value[Symbol("hidden")] = 2;
    const result = toJsonValue(value, {
      onWarning: (warning) => {
        warnings.push(warning.message);
      },
    });
    expect(result).toEqual({ visible: 1 });
    expect(warnings.join(" ")).toContain("symbol-keyed");
  });

  it("non-string Map keys warn on conversion", () => {
    const warnings: string[] = [];
    const result = toJsonValue(new Map<unknown, unknown>([[42, "x"]]), {
      onWarning: (warning) => {
        warnings.push(warning.message);
      },
    });
    expect(result).toEqual({ "42": "x" });
    expect(warnings.join(" ")).toContain("non-string Map key");
  });

  it("isJsonDeepEqual handles deep nesting without recursion limits", () => {
    const build = (depth: number): JsonValue => {
      let value: JsonValue = { leaf: true };
      for (let index = 0; index < depth; index += 1) {
        value = { next: value };
      }
      return value;
    };
    expect(isJsonDeepEqual(build(5000), build(5000))).toBe(true);
    expect(isJsonDeepEqual(build(5000), build(4999))).toBe(false);
  });

  it("isJsonDeepEqual is own-key based for prototype-shaped keys", () => {
    const left = JSON.parse('{"constructor": 1}') as JsonValue;
    const right = JSON.parse('{"other": 1}') as JsonValue;
    expect(isJsonDeepEqual(left, right)).toBe(false);
    expect(isJsonDeepEqual(left, JSON.parse('{"constructor": 1}') as JsonValue)).toBe(true);
  });
});

describe("P9: JSON round-trip property", () => {
  it("P9: toJsonValue output always survives JSON stringify/parse unchanged", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const normalized = toJsonValue(value);
        const roundTripped = JSON.parse(JSON.stringify(normalized)) as unknown;
        expect(roundTripped).toEqual(normalized);
      }),
      { seed: 20261229, numRuns: 500 },
    );
  });

  it("P9: canonical events survive JSON round-trip (raw payload excluded)", async () => {
    await fc.assert(
      fc.property(canonicalEventArb, (event) => {
        const parsed = JSON.parse(JSON.stringify(event)) as CanonicalEvent;
        if (event.type === "raw") {
          const { payload: _originalPayload, ...originalRest } = event;
          const { payload: _parsedPayload, ...parsedRest } = parsed as typeof event;
          expect(parsedRest).toEqual(originalRest);
          return;
        }
        expect(parsed).toEqual(event);
      }),
      { seed: 20261229, numRuns: 500 },
    );
  });
});

/* P9 canonical-event generator: every variant, JSON-safe fields only. */

const p9StringArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 24 }),
  fc.constantFrom("", "__proto__", "😀", "\uD83D", "\uDE00", "e\u0301", "a".repeat(10_000)),
);

const p9NumberArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }).filter((value) => !Object.is(value, -0)),
);

const p9JsonArb: fc.Arbitrary<JsonValue> = fc.letrec<{ json: JsonValue }>((tie) => ({
  json: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    p9NumberArb,
    p9StringArb,
    fc.array(tie("json"), { maxLength: 4 }),
    fc
      .array(fc.tuple(p9StringArb, tie("json")), { maxLength: 4 })
      .map((entries) => Object.fromEntries(entries) as Record<string, JsonValue>),
    fc.constant<JsonValue>([[[[["deep"]]]]]),
  ),
})).json;

const p9UsageArb = fc
  .array(
    fc.tuple(
      fc.constantFrom(
        "inputTokens",
        "outputTokens",
        "totalTokens",
        "cacheReadInputTokens",
        "cacheWriteInputTokens",
        "reasoningTokens",
      ),
      fc.integer({ min: 0, max: 1_000_000 }),
    ),
    { maxLength: 6 },
  )
  .map((entries) => Object.fromEntries(entries) as Record<string, number>);

const p9ErrorArb = fc.record({
  name: p9StringArb,
  code: fc.constantFrom(
    "configuration",
    "invalid-input",
    "upstream-transport",
    "upstream-protocol",
    "protocol-violation",
    "tool-input-parse",
    "tool-input-too-large",
    "observer",
    "invariant",
    "unknown",
  ),
  message: p9StringArb,
  retryable: fc.boolean(),
});

const p9FileArb: fc.Arbitrary<CanonicalFile> = fc.oneof(
  fc.record({ mediaType: fc.constantFrom("image/png", "application/pdf"), url: p9StringArb }),
  fc.record({
    mediaType: fc.constantFrom("image/png", "application/pdf"),
    data: fc.constantFrom("aGk=", "QUJD"),
    filename: p9StringArb,
  }),
  fc.record({
    mediaType: fc.constantFrom("image/png", "text/csv"),
    location: fc.record({
      kind: fc.constant("s3" as const),
      bucket: p9StringArb,
      key: p9StringArb,
    }),
  }),
);

const p9SourceArb: fc.Arbitrary<CanonicalSource> = fc.oneof(
  fc.record({ kind: fc.constant("url" as const), url: p9StringArb, title: p9StringArb }),
  fc.record({
    kind: fc.constant("document" as const),
    title: p9StringArb,
    mediaType: fc.constantFrom("application/pdf", "text/plain"),
    filename: p9StringArb,
  }),
);

const p9ContentArb = fc.array(
  fc.oneof(
    fc.record({ type: fc.constant("text" as const), text: p9StringArb }),
    fc.record({ type: fc.constant("json" as const), value: p9JsonArb }),
    fc.record({ type: fc.constant("file" as const), file: p9FileArb }),
  ),
  { maxLength: 3 },
);

const canonicalEventArb: fc.Arbitrary<CanonicalEvent> = fc
  .record({
    runId: fc.constantFrom("run-1", "__proto__", ""),
    sequence: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
    variant: fc.integer({ min: 0, max: 26 }),
    text: p9StringArb,
    otherText: p9StringArb,
    json: p9JsonArb,
    usage: p9UsageArb,
    error: p9ErrorArb,
    file: p9FileArb,
    source: p9SourceArb,
    content: p9ContentArb,
    flag: fc.boolean(),
  })
  .map((fields): CanonicalEvent => {
    const base = { runId: fields.runId, sequence: fields.sequence };
    switch (fields.variant) {
      case 0:
        return {
          ...base,
          type: "run-started",
          protocolVersion: "1",
          threadId: fields.text,
          messageId: fields.otherText,
        };
      case 1:
        return { ...base, type: "run-finished", finishReason: "stop", usage: fields.usage };
      case 2:
        return { ...base, type: "run-error", error: fields.error, usage: fields.usage };
      case 3:
        return { ...base, type: "run-aborted", reason: fields.text, usage: fields.usage };
      case 4:
        return { ...base, type: "step-started", stepId: fields.text, attempt: 2 };
      case 5:
        return {
          ...base,
          type: "step-finished",
          stepId: fields.text,
          finishReason: "tool-calls",
          usage: fields.usage,
        };
      case 6:
        return { ...base, type: "text-start", blockId: fields.text };
      case 7:
        return { ...base, type: "text-delta", blockId: fields.text, delta: fields.otherText };
      case 8:
        return {
          ...base,
          type: "text-end",
          blockId: fields.text,
          citations: [
            {
              sourceId: fields.otherText,
              title: fields.text,
              location: { kind: "web", url: "https://example.com" },
              citedText: [fields.otherText],
            },
          ],
        };
      case 9:
        return { ...base, type: "reasoning-start", blockId: fields.text };
      case 10:
        return { ...base, type: "reasoning-delta", blockId: fields.text, delta: fields.otherText };
      case 11:
        return {
          ...base,
          type: "reasoning-end",
          blockId: fields.text,
          signature: fields.otherText,
          redactedContent: "QUJD",
          providerData: { provider: "anthropic", modelId: "m1", data: fields.json },
        };
      case 12:
        return {
          ...base,
          type: "tool-input-start",
          toolCallId: fields.text,
          toolName: fields.otherText,
          reasoningSignature: fields.text,
          providerExecuted: fields.flag,
        };
      case 13:
        return {
          ...base,
          type: "tool-input-delta",
          toolCallId: fields.text,
          inputTextDelta: fields.otherText,
        };
      case 14:
        return {
          ...base,
          type: "tool-input-available",
          toolCallId: fields.text,
          toolName: fields.otherText,
          input: fields.json,
          providerExecuted: fields.flag,
        };
      case 15:
        return {
          ...base,
          type: "tool-input-error",
          toolCallId: fields.text,
          toolName: fields.otherText,
          inputText: fields.text,
          error: fields.error,
        };
      case 16:
        return {
          ...base,
          type: "tool-output-available",
          toolCallId: fields.text,
          content: fields.content,
          preliminary: fields.flag,
          toolName: fields.otherText,
        };
      case 17:
        return {
          ...base,
          type: "tool-output-error",
          toolCallId: fields.text,
          errorText: fields.otherText,
        };
      case 18:
        return {
          ...base,
          type: "tool-output-denied",
          toolCallId: fields.text,
          reason: fields.otherText,
        };
      case 19:
        return {
          ...base,
          type: "tool-approval-requested",
          approvalId: fields.text,
          toolCallId: fields.otherText,
          interruptId: fields.text,
          name: "approval",
          reason: fields.json,
          input: fields.json,
        };
      case 20:
        return {
          ...base,
          type: "tool-approval-responded",
          approvalId: fields.text,
          toolCallId: fields.otherText,
          approved: fields.flag,
          reason: fields.text,
        };
      case 21:
        return { ...base, type: "tool-progress", toolCallId: fields.text, data: fields.json };
      case 22:
        return { ...base, type: "source", sourceId: fields.text, source: fields.source };
      case 23:
        return { ...base, type: "file", file: fields.file };
      case 24:
        return {
          ...base,
          type: "interrupt-requested",
          interruptId: fields.text,
          name: fields.otherText,
          reason: fields.json,
          source: "tool",
        };
      case 25:
        return {
          ...base,
          type: "data",
          name: "metrics",
          data: fields.json,
          id: fields.text,
          transient: fields.flag,
        };
      default:
        return { ...base, type: "raw", dialect: fields.text, payload: fields.json };
    }
  });
