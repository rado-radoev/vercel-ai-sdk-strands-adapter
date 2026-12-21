import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  blockStop,
  bmc,
  btc,
  cbe,
  collectCanonical,
  eventTypes,
  interruptEv,
  metadata,
  mme,
  msgStart,
  msgStop,
  reasoningBlock,
  reasoningDelta,
  streamOf,
  textBlock,
  textDelta,
  toolDelta,
  toolResult,
  toolStart,
  toolUseBlock,
  tre,
} from "../test-utils/strands-events.js";
import { strandsEventsToCanonical } from "./events.js";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { strandsMessagesToCanonical } from "./messages-out.js";
import { strandsEventSource } from "./source.js";
import { normalizeStopReason } from "./stop-reason.js";

function textOf(events: readonly CanonicalEvent[]): string {
  return events.flatMap((event) => (event.type === "text-delta" ? [event.delta] : [])).join("");
}

describe("B2 regressions: dedup without contentBlockEvent (ADR-040)", () => {
  it("assembled message without contentBlockEvent does not duplicate streamed text", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hel"),
      textDelta("lo"),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hello")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hello")]) }),
    ]);
    expect(textOf(events)).toBe("Hello");
    expect(events.filter((event) => event.type === "text-start")).toHaveLength(1);
  });

  it("assembled tool use without contentBlockEvent does not duplicate the call", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":5}'),
      blockStop,
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5 })])),
      amc(),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.filter((event) => event.type === "tool-input-start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "tool-input-available")).toHaveLength(1);
  });

  it("cachePoint assembled block after text delta still emits text-end (QA2-D36)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      cbe({ cachePoint: { type: "default" } }),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    const types = eventTypes(events);
    expect(types.indexOf("text-end")).toBeGreaterThan(types.indexOf("text-delta"));
    expect(types.indexOf("text-end")).toBeLessThan(types.indexOf("run-finished"));
  });
});

describe("B2 regressions: terminal synthesis (ADR-042)", () => {
  it("throw after delta retains partial text and settles run-error", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Partial ans"),
      { __throw: { name: "Error", message: "boom" } },
    ]);
    expect(textOf(events)).toBe("Partial ans");
    expect(events.some((event) => event.type === "text-end")).toBe(true);
    expect(events[events.length - 1]?.type).toBe("run-error");
  });

  it("afterModelCallEvent error followed by EOF settles run-error, not stop (QA2-D37)", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      amc(new Error("model failed")),
    ]);
    expect(events[events.length - 1]?.type).toBe("run-error");
    expect(warnings.map((warning) => warning.code)).not.toContain("model-retry-restream");
  });

  it("events after agentResultEvent warn event-after-terminal and are dropped", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
      textDelta("late"),
    ]);
    expect(textOf(events)).toBe("Hi");
    expect(warnings.map((warning) => warning.code)).toContain("event-after-terminal");
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });
});

describe("B2 regressions: abort discipline (ADR-039 dialect leg)", () => {
  it("pre-aborted signal performs zero pulls and settles run-aborted", async () => {
    let pulls = 0;
    async function* counting(): AsyncGenerator<unknown, void, undefined> {
      pulls += 1;
      yield bmc;
    }
    const events: CanonicalEvent[] = [];
    for await (const event of strandsEventsToCanonical(counting(), {
      runId: "run-1",
      messageId: "msg-1",
      signal: AbortSignal.abort(),
    })) {
      events.push(event);
    }
    expect(pulls).toBe(0);
    expect(events[events.length - 1]?.type).toBe("run-aborted");
  });

  it("abort during a hanging pull settles run-aborted", async () => {
    const controller = new AbortController();
    async function* hanging(): AsyncGenerator<unknown, void, undefined> {
      yield bmc;
      yield msgStart;
      await new Promise<never>(() => {
        return;
      });
    }
    const collected: CanonicalEvent[] = [];
    const run = (async () => {
      for await (const event of strandsEventsToCanonical(hanging(), {
        runId: "run-1",
        messageId: "msg-1",
        signal: controller.signal,
      })) {
        collected.push(event);
      }
    })();
    await new Promise((resolve) => setTimeout(resolve, 25));
    controller.abort();
    await run;
    expect(collected[collected.length - 1]?.type).toBe("run-aborted");
  });
});

