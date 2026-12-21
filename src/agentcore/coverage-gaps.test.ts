/**
 * Coverage-gap tests for the AgentCore edge (SPEC §6.4–§6.5): SSE
 * upstream-throw and abort-reason handling, frame classification
 * corners (error-detail extraction, double encoding, shorthand and
 * `{data}` recursion, strict envelopes), and legacy WireEvent mapper
 * terminals, usage holding, and error-detail shapes.
 */

import { describe, expect, it } from "vitest";

import { deserializeAdapterError } from "../ai-sdk/deserialize-error.js";
import type { SerializedAdapterError } from "../core/errors.js";
import { createLegacyWireMapper } from "./legacy-wire.js";
import type { LegacyWireEvent } from "./legacy-guard.js";
import { classifyFrame, type ClassifyOptions } from "./normalize-classify.js";
import { parseSseStream, type SseFrame } from "./sse.js";

function causeMessage(error: SerializedAdapterError): string {
  const live = deserializeAdapterError(error);
  const cause: unknown = live.cause;
  return cause instanceof Error ? cause.message : String(cause);
}

function classify(data: string, options?: Partial<ClassifyOptions>, event?: string) {
  const frame: SseFrame = { data, ...(event !== undefined ? { event } : {}) };
  return classifyFrame(frame, {
    strictEnvelopes: options?.strictEnvelopes ?? false,
    isStrandsEvent: options?.isStrandsEvent,
  });
}

function wire(event: Record<string, unknown>): LegacyWireEvent {
  return event as LegacyWireEvent;
}

describe("sse: upstream failures and abort reasons", () => {
  it("sse: an upstream byte-source throw propagates after earlier frames", async () => {
    const failure = new Error("socket reset");
    let pulls = 0;
    const bytes: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<Uint8Array>> {
            pulls += 1;
            if (pulls === 1) {
              return Promise.resolve({
                done: false,
                value: new TextEncoder().encode("data: first\n\n"),
              });
            }
            return Promise.reject(failure);
          },
        };
      },
    };
    const frames: SseFrame[] = [];
    await expect(async () => {
      for await (const frame of parseSseStream(bytes)) {
        frames.push(frame);
      }
    }).rejects.toBe(failure);
    expect(frames).toEqual([{ data: "first" }]);
  });

  it("sse: aborting with a custom reason throws that reason", async () => {
    const controller = new AbortController();
    const reason = new Error("client went away");
    let returned = false;
    const bytes: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined),
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const parsing = (async (): Promise<SseFrame[]> => {
      const frames: SseFrame[] = [];
      for await (const frame of parseSseStream(bytes, { signal: controller.signal })) {
        frames.push(frame);
      }
      return frames;
    })();
    controller.abort(reason);
    await expect(parsing).rejects.toBe(reason);
    expect(returned).toBe(true);
  });

  it("sse: abort without a signal reason falls back to a generic abort error", async () => {
    let abortListener: (() => void) | undefined;
    let returned = false;
    const signal = {
      aborted: false,
      reason: undefined,
      addEventListener: (_type: string, listener: () => void) => {
        abortListener = listener;
      },
      removeEventListener: () => undefined,
    } as unknown as AbortSignal;
    const bytes: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<Uint8Array>>(() => undefined),
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const parsing = (async (): Promise<SseFrame[]> => {
      const frames: SseFrame[] = [];
      for await (const frame of parseSseStream(bytes, { signal })) {
        frames.push(frame);
      }
      return frames;
    })();
    await new Promise((resolve) => setTimeout(resolve, 10));
    abortListener?.();
    await expect(parsing).rejects.toThrow("SSE parsing aborted.");
    expect(returned).toBe(true);
  });
});

