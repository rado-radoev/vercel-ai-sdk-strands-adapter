import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { accumulateMessage } from "./accumulate.js";
import { serializeError, ToolInputParseError } from "./errors.js";
import type { CanonicalEvent } from "./events.js";
import type { CanonicalMessage, CanonicalPart } from "./messages.js";

import { createEventFactory, iterate } from "../test-utils/events.js";

function allParts(messages: readonly CanonicalMessage[]): CanonicalPart[] {
  return messages.flatMap((entry) => [...entry.parts]);
}

function assistantParts(messages: readonly CanonicalMessage[]): CanonicalPart[] {
  return messages
    .filter((entry) => entry.role === "assistant")
    .flatMap((entry) => [...entry.parts]);
}

describe("accumulateMessage (SPEC §3.6)", () => {
  it("assembles text parts into one assistant segment with a completed outcome", async () => {
    const factory = createEventFactory();
    const { messages, outcome } = await accumulateMessage(
      iterate([
        factory.runStarted("msg-1"),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "Hello "),
        factory.textDelta("b-1", "world"),
        factory.textEnd("b-1"),
        factory.runFinished(),
      ]),
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("assistant");
    expect(messages[0]?.id).toBe("msg-1");
    const textParts = assistantParts(messages).filter((part) => part.type === "text");
    expect(textParts).toEqual([{ type: "text", text: "Hello world" }]);
    expect(outcome.status).toBe("completed");
    expect(outcome.finishReason).toBe("stop");
    expect(outcome.messages).toBe(messages);
  });

  it("assembles tool call in the assistant segment and its result in a following tool message", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputStart("t-1", "search"),
        factory.toolInputAvailable("t-1", "search", { q: "cats" }),
        factory.toolOutputAvailable("t-1", [{ type: "text", text: "found" }]),
        factory.runFinished("tool-calls"),
      ]),
    );
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
    const toolCall = messages[0]?.parts.find((part) => part.type === "tool-call");
    const toolResult = messages[1]?.parts.find((part) => part.type === "tool-result");
    expect(toolCall?.type === "tool-call" && toolCall.input).toEqual({ q: "cats" });
    expect(toolResult?.type === "tool-result" && toolResult.status).toBe("success");
  });

  it("TC-D01: redaction replaceContent replaces the open text block", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "secret answer"),
        factory.data("strands-redaction", { replaceContent: "[redacted]" }),
        factory.textEnd("b-1"),
        factory.runFinished(),
      ]),
    );
    const textParts = assistantParts(messages).filter((part) => part.type === "text");
    expect(textParts).toEqual([{ type: "text", text: "[redacted]" }]);
  });

  it("output without input accumulates a tool-call part with empty input", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolOutputAvailable("t-9", [{ type: "text", text: "ok" }], { toolName: "lookup" }),
        factory.runFinished(),
      ]),
    );
    const toolCall = allParts(messages).find((part) => part.type === "tool-call");
    expect(toolCall?.type === "tool-call" && toolCall.toolName).toBe("lookup");
    expect(toolCall?.type === "tool-call" && toolCall.input).toEqual({});
  });

  it("transient data parts are excluded; same-id data updates in place", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.data("progress", { pct: 10 }, { id: "p-1" }),
        factory.data("progress", { pct: 90 }, { id: "p-1" }),
        factory.data("ephemeral", { x: 1 }, { transient: true }),
        factory.runFinished(),
      ]),
    );
    const dataParts = allParts(messages).filter((part) => part.type === "data");
    expect(dataParts).toHaveLength(1);
    expect(dataParts[0]?.type === "data" && dataParts[0].data).toEqual({ pct: 90 });
  });

  it("reasoning with signature survives empty text; empty reasoning is dropped", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.reasoningStart("r-1"),
        factory.reasoningEnd("r-1", { signature: "sig-1" }),
        factory.reasoningStart("r-2"),
        factory.reasoningEnd("r-2"),
        factory.runFinished(),
      ]),
    );
    const reasoning = allParts(messages).filter((part) => part.type === "reasoning");
    expect(reasoning).toHaveLength(1);
    expect(reasoning[0]?.type === "reasoning" && reasoning[0].signature).toBe("sig-1");
  });

  it("a stream without a terminal event settles as a protocol error", async () => {
    const factory = createEventFactory();
    const { outcome } = await accumulateMessage(iterate([factory.textDelta("b", "x")]));
    expect(outcome.status).toBe("error");
    expect(outcome.error?.code).toBe("protocol-violation");
  });

  it("first terminal wins", async () => {
    const factory = createEventFactory();
    const { outcome } = await accumulateMessage(
      iterate([factory.runFinished(), factory.runError("late")]),
    );
    expect(outcome.status).toBe("completed");
  });

  it("P11: accumulated text equals concatenated deltas per block", async () => {
    await fc.assert(
      fc.property(fc.array(fc.string({ maxLength: 10 }), { maxLength: 8 }), async (deltas) => {
        const factory = createEventFactory();
        const events: CanonicalEvent[] = [
          factory.runStarted(),
          factory.textStart("b-1"),
          ...deltas.map((delta) => factory.textDelta("b-1", delta)),
          factory.textEnd("b-1"),
          factory.runFinished(),
        ];
        const { messages } = await accumulateMessage(iterate(events));
        const textParts = assistantParts(messages).filter((part) => part.type === "text");
        const expected = deltas.join("");
        if (expected === "") {
          expect(textParts).toHaveLength(0);
        } else {
          expect(textParts).toEqual([{ type: "text", text: expected }]);
        }
      }),
      { numRuns: 50 },
    );
  });
});

