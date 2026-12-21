/**
 * Coverage-gap tests for message accumulation (SPEC §3.6): duplicate
 * block starts, tombstoned blocks, reasoning fidelity, redaction
 * targeting, lossy-payload sanitization, approval lifecycles,
 * output-without-input synthesis, history-form splitting, and the
 * framing exhaustiveness guard.
 */

import { describe, expect, it } from "vitest";

import { accumulateMessage } from "./accumulate.js";
import { splitAccumulatedParts } from "./accumulate-split.js";
import { appendPart, createAccumulationState, upsertToolCallPart } from "./accumulate-state.js";
import { AdapterInvariantError } from "./errors.js";
import type { CanonicalEvent } from "./events.js";
import type {
  CanonicalMessage,
  CanonicalPart,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
} from "./messages.js";
import type { AdapterWarning } from "./warnings.js";
import { createEventFactory, iterate } from "../test-utils/events.js";

let manualSequence = 1000;

function manual(fields: Record<string, unknown>): CanonicalEvent {
  manualSequence += 1;
  return { runId: "run-1", sequence: manualSequence, ...fields } as unknown as CanonicalEvent;
}

type Accumulated = {
  messages: readonly CanonicalMessage[];
  outcome: { status: string };
  warnings: AdapterWarning[];
};

async function accumulate(events: readonly CanonicalEvent[]): Promise<Accumulated> {
  const warnings: AdapterWarning[] = [];
  const result = await accumulateMessage(iterate(events), {
    onWarning: (warning) => {
      warnings.push(warning);
    },
  });
  return { messages: result.messages, outcome: result.outcome, warnings };
}

function partsOf(messages: readonly CanonicalMessage[]): CanonicalPart[] {
  return messages.flatMap((message) => message.parts);
}

function textParts(messages: readonly CanonicalMessage[]): string[] {
  return partsOf(messages).flatMap((part) => (part.type === "text" ? [part.text] : []));
}

function toolCall(
  messages: readonly CanonicalMessage[],
  toolCallId: string,
): CanonicalToolCallPart {
  const found = partsOf(messages).find(
    (part): part is CanonicalToolCallPart =>
      part.type === "tool-call" && part.toolCallId === toolCallId,
  );
  if (found === undefined) {
    throw new Error(`no tool-call part for ${toolCallId}`);
  }
  return found;
}

function toolResults(messages: readonly CanonicalMessage[]): CanonicalToolResultPart[] {
  return partsOf(messages).filter(
    (part): part is CanonicalToolResultPart => part.type === "tool-result",
  );
}

function warningCodes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

describe("accumulate: text and reasoning blocks", () => {
  it("accumulate: a duplicate text-start is ignored and deltas keep flowing", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "a"),
      factory.textStart("b1"),
      factory.textDelta("b1", "b"),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual(["ab"]);
  });

  it("accumulate: a delta after an empty block ended is dropped with the tombstone", async () => {
    const factory = createEventFactory();
    const { messages, outcome } = await accumulate([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textEnd("b1"),
      factory.textDelta("b1", "late"),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual([]);
    expect(outcome.status).toBe("completed");
  });

  it("accumulate: text-end for an unknown block is ignored", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.textEnd("ghost"),
      factory.textStart("b1"),
      factory.textDelta("b1", "kept"),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual(["kept"]);
  });

  it("accumulate: citations land on a live text part but not on a tombstone", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "cited"),
      factory.textEndWithCitations("b1"),
      factory.textStart("b2"),
      factory.textEnd("b2"),
      factory.textEndWithCitations("b2"),
      factory.runFinished(),
    ]);
    const parts = partsOf(messages).filter((part) => part.type === "text");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      type: "text",
      text: "cited",
      citations: [{ sourceId: "s-1" }],
    });
  });

  it("accumulate: a duplicate reasoning-start is ignored", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.reasoningStart("r1"),
      factory.reasoningDelta("r1", "a"),
      factory.reasoningStart("r1"),
      factory.reasoningDelta("r1", "b"),
      factory.reasoningEnd("r1"),
      factory.runFinished(),
    ]);
    const reasoning = partsOf(messages).filter((part) => part.type === "reasoning");
    expect(reasoning).toEqual([{ type: "reasoning", text: "ab" }]);
  });

  it("accumulate: an empty reasoning block with a signature is retained", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.reasoningStart("r1"),
      factory.reasoningEnd("r1", { signature: "sig-1" }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "reasoning",
      text: "",
      signature: "sig-1",
    });
  });

  it("accumulate: reasoning-end keeps redacted content and provider data", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.reasoningStart("r1"),
      factory.reasoningDelta("r1", "thinking"),
      manual({
        type: "reasoning-end",
        blockId: "r1",
        redactedContent: "rc-1",
        providerData: { provider: "p", modelId: "m", data: { k: 1 } },
      }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "reasoning",
      text: "thinking",
      redactedContent: "rc-1",
      providerData: { provider: "p", modelId: "m", data: { k: 1 } },
    });
  });

  it("accumulate: an empty reasoning block without fidelity is dropped", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.reasoningStart("r1"),
      factory.reasoningEnd("r1"),
      factory.runFinished(),
    ]);
    expect(partsOf(messages).filter((part) => part.type === "reasoning")).toEqual([]);
  });

  it("accumulate: a reasoning delta without a start opens the block implicitly", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.reasoningDelta("r1", "implicit"),
      factory.reasoningEnd("r1"),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({ type: "reasoning", text: "implicit" });
  });
});