describe("normalize-classify: error frames", () => {
  it("normalize-classify: event error prefers the message field over error", () => {
    const { action, warnings } = classify(
      JSON.stringify({ error_type: "ServerError", message: "detail here", error: "other" }),
      undefined,
      "error",
    );
    expect(warnings).toEqual([]);
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(action.error.message).toBe("AgentCore stream reported an error.");
      expect(causeMessage(action.error)).toBe("detail here");
    }
  });

  it("normalize-classify: event error reads the error field when no message exists", () => {
    const { action } = classify(JSON.stringify({ error: "kaput" }), undefined, "error");
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(causeMessage(action.error)).toBe("kaput");
    }
  });

  it("normalize-classify: event error with a non-record payload keeps the raw text", () => {
    const data = JSON.stringify("plain failure");
    const { action } = classify(data, undefined, "error");
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(causeMessage(action.error)).toBe(data);
    }
  });

  it("normalize-classify: event error with unusable fields keeps the raw text", () => {
    const data = JSON.stringify({ error: 42, message: null });
    const { action } = classify(data, undefined, "error");
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(causeMessage(action.error)).toBe(data);
    }
    const malformed = classify("{not json", undefined, "error");
    expect(malformed.action.kind).toBe("error");
    if (malformed.action.kind === "error") {
      expect(causeMessage(malformed.action.error)).toBe("{not json");
    }
  });

  it("normalize-classify: long error detail is truncated to 500 chars in the cause", () => {
    const detail = "x".repeat(600);
    const { action } = classify(JSON.stringify({ message: detail }), undefined, "error");
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(action.error.message).toBe("AgentCore stream reported an error.");
      expect(causeMessage(action.error)).toBe("x".repeat(500));
    }
  });
});

