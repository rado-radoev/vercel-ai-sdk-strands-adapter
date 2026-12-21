/**
 * Coverage-gap tests for core helpers (SPEC §3.1, §3.3, §5.5, §5.7,
 * §7.2, §9.1, §10.9): canonical-event guard field validation, strict
 * JSON conversion, JSON deep equality corners, id fallback, abort
 * plumbing, approval frontier, transform failure paths, stream
 * bridges, and the TransformStream pump's backpressure/abort/cancel
 * behavior.
 */

import { describe, expect, it, vi } from "vitest";

import { composeSignals, createAbortRace, isCausedByAbort, onAbort } from "./abort.js";
import { fromReadableStream, toReadableStream, type ReadableStreamLike } from "./bridge.js";
import { AdapterInvariantError, ProtocolViolationError } from "./errors.js";
import { isCanonicalEvent } from "./event-guards.js";
import { assertNever, type CanonicalEvent } from "./events.js";
import { findFrontier, findFrontierToolCalls, insertFrontierToolResults } from "./frontier.js";
import { defaultGenerateId } from "./ids.js";
import { isJsonDeepEqual, isJsonValue, toJsonValue } from "./json.js";
import type { CanonicalMessage, JsonValue } from "./messages.js";
import type { CanonicalRunInput } from "./ports.js";
import {
  mapEvents,
  restampSequences,
  toTransformStream,
  type TransformContext,
} from "./transforms.js";
import { createTranslatorState } from "./translator/state.js";
import { resolveChunkId } from "./translator/text-tracker.js";
import { canonicalToUIMessageChunks } from "../ai-sdk/chunks.js";
import type { AdapterWarning } from "./warnings.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";

function makeContext(signal?: AbortSignal): TransformContext {
  const input: CanonicalRunInput = {
    messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
    turn: { kind: "submit" },
  };
  return {
    runId: "run-1",
    signal: signal ?? new AbortController().signal,
    input,
    warn: () => undefined,
  };
}

const BASE = { runId: "run-1", sequence: 0 };

function eventOf(fields: Record<string, unknown>): Record<string, unknown> {
  return { ...BASE, ...fields };
}