describe("accumulate: redaction, data, sources, interrupts, terminals", () => {
  it("accumulate: redaction replaces the most recent closed block in the step", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.stepStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "secret"),
      factory.textEnd("b1"),
      factory.data("strands-redaction", { replaceContent: "[redacted]" }),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual(["[redacted]"]);
    expect(partsOf(messages)).toContainEqual(
      expect.objectContaining({ type: "data", name: "strands-redaction" }),
    );
  });

  it("accumulate: redaction replaces an open block", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "secret"),
      factory.data("strands-redaction", { replaceContent: "[redacted]" }),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual(["[redacted]"]);
  });

  it("accumulate: a non-string replaceContent leaves text untouched", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "keep"),
      factory.data("strands-redaction", { replaceContent: 42 }),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual(["keep"]);
  });

  it("accumulate: a redaction payload without replaceContent leaves text untouched", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.textStart("b1"),
      factory.textDelta("b1", "keep"),
      factory.data("strands-redaction", { note: "no replacement" }),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual(["keep"]);
  });

  it("accumulate: redaction with no text blocks appends only the data part", async () => {
    const factory = createEventFactory();
    const { messages, outcome } = await accumulate([
      factory.runStarted(),
      factory.data("strands-redaction", { replaceContent: "[redacted]" }),
      factory.runFinished(),
    ]);
    expect(textParts(messages)).toEqual([]);
    expect(partsOf(messages)).toContainEqual(
      expect.objectContaining({ type: "data", name: "strands-redaction" }),
    );
    expect(outcome.status).toBe("completed");
  });

  it("accumulate: a circular data payload is dropped with a warning", async () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { messages, warnings, outcome } = await accumulate([
      factory.runStarted(),
      factory.data("metrics", circular),
      factory.runFinished(),
    ]);
    expect(partsOf(messages).filter((part) => part.type === "data")).toEqual([]);
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
    expect(outcome.status).toBe("completed");
  });

  it("accumulate: a lossy data payload is coerced with a warning and kept", async () => {
    const factory = createEventFactory();
    const { messages, warnings } = await accumulate([
      factory.runStarted(),
      factory.data("metrics", { count: 10n }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "data",
      name: "metrics",
      data: { count: "10" },
    });
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("accumulate: duplicate sources are deduplicated by source id", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.source("s1"),
      factory.source("s1"),
      factory.source("s2"),
      factory.runFinished(),
    ]);
    const sourceIds = partsOf(messages).flatMap((part) =>
      part.type === "source" ? [part.sourceId] : [],
    );
    expect(sourceIds).toEqual(["s1", "s2"]);
  });

  it("accumulate: an interrupt carries reason and source into its data part", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "interrupt-requested",
        interruptId: "i1",
        name: "approval",
        reason: { why: 1 },
        source: "tool",
      }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "data",
      name: "strands-interrupt",
      id: "i1",
      data: { interruptId: "i1", name: "approval", reason: { why: 1 }, source: "tool" },
    });
  });

  it("accumulate: an interrupt without reason or source omits both fields", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({ type: "interrupt-requested", interruptId: "i2", name: "pause" }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "data",
      name: "strands-interrupt",
      id: "i2",
      data: { interruptId: "i2", name: "pause" },
    });
  });

  it("accumulate: terminals carry their usage into the outcome", async () => {
    const finished = await accumulate([
      createEventFactory().runStarted(),
      createEventFactory().runFinishedWithUsage({ inputTokens: 3, totalTokens: 5 }),
    ]);
    expect(finished.outcome).toMatchObject({
      status: "completed",
      usage: { inputTokens: 3, totalTokens: 5 },
    });
    const errored = await accumulate([
      createEventFactory().runStarted(),
      createEventFactory().runErrorWithUsage("boom", { totalTokens: 7 }),
    ]);
    expect(errored.outcome).toMatchObject({ status: "error", usage: { totalTokens: 7 } });
    const aborted = await accumulate([
      createEventFactory().runStarted(),
      createEventFactory().runAbortedWithUsage({ totalTokens: 2 }),
    ]);
    expect(aborted.outcome).toMatchObject({ status: "aborted", usage: { totalTokens: 2 } });
  });

  it("accumulate: an unknown event variant warns and is ignored", async () => {
    const factory = createEventFactory();
    const { messages, warnings, outcome } = await accumulate([
      factory.runStarted(),
      manual({ type: "future-variant", payload: 1 }),
      factory.textStart("b1"),
      factory.textDelta("b1", "kept"),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    expect(warningCodes(warnings)).toContain("unknown-event");
    expect(textParts(messages)).toEqual(["kept"]);
    expect(outcome.status).toBe("completed");
  });

  it("accumulate: a framing event whose type changes mid-fold trips the exhaustiveness guard", async () => {
    let reads = 0;
    const flip: Record<string, unknown> = { runId: "run-1", sequence: 0 };
    Object.defineProperty(flip, "type", {
      get: () => {
        reads += 1;
        return reads <= 8 ? "data" : "mystery-framing";
      },
    });
    let returned = false;
    const stream: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let sent = false;
        return {
          next: async (): Promise<IteratorResult<CanonicalEvent>> => {
            if (sent) {
              return { done: true, value: undefined };
            }
            sent = true;
            return { done: false, value: flip as unknown as CanonicalEvent };
          },
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    await expect(accumulateMessage(stream)).rejects.toThrow(AdapterInvariantError);
    reads = 0;
    await expect(accumulateMessage(stream)).rejects.toThrow(
      "Unhandled canonical value in accumulateMessage framing: object with type mystery-framing.",
    );
    expect(returned).toBe(true);
  });
});

describe("accumulate: tool inputs and outputs", () => {
  it("accumulate: a bigint tool input is coerced with a warning", async () => {
    const factory = createEventFactory();
    const { messages, warnings } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", { count: 10n }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t1").input).toEqual({ count: "10" });
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("accumulate: a circular tool input accumulates as an error result", async () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { messages, warnings } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-input-start",
        toolCallId: "t1",
        toolName: "calc",
        reasoningSignature: "sig-1",
        providerExecuted: true,
      }),
      factory.toolInputAvailable("t1", "calc", circular),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t1");
    expect(call.input).toEqual({});
    expect(call.reasoningSignature).toBe("sig-1");
    expect(call.providerExecuted).toBe(true);
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({
        toolCallId: "t1",
        status: "error",
        errorText: "Tool input could not be serialized as JSON.",
      }),
    ]);
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("accumulate: start-stashed signature and provider flag survive input-available", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-input-start",
        toolCallId: "t1",
        toolName: "calc",
        reasoningSignature: "sig-1",
        providerExecuted: true,
      }),
      factory.toolInputAvailable("t1", "calc", { a: 1 }),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t1");
    expect(call.reasoningSignature).toBe("sig-1");
    expect(call.providerExecuted).toBe(true);
    expect(call.input).toEqual({ a: 1 });
  });

  it("accumulate: input-available fields override the start stash", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-input-start",
        toolCallId: "t1",
        toolName: "calc",
        reasoningSignature: "sig-old",
        providerExecuted: true,
      }),
      manual({
        type: "tool-input-available",
        toolCallId: "t1",
        toolName: "calc",
        input: { a: 1 },
        reasoningSignature: "sig-new",
        providerExecuted: false,
      }),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t1");
    expect(call.reasoningSignature).toBe("sig-new");
    expect(call.providerExecuted).toBe(false);
  });

  it("accumulate: an input error keeps the stash and records the parse error", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-input-start",
        toolCallId: "t1",
        toolName: "calc",
        reasoningSignature: "sig-1",
        providerExecuted: true,
      }),
      manual({
        type: "tool-input-error",
        toolCallId: "t1",
        toolName: "calc",
        inputText: "{bad",
        error: {
          name: "AdapterError",
          code: "tool-input-parse",
          message: "bad json",
          retryable: false,
        },
      }),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t1");
    expect(call.input).toEqual({});
    expect(call.reasoningSignature).toBe("sig-1");
    expect(call.providerExecuted).toBe(true);
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({ status: "error", errorText: "bad json" }),
    ]);
  });

  it("accumulate: an input error preserves the existing input and approval", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", { a: 1 }),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t1",
      }),
      manual({
        type: "tool-input-error",
        toolCallId: "t1",
        toolName: "calc",
        inputText: "{bad",
        error: {
          name: "AdapterError",
          code: "tool-input-parse",
          message: "bad json",
          retryable: false,
        },
      }),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t1");
    expect(call.input).toEqual({ a: 1 });
    expect(call.approval).toEqual({ approvalId: "ap1", status: "requested" });
  });

  it("accumulate: a bigint JSON tool output is coerced with a warning", async () => {
    const factory = createEventFactory();
    const { messages, warnings } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      factory.toolOutputAvailable("t1", [{ type: "json", value: { count: 10n } }]),
      factory.runFinished(),
    ]);
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({
        status: "success",
        content: [{ type: "json", value: { count: "10" } }],
      }),
    ]);
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("accumulate: a circular JSON tool output accumulates as an error result", async () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { messages, warnings } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      factory.toolOutputAvailable("t1", [{ type: "json", value: circular }], {
        toolName: "calc",
      }),
      factory.runFinished(),
    ]);
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({
        status: "error",
        toolName: "calc",
        errorText: "Tool output could not be serialized as JSON.",
      }),
    ]);
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("accumulate: an output without input synthesizes an unknown-named call", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolOutputAvailable("t1", [{ type: "text", text: "done" }]),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t1");
    expect(call.toolName).toBe("unknown");
    expect(call.input).toEqual({});
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
  });

  it("accumulate: an output with a tool name synthesizes a named call", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolOutputAvailable("t1", [{ type: "text", text: "done" }], { toolName: "calc" }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t1").toolName).toBe("calc");
  });

  it("accumulate: preliminary outputs and duplicate results are ignored", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      factory.toolOutputAvailable("t1", [{ type: "text", text: "draft" }], { preliminary: true }),
      factory.toolOutputAvailable("t1", [{ type: "text", text: "final" }]),
      factory.toolOutputAvailable("t1", [{ type: "text", text: "dupe" }]),
      factory.runFinished(),
    ]);
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({ status: "success", content: [{ type: "text", text: "final" }] }),
    ]);
  });

  it("accumulate: denied and error outputs record their text", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      manual({ type: "tool-output-denied", toolCallId: "t1", reason: "not allowed" }),
      factory.toolInputAvailable("t2", "calc", {}),
      manual({ type: "tool-output-denied", toolCallId: "t2" }),
      factory.toolInputAvailable("t3", "calc", {}),
      factory.toolOutputError("t3", "kaboom"),
      factory.runFinished(),
    ]);
    const results = toolResults(messages);
    expect(results).toContainEqual(
      expect.objectContaining({ toolCallId: "t1", status: "denied", errorText: "not allowed" }),
    );
    const t2 = results.find((result) => result.toolCallId === "t2");
    expect(t2?.status).toBe("denied");
    expect(t2?.errorText).toBeUndefined();
    expect(results).toContainEqual(
      expect.objectContaining({ toolCallId: "t3", status: "error", errorText: "kaboom" }),
    );
  });

  it("accumulate: input deltas and progress events leave no parts", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputStart("t1", "calc"),
      factory.toolInputDelta("t1", "{"),
      manual({ type: "tool-progress", toolCallId: "t1", data: { pct: 50 } }),
      factory.toolInputAvailable("t1", "calc", {}),
      factory.runFinished(),
    ]);
    expect(partsOf(messages).map((part) => part.type)).toEqual(["tool-call"]);
  });
});