describe("normalize-classify: payload shapes", () => {
  it("normalize-classify: empty frame data is ignored without warnings", () => {
    const { action, warnings } = classify("");
    expect(action).toEqual({ kind: "ignore" });
    expect(warnings).toEqual([]);
  });

  it("normalize-classify: an empty text shorthand is ignored", () => {
    const { action } = classify(JSON.stringify({ text: "" }));
    expect(action).toEqual({ kind: "ignore" });
  });

  it("normalize-classify: a record with message and error_type is a stream error", () => {
    const { action } = classify(JSON.stringify({ message: "kaput", error_type: "ServerError" }));
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(action.error.message).toBe("AgentCore stream reported an error.");
      expect(causeMessage(action.error)).toBe("kaput");
    }
  });

  it("normalize-classify: a record with a string error is a stream error", () => {
    const { action } = classify(JSON.stringify({ error: "broken pipe" }));
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(causeMessage(action.error)).toBe("broken pipe");
    }
  });

  it("normalize-classify: double-encoded object payloads decode once more with a warning", () => {
    const inner = JSON.stringify({ text: "hi" });
    const { action, warnings } = classify(JSON.stringify(inner));
    expect(action).toEqual({ kind: "shorthand", text: "hi" });
    expect(warnings.map((warning) => warning.code)).toEqual(["double-encoded-payload"]);
  });

  it("normalize-classify: strict mode keeps double-encoded payloads raw", () => {
    const inner = JSON.stringify({ text: "hi" });
    const { action, warnings } = classify(JSON.stringify(inner), { strictEnvelopes: true });
    expect(action).toEqual({ kind: "raw", payload: inner });
    expect(warnings.map((warning) => warning.code)).toEqual(["double-encoded-payload"]);
  });

  it("normalize-classify: a double-encoded scalar stays shorthand text", () => {
    const { action, warnings } = classify(JSON.stringify("42"));
    expect(action).toEqual({ kind: "shorthand", text: "42" });
    expect(warnings).toEqual([]);
    const quoted = classify(JSON.stringify(JSON.stringify("hello")));
    // Only object double-encoding unwraps; a quoted scalar stays literal.
    expect(quoted.action).toEqual({ kind: "shorthand", text: '"hello"' });
  });

  it("normalize-classify: an empty JSON string payload is ignored", () => {
    const { action } = classify(JSON.stringify(""));
    expect(action).toEqual({ kind: "ignore" });
  });

  it("normalize-classify: data wrappers recurse one level into records and strings", () => {
    expect(classify(JSON.stringify({ data: { text: "wrapped" } })).action).toEqual({
      kind: "shorthand",
      text: "wrapped",
    });
    expect(classify(JSON.stringify({ data: "plain words" })).action).toEqual({
      kind: "shorthand",
      text: "plain words",
    });
    expect(classify(JSON.stringify({ data: { data: { text: "deep" } } })).action.kind).toBe("raw");
  });

  it("normalize-classify: non-object JSON falls back to a raw envelope with a warning", () => {
    const number = classify("42");
    expect(number.action).toEqual({ kind: "raw", payload: 42 });
    expect(number.warnings.map((warning) => warning.code)).toEqual(["unknown-envelope"]);
    const array = classify("[1,2]");
    expect(array.action).toEqual({ kind: "raw", payload: [1, 2] });
    const nul = classify("null");
    expect(nul.action).toEqual({ kind: "raw", payload: null });
  });

  it("normalize-classify: unknown envelopes throw in strict mode", () => {
    expect(() => classify(JSON.stringify({ mystery: true }), { strictEnvelopes: true })).toThrow(
      "Unknown AgentCore envelope (strict mode).",
    );
    expect(() => classify("42", { strictEnvelopes: true })).toThrow(
      "Unknown AgentCore envelope (strict mode).",
    );
  });

  it("normalize-classify: DONE frames are ignored with a warning", () => {
    const { action, warnings } = classify(" [DONE] ");
    expect(action).toEqual({ kind: "ignore" });
    expect(warnings.map((warning) => warning.code)).toEqual(["unknown-envelope"]);
  });

  it("normalize-classify: strands frames without a translator are a configuration error", () => {
    const { action } = classify(JSON.stringify({ type: "beforeModelCallEvent" }));
    expect(action.kind).toBe("error");
    if (action.kind === "error") {
      expect(action.error.code).toBe("configuration");
      expect(action.error.message).toContain("no strandsTranslator is configured");
    }
  });

  it("normalize-classify: a wired strands guard wins over other shapes", () => {
    const value = { type: "beforeModelCallEvent" };
    const { action } = classify(JSON.stringify(value), {
      isStrandsEvent: (candidate) =>
        typeof candidate === "object" &&
        candidate !== null &&
        Reflect.get(candidate, "type") === "beforeModelCallEvent",
    });
    expect(action).toEqual({ kind: "strands", value });
  });

  it("normalize-classify: canonical and legacy frames pass through by kind", () => {
    const canonical = {
      type: "text-delta",
      runId: "run-1",
      sequence: 3,
      blockId: "b1",
      delta: "hi",
    };
    expect(classify(JSON.stringify(canonical)).action).toEqual({
      kind: "canonical",
      event: canonical,
    });
    const legacy = { type: "text-delta", text: "hi" };
    expect(classify(JSON.stringify(legacy)).action).toEqual({ kind: "legacy", event: legacy });
  });
});