describe("B2 regressions: tool integrity (ADR-038/040, QA2-D33/D34/D36)", () => {
  it("duplicate toolResultEvent emits a single output stamped with toolName", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", {})])),
      amc(),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const outputs = events.filter((event) => event.type === "tool-output-available");
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ toolName: "calculator" });
    expect(warnings.map((warning) => warning.code)).toContain("event-after-terminal");
  });

  it("a second call reusing a settled tool id is dropped (ADR-040.3)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", {})])),
      amc(),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      btc({ name: "calculator", toolUseId: "tooluse_1", input: { a: 1 } }),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.filter((event) => event.type === "tool-input-available")).toHaveLength(1);
    expect(events.filter((event) => event.type === "tool-output-available")).toHaveLength(1);
  });

  it("generic interrupt with one open tool is not an approval (QA2-D34)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", {})])),
      amc(),
      interruptEv({ id: "ask-1", name: "question", reason: { prompt: "?" }, source: "hook" }),
      are({ stopReason: "interrupt", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "tool-approval-requested")).toBe(false);
    expect(events.some((event) => event.type === "interrupt-requested")).toBe(true);
  });

  it("empty tool fragments finalize as {} available (QA2-D33)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      blockStop,
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const available = events.find((event) => event.type === "tool-input-available");
    expect(available).toMatchObject({ toolCallId: "tooluse_1", input: {} });
  });

  it("non-finite JSON input 1e999 is a parse failure, not Infinity (QA2-D40)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"x":1e999}'),
      blockStop,
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "tool-input-error")).toBe(true);
    expect(events.some((event) => event.type === "tool-input-available")).toBe(false);
  });

  it("circular tool output settles as tool-output-error (QA1-D11)", async () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular["self"] = circular;
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", {})])),
      amc(),
      tre({ toolUseId: "tooluse_1", status: "success", content: [{ json: circular }] }),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const error = events.find((event) => event.type === "tool-output-error");
    expect(error).toMatchObject({ toolCallId: "tooluse_1" });
    expect(warnings.map((warning) => warning.code)).toContain("json-lossy-conversion");
  });
});

describe("B2 regressions: usage (QA2-D37)", () => {
  it("run usage is omitted when a model step reported none", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("one"),
      blockStop,
      msgStop("toolUse"),
      metadata({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
      mme(assistantMsg([textBlock("one")])),
      amc(),
      bmc,
      msgStart,
      blockStart(),
      textDelta("two"),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("two")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("two")]) }),
    ]);
    const finished = events[events.length - 1];
    expect(finished?.type).toBe("run-finished");
    if (finished?.type === "run-finished") {
      expect(finished.usage).toBeUndefined();
    }
  });

  it("late metadata after the step finished is counted in run usage", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      metadata({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    const finished = events[events.length - 1];
    expect(finished).toMatchObject({
      type: "run-finished",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
  });
});

describe("B2 regressions: guards and media (QA2-D38/D49)", () => {
  it("prototype-shaped stop reasons normalize to other", () => {
    for (const reason of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(normalizeStopReason(reason).kind).toBe("finished");
    }
  });

  it("media table mirrors the SDK per kind", () => {
    const history: CanonicalMessage[] = [
      {
        role: "user",
        parts: [
          { type: "file", file: { mediaType: "video/x-ms-wmv", data: "AA==" } },
          { type: "file", file: { mediaType: "audio/x-matroska", data: "AA==" } },
          { type: "file", file: { mediaType: "audio/mp4", data: "AA==" } },
        ],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history);
    expect(messages[0]?.content).toEqual([
      { video: { format: "wmv", source: { bytes: "AA==" } } },
      { audio: { format: "mkv", source: { bytes: "AA==" } } },
      { audio: { format: "mp4", source: { bytes: "AA==" } } },
    ]);
  });

  it("over-cap files drop under the drop policy on both file paths (QA2-D39)", () => {
    const warnings: { code: string }[] = [];
    const big = "A".repeat(64);
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "file", file: { mediaType: "image/png", data: big } }] },
      {
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "c", input: {} }],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "success",
            content: [{ type: "file", file: { mediaType: "image/png", data: big } }],
          },
        ],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history, {
      maxFileBytes: 4,
      onUnsupportedMedia: "drop",
      onWarning: (warning) => warnings.push(warning),
    });
    expect(messages).toHaveLength(2);
    expect(warnings.filter((warning) => warning.code === "unsupported-media-dropped")).toHaveLength(
      2,
    );
  });
});