describe("accumulate: approval lifecycle", () => {
  it("accumulate: approval requested on a known call records reason and interrupt id", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", { a: 1 }),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t1",
        reason: "needs ok",
        interruptId: "i9",
      }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t1").approval).toEqual({
      approvalId: "ap1",
      status: "requested",
      reason: "needs ok",
      interruptId: "i9",
    });
  });

  it("accumulate: a non-string approval reason is not recorded on the call", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t1",
        reason: { why: 1 },
      }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t1").approval).toEqual({
      approvalId: "ap1",
      status: "requested",
    });
  });

  it("accumulate: an approved response keeps the interrupt id and adds no result", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t1",
        interruptId: "i9",
      }),
      manual({
        type: "tool-approval-responded",
        approvalId: "ap1",
        toolCallId: "t1",
        approved: true,
        reason: "go ahead",
      }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t1").approval).toEqual({
      approvalId: "ap1",
      status: "approved",
      reason: "go ahead",
      interruptId: "i9",
    });
    expect(toolResults(messages)).toEqual([]);
  });

  it("accumulate: a denied response appends a denied result with the reason", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      manual({ type: "tool-approval-requested", approvalId: "ap1", toolCallId: "t1" }),
      manual({
        type: "tool-approval-responded",
        approvalId: "ap1",
        toolCallId: "t1",
        approved: false,
        reason: "too risky",
      }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t1").approval).toEqual({
      approvalId: "ap1",
      status: "denied",
      reason: "too risky",
    });
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({ status: "denied", errorText: "too risky" }),
    ]);
  });

  it("accumulate: a denied response without a reason omits the error text", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      factory.toolInputAvailable("t1", "calc", {}),
      manual({ type: "tool-approval-requested", approvalId: "ap1", toolCallId: "t1" }),
      manual({
        type: "tool-approval-responded",
        approvalId: "ap1",
        toolCallId: "t1",
        approved: false,
      }),
      factory.runFinished(),
    ]);
    const results = toolResults(messages);
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe("denied");
    expect(results[0]?.errorText).toBeUndefined();
  });

  it("accumulate: approval for an unknown call with input synthesizes the call", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t9",
        name: "calc",
        input: { a: 1 },
      }),
      factory.runFinished(),
    ]);
    const call = toolCall(messages, "t9");
    expect(call.toolName).toBe("calc");
    expect(call.input).toEqual({ a: 1 });
    expect(call.approval).toEqual({ approvalId: "ap1", status: "requested" });
  });

  it("accumulate: approval synthesis without a name uses the unknown tool name", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t9",
        input: {},
      }),
      factory.runFinished(),
    ]);
    expect(toolCall(messages, "t9").toolName).toBe("unknown");
  });

  it("accumulate: approval with unserializable input falls back to an interrupt part", async () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { messages, warnings } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        toolCallId: "t9",
        name: "calc",
        input: circular,
      }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages).filter((part) => part.type === "tool-call")).toEqual([]);
    expect(partsOf(messages)).toContainEqual({
      type: "data",
      name: "strands-interrupt",
      id: "ap1",
      data: { approvalId: "ap1", toolCallId: "t9", name: "calc" },
    });
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("accumulate: approval without a tool call id becomes an interrupt part", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-approval-requested",
        approvalId: "ap1",
        name: "calc",
        reason: "check first",
      }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "data",
      name: "strands-interrupt",
      id: "ap1",
      data: { approvalId: "ap1", name: "calc", reason: "check first" },
    });
  });

  it("accumulate: approval for an unknown call without input becomes an interrupt part", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({ type: "tool-approval-requested", approvalId: "ap1", toolCallId: "tX" }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toContainEqual({
      type: "data",
      name: "strands-interrupt",
      id: "ap1",
      data: { approvalId: "ap1", toolCallId: "tX" },
    });
  });

  it("accumulate: approval responses for unknown or missing calls are ignored", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulate([
      factory.runStarted(),
      manual({
        type: "tool-approval-responded",
        approvalId: "ap1",
        toolCallId: "nope",
        approved: true,
      }),
      manual({ type: "tool-approval-responded", approvalId: "ap2", approved: false }),
      factory.runFinished(),
    ]);
    expect(partsOf(messages)).toEqual([]);
  });
});