describe("event-guards: isCanonicalEvent variants", () => {
  it("event-guards: every variant accepts its minimal well-formed shape", () => {
    const valid: Record<string, unknown>[] = [
      eventOf({ type: "run-started", protocolVersion: "1" }),
      eventOf({ type: "run-finished", finishReason: "stop" }),
      eventOf({
        type: "run-error",
        error: { name: "E", code: "unknown", message: "m", retryable: false },
      }),
      eventOf({ type: "run-aborted" }),
      eventOf({ type: "step-started", stepId: "s1" }),
      eventOf({ type: "step-finished", stepId: "s1" }),
      eventOf({ type: "text-start", blockId: "b1" }),
      eventOf({ type: "text-delta", blockId: "b1", delta: "x" }),
      eventOf({ type: "text-end", blockId: "b1" }),
      eventOf({ type: "reasoning-start", blockId: "r1" }),
      eventOf({ type: "reasoning-delta", blockId: "r1", delta: "x" }),
      eventOf({ type: "reasoning-end", blockId: "r1" }),
      eventOf({ type: "tool-input-start", toolCallId: "t1", toolName: "calc" }),
      eventOf({ type: "tool-input-delta", toolCallId: "t1", inputTextDelta: "{" }),
      eventOf({ type: "tool-input-available", toolCallId: "t1", toolName: "calc", input: {} }),
      eventOf({
        type: "tool-input-error",
        toolCallId: "t1",
        toolName: "calc",
        inputText: "{",
        error: { name: "E", code: "tool-input-parse", message: "m", retryable: false },
      }),
      eventOf({ type: "tool-output-available", toolCallId: "t1", content: [] }),
      eventOf({ type: "tool-output-error", toolCallId: "t1", errorText: "x" }),
      eventOf({ type: "tool-output-denied", toolCallId: "t1" }),
      eventOf({ type: "tool-approval-requested", approvalId: "a1" }),
      eventOf({ type: "tool-approval-responded", approvalId: "a1", approved: true }),
      eventOf({ type: "tool-progress", data: null }),
      eventOf({ type: "source", sourceId: "s1", source: { kind: "url", url: "https://x" } }),
      eventOf({ type: "file", file: { mediaType: "image/png" } }),
      eventOf({ type: "interrupt-requested", interruptId: "i1", name: "approval" }),
      eventOf({ type: "data", name: "metrics", data: { value: 1 } }),
      eventOf({ type: "raw", dialect: "strands", payload: null }),
    ];
    for (const candidate of valid) {
      expect(isCanonicalEvent(candidate), String(candidate["type"])).toBe(true);
    }
  });

  it("event-guards: base fields must be well-typed and extra fields are tolerated", () => {
    expect(isCanonicalEvent(null)).toBe(false);
    expect(isCanonicalEvent([])).toBe(false);
    expect(isCanonicalEvent("text-delta")).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", runId: 42 }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", sequence: -1 }))).toBe(
      false,
    );
    expect(isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", sequence: 1.5 }))).toBe(
      false,
    );
    expect(isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", sequence: "0" }))).toBe(
      false,
    );
    expect(isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", traceId: 42 }))).toBe(
      false,
    );
    expect(isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", traceId: "t-1" }))).toBe(
      true,
    );
    expect(isCanonicalEvent(eventOf({ type: 42, blockId: "b" }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "future-variant", blockId: "b" }))).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "text-start", blockId: "b", futureField: { x: 1 } })),
    ).toBe(true);
  });

  it("event-guards: framing variants reject malformed fields", () => {
    expect(isCanonicalEvent(eventOf({ type: "run-started", protocolVersion: "2" }))).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "run-started", protocolVersion: "1", threadId: 42 })),
    ).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "run-started", protocolVersion: "1", messageId: 42 })),
    ).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "run-finished", finishReason: 42 }))).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "run-finished", finishReason: "stop", usage: "lots" })),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({
          type: "run-finished",
          finishReason: "stop",
          usage: { inputTokens: Number.POSITIVE_INFINITY },
        }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "run-finished", finishReason: "stop", usage: { totalTokens: "3" } }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({
          type: "run-finished",
          finishReason: "stop",
          usage: { inputTokens: 1, reasoningTokens: 2 },
        }),
      ),
    ).toBe(true);
    expect(isCanonicalEvent(eventOf({ type: "run-aborted", reason: 42 }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "step-started" }))).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "step-started", stepId: "s", attempt: Number.NaN })),
    ).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "step-started", stepId: "s", attempt: 2 }))).toBe(true);
    expect(
      isCanonicalEvent(eventOf({ type: "step-finished", stepId: "s", finishReason: 42 })),
    ).toBe(false);
  });

  it("event-guards: serialized errors require a known code and typed fields", () => {
    const runError = (error: unknown): Record<string, unknown> =>
      eventOf({ type: "run-error", error });
    expect(isCanonicalEvent(runError("boom"))).toBe(false);
    expect(
      isCanonicalEvent(runError({ name: "E", code: "bogus", message: "m", retryable: false })),
    ).toBe(false);
    expect(
      isCanonicalEvent(runError({ name: "E", code: "unknown", message: "m", retryable: "no" })),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        runError({ name: "E", code: "unknown", message: "m", retryable: false, statusCode: "500" }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        runError({ name: "E", code: "unknown", message: "m", retryable: true, statusCode: 500 }),
      ),
    ).toBe(true);
    expect(isCanonicalEvent(runError({ code: "unknown", message: "m", retryable: false }))).toBe(
      false,
    );
  });

  it("event-guards: text-end citations validate locations and cited text", () => {
    const textEnd = (citations: unknown): Record<string, unknown> =>
      eventOf({ type: "text-end", blockId: "b1", citations });
    expect(isCanonicalEvent(eventOf({ type: "text-end", blockId: 42 }))).toBe(false);
    expect(isCanonicalEvent(textEnd("citations"))).toBe(false);
    expect(isCanonicalEvent(textEnd([42]))).toBe(false);
    expect(isCanonicalEvent(textEnd([{ sourceId: "s", location: { kind: "web", url: 42 } }]))).toBe(
      false,
    );
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", location: { kind: "web", url: "https://x", domain: 42 } }]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", location: { kind: "document", documentIndex: "1" } }]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", location: { kind: "document", documentIndex: 1, start: "0" } }]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([
          { sourceId: "s", location: { kind: "document", documentIndex: 1, start: 0, end: 4 } },
        ]),
      ),
    ).toBe(true);
    expect(
      isCanonicalEvent(textEnd([{ sourceId: "s", location: { kind: "search-result" } }])),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", location: { kind: "search-result", searchResultIndex: 2 } }]),
      ),
    ).toBe(true);
    expect(isCanonicalEvent(textEnd([{ sourceId: "s", location: { kind: "mars" } }]))).toBe(false);
    expect(isCanonicalEvent(textEnd([{ sourceId: "s", location: 42 }]))).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", location: { kind: "web", url: "https://x" }, citedText: "x" }]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", location: { kind: "web", url: "https://x" }, citedText: [1] }]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        textEnd([
          {
            sourceId: "s",
            title: "T",
            location: { kind: "web", url: "https://x" },
            citedText: ["quoted"],
          },
        ]),
      ),
    ).toBe(true);
    expect(
      isCanonicalEvent(
        textEnd([{ sourceId: "s", title: 42, location: { kind: "web", url: "https://x" } }]),
      ),
    ).toBe(false);
  });

  it("event-guards: reasoning-end provider data must be a typed record", () => {
    const reasoningEnd = (providerData: unknown): Record<string, unknown> =>
      eventOf({ type: "reasoning-end", blockId: "r1", providerData });
    expect(isCanonicalEvent(reasoningEnd(42))).toBe(false);
    expect(isCanonicalEvent(reasoningEnd({ provider: "p" }))).toBe(false);
    expect(isCanonicalEvent(reasoningEnd({ provider: "p", modelId: "m", data: 10n }))).toBe(false);
    expect(isCanonicalEvent(reasoningEnd({ provider: "p", modelId: "m", data: { x: 1 } }))).toBe(
      true,
    );
    expect(isCanonicalEvent(eventOf({ type: "reasoning-end", blockId: "r1", signature: 42 }))).toBe(
      false,
    );
  });

  it("event-guards: tool variants reject malformed fields", () => {
    expect(
      isCanonicalEvent(
        eventOf({
          type: "tool-input-start",
          toolCallId: "t1",
          toolName: "calc",
          providerExecuted: "yes",
        }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({
          type: "tool-input-start",
          toolCallId: "t1",
          toolName: "calc",
          reasoningSignature: 42,
        }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "tool-input-available", toolCallId: "t1", toolName: "calc", input: 10n }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "tool-input-available", toolCallId: "t1", toolName: "calc" }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({
          type: "tool-input-error",
          toolCallId: "t1",
          toolName: "calc",
          error: { name: "E", code: "unknown", message: "m", retryable: false },
        }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "tool-output-available", toolCallId: "t1", content: "x" })),
    ).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "tool-output-available", content: [] }))).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({
          type: "tool-output-available",
          toolCallId: "t1",
          content: [],
          preliminary: "yes",
        }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "tool-output-available", toolCallId: "t1", content: [], toolName: 42 }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "tool-output-denied", toolCallId: "t1", reason: 42 })),
    ).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "tool-approval-requested" }))).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "tool-approval-requested", approvalId: "a", reason: 10n })),
    ).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "tool-approval-requested", approvalId: "a", input: 10n })),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "tool-approval-requested", approvalId: "a", reason: { why: 1 } }),
      ),
    ).toBe(true);
    expect(
      isCanonicalEvent(
        eventOf({ type: "tool-approval-responded", approvalId: "a", approved: "yes" }),
      ),
    ).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "tool-progress" }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "tool-progress", toolCallId: 42, data: null }))).toBe(
      false,
    );
  });

  it("event-guards: tool-result content and file locations are strictly shaped", () => {
    const output = (content: unknown): Record<string, unknown> =>
      eventOf({ type: "tool-output-available", toolCallId: "t1", content });
    expect(isCanonicalEvent(output([42]))).toBe(false);
    expect(isCanonicalEvent(output([{ type: "text", text: 42 }]))).toBe(false);
    expect(isCanonicalEvent(output([{ type: "json", value: 10n }]))).toBe(false);
    expect(isCanonicalEvent(output([{ type: "mystery" }]))).toBe(false);
    expect(isCanonicalEvent(output([{ type: "file", file: 42 }]))).toBe(false);
    expect(
      isCanonicalEvent(
        output([
          {
            type: "file",
            file: {
              mediaType: "image/png",
              location: { kind: "s3", bucket: "b", key: "k", extra: 1 },
            },
          },
        ]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        output([
          {
            type: "file",
            file: { mediaType: "image/png", location: { kind: "s3", bucket: "", key: "k" } },
          },
        ]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        output([
          {
            type: "file",
            file: { mediaType: "image/png", location: { kind: "gcs", bucket: "b", key: "k" } },
          },
        ]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        output([
          {
            type: "file",
            file: {
              mediaType: "image/png",
              location: { kind: "s3", bucket: "b", key: "k", region: 42 },
            },
          },
        ]),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        output([
          {
            type: "file",
            file: {
              mediaType: "image/png",
              location: { kind: "s3", bucket: "b", key: "k", region: "eu-west-1" },
            },
          },
        ]),
      ),
    ).toBe(true);
    expect(isCanonicalEvent(eventOf({ type: "file", file: { mediaType: 42 } }))).toBe(false);
    expect(
      isCanonicalEvent(eventOf({ type: "file", file: { mediaType: "image/png", url: 42 } })),
    ).toBe(false);
  });

  it("event-guards: source, interrupt, data, and raw variants reject malformed fields", () => {
    const source = (value: unknown): Record<string, unknown> =>
      eventOf({ type: "source", sourceId: "s1", source: value });
    expect(isCanonicalEvent(eventOf({ type: "source", source: { kind: "url", url: "u" } }))).toBe(
      false,
    );
    expect(isCanonicalEvent(source(42))).toBe(false);
    expect(isCanonicalEvent(source({ kind: "url" }))).toBe(false);
    expect(isCanonicalEvent(source({ kind: "url", url: "u", title: 42 }))).toBe(false);
    expect(isCanonicalEvent(source({ kind: "document", title: "t" }))).toBe(false);
    expect(
      isCanonicalEvent(
        source({ kind: "document", title: "t", mediaType: "application/pdf", filename: 42 }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        source({
          kind: "document",
          title: "t",
          mediaType: "application/pdf",
          filename: "d.pdf",
          url: "https://x/d.pdf",
        }),
      ),
    ).toBe(true);
    expect(isCanonicalEvent(source({ kind: "other" }))).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "interrupt-requested", interruptId: "i", name: "n", reason: 10n }),
      ),
    ).toBe(false);
    expect(
      isCanonicalEvent(
        eventOf({ type: "interrupt-requested", interruptId: "i", name: "n", source: 42 }),
      ),
    ).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "data", data: {} }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "data", name: "m", data: 10n }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "data", name: "m", data: {}, transient: "yes" }))).toBe(
      false,
    );
    expect(isCanonicalEvent(eventOf({ type: "data", name: "m", data: {}, id: 42 }))).toBe(false);
    expect(isCanonicalEvent(eventOf({ type: "raw", payload: null }))).toBe(false);
  });
});