describe("accumulateMessage: additional branches", () => {
  it("accumulates source, file, and interrupt parts; sources dedupe", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.source("s-1"),
        factory.source("s-1"),
        {
          runId: "run-1",
          sequence: 12,
          type: "file",
          file: { mediaType: "image/png", data: "aGk=" },
        },
        {
          runId: "run-1",
          sequence: 13,
          type: "interrupt-requested",
          interruptId: "i-1",
          name: "confirm",
          reason: "sure?",
        },
        factory.runFinished(),
      ]),
    );
    expect(allParts(messages).filter((part) => part.type === "source")).toHaveLength(1);
    expect(allParts(messages).filter((part) => part.type === "file")).toHaveLength(1);
    const interrupt = allParts(messages).find(
      (part) => part.type === "data" && part.name === "strands-interrupt",
    );
    expect(interrupt?.type === "data" && interrupt.id).toBe("i-1");
  });

  it("accumulates approval states and denials", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputAvailable("t-1", "search", {}),
        {
          runId: "run-1",
          sequence: 20,
          type: "tool-approval-requested",
          approvalId: "a-1",
          toolCallId: "t-1",
        },
        {
          runId: "run-1",
          sequence: 21,
          type: "tool-approval-responded",
          approvalId: "a-1",
          toolCallId: "t-1",
          approved: false,
          reason: "no",
        },
        factory.runFinished(),
      ]),
    );
    const toolCall = allParts(messages).find((part) => part.type === "tool-call");
    expect(toolCall?.type === "tool-call" && toolCall.approval?.status).toBe("denied");
    const result = allParts(messages).find((part) => part.type === "tool-result");
    expect(result?.type === "tool-result" && result.status).toBe("denied");
  });

  it("accumulates tool input errors and output errors", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputStart("t-1", "search"),
        {
          runId: "run-1",
          sequence: 30,
          type: "tool-input-error",
          toolCallId: "t-1",
          toolName: "search",
          inputText: "{",
          error: {
            name: "ToolInputParseError",
            code: "tool-input-parse",
            message: "bad json",
            retryable: false,
          },
        },
        factory.toolInputAvailable("t-2", "lookup", {}),
        factory.toolOutputError("t-2", "tool broke"),
        factory.runFinished(),
      ]),
    );
    const results = allParts(messages).filter((part) => part.type === "tool-result");
    expect(results).toHaveLength(2);
    expect(results.every((part) => part.status === "error")).toBe(true);
  });

  it("carries providerExecuted from start when available omits it", async () => {
    const factory = createEventFactory();
    const start = factory.toolInputStartExecuted("t-1", "search");
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        start,
        factory.toolInputAvailable("t-1", "search", {}),
        factory.runFinished(),
      ]),
    );
    const toolCall = allParts(messages).find((part) => part.type === "tool-call");
    expect(toolCall?.type === "tool-call" && toolCall.providerExecuted).toBe(true);
  });

  it("keeps citations from text-end and step-start parts", async () => {
    const factory = createEventFactory();
    const end = factory.textEndWithCitations("b-1");
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.stepStarted("s-1"),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "cited"),
        end,
        factory.runFinished(),
      ]),
    );
    expect(allParts(messages).some((part) => part.type === "step-start")).toBe(true);
    const text = allParts(messages).find((part) => part.type === "text");
    expect(text?.type === "text" && text.citations).toHaveLength(1);
  });

  it("redaction without an open block replaces the latest in-step text", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.stepStarted("s-1"),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "sensitive"),
        factory.textEnd("b-1"),
        factory.data("strands-redaction", { replaceContent: "[gone]" }),
        factory.runFinished(),
      ]),
    );
    const text = allParts(messages).find((part) => part.type === "text");
    expect(text?.type === "text" && text.text).toBe("[gone]");
  });

  it("ignores preliminary outputs and raw events", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputAvailable("t-1", "search", {}),
        factory.toolOutputAvailable("t-1", [{ type: "text", text: "draft" }], {
          preliminary: true,
        }),
        { runId: "run-1", sequence: 90, type: "raw", dialect: "strands", payload: {} },
        factory.runFinished(),
      ]),
    );
    expect(allParts(messages).filter((part) => part.type === "tool-result")).toHaveLength(0);
  });
});

