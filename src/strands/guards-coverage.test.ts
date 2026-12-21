/**
 * Coverage-gap tests for the Strands wire guards (SPEC §5.1): usage and
 * tool-use parsing reject non-record and malformed shapes, JSON field
 * reads pass only JSON-safe values, and base64 normalization handles
 * multi-chunk byte arrays.
 */

import { describe, expect, it } from "vitest";

import {
  isRecord,
  normalizeBase64,
  parseStrandsToolUse,
  parseStrandsUsage,
  readErrorMessage,
  readJsonValue,
  readNumber,
  readString,
} from "./guards.js";

describe("guards: parseStrandsUsage", () => {
  it("guards: usage parsing rejects non-record values", () => {
    expect(parseStrandsUsage(null)).toBeUndefined();
    expect(parseStrandsUsage(undefined)).toBeUndefined();
    expect(parseStrandsUsage("usage")).toBeUndefined();
    expect(parseStrandsUsage(42)).toBeUndefined();
    expect(parseStrandsUsage([])).toBeUndefined();
    expect(parseStrandsUsage([{ inputTokens: 1 }])).toBeUndefined();
  });

  it("guards: usage parsing requires all three core counts as finite numbers", () => {
    expect(parseStrandsUsage({ inputTokens: 1, outputTokens: 2 })).toBeUndefined();
    expect(
      parseStrandsUsage({ inputTokens: 1, outputTokens: 2, totalTokens: "3" }),
    ).toBeUndefined();
    expect(
      parseStrandsUsage({ inputTokens: Number.NaN, outputTokens: 2, totalTokens: 3 }),
    ).toBeUndefined();
    expect(
      parseStrandsUsage({
        inputTokens: 1,
        outputTokens: Number.POSITIVE_INFINITY,
        totalTokens: 3,
      }),
    ).toBeUndefined();
  });

  it("guards: usage parsing keeps cache counts only when finite numbers", () => {
    expect(
      parseStrandsUsage({
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cacheReadInputTokens: 4,
        cacheWriteInputTokens: 2,
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cacheReadInputTokens: 4,
      cacheWriteInputTokens: 2,
    });
    const withoutCache = parseStrandsUsage({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cacheReadInputTokens: "4",
      cacheWriteInputTokens: Number.NaN,
    });
    expect(withoutCache).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    expect(withoutCache).not.toHaveProperty("cacheReadInputTokens");
    expect(withoutCache).not.toHaveProperty("cacheWriteInputTokens");
  });
});

describe("guards: parseStrandsToolUse", () => {
  it("guards: tool-use parsing rejects non-record values", () => {
    expect(parseStrandsToolUse(null)).toBeUndefined();
    expect(parseStrandsToolUse("toolUse")).toBeUndefined();
    expect(parseStrandsToolUse(42)).toBeUndefined();
    expect(parseStrandsToolUse([])).toBeUndefined();
  });

  it("guards: tool-use parsing requires name, id, and a JSON-safe input", () => {
    expect(parseStrandsToolUse({ toolUseId: "t1", input: {} })).toBeUndefined();
    expect(parseStrandsToolUse({ name: "calc", input: {} })).toBeUndefined();
    expect(parseStrandsToolUse({ name: "calc", toolUseId: "t1" })).toBeUndefined();
    expect(parseStrandsToolUse({ name: "calc", toolUseId: "t1", input: 10n })).toBeUndefined();
    expect(
      parseStrandsToolUse({ name: "calc", toolUseId: "t1", input: { when: new Date() } }),
    ).toBeUndefined();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(parseStrandsToolUse({ name: "calc", toolUseId: "t1", input: circular })).toBeUndefined();
    expect(parseStrandsToolUse({ name: 42, toolUseId: "t1", input: {} })).toBeUndefined();
  });

  it("guards: tool-use parsing carries the reasoning signature only when present", () => {
    const signed = parseStrandsToolUse({
      name: "calc",
      toolUseId: "t1",
      input: { a: [1, null, "x"] },
      reasoningSignature: "sig-1",
    });
    expect(signed).toEqual({
      name: "calc",
      toolUseId: "t1",
      input: { a: [1, null, "x"] },
      reasoningSignature: "sig-1",
    });
    const unsigned = parseStrandsToolUse({ name: "calc", toolUseId: "t1", input: "raw" });
    expect(unsigned).toEqual({ name: "calc", toolUseId: "t1", input: "raw" });
    expect(unsigned).not.toHaveProperty("reasoningSignature");
    const mistyped = parseStrandsToolUse({
      name: "calc",
      toolUseId: "t1",
      input: null,
      reasoningSignature: 42,
    });
    expect(mistyped).toEqual({ name: "calc", toolUseId: "t1", input: null });
  });
});

describe("guards: readJsonValue", () => {
  it("guards: JSON field reads pass JSON-safe values through unchanged", () => {
    expect(readJsonValue(null)).toBeNull();
    expect(readJsonValue(true)).toBe(true);
    expect(readJsonValue(42)).toBe(42);
    expect(readJsonValue("text")).toBe("text");
    expect(readJsonValue([1, "a", null])).toEqual([1, "a", null]);
    expect(readJsonValue({ nested: { ok: [true] } })).toEqual({ nested: { ok: [true] } });
  });

  it("guards: JSON field reads reject non-JSON values", () => {
    expect(readJsonValue(undefined)).toBeUndefined();
    expect(readJsonValue(10n)).toBeUndefined();
    expect(readJsonValue(Number.NaN)).toBeUndefined();
    expect(readJsonValue(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(readJsonValue(new Date())).toBeUndefined();
    expect(readJsonValue(new Map([["k", 1]]))).toBeUndefined();
    expect(readJsonValue(() => 1)).toBeUndefined();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(readJsonValue(circular)).toBeUndefined();
    expect(readJsonValue({ fine: 1, bad: undefined })).toBeUndefined();
  });
});

describe("guards: field readers", () => {
  it("guards: record check accepts only non-null non-array objects", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(Object.create(null) as unknown)).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("x")).toBe(false);
    expect(isRecord(42)).toBe(false);
  });

  it("guards: string and number readers require exact finite types", () => {
    expect(readString({ a: "x" }, "a")).toBe("x");
    expect(readString({ a: 1 }, "a")).toBeUndefined();
    expect(readString({}, "missing")).toBeUndefined();
    expect(readNumber({ a: 1.5 }, "a")).toBe(1.5);
    expect(readNumber({ a: "1" }, "a")).toBeUndefined();
    expect(readNumber({ a: Number.NaN }, "a")).toBeUndefined();
    expect(readNumber({ a: Number.NEGATIVE_INFINITY }, "a")).toBeUndefined();
    expect(readNumber({}, "missing")).toBeUndefined();
  });

  it("guards: error message reads cover Error, string, record, and junk shapes", () => {
    expect(readErrorMessage(new Error("boom"))).toBe("boom");
    expect(readErrorMessage("plain failure")).toBe("plain failure");
    expect(readErrorMessage({ message: "recorded" })).toBe("recorded");
    expect(readErrorMessage({ message: 42 })).toBeUndefined();
    expect(readErrorMessage({})).toBeUndefined();
    expect(readErrorMessage(42)).toBeUndefined();
    expect(readErrorMessage(null)).toBeUndefined();
  });

  it("guards: base64 normalization passes strings through and encodes bytes", () => {
    expect(normalizeBase64("aGk=")).toBe("aGk=");
    expect(normalizeBase64(new Uint8Array([104, 105]))).toBe("aGk=");
    expect(normalizeBase64(new Uint8Array([]))).toBe("");
    expect(normalizeBase64(42)).toBeUndefined();
    expect(normalizeBase64(null)).toBeUndefined();
    expect(normalizeBase64([104, 105])).toBeUndefined();
  });

  it("guards: base64 normalization encodes byte arrays larger than one chunk", () => {
    const bytes = new Uint8Array(20_000);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = index % 251;
    }
    expect(normalizeBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  });
});