describe("legacy-wire: terminals and usage", () => {
  it("legacy-wire: an unrecognized legacy type is ignored without drafts", () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(wire({ type: "future-thing", text: "hi" }));
    expect(result.drafts).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.terminal).toBeUndefined();
    expect(mapper.close()).toEqual({ drafts: [], warnings: [] });
  });

  it("legacy-wire: error terminals carry held usage", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(
      wire({ type: "usage", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } }),
    );
    const result = mapper.push(wire({ type: "error", error: "boom" }));
    expect(result.terminal?.kind).toBe("error");
    expect(result.terminal?.usage).toEqual({ inputTokens: 3, outputTokens: 2, totalTokens: 5 });
  });

  it("legacy-wire: done terminals carry held usage and mapped stop reasons", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(wire({ type: "usage", usage: { totalTokens: 9 } }));
    const result = mapper.push(wire({ type: "done", stopReason: "maxTokens" }));
    expect(result.terminal).toEqual({
      kind: "finished",
      finishReason: "length",
      usage: { totalTokens: 9 },
    });
  });

  it("legacy-wire: close surfaces held usage when no terminal carried it", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(wire({ type: "usage", usage: { inputTokens: 1, totalTokens: 1 } }));
    const closed = mapper.close();
    expect(closed.usage).toEqual({ inputTokens: 1, totalTokens: 1 });
    expect(closed.drafts).toEqual([]);
    expect(closed.warnings).toEqual([]);
  });

  it("legacy-wire: closing an open reasoning block ends it without a truncation warning", () => {
    const mapper = createLegacyWireMapper();
    const pushed = mapper.push(wire({ type: "reasoning-delta", text: "thinking" }));
    expect(pushed.drafts.map((draft) => draft.type)).toEqual([
      "reasoning-start",
      "reasoning-delta",
    ]);
    const closed = mapper.close();
    expect(closed.drafts).toEqual([{ type: "reasoning-end", blockId: "reasoning-0" }]);
    expect(closed.warnings).toEqual([]);
  });

  it("legacy-wire: closing an open text block warns about truncation", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(wire({ type: "text-delta", text: "partial" }));
    const closed = mapper.close();
    expect(closed.drafts).toEqual([{ type: "text-end", blockId: "text-0" }]);
    expect(closed.warnings.map((warning) => warning.code)).toEqual(["text-truncated"]);
  });
});

describe("legacy-wire: error detail shapes", () => {
  it("legacy-wire: string errors travel in the cause, not the fixed message", () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(wire({ type: "error", error: "db down" }));
    expect(result.terminal?.kind).toBe("error");
    if (result.terminal?.kind === "error") {
      expect(result.terminal.error.message).toBe("Legacy agent reported an error.");
      expect(causeMessage(result.terminal.error)).toBe("db down");
    }
  });

  it("legacy-wire: record errors use their string message", () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(wire({ type: "error", error: { message: "recorded failure" } }));
    expect(result.terminal?.kind).toBe("error");
    if (result.terminal?.kind === "error") {
      expect(causeMessage(result.terminal.error)).toBe("recorded failure");
    }
  });

  it("legacy-wire: record errors without a string message fall back to unknown", () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(wire({ type: "error", error: { message: 42 } }));
    expect(result.terminal?.kind).toBe("error");
    if (result.terminal?.kind === "error") {
      expect(causeMessage(result.terminal.error)).toBe("unknown legacy error");
    }
  });

  it("legacy-wire: non-string non-record errors are stringified", () => {
    const numeric = createLegacyWireMapper().push(wire({ type: "error", error: 42 }));
    expect(numeric.terminal?.kind).toBe("error");
    if (numeric.terminal?.kind === "error") {
      expect(causeMessage(numeric.terminal.error)).toBe("42");
    }
    const nul = createLegacyWireMapper().push(wire({ type: "error", error: null }));
    expect(nul.terminal?.kind).toBe("error");
    if (nul.terminal?.kind === "error") {
      expect(causeMessage(nul.terminal.error)).toBe("null");
    }
  });

  it("legacy-wire: long error detail is truncated to 500 chars", () => {
    const mapper = createLegacyWireMapper();
    const result = mapper.push(wire({ type: "error", error: "y".repeat(600) }));
    expect(result.terminal?.kind).toBe("error");
    if (result.terminal?.kind === "error") {
      expect(causeMessage(result.terminal.error)).toBe("y".repeat(500));
    }
  });

  it("legacy-wire: an error terminal closes an open text block with a truncation warning", () => {
    const mapper = createLegacyWireMapper();
    mapper.push(wire({ type: "text-delta", text: "partial answer" }));
    const result = mapper.push(wire({ type: "error", error: "boom" }));
    expect(result.drafts).toEqual([{ type: "text-end", blockId: "text-0" }]);
    expect(result.warnings.map((warning) => warning.code)).toEqual(["text-truncated"]);
    expect(result.terminal?.kind).toBe("error");
  });
});