describe("accumulateMessage: history-form splitting (TC-D02…D04)", () => {
  it("TC-D02: redaction targets only the second of two text blocks", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "keep me"),
        factory.textEnd("b-1"),
        factory.textStart("b-2"),
        factory.textDelta("b-2", "secret"),
        factory.data("strands-redaction", { replaceContent: "[redacted]" }),
        factory.textEnd("b-2"),
        factory.runFinished(),
      ]),
    );
    const textParts = assistantParts(messages).filter((part) => part.type === "text");
    expect(textParts).toEqual([
      { type: "text", text: "keep me" },
      { type: "text", text: "[redacted]" },
    ]);
  });

  it("TC-D03: redaction without replaceContent leaves text unchanged", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "plain answer"),
        factory.data("strands-redaction", { redactedContent: "AAAA" }),
        factory.textEnd("b-1"),
        factory.runFinished(),
      ]),
    );
    const textParts = assistantParts(messages).filter((part) => part.type === "text");
    expect(textParts).toEqual([{ type: "text", text: "plain answer" }]);
  });

  it("TC-D04: text -> tool call -> result -> step -> text splits to [assistant, tool, assistant]", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted("msg-9"),
        factory.stepStarted("step-1"),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "Let me check."),
        factory.textEnd("b-1"),
        factory.toolInputStart("t-1", "search"),
        factory.toolInputAvailable("t-1", "search", { q: "cats" }),
        factory.toolOutputAvailable("t-1", [{ type: "text", text: "found" }]),
        factory.stepFinished("tool-calls"),
        factory.stepStarted("step-2"),
        factory.textStart("b-2"),
        factory.textDelta("b-2", "Found it."),
        factory.textEnd("b-2"),
        factory.runFinished(),
      ]),
    );
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool", "assistant"]);
    const call = messages[0]?.parts.find((part) => part.type === "tool-call");
    const result = messages[1]?.parts.find((part) => part.type === "tool-result");
    expect(call?.type === "tool-call" && call.toolCallId).toBe("t-1");
    expect(result?.type === "tool-result" && result.toolCallId).toBe("t-1");
    expect(messages[0]?.id).toBe("msg-9");
    expect(messages[2]?.id).toBeUndefined();
    expect(messages[0]?.parts.some((part) => part.type === "step-start")).toBe(true);
    expect(messages[2]?.parts[0]?.type).toBe("step-start");
    const finalText = messages[2]?.parts.find((part) => part.type === "text");
    expect(finalText?.type === "text" && finalText.text).toBe("Found it.");
  });

  it("TC-D04b: parallel results are ordered by call order, not arrival order", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputAvailable("t-1", "weather", { city: "SF" }),
        factory.toolInputAvailable("t-2", "time", { zone: "UTC" }),
        factory.toolOutputAvailable("t-2", [{ type: "text", text: "12:00" }]),
        factory.toolOutputAvailable("t-1", [{ type: "text", text: "sunny" }]),
        factory.runFinished(),
      ]),
    );
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
    const resultIds = (messages[1]?.parts ?? []).flatMap((part) =>
      part.type === "tool-result" ? [part.toolCallId] : [],
    );
    expect(resultIds).toEqual(["t-1", "t-2"]);
  });

  it("TC-D04c: an unpaired call at terminal stays in its segment (frontier state)", async () => {
    const factory = createEventFactory();
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputAvailable("t-1", "search", {}),
        factory.toolInputAvailable("t-2", "lookup", {}),
        factory.toolOutputAvailable("t-1", [{ type: "text", text: "ok" }]),
        factory.textStart("b-1"),
        factory.textDelta("b-1", "still working"),
        factory.textEnd("b-1"),
        factory.runFinished("tool-calls"),
      ]),
    );
    expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
    const calls = (messages[0]?.parts ?? []).filter((part) => part.type === "tool-call");
    expect(calls).toHaveLength(2);
    expect(messages[1]?.parts).toHaveLength(1);
  });
});