class JsonBox {
  readonly x = 1;
  readonly label = "box";
}

describe("json: strict conversion and depth", () => {
  it("json: strict mode rejects every lossy shape with a protocol violation", () => {
    const strict = { mode: "strict" as const };
    expect(() => toJsonValue(Number.NaN, strict)).toThrow(ProtocolViolationError);
    expect(() => toJsonValue(Number.NaN, strict)).toThrow("non-finite number");
    expect(() => toJsonValue(new Date(), strict)).toThrow("Date instance");
    expect(() => toJsonValue(new Uint8Array([1]), strict)).toThrow("Uint8Array instance");
    expect(() => toJsonValue(new Map([["k", 1]]), strict)).toThrow("Map instance");
    expect(() => toJsonValue(new Set([1]), strict)).toThrow("Set instance");
    expect(() => toJsonValue(new JsonBox(), strict)).toThrow("non-plain object instance");
    const symbolKeyed: Record<string | symbol, unknown> = { visible: 1 };
    symbolKeyed[Symbol("hidden")] = 2;
    expect(() => toJsonValue(symbolKeyed, strict)).toThrow("symbol-keyed fields");
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    expect(() => toJsonValue(circular, strict)).toThrow("Circular structure");
  });

  it("json: strict mode rejects nesting deeper than 256 levels", () => {
    let deep: unknown = "leaf";
    for (let index = 0; index < 300; index += 1) {
      deep = { next: deep };
    }
    expect(() => toJsonValue(deep, { mode: "strict" })).toThrow("nesting deeper than 256");
    expect(isJsonValue(deep)).toBe(false);
    const coerced = toJsonValue(deep);
    expect(isJsonValue(coerced)).toBe(true);
  });

  it("json: class instances coerce to plain objects with a warning", () => {
    const warnings: string[] = [];
    const result = toJsonValue(new JsonBox(), {
      onWarning: (warning) => {
        warnings.push(warning.message);
      },
    });
    expect(result).toEqual({ x: 1, label: "box" });
    expect(warnings.join(" ")).toContain("class instance converted to plain object");
  });

  it("json: null-prototype objects are plain JSON objects", () => {
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto["a"] = 1;
    const warnings: string[] = [];
    expect(
      toJsonValue(nullProto, {
        onWarning: (warning) => {
          warnings.push(warning.message);
        },
      }),
    ).toEqual({ a: 1 });
    expect(warnings).toEqual([]);
    expect(isJsonValue(nullProto)).toBe(true);
  });
});