describe("B2 regressions: message round-trips (QA2-D38/D49)", () => {
  it("citations attach to the preceding text part exactly once", () => {
    const citation = {
      location: { type: "web", url: "https://example.com", domain: "example.com" },
      source: "Example",
      sourceContent: [{ text: "cited" }],
      title: "Example",
    };
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [
          { text: "Answer" },
          { citations: { citations: [citation], content: [{ text: "Answer" }] } },
        ],
      },
    ]);
    const parts = messages[0]?.parts ?? [];
    const texts = parts.filter((part) => part.type === "text");
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({ text: "Answer" });
    if (texts[0]?.type === "text") {
      expect(texts[0].citations).toHaveLength(1);
    }
  });

  it("repeat web citations with new citedText both attach (dedupe by span+citedText)", () => {
    const base = {
      location: { type: "web", url: "https://example.com", domain: "example.com" },
      source: "Example",
      title: "Example",
    };
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [
          {
            citations: {
              citations: [
                { ...base, sourceContent: [{ text: "first" }] },
                { ...base, sourceContent: [{ text: "second" }] },
              ],
              content: [{ text: "Answer" }],
            },
          },
        ],
      },
    ]);
    const text = (messages[0]?.parts ?? []).find((part) => part.type === "text");
    if (text?.type === "text") {
      expect(text.citations).toHaveLength(2);
    } else {
      expect.unreachable();
    }
  });

  it("__value providerData collisions round-trip", () => {
    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        parts: [
          {
            type: "reasoning",
            text: "think",
            providerData: { provider: "p", modelId: "m", data: { __value: 5, other: 1 } },
          },
          {
            type: "reasoning",
            text: "more",
            providerData: { provider: "p", modelId: "m", data: { __value: 7 } },
          },
        ],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history);
    const back = strandsMessagesToCanonical(messages);
    const parts = back[0]?.parts ?? [];
    expect(parts[0]).toMatchObject({ providerData: { data: { __value: 5, other: 1 } } });
    expect(parts[1]).toMatchObject({ providerData: { data: { __value: 7 } } });
  });

  it("json blocks round-trip through strands-json data parts", () => {
    const messages = strandsMessagesToCanonical([
      { role: "assistant", content: [{ json: { answer: 42 } }] },
    ]);
    expect(messages[0]?.parts).toEqual([
      { type: "data", name: "strands-json", data: { answer: 42 } },
    ]);
    const back = canonicalToStrandsMessages(messages);
    expect(back.messages[0]?.content).toEqual([{ json: { answer: 42 } }]);
  });

  it("denial reasons round-trip through the denial text suffix", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "user",
        content: [
          {
            toolResult: {
              toolUseId: "t1",
              status: "error",
              content: [{ text: "Tool execution denied by user: not now" }],
            },
          },
        ],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({ status: "denied", errorText: "not now" });
  });

  it("pure tool-result messages keep their trackingId (QA2-D49)", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "user",
        trackingId: "msg-42",
        content: [
          { toolResult: { toolUseId: "t1", status: "success", content: [{ text: "ok" }] } },
        ],
      },
    ]);
    expect(messages[0]).toMatchObject({ role: "tool", id: "msg-42" });
  });
});