describe("accumulateMessage: B1 rulings (ADR-039, QA2-D48/D52, QA1-D11/D21)", () => {
  it("stops pulling at the terminal event", async () => {
    const factory = createEventFactory();
    const events = [
      factory.runStarted(),
      factory.textStart("b-1"),
      factory.textDelta("b-1", "hi"),
      factory.textEnd("b-1"),
      factory.runFinished(),
      factory.textDelta("b-1", "late"),
    ];
    let pulls = 0;
    const counted: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        const inner = iterate(events)[Symbol.asyncIterator]();
        return {
          next: async () => {
            pulls += 1;
            return inner.next();
          },
          return: async () => inner.return(undefined),
        };
      },
    };
    const { outcome } = await accumulateMessage(counted);
    expect(outcome.status).toBe("completed");
    expect(pulls).toBe(5);
  });

  it("unknown variants warn and are ignored (D52)", async () => {
    const factory = createEventFactory();
    const unknown = {
      runId: "run-1",
      sequence: 42,
      type: "tool-teleported",
      toolCallId: "t-1",
    } as unknown as CanonicalEvent;
    const warnings: string[] = [];
    const { outcome } = await accumulateMessage(
      iterate([factory.runStarted(), unknown, factory.runFinished()]),
      {
        onWarning: (warning) => {
          warnings.push(warning.code);
        },
      },
    );
    expect(outcome.status).toBe("completed");
    expect(warnings).toContain("unknown-event");
  });

  it("abort during a hanging pull settles as aborted (ADR-039)", async () => {
    const factory = createEventFactory();
    const hanging: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let first = true;
        return {
          next: () => {
            if (first) {
              first = false;
              return Promise.resolve({ done: false, value: factory.runStarted() });
            }
            return new Promise<IteratorResult<CanonicalEvent>>(() => undefined);
          },
          return: () => Promise.resolve({ done: true, value: undefined }),
        };
      },
    };
    const controller = new AbortController();
    const accumulating = accumulateMessage(hanging, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const { outcome } = await accumulating;
    expect(outcome.status).toBe("aborted");
  });

  it("a pre-aborted signal performs zero pulls", async () => {
    let pulls = 0;
    const counted: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            pulls += 1;
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
    const controller = new AbortController();
    controller.abort();
    const { outcome, messages } = await accumulateMessage(counted, {
      signal: controller.signal,
    });
    expect(outcome.status).toBe("aborted");
    expect(messages).toEqual([]);
    expect(pulls).toBe(0);
  });

  it("a throwing stream settles as an error outcome over folded parts", async () => {
    const factory = createEventFactory();
    const throwing: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        let step = 0;
        return {
          next: () => {
            step += 1;
            if (step === 1) {
              return Promise.resolve({ done: false, value: factory.runStarted() });
            }
            return Promise.reject(new Error("boom"));
          },
        };
      },
    };
    const { outcome } = await accumulateMessage(throwing);
    expect(outcome.status).toBe("error");
    expect(outcome.error?.code).toBe("unknown");
  });

  it("reasoning signature stashed at input-start survives an input error (D21)", async () => {
    const factory = createEventFactory();
    const start = { ...factory.toolInputStart("t-1", "search"), reasoningSignature: "sig-1" };
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        start,
        {
          runId: "run-1",
          sequence: 44,
          type: "tool-input-error",
          toolCallId: "t-1",
          toolName: "search",
          inputText: "{bad",
          error: serializeError(new ToolInputParseError("parse failed")),
        },
        factory.runFinished(),
      ]),
    );
    const call = allParts(messages).find((part) => part.type === "tool-call");
    expect(call?.type === "tool-call" && call.reasoningSignature).toBe("sig-1");
  });

  it("circular output accumulates as an error result (QA1 P10)", async () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputAvailable("t-1", "search", {}),
        factory.toolOutputAvailable("t-1", [{ type: "json", value: circular }]),
        factory.runFinished(),
      ]),
    );
    const result = allParts(messages).find((part) => part.type === "tool-result");
    expect(result?.type === "tool-result" && result.status).toBe("error");
    expect(result?.type === "tool-result" && result.errorText).toBe(
      "Tool output could not be serialized as JSON.",
    );
  });

  it("circular input accumulates as an empty-input call plus error result", async () => {
    const factory = createEventFactory();
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const { messages } = await accumulateMessage(
      iterate([
        factory.runStarted(),
        factory.toolInputAvailable("t-1", "search", circular),
        factory.runFinished(),
      ]),
    );
    const call = allParts(messages).find((part) => part.type === "tool-call");
    expect(call?.type === "tool-call" && call.input).toEqual({});
    const result = allParts(messages).find((part) => part.type === "tool-result");
    expect(result?.type === "tool-result" && result.status).toBe("error");
  });
});