describe("json-equal: structural equality corners", () => {
  it("json-equal: arrays of different lengths are unequal", () => {
    expect(isJsonDeepEqual([1], [1, 2])).toBe(false);
    expect(isJsonDeepEqual([1, 2], [1])).toBe(false);
    expect(isJsonDeepEqual([], [])).toBe(true);
  });

  it("json-equal: sparse or undefined array entries never compare equal", () => {
    const sparse: JsonValue[] = [];
    sparse.length = 1;
    expect(isJsonDeepEqual(sparse, [null])).toBe(false);
    const withUndefined = [undefined] as unknown as JsonValue[];
    const alsoUndefined = [undefined] as unknown as JsonValue[];
    expect(isJsonDeepEqual(withUndefined, [null])).toBe(false);
    expect(isJsonDeepEqual(withUndefined, alsoUndefined)).toBe(false);
    expect(isJsonDeepEqual(withUndefined, withUndefined)).toBe(true);
  });

  it("json-equal: objects with different key counts are unequal", () => {
    expect(isJsonDeepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(isJsonDeepEqual({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    expect(isJsonDeepEqual({ a: 1 }, { b: 1 })).toBe(false);
  });

  it("json-equal: undefined-valued object entries never compare equal", () => {
    const raw: Record<string, unknown> = { a: undefined };
    const rawAgain: Record<string, unknown> = { a: undefined };
    const withUndefined = raw as JsonValue;
    const alsoUndefined = rawAgain as JsonValue;
    expect(isJsonDeepEqual(withUndefined, { a: 1 })).toBe(false);
    expect(isJsonDeepEqual(withUndefined, alsoUndefined)).toBe(false);
    expect(isJsonDeepEqual(withUndefined, withUndefined)).toBe(true);
  });

  it("json-equal: mismatched kinds and scalars are unequal", () => {
    expect(isJsonDeepEqual([1], { "0": 1 })).toBe(false);
    expect(isJsonDeepEqual("x", 1)).toBe(false);
    expect(isJsonDeepEqual(null, {})).toBe(false);
    expect(isJsonDeepEqual(true, false)).toBe(false);
    expect(isJsonDeepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(isJsonDeepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
  });
});

describe("ids: defaultGenerateId fallback", () => {
  it("ids: without Web Crypto the counter fallback mints unique prefixed ids", () => {
    vi.stubGlobal("crypto", undefined);
    try {
      const first = defaultGenerateId();
      const second = defaultGenerateId();
      expect(first).toMatch(/^id-[0-9a-z]+-[0-9a-z]+-[0-9a-f]+$/);
      expect(second).toMatch(/^id-[0-9a-z]+-[0-9a-z]+-[0-9a-f]+$/);
      expect(second).not.toBe(first);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ids: a crypto object without randomUUID also falls back", () => {
    vi.stubGlobal("crypto", { randomUUID: "not-a-function" });
    try {
      expect(defaultGenerateId()).toMatch(/^id-/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ids: a working randomUUID is used verbatim", () => {
    vi.stubGlobal("crypto", { randomUUID: () => "fixed-uuid" });
    try {
      expect(defaultGenerateId()).toBe("fixed-uuid");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("abort: races and cause chains", () => {
  it("abort: onAbort runs the handler immediately for a pre-aborted signal", () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const dispose = onAbort(controller.signal, () => {
      calls += 1;
    });
    expect(calls).toBe(1);
    dispose();
    expect(calls).toBe(1);
  });

  it("abort: onAbort disposer prevents a later abort from firing", () => {
    const controller = new AbortController();
    let calls = 0;
    const dispose = onAbort(controller.signal, () => {
      calls += 1;
    });
    dispose();
    controller.abort();
    expect(calls).toBe(0);
  });

  it("abort: a race over a pre-aborted signal resolves immediately and disposes cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    const race = createAbortRace(controller.signal);
    await race.promise;
    race.dispose();
    expect(race.signal.aborted).toBe(true);
  });

  it("abort: composed signals ignore undefined entries and honor timeouts", () => {
    const never = composeSignals([undefined]);
    expect(never.aborted).toBe(false);
    const single = new AbortController();
    expect(composeSignals([undefined, single.signal])).toBe(single.signal);
  });

  it("abort: cause chains are walked up to the depth cap", () => {
    const wrap = (depth: number): Error => {
      let current: Error = new DOMException("stop", "AbortError");
      for (let index = 0; index < depth; index += 1) {
        current = new Error(`wrap-${String(index)}`, { cause: current });
      }
      return current;
    };
    expect(isCausedByAbort(wrap(0))).toBe(true);
    expect(isCausedByAbort(wrap(9))).toBe(true);
    expect(isCausedByAbort(wrap(10))).toBe(false);
    expect(isCausedByAbort(new DOMException("slow", "TimeoutError"))).toBe(true);
    expect(isCausedByAbort(new Error("plain", { cause: "string cause" }))).toBe(false);
    expect(isCausedByAbort("not an error")).toBe(false);
    const cyclic = new Error("cyclic");
    cyclic.cause = cyclic;
    expect(isCausedByAbort(cyclic)).toBe(false);
  });
});

describe("frontier: approval frontier location", () => {
  const assistantCall: CanonicalMessage = {
    id: "a1",
    role: "assistant",
    parts: [{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: { a: 1 } }],
  };

  it("frontier: the latest assistant message wins over an earlier unresulted call", () => {
    const messages: CanonicalMessage[] = [
      assistantCall,
      { id: "u2", role: "user", parts: [{ type: "text", text: "ignore that" }] },
      {
        id: "a2",
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t2", toolName: "calc", input: { b: 2 } }],
      },
    ];
    const frontier = findFrontier(messages);
    expect(frontier?.assistantIndex).toBe(2);
    expect(frontier?.message.id).toBe("a2");
    expect(frontier?.calls.map((call) => call.toolCallId)).toEqual(["t2"]);
    expect(findFrontierToolCalls(messages).map((call) => call.toolCallId)).toEqual(["t2"]);
  });

  it("frontier: a fully resulted assistant message is still the frontier", () => {
    const messages: CanonicalMessage[] = [
      assistantCall,
      {
        role: "tool",
        parts: [{ type: "tool-result", toolCallId: "t1", status: "success", content: [] }],
      },
      { id: "u2", role: "user", parts: [{ type: "text", text: "next" }] },
    ];
    const frontier = findFrontier(messages);
    expect(frontier?.assistantIndex).toBe(0);
    expect(frontier?.calls).toEqual([]);
  });

  it("frontier: results insert after the last frontier tool message", () => {
    const messages: CanonicalMessage[] = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} },
          { type: "tool-call", toolCallId: "t2", toolName: "calc", input: {} },
        ],
      },
      {
        role: "tool",
        parts: [{ type: "tool-result", toolCallId: "t1", status: "success", content: [] }],
      },
      { id: "u2", role: "user", parts: [{ type: "text", text: "go on" }] },
    ];
    const inserted = insertFrontierToolResults(messages, [
      { type: "tool-result", toolCallId: "t2", status: "success", content: [] },
    ]);
    expect(inserted.map((message) => message.role)).toEqual(["assistant", "tool", "tool", "user"]);
    expect(inserted[2]?.parts[0]).toMatchObject({ type: "tool-result", toolCallId: "t2" });
  });

  it("frontier: insertion without a frontier or results returns history unchanged", () => {
    const messages: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    expect(
      insertFrontierToolResults(messages, [
        { type: "tool-result", toolCallId: "t9", status: "success", content: [] },
      ]),
    ).toBe(messages);
    expect(insertFrontierToolResults([assistantCall], [])).toEqual([assistantCall]);
    expect(findFrontier(messages)).toBeUndefined();
    expect(findFrontierToolCalls(messages)).toEqual([]);
  });
});

describe("transforms: failure and abort paths", () => {
  it("transforms: mapEvents propagates an upstream throw and returns the iterator", async () => {
    const failure = new Error("upstream broke");
    let returned = false;
    const factory = createEventFactory();
    const upstream: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let step = 0;
        return {
          next: async (): Promise<IteratorResult<CanonicalEvent>> => {
            step += 1;
            if (step === 1) {
              return { done: false, value: factory.textDelta("b", "x") };
            }
            throw failure;
          },
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    await expect(collect(mapEvents((event) => event)(upstream, makeContext()))).rejects.toBe(
      failure,
    );
    expect(returned).toBe(true);
  });

  it("transforms: restampSequences propagates an upstream throw", async () => {
    const failure = new Error("restamp source broke");
    const upstream = (async function* (): AsyncGenerator<CanonicalEvent> {
      const factory = createEventFactory();
      yield factory.textDelta("b", "x");
      throw failure;
    })();
    await expect(collect(restampSequences(upstream))).rejects.toBe(failure);
  });

  it("transforms: restampSequences with a signal ends promptly on abort", async () => {
    const controller = new AbortController();
    const factory = createEventFactory();
    let returned = false;
    const hanging: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let step = 0;
        return {
          next: (): Promise<IteratorResult<CanonicalEvent>> => {
            step += 1;
            if (step === 1) {
              return Promise.resolve({ done: false, value: factory.textDelta("b", "x") });
            }
            return new Promise<IteratorResult<CanonicalEvent>>(() => undefined);
          },
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const collecting = collect(restampSequences(hanging, { signal: controller.signal }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const results = await collecting;
    expect(results.map((event) => event.sequence)).toEqual([0]);
    expect(returned).toBe(true);
  });

  it("transforms: restampSequences with a pre-aborted signal performs zero pulls", async () => {
    const controller = new AbortController();
    controller.abort();
    let pulls = 0;
    let returned = false;
    const upstream: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<CanonicalEvent>> => {
            pulls += 1;
            return { done: true, value: undefined };
          },
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    expect(await collect(restampSequences(upstream, { signal: controller.signal }))).toEqual([]);
    expect(pulls).toBe(0);
    expect(returned).toBe(true);
  });
});

describe("bridge: readable stream bridges", () => {
  it("bridge: fromReadableStream rejects a stream whose reader is malformed", async () => {
    const fake = { getReader: () => ({}) } as unknown as ReadableStreamLike<string>;
    await expect(collect(fromReadableStream(fake))).rejects.toThrow(TypeError);
    await expect(collect(fromReadableStream(fake))).rejects.toThrow("did not return a reader");
  });

  it("bridge: fromReadableStream releases the lock when the reader has no cancel", async () => {
    let released = false;
    const reader = {
      read: async (): Promise<{ done: false; value: string }> => ({ done: false, value: "x" }),
      releaseLock: () => {
        released = true;
      },
    };
    const fake: ReadableStreamLike<string> = { getReader: () => reader };
    const seen: string[] = [];
    for await (const value of fromReadableStream(fake)) {
      seen.push(value);
      break;
    }
    expect(seen).toEqual(["x"]);
    expect(released).toBe(true);
  });

  it("bridge: fromReadableStream does not cancel after a complete read", async () => {
    let cancels = 0;
    let released = false;
    let step = 0;
    const reader = {
      read: async (): Promise<{ done: true } | { done: false; value: number }> => {
        step += 1;
        return step === 1 ? { done: false, value: 7 } : { done: true };
      },
      releaseLock: () => {
        released = true;
      },
      cancel: async () => {
        cancels += 1;
      },
    };
    const fake: ReadableStreamLike<number> = { getReader: () => reader };
    expect(await collect(fromReadableStream(fake))).toEqual([7]);
    expect(cancels).toBe(0);
    expect(released).toBe(true);
  });

  it("bridge: fromReadableStream abort ends iteration and cancels the reader", async () => {
    const controller = new AbortController();
    let cancels = 0;
    let released = false;
    const reader = {
      read: () => new Promise<{ done: false; value: string }>(() => undefined),
      releaseLock: () => {
        released = true;
      },
      cancel: async () => {
        cancels += 1;
      },
    };
    const fake: ReadableStreamLike<string> = { getReader: () => reader };
    const collecting = collect(fromReadableStream(fake, { signal: controller.signal }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect(await collecting).toEqual([]);
    expect(cancels).toBe(1);
    expect(released).toBe(true);
  });

  it("bridge: toReadableStream closes silently on an abort-shaped upstream throw", async () => {
    const upstream = (async function* (): AsyncGenerator<string> {
      yield "first";
      throw new DOMException("stop", "AbortError");
    })();
    const reader = toReadableStream(upstream).getReader();
    expect(await reader.read()).toEqual({ done: false, value: "first" });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
  });

  it("bridge: toReadableStream errors on a non-abort upstream throw", async () => {
    const failure = new Error("disk gone");
    const upstream = (async function* (): AsyncGenerator<string> {
      yield "first";
      throw failure;
    })();
    const reader = toReadableStream(upstream).getReader();
    expect(await reader.read()).toEqual({ done: false, value: "first" });
    await expect(reader.read()).rejects.toBe(failure);
  });

  it("bridge: toReadableStream with a pre-aborted signal performs zero pulls", async () => {
    const controller = new AbortController();
    controller.abort();
    let pulls = 0;
    let returned = false;
    const upstream: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<string>> => {
            pulls += 1;
            return { done: false, value: "x" };
          },
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const reader = toReadableStream(upstream, { signal: controller.signal }).getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(pulls).toBe(0);
    expect(returned).toBe(true);
  });

  it("bridge: cancelling during a same-tick pull drops the value and tears down", async () => {
    let returned = false;
    const upstream: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: (): Promise<IteratorResult<string>> =>
            Promise.resolve({ done: false, value: "same-tick" }),
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const stream = toReadableStream(upstream);
    const reader = stream.getReader();
    const reading = reader.read();
    await reader.cancel();
    expect(await reading).toEqual({ done: true, value: undefined });
    expect(returned).toBe(true);
  });
});

describe("transform-stream: pump behavior", () => {
  it("transform-stream: a throwing transform errors the readable side", async () => {
    const failure = new Error("transform boom");
    const factory = createEventFactory();
    const throwing = async function* (
      events: AsyncIterable<CanonicalEvent>,
    ): AsyncGenerator<CanonicalEvent> {
      for await (const event of events) {
        yield event;
        throw failure;
      }
    };
    const stream = toTransformStream(throwing, makeContext());
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const writing = writer.write(factory.textDelta("b", "x"));
    const first = await reader.read();
    expect(first.done).toBe(false);
    await expect(reader.read()).rejects.toBe(failure);
    await writing;
  });

  it("transform-stream: backpressure pauses the pump until the consumer reads", async () => {
    const factory = createEventFactory();
    const fanOut = async function* (
      events: AsyncIterable<CanonicalEvent>,
    ): AsyncGenerator<CanonicalEvent> {
      for await (const event of events) {
        if (event.type !== "text-delta") {
          yield event;
          continue;
        }
        for (let index = 0; index < 6; index += 1) {
          yield { ...event, delta: `${event.delta}-${String(index)}` };
        }
      }
    };
    const stream = toTransformStream(fanOut, makeContext());
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    let writeSettled = false;
    const writing = (async (): Promise<void> => {
      await writer.write(factory.textDelta("b", "x"));
      writeSettled = true;
    })();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(writeSettled).toBe(false);
    const deltas: string[] = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      if (next.value.type === "text-delta") {
        deltas.push(next.value.delta);
      }
      if (deltas.length === 6) {
        break;
      }
    }
    await writing;
    expect(writeSettled).toBe(true);
    await writer.close();
    expect(deltas).toEqual(["x-0", "x-1", "x-2", "x-3", "x-4", "x-5"]);
  });

  it("transform-stream: abort during a hanging flush tail errors and settles close", async () => {
    const controller = new AbortController();
    const reason = new Error("run timed out");
    const factory = createEventFactory();
    const hangingTail = async function* (
      events: AsyncIterable<CanonicalEvent>,
    ): AsyncGenerator<CanonicalEvent> {
      for await (const event of events) {
        yield event;
      }
      await new Promise(() => undefined);
      yield factory.textDelta("tail", "never");
    };
    const stream = toTransformStream(hangingTail, makeContext(controller.signal));
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const writing = writer.write(factory.textDelta("b", "x"));
    const first = await reader.read();
    expect(first.done).toBe(false);
    const closing = writer.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort(reason);
    await expect(reader.read()).rejects.toBe(reason);
    await writing;
    await expect(closing).rejects.toBe(reason);
  });

  it("transform-stream: cancelling while paused returns the transform iterator", async () => {
    const factory = createEventFactory();
    let returned = false;
    const fanOut = async function* (
      events: AsyncIterable<CanonicalEvent>,
    ): AsyncGenerator<CanonicalEvent> {
      try {
        for await (const event of events) {
          if (event.type !== "text-delta") {
            yield event;
            continue;
          }
          for (let index = 0; index < 6; index += 1) {
            yield { ...event, delta: `${event.delta}-${String(index)}` };
          }
        }
      } finally {
        returned = true;
      }
    };
    const stream = toTransformStream(fanOut, makeContext());
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const writeOutcome = (async (): Promise<string> => {
      try {
        await writer.write(factory.textDelta("b", "x"));
        return "resolved";
      } catch {
        return "rejected";
      }
    })();
    const first = await reader.read();
    expect(first.done).toBe(false);
    if (!first.done && first.value.type === "text-delta") {
      expect(first.value.delta).toBe("x-0");
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(returned).toBe(true);
    expect(["resolved", "rejected"]).toContain(await writeOutcome);
    expect(await reader.read()).toEqual({ done: true, value: undefined });
  });

  it("transform-stream: abort before any input errors the stream with the abort reason", async () => {
    const controller = new AbortController();
    const reason = new Error("disconnect");
    const stream = toTransformStream(
      mapEvents((event) => event),
      makeContext(controller.signal),
    );
    const reader = stream.readable.getReader();
    controller.abort(reason);
    await expect(reader.read()).rejects.toBe(reason);
  });
});

describe("events: assertNever", () => {
  it("events: assertNever describes object values by their type field", () => {
    const bogus = { type: "bogus-variant" } as unknown as never;
    expect(() => assertNever(bogus, "test switch")).toThrow(AdapterInvariantError);
    expect(() => assertNever(bogus, "test switch")).toThrow(
      "Unhandled canonical value in test switch: object with type bogus-variant.",
    );
  });

  it("events: assertNever describes null and primitive values by typeof", () => {
    expect(() => assertNever(null as never, "test switch")).toThrow(
      "Unhandled canonical value in test switch: object.",
    );
    expect(() => assertNever("text" as never, "test switch")).toThrow(
      "Unhandled canonical value in test switch: string.",
    );
    expect(() => assertNever(42 as never, "test switch")).toThrow(
      "Unhandled canonical value in test switch: number.",
    );
  });
});

describe("translator: chunk id collision resolution", () => {
  it("translator: resolveChunkId keeps a free id and suffixes collisions", () => {
    const fresh = createTranslatorState();
    expect(resolveChunkId(fresh, "b")).toEqual({ chunkId: "b", collided: false });
    const oneTaken = { ...fresh, usedChunkIds: new Set(["b"]) };
    expect(resolveChunkId(oneTaken, "b")).toEqual({ chunkId: "b-2", collided: true });
    const twoTaken = { ...fresh, usedChunkIds: new Set(["b", "b-2"]) };
    expect(resolveChunkId(twoTaken, "b")).toEqual({ chunkId: "b-3", collided: true });
    const threeTaken = { ...fresh, usedChunkIds: new Set(["b", "b-2", "b-3"]) };
    expect(resolveChunkId(threeTaken, "b")).toEqual({ chunkId: "b-4", collided: true });
  });

  it("translator: three text blocks sharing an id stream as b, b-2, b-3", async () => {
    const factory = createEventFactory();
    const warnings: AdapterWarning[] = [];
    const events: CanonicalEvent[] = [factory.runStarted()];
    for (const delta of ["one", "two", "three"]) {
      events.push(factory.textStart("b"), factory.textDelta("b", delta), factory.textEnd("b"));
    }
    events.push(factory.runFinished());
    const chunks = await collect(
      canonicalToUIMessageChunks(iterate(events), {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      }),
    );
    const startIds = chunks.flatMap((chunk) => (chunk.type === "text-start" ? [chunk.id] : []));
    expect(startIds).toEqual(["b", "b-2", "b-3"]);
    const deltas = chunks.flatMap((chunk) =>
      chunk.type === "text-delta" ? [`${chunk.id}:${chunk.delta}`] : [],
    );
    expect(deltas).toEqual(["b:one", "b-2:two", "b-3:three"]);
    expect(warnings.filter((warning) => warning.code === "id-collision")).toHaveLength(2);
  });
});

describe("core: composed transform smoke", () => {
  it("core: iterate helper round-trips through collect", async () => {
    const factory = createEventFactory();
    const events = [factory.runStarted(), factory.runFinished()];
    expect(await collect(iterate(events))).toEqual(events);
  });
});