describe("accumulate-split: history-form assembly", () => {
  const call = (toolCallId: string): CanonicalToolCallPart => ({
    type: "tool-call",
    toolCallId,
    toolName: "calc",
    input: {},
  });
  const result = (toolCallId: string): CanonicalToolResultPart => ({
    type: "tool-result",
    toolCallId,
    status: "success",
    content: [],
  });

  it("accumulate-split: a result without a call still emits its tool message", () => {
    expect(splitAccumulatedParts([result("t9")], undefined)).toEqual([
      { role: "tool", parts: [result("t9")] },
    ]);
  });

  it("accumulate-split: duplicate call parts share one ordered result", () => {
    const messages = splitAccumulatedParts([call("t1"), call("t1"), result("t1")], undefined);
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
    expect(messages[1]?.parts).toEqual([result("t1")]);
  });

  it("accumulate-split: results are ordered by their calls' order", () => {
    const messages = splitAccumulatedParts(
      [call("t2"), call("t1"), result("t1"), result("t2")],
      undefined,
    );
    expect(
      messages[1]?.parts.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : [])),
    ).toEqual(["t2", "t1"]);
  });

  it("accumulate-split: the message id lands on the first segment only", () => {
    const messages = splitAccumulatedParts(
      [call("t1"), result("t1"), { type: "text", text: "next" }],
      "m1",
    );
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(messages[0]?.id).toBe("m1");
    expect(messages[2]?.id).toBeUndefined();
  });

  it("accumulate-split: an unpaired call keeps its segment open", () => {
    const messages = splitAccumulatedParts(
      [call("t1"), call("t2"), result("t1"), { type: "text", text: "hi" }],
      undefined,
    );
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
    expect(
      messages[1]?.parts.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : [])),
    ).toEqual(["t1"]);
  });
});

describe("accumulate-state: upsert guards", () => {
  it("accumulate-state: upsert replaces a slot whose part is not a tool call", () => {
    const state = createAccumulationState();
    appendPart(state, { type: "text", text: "placeholder" });
    state.toolCalls.set("t1", {
      partIndex: 0,
      toolName: "calc",
      providerExecuted: undefined,
      reasoningSignature: undefined,
      hasResult: false,
    });
    let seenExisting: CanonicalToolCallPart | undefined = {
      type: "tool-call",
      toolCallId: "sentinel",
      toolName: "sentinel",
      input: {},
    };
    const accumulation = upsertToolCallPart(state, "t1", (existing) => {
      seenExisting = existing;
      return { type: "tool-call", toolCallId: "t1", toolName: "calc", input: { a: 1 } };
    });
    expect(seenExisting).toBeUndefined();
    expect(state.parts[0]).toEqual({
      type: "tool-call",
      toolCallId: "t1",
      toolName: "calc",
      input: { a: 1 },
    });
    expect(accumulation.partIndex).toBe(0);
  });
});