describe("B2 regressions: source discipline (QA2-D47/D49)", () => {
  it("emitted canonical events are frozen (ADR-045.5)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => Object.isFrozen(event))).toBe(true);
  });

  it("strandsEventSource rejects reuse of a bare iterable", async () => {
    const source = strandsEventSource(streamOf([bmc]));
    const context = {
      runId: "run-1",
      signal: new AbortController().signal,
      generateId: () => "msg-1",
    };
    for await (const event of source.run({ messages: [], turn: { kind: "submit" } }, context)) {
      expect(event.type).toBeDefined();
    }
    await expect(async () => {
      for await (const event of source.run({ messages: [], turn: { kind: "submit" } }, context)) {
        expect(event.type).toBeDefined();
      }
    }).rejects.toThrow(/bare iterable/);
  });
});

describe("B2 regressions: signed reasoning deltas (QA2-D35)", () => {
  it("a signature on the final delta signs the whole block, no split", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      reasoningDelta({ text: "Let me think" }),
      reasoningDelta({ text: " about this.", signature: "sig-123" }),
      blockStop,
      cbe(reasoningBlock({ text: "Let me think about this.", signature: "sig-123" })),
      msgStop("endTurn"),
      mme(
        assistantMsg([reasoningBlock({ text: "Let me think about this.", signature: "sig-123" })]),
      ),
      amc(),
      are({
        stopReason: "endTurn",
        lastMessage: assistantMsg([
          reasoningBlock({ text: "Let me think about this.", signature: "sig-123" }),
        ]),
      }),
    ]);
    const starts = events.filter((event) => event.type === "reasoning-start");
    expect(starts).toHaveLength(1);
    const reasoningText = events
      .flatMap((event) => (event.type === "reasoning-delta" ? [event.delta] : []))
      .join("");
    expect(reasoningText).toBe("Let me think about this.");
    const end = events.find((event) => event.type === "reasoning-end");
    expect(end).toMatchObject({ signature: "sig-123" });
  });

  it("text after a signature-only delta starts a new block (QA2-D35)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      reasoningDelta({ text: "first" }),
      reasoningDelta({ signature: "sig-1" }),
      reasoningDelta({ text: "second" }),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([reasoningBlock({ text: "firstsecond" })])),
      amc(),
      are({
        stopReason: "endTurn",
        lastMessage: assistantMsg([reasoningBlock({ text: "firstsecond" })]),
      }),
    ]);
    const starts = events.filter((event) => event.type === "reasoning-start");
    expect(starts).toHaveLength(2);
    const ends = events.filter((event) => event.type === "reasoning-end");
    expect(ends[0]).toMatchObject({ signature: "sig-1" });
  });
});

describe("B2 regressions: tool-phase step framing (E11)", () => {
  it("tool output follows step-finished(tool-calls) with no intervening step", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":5,"b":3}'),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })])),
      amc(),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      bmc,
      msgStart,
      blockStart(),
      textDelta("The answer is 8."),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("The answer is 8.")])),
      amc(),
      are({
        stopReason: "endTurn",
        lastMessage: assistantMsg([textBlock("The answer is 8.")]),
      }),
    ]);
    const types = eventTypes(events);
    const finishedAt = types.indexOf("step-finished");
    const outputAt = types.indexOf("tool-output-available");
    expect(finishedAt).toBeGreaterThan(-1);
    expect(outputAt).toBe(finishedAt + 1);
    const stepStarts = events.filter((event) => event.type === "step-started");
    expect(stepStarts.map((event) => event.stepId)).toEqual(["step-1", "step-2"]);
  });

  it("approval request stays in the tool-call step (no new step)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta('{"a":5,"b":3}'),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })),
      msgStop("toolUse"),
      mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })])),
      amc(),
      tre(toolResult("tooluse_1", "error", [{ text: "Tool execution interrupted" }])),
      interruptEv({ id: "tool:tooluse_1:approval", name: "approval", source: "tool" }),
      are({
        stopReason: "interrupt",
        lastMessage: assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })]),
      }),
    ]);
    const types = eventTypes(events);
    expect(types.filter((type) => type === "step-started")).toHaveLength(1);
    const approvalAt = types.indexOf("tool-approval-requested");
    expect(types[approvalAt - 1]).toBe("step-finished");
    expect(types).not.toContain("tool-output-error");
  });
});
