/**
 * Coverage-gap tests for the Next.js layer (SPEC §7.1, §7.2, §8):
 * chunk-option passthroughs, run framing conversions, finish
 * processing fallbacks, route-input construction, route-handler
 * option forwarding and error mapping, chat-stream id safety, and
 * approval-continuation seeding.
 */

import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";

import { AdapterConfigurationError, AdapterError, AdapterInputError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import { createObserverRunner } from "../core/observers.js";
import type {
  CanonicalEventSource,
  CanonicalRunInput,
  RunContext,
  RunOutcome,
} from "../core/ports.js";
import { mapEvents } from "../core/transforms.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { ParsedChatRequest } from "../ai-sdk/request.js";
import { chunkPassthroughs } from "./chat-chunk-options.js";
import { processFinish, type FinishProcessing } from "./chat-finish.js";
import { frameRunEvents, outcomeFromTerminalEvent } from "./chat-pipeline.js";
import { seedContinuationEvents, seededToolCallIds } from "./chat-seeds.js";
import { createChatStream } from "./chat-stream.js";
import {
  assertLatestUserTurnHasContent,
  buildRunInput,
  continuationMessageId,
  liftSystemPrompt,
  metadataFromExtra,
} from "./route-input.js";
import { createRouteHandler } from "./route-handler.js";
import type { RouteFinishEvent, RouteHandlerOptions } from "./chat-types.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";

function sourceOf(events: readonly CanonicalEvent[]): CanonicalEventSource {
  return {
    run: () =>
      (async function* (): AsyncGenerator<CanonicalEvent> {
        yield* events;
      })(),
  };
}

function capturingSource(events: readonly CanonicalEvent[]): {
  source: CanonicalEventSource;
  inputs: CanonicalRunInput[];
  contexts: RunContext[];
} {
  const inputs: CanonicalRunInput[] = [];
  const contexts: RunContext[] = [];
  return {
    inputs,
    contexts,
    source: {
      run: (input, context) => {
        inputs.push(input);
        contexts.push(context);
        return (async function* (): AsyncGenerator<CanonicalEvent> {
          yield* events;
        })();
      },
    },
  };
}

function textRun(delta = "hello"): CanonicalEvent[] {
  const factory = createEventFactory();
  return [
    factory.runStarted(),
    factory.textStart("b1"),
    factory.textDelta("b1", delta),
    factory.textEnd("b1"),
    factory.runFinished(),
  ];
}

const SUBMIT_INPUT: CanonicalRunInput = {
  messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
  turn: { kind: "submit" },
};

async function drainChunks(
  stream: ReadableStream<UIMessageChunk>,
): Promise<Record<string, unknown>[]> {
  const reader = stream.getReader();
  const chunks: Record<string, unknown>[] = [];
  for (;;) {
    const next = await reader.read();
    if (next.done) {
      break;
    }
    chunks.push(next.value);
  }
  return chunks;
}

function chunkOfType(
  chunks: readonly Record<string, unknown>[],
  type: string,
): Record<string, unknown> | undefined {
  return chunks.find((chunk) => chunk["type"] === type);
}

function post(body: unknown): Request {
  return new Request("http://localhost/api/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function readResponseChunks(
  response: Response,
): Promise<{ text: string; chunks: Record<string, unknown>[] }> {
  const text = await response.text();
  const chunks: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("data: ") && line !== "data: [DONE]") {
      chunks.push(JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
    }
  }
  return { text, chunks };
}

function userUiMessage(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

describe("chat-chunk-options: passthrough assembly", () => {
  it("chat-chunk-options: every defined option is forwarded verbatim", () => {
    const formatError = (error: AdapterError): string => error.message;
    const messageMetadata = (): { model: string } => ({ model: "m" });
    const resolveFileUrl = (): string => "https://signed.example/x";
    const passthroughs = chunkPassthroughs({
      source: sourceOf([]),
      sendReasoning: false,
      sendSources: true,
      sendUsage: true,
      sendLifecycleData: false,
      staticTools: ["calc"],
      clientTools: ["lookup"],
      formatError,
      messageMetadata,
      maxToolInputBytes: 1024,
      redactToolErrors: true,
      resolveFileUrl,
      onProtocolViolation: "fail",
      maxFileBytes: 2048,
      interruptedFinishReason: "other",
    });
    expect(passthroughs).toEqual({
      sendReasoning: false,
      sendSources: true,
      sendUsage: true,
      sendLifecycleData: false,
      staticTools: ["calc"],
      clientTools: ["lookup"],
      formatError,
      messageMetadata,
      maxToolInputBytes: 1024,
      redactToolErrors: true,
      resolveFileUrl,
      onProtocolViolation: "fail",
      maxFileBytes: 2048,
      interruptedFinishReason: "other",
    });
  });

  it("chat-chunk-options: undefined options are omitted, not forwarded as undefined", () => {
    const passthroughs = chunkPassthroughs({
      source: sourceOf([]),
      sendReasoning: undefined,
      staticTools: undefined,
      maxFileBytes: undefined,
    });
    expect(Object.keys(passthroughs)).toEqual([]);
    expect(chunkPassthroughs({ source: sourceOf([]) })).toEqual({});
  });

  it("chat-chunk-options: sendReasoning false suppresses reasoning chunks end to end", async () => {
    const factory = createEventFactory();
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf([
          factory.runStarted(),
          factory.reasoningStart("r1"),
          factory.reasoningDelta("r1", "thinking"),
          factory.reasoningEnd("r1"),
          factory.textStart("b1"),
          factory.textDelta("b1", "answer"),
          factory.textEnd("b1"),
          factory.runFinished(),
        ]),
        sendReasoning: false,
      }),
    );
    expect(chunkOfType(chunks, "reasoning-delta")).toBeUndefined();
    expect(chunkOfType(chunks, "text-delta")?.["delta"]).toBe("answer");
  });
});

describe("chat-pipeline: terminal outcomes", () => {
  it("chat-pipeline: outcomeFromTerminalEvent maps each terminal with usage", () => {
    const factory = createEventFactory();
    expect(outcomeFromTerminalEvent(factory.runFinishedWithUsage({ totalTokens: 5 }))).toEqual({
      status: "completed",
      finishReason: "stop",
      usage: { totalTokens: 5 },
    });
    expect(
      outcomeFromTerminalEvent(factory.runErrorWithUsage("kaput", { totalTokens: 7 })),
    ).toMatchObject({ status: "error", usage: { totalTokens: 7 } });
    expect(outcomeFromTerminalEvent(factory.runAbortedWithUsage({ totalTokens: 2 }))).toEqual({
      status: "aborted",
      finishReason: "interrupted",
      usage: { totalTokens: 2 },
    });
    expect(outcomeFromTerminalEvent(factory.runFinished())).toEqual({
      status: "completed",
      finishReason: "stop",
    });
    expect(outcomeFromTerminalEvent(factory.textDelta("b", "x"))).toBeUndefined();
  });
});

describe("chat-pipeline: run framing", () => {
  const context = (signal: AbortSignal): { runId: string; signal: AbortSignal } => ({
    runId: "run-9",
    signal,
  });

  it("chat-pipeline: framing synthesizes run-started and a protocol-violation terminal at EOF", async () => {
    const factory = createEventFactory();
    const events = await collect(
      frameRunEvents(
        () => iterate([factory.textDelta("b", "x")]),
        context(new AbortController().signal),
      ),
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "text-delta", "run-error"]);
    expect(events[0]).toMatchObject({ runId: "run-9", protocolVersion: "1", sequence: 0 });
    const terminal = events[2];
    expect(terminal?.type === "run-error" ? terminal.error.code : "").toBe("protocol-violation");
    expect(terminal?.type === "run-error" ? terminal.error.message : "").toContain(
      "ended without a terminal event",
    );
  });

  it("chat-pipeline: framing passes a well-framed stream through untouched", async () => {
    const factory = createEventFactory();
    const input = [factory.runStarted(), factory.runFinished()];
    const events = await collect(
      frameRunEvents(() => iterate(input), context(new AbortController().signal)),
    );
    expect(events).toEqual(input);
  });

  it("chat-pipeline: framing an empty stream yields started plus protocol-violation error", async () => {
    const events = await collect(
      frameRunEvents(() => iterate([]), context(new AbortController().signal)),
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
  });

  it("chat-pipeline: a pre-aborted signal settles aborted without pulling upstream", async () => {
    const controller = new AbortController();
    controller.abort();
    let pulls = 0;
    const upstream: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<CanonicalEvent>> => {
            pulls += 1;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const events = await collect(frameRunEvents(() => upstream, context(controller.signal)));
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-aborted"]);
    expect(pulls).toBe(0);
  });

  it("chat-pipeline: an abort racing EOF settles as run-aborted, not run-error", async () => {
    let reads = 0;
    const signalRaw = {
      get aborted(): boolean {
        reads += 1;
        return reads > 1;
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const signal = signalRaw as unknown as AbortSignal;
    const events = await collect(frameRunEvents(() => iterate([]), context(signal)));
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-aborted"]);
  });

  it("chat-pipeline: abort during a hanging pull settles aborted and returns upstream", async () => {
    const controller = new AbortController();
    let returned = false;
    const hanging: AsyncIterable<CanonicalEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<CanonicalEvent>>(() => undefined),
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        };
      },
    };
    const generator = frameRunEvents(() => hanging, context(controller.signal));
    const first = generator.next();
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const firstResult = await first;
    expect(firstResult.done).toBe(false);
    expect(firstResult.done === false ? firstResult.value.type : "").toBe("run-started");
    const secondResult = await generator.next();
    expect(secondResult.done === false ? secondResult.value.type : "").toBe("run-aborted");
    expect((await generator.next()).done).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(returned).toBe(true);
  });

  it("chat-pipeline: abort after the terminal adds no second terminal", async () => {
    const factory = createEventFactory();
    const controller = new AbortController();
    const upstream = (async function* (): AsyncGenerator<CanonicalEvent> {
      yield factory.runFinished();
      await new Promise(() => undefined);
    })();
    const generator = frameRunEvents(() => upstream, context(controller.signal));
    const firstResult = await generator.next();
    expect(firstResult.done === false ? firstResult.value.type : "").toBe("run-started");
    const secondResult = await generator.next();
    expect(secondResult.done === false ? secondResult.value.type : "").toBe("run-finished");
    const third = generator.next();
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect((await third).done).toBe(true);
  });

  it("chat-pipeline: a throw after the terminal is swallowed", async () => {
    const factory = createEventFactory();
    const upstream = (async function* (): AsyncGenerator<CanonicalEvent> {
      yield factory.runFinished();
      throw new Error("late boom");
    })();
    const events = await collect(
      frameRunEvents(() => upstream, context(new AbortController().signal)),
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-finished"]);
  });

  it("chat-pipeline: an abort-shaped upstream throw settles as run-aborted", async () => {
    const upstream = (async function* (): AsyncGenerator<CanonicalEvent> {
      yield* [] as CanonicalEvent[];
      throw new DOMException("stop", "AbortError");
    })();
    const events = await collect(
      frameRunEvents(() => upstream, context(new AbortController().signal)),
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-aborted"]);
  });

  it("chat-pipeline: a synchronous factory throw converts to run-error", async () => {
    const events = await collect(
      frameRunEvents(() => {
        throw new Error("sync boom");
      }, context(new AbortController().signal)),
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
    const terminal = events[1];
    expect(terminal?.type === "run-error" ? terminal.error.code : "").toBe("unknown");
  });

  it("chat-pipeline: an ordinary mid-stream throw converts to run-error", async () => {
    const factory = createEventFactory();
    const upstream = (async function* (): AsyncGenerator<CanonicalEvent> {
      yield factory.runStarted();
      throw new Error("mid boom");
    })();
    const events = await collect(
      frameRunEvents(() => upstream, context(new AbortController().signal)),
    );
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
    const terminal = events[1];
    expect(terminal?.type === "run-error" ? terminal.error.code : "").toBe("unknown");
  });
});

describe("chat-finish: processFinish", () => {
  type Captured = {
    errors: AdapterError[];
    warnings: AdapterWarning[];
    finishes: RunOutcome[];
    finishEvents: RouteFinishEvent[];
  };

  function captured(): Captured {
    return { errors: [], warnings: [], finishes: [], finishEvents: [] };
  }

  function processing(
    capture: Captured,
    overrides: Partial<FinishProcessing<UIMessage>>,
  ): FinishProcessing<UIMessage> {
    let counter = 0;
    return {
      input: SUBMIT_INPUT,
      intents: textRun(),
      generatorOutcome: undefined,
      runId: "run-1",
      messageId: "m-out",
      staticTools: undefined,
      generateId: () => {
        counter += 1;
        return `gen-${String(counter)}`;
      },
      runner: createObserverRunner({
        onError: (error) => {
          capture.errors.push(error);
        },
        onWarning: (warning) => {
          capture.warnings.push(warning);
        },
        onFinish: (outcome) => {
          capture.finishes.push(outcome);
        },
      }),
      terminalObserved: true,
      onFinish: (event) => {
        capture.finishEvents.push(event);
      },
      ...overrides,
    };
  }

  const toolFirstInput: CanonicalRunInput = {
    messages: [
      {
        role: "tool",
        parts: [{ type: "tool-result", toolCallId: "t0", status: "success", content: [] }],
      },
    ],
    turn: { kind: "submit" },
  };

  it("chat-finish: a settled run delivers its message and combined history", async () => {
    const capture = captured();
    await processFinish(processing(capture, { input: { ...SUBMIT_INPUT, chatId: "chat-9" } }));
    expect(capture.errors).toEqual([]);
    expect(capture.finishEvents).toHaveLength(1);
    const event = capture.finishEvents[0];
    expect(event?.message.id).toBe("m-out");
    expect(event?.message.parts).toContainEqual({ type: "text", text: "hello" });
    expect(event?.messages.map((message) => message.id)).toEqual(["u1", "m-out"]);
    expect(event?.outcome.status).toBe("completed");
    expect(event?.chatId).toBe("chat-9");
  });

  it("chat-finish: an unobserved error terminal is reported to observers", async () => {
    const factory = createEventFactory();
    const capture = captured();
    await processFinish(
      processing(capture, {
        intents: [factory.runStarted(), factory.runError("kaput")],
        terminalObserved: false,
      }),
    );
    expect(capture.errors.map((error) => error.message)).toEqual(["kaput"]);
    expect(capture.finishes.map((outcome) => outcome.status)).toEqual(["error"]);
    const event = capture.finishEvents[0];
    expect(event?.outcome.status).toBe("error");
    expect(event?.message).toEqual({ id: "m-out", role: "assistant", parts: [] });
    expect(event?.messages.map((message) => message.id)).toEqual(["u1"]);
  });

  it("chat-finish: an error outcome without an error reports no observer error", async () => {
    const capture = captured();
    const bareError = { status: "error" } as unknown as RunOutcome;
    await processFinish(
      processing(capture, { generatorOutcome: bareError, terminalObserved: false }),
    );
    expect(capture.errors).toEqual([]);
    expect(capture.finishes.map((outcome) => outcome.status)).toEqual(["error"]);
    expect(capture.finishEvents[0]?.outcome.status).toBe("error");
  });

  it("chat-finish: an aborted generator outcome gains the interrupted finish reason", async () => {
    const factory = createEventFactory();
    const capture = captured();
    await processFinish(
      processing(capture, {
        intents: [factory.runStarted(), factory.runAborted()],
        generatorOutcome: { status: "aborted" },
        terminalObserved: false,
      }),
    );
    expect(capture.finishes[0]).toMatchObject({ status: "aborted", finishReason: "interrupted" });
    expect(capture.finishEvents[0]?.outcome).toMatchObject({
      status: "aborted",
      finishReason: "interrupted",
    });
  });

  it("chat-finish: a conversion failure falls back to the accumulated message", async () => {
    const capture = captured();
    await processFinish(processing(capture, { input: toolFirstInput }));
    expect(capture.errors).toHaveLength(1);
    expect(capture.errors[0]?.message).toContain("Tool message with no preceding assistant");
    const event = capture.finishEvents[0];
    expect(event?.message.id).toBe("m-out");
    expect(event?.message.parts).toContainEqual({ type: "text", text: "hello" });
    expect(event?.messages).toHaveLength(1);
    expect(event?.messages[0]?.id).toBe("m-out");
  });

  it("chat-finish: the fallback honors static tools", async () => {
    const factory = createEventFactory();
    const capture = captured();
    await processFinish(
      processing(capture, {
        input: toolFirstInput,
        staticTools: ["calc"],
        intents: [
          factory.runStarted(),
          factory.toolInputAvailable("t1", "calc", { a: 1 }),
          factory.toolOutputAvailable("t1", [{ type: "json", value: 8 }]),
          factory.runFinished(),
        ],
      }),
    );
    const event = capture.finishEvents[0];
    expect(event?.message.parts).toContainEqual(
      expect.objectContaining({ type: "tool-calc", state: "output-available", output: 8 }),
    );
  });

  it("chat-finish: fallback conversion warnings reach observers", async () => {
    const factory = createEventFactory();
    const capture = captured();
    await processFinish(
      processing(capture, {
        input: toolFirstInput,
        intents: [
          factory.runStarted(),
          {
            type: "file",
            runId: "run-1",
            sequence: 1,
            file: {
              mediaType: "image/png",
              location: { kind: "s3", bucket: "imgs", key: "chart.png" },
            },
          },
          factory.runFinished(),
        ],
      }),
    );
    expect(capture.warnings.map((warning) => warning.code)).toContain("unsupported-media-dropped");
    expect(capture.finishEvents[0]?.message.parts).toContainEqual(
      expect.objectContaining({ type: "data-strands-file-location" }),
    );
  });

  it("chat-finish: the fallback with no accumulated assistant yields an empty message", async () => {
    const factory = createEventFactory();
    const capture = captured();
    await processFinish(
      processing(capture, {
        input: toolFirstInput,
        intents: [factory.runStarted(), factory.runError("kaput")],
      }),
    );
    expect(capture.errors).toHaveLength(1);
    const event = capture.finishEvents[0];
    expect(event?.message).toEqual({ id: "m-out", role: "assistant", parts: [] });
    expect(event?.messages).toEqual([event?.message]);
    expect(event?.outcome.status).toBe("error");
  });

  it("chat-finish: a failing fallback conversion still delivers an empty message", async () => {
    const capture = captured();
    await processFinish(
      processing(capture, {
        input: toolFirstInput,
        generateId: () => {
          throw new Error("id boom");
        },
      }),
    );
    expect(capture.errors).toHaveLength(2);
    const event = capture.finishEvents[0];
    expect(event?.message).toEqual({ id: "m-out", role: "assistant", parts: [] });
    expect(event?.outcome.status).toBe("completed");
  });
});

describe("route-input: system lift and metadata", () => {
  it("route-input: leading system texts join and leave the kept history", () => {
    const messages: CanonicalMessage[] = [
      { id: "s1", role: "system", parts: [{ type: "text", text: "First." }] },
      {
        id: "s2",
        role: "system",
        parts: [
          { type: "text", text: "" },
          { type: "text", text: "Second." },
        ],
      },
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    const lifted = liftSystemPrompt(messages);
    expect(lifted.systemPrompt).toBe("First.\n\nSecond.");
    expect(lifted.messages.map((message) => message.id)).toEqual(["u1"]);
  });

  it("route-input: a system block without text yields no system prompt", () => {
    const messages: CanonicalMessage[] = [
      { id: "s1", role: "system", parts: [{ type: "text", text: "" }] },
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    const lifted = liftSystemPrompt(messages);
    expect(lifted.systemPrompt).toBeUndefined();
    expect(lifted.messages.map((message) => message.id)).toEqual(["u1"]);
    const userOnly: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    expect(liftSystemPrompt(userOnly).systemPrompt).toBeUndefined();
  });

  it("route-input: a mid-history system message is invalid input", () => {
    const messages: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      { id: "s1", role: "system", parts: [{ type: "text", text: "late" }] },
    ];
    expect(() => liftSystemPrompt(messages)).toThrow(AdapterInputError);
    expect(() => liftSystemPrompt(messages)).toThrow("System messages must lead");
    try {
      liftSystemPrompt(messages);
    } catch (error) {
      expect(error).toBeInstanceOf(AdapterInputError);
      expect((error as AdapterInputError).issues).toEqual([
        "system message after non-system message",
      ]);
    }
  });

  it("route-input: metadata merges extras and strips runtimeUserId everywhere", () => {
    expect(metadataFromExtra({ metadata: "not-an-object", tier: "pro" })).toEqual({
      tier: "pro",
    });
    expect(
      metadataFromExtra({ runtimeUserId: "evil", metadata: { runtimeUserId: "evil2", b: 2 } }),
    ).toEqual({ b: 2 });
    expect(metadataFromExtra({ a: 1, metadata: { a: 2 } })).toEqual({ a: 2 });
    expect(metadataFromExtra({})).toBeUndefined();
    expect(metadataFromExtra({ metadata: {} })).toBeUndefined();
    expect(metadataFromExtra({ runtimeUserId: "evil" })).toBeUndefined();
  });

  it("route-input: a blank latest user message is invalid input", () => {
    expect(() => {
      assertLatestUserTurnHasContent([
        { id: "u1", role: "user", parts: [{ type: "text", text: "   " }] },
      ]);
    }).toThrow(AdapterInputError);
    expect(() => {
      assertLatestUserTurnHasContent([{ id: "u1", role: "user", parts: [] }]);
    }).toThrow("The latest user message has no content.");
  });

  it("route-input: non-text parts and earlier blanks do not trip the blank check", () => {
    expect(() => {
      assertLatestUserTurnHasContent([
        { id: "u1", role: "user", parts: [{ type: "text", text: "" }] },
        {
          id: "u2",
          role: "user",
          parts: [{ type: "file", file: { mediaType: "image/png", data: "aGk=" } }],
        },
      ]);
    }).not.toThrow();
    expect(() => {
      assertLatestUserTurnHasContent([
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "done" }] },
      ]);
    }).not.toThrow();
  });
});

describe("route-input: continuation identity and run input", () => {
  function parsedOf(
    messages: UIMessage[],
    turn: ParsedChatRequest["turn"],
    extra: ParsedChatRequest["extra"] = {},
    chatId?: string,
  ): ParsedChatRequest {
    const raw = {
      messages,
      turn,
      extra,
      ...(chatId !== undefined ? { chatId } : {}),
    };
    return raw as unknown as ParsedChatRequest;
  }

  const approvalTurn: ParsedChatRequest["turn"] = {
    kind: "approval-continuation",
    approvalIds: ["ap1"],
  };

  it("route-input: continuationMessageId is undefined for submit turns", () => {
    const parsed = parsedOf([userUiMessage("u1", "hi")], { kind: "submit" });
    expect(continuationMessageId(parsed, SUBMIT_INPUT.messages)).toBeUndefined();
  });

  it("route-input: continuationMessageId prefers the frontier assistant id", () => {
    const canonical: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "calc" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} }],
      },
    ];
    const parsed = parsedOf([userUiMessage("u1", "calc")], approvalTurn);
    expect(continuationMessageId(parsed, canonical)).toBe("a1");
  });

  it("route-input: continuationMessageId falls back to the last parsed assistant", () => {
    const canonical: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "calc" }] },
      {
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} }],
      },
    ];
    const parsedMessages: UIMessage[] = [
      { id: "a-ui", role: "assistant", parts: [{ type: "text", text: "working" }] },
    ];
    parsedMessages.length = 2;
    const parsed = parsedOf(parsedMessages, approvalTurn);
    expect(continuationMessageId(parsed, canonical)).toBe("a-ui");
  });

  it("route-input: continuationMessageId is undefined without any assistant", () => {
    const parsed = parsedOf([userUiMessage("u1", "hi")], approvalTurn);
    expect(continuationMessageId(parsed, SUBMIT_INPUT.messages)).toBeUndefined();
  });

  it("route-input: buildRunInput lifts the client system prompt", () => {
    const parsed = parsedOf(
      [
        { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
        userUiMessage("u1", "hi"),
      ],
      { kind: "submit" },
    );
    const warnings: AdapterWarning[] = [];
    const { input, canonical } = buildRunInput(parsed, warnings, undefined);
    expect(input.systemPrompt).toBe("Be terse.");
    expect(input.messages.map((message) => message.role)).toEqual(["user"]);
    expect(canonical.map((message) => message.role)).toEqual(["user"]);
    expect("metadata" in input).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("route-input: buildRunInput lets the server system prompt win with a warning", () => {
    const parsed = parsedOf(
      [
        { id: "s1", role: "system", parts: [{ type: "text", text: "Client rules." }] },
        userUiMessage("u1", "hi"),
      ],
      { kind: "submit" },
      { metadata: { tier: "pro" } },
      "chat-7",
    );
    const warnings: AdapterWarning[] = [];
    const { input } = buildRunInput(parsed, warnings, "Server rules.");
    expect(input.systemPrompt).toBe("Server rules.");
    expect(warnings.map((warning) => warning.code)).toEqual(["system-prompt-overridden"]);
    expect(input.chatId).toBe("chat-7");
    expect(input.metadata).toEqual({ tier: "pro" });
  });

  it("route-input: buildRunInput sets a server-only system prompt without warning", () => {
    const parsed = parsedOf([userUiMessage("u1", "hi")], { kind: "submit" });
    const warnings: AdapterWarning[] = [];
    const { input } = buildRunInput(parsed, warnings, "Server rules.");
    expect(input.systemPrompt).toBe("Server rules.");
    expect(warnings).toEqual([]);
  });
});

describe("route-handler: error mapping", () => {
  class BadInputError extends AdapterError {
    constructor() {
      super("invalid-input", "custom bad input");
    }
  }

  function erroringRequest(error: unknown): Request {
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        controller.error(error);
      },
    });
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as unknown as RequestInit;
    return new Request("http://localhost/api/agent", init);
  }

  it("route-handler: an invalid-input error without a status maps to 400 unmasked", async () => {
    const handler = createRouteHandler({ source: sourceOf(textRun()) });
    const response = await handler(erroringRequest(new BadInputError()));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: Record<string, unknown> };
    expect(body.error["code"]).toBe("invalid-input");
    expect(body.error["message"]).toBe("custom bad input");
    expect("issues" in body.error).toBe(false);
  });

  it("route-handler: a foreign error maps to a masked 500", async () => {
    const handler = createRouteHandler({ source: sourceOf(textRun()) });
    const response = await handler(erroringRequest(new Error("db password leaked")));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error: Record<string, unknown> };
    expect(body.error["code"]).toBe("unknown");
    expect(body.error["message"]).toBe("An error occurred.");
    expect(JSON.stringify(body)).not.toContain("db password");
  });

  it("route-handler: a mid-history system message answers 400 with issues", async () => {
    const handler = createRouteHandler({ source: sourceOf(textRun()) });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          userUiMessage("u1", "hi"),
          { id: "s1", role: "system", parts: [{ type: "text", text: "late" }] },
        ],
        trigger: "submit-message",
      }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: Record<string, unknown> };
    expect(body.error["code"]).toBe("invalid-input");
    expect(body.error["issues"]).toEqual(["system message after non-system turns"]);
  });

  it("route-handler: a rejecting metadata schema answers 400", async () => {
    const rejecting = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => ({ issues: [{ message: "bad metadata" }] }),
      },
    } as unknown as RouteHandlerOptions["metadataSchema"];
    const handler = createRouteHandler({
      source: sourceOf(textRun()),
      metadataSchema: rejecting,
    });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [userUiMessage("u1", "hi")],
        trigger: "submit-message",
        metadata: { tier: "pro" },
      }),
    );
    expect(response.status).toBe(400);
  });

  it("route-handler: GET answers 204 and other methods 405", async () => {
    const handler = createRouteHandler({ source: sourceOf(textRun()) });
    const get = await handler(new Request("http://localhost/api/agent", { method: "GET" }));
    expect(get.status).toBe(204);
    const put = await handler(new Request("http://localhost/api/agent", { method: "PUT" }));
    expect(put.status).toBe(405);
    expect(put.headers.get("allow")).toBe("GET, POST");
  });

  it("route-handler: a non-positive maxBodyBytes is a configuration error", () => {
    expect(() => createRouteHandler({ source: sourceOf([]), maxBodyBytes: 0 })).toThrow(
      AdapterConfigurationError,
    );
  });
});

describe("route-handler: option forwarding", () => {
  it("route-handler: presentation and policy options reach the stream", async () => {
    const factory = createEventFactory();
    const { source, inputs } = capturingSource([
      factory.runStarted(),
      factory.stepStarted(),
      factory.reasoningStart("r1"),
      factory.reasoningDelta("r1", "thinking"),
      factory.reasoningEnd("r1"),
      factory.source("s1"),
      factory.textStart("b1"),
      factory.textDelta("b1", "hello"),
      factory.textEnd("b1"),
      factory.toolInputStart("t1", "calc"),
      factory.toolInputDelta("t1", '{"a":1}'),
      factory.toolInputAvailable("t1", "calc", { a: 1 }),
      factory.toolOutputError("t1", "secret db password"),
      {
        type: "file",
        runId: "run-1",
        sequence: 90,
        file: {
          mediaType: "image/png",
          location: { kind: "s3", bucket: "imgs", key: "chart.png" },
        },
      },
      factory.stepFinished(),
      factory.runFinishedWithUsage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 }),
    ]);
    const warnings: AdapterWarning[] = [];
    const finishes: RunOutcome[] = [];
    let finishEvent: RouteFinishEvent | undefined;
    let idCounter = 0;
    const permissiveSchema = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value: unknown) => ({ value }),
      },
    } as unknown as RouteHandlerOptions["metadataSchema"];
    const handler = createRouteHandler({
      source,
      transforms: [
        mapEvents((event) =>
          event.type === "text-delta" ? { ...event, delta: event.delta.toUpperCase() } : event,
        ),
      ],
      observers: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
        onFinish: (outcome) => {
          finishes.push(outcome);
        },
      },
      generateId: () => {
        idCounter += 1;
        return `id-${String(idCounter)}`;
      },
      sendReasoning: true,
      sendSources: true,
      sendUsage: true,
      sendLifecycleData: true,
      staticTools: ["calc"],
      clientTools: [],
      messageMetadata: (event) =>
        event.type === "run-started" || event.type === "run-finished"
          ? { model: "test-1" }
          : undefined,
      maxToolInputBytes: 100000,
      systemPrompt: "Server rules.",
      redactToolErrors: true,
      resolveFileUrl: (file) =>
        file.location === undefined ? undefined : `https://signed.example/${file.location.key}`,
      onProtocolViolation: "repair",
      maxFileBytes: 1000000,
      interruptedFinishReason: "other",
      headers: { "x-test": "1" },
      keepAliveMs: 60000,
      tools: {},
      dataSchemas: {},
      metadataSchema: permissiveSchema,
      onFinish: (event) => {
        finishEvent = event;
      },
    });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          { id: "s1", role: "system", parts: [{ type: "text", text: "Client rules." }] },
          userUiMessage("u1", "hi"),
        ],
        trigger: "submit-message",
        metadata: { tier: "pro" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-test")).toBe("1");
    const { text, chunks } = await readResponseChunks(response);
    expect(text).not.toContain("secret db password");

    expect(inputs[0]?.systemPrompt).toBe("Server rules.");
    expect(inputs[0]?.messages.map((message) => message.role)).toEqual(["user"]);
    expect(inputs[0]?.metadata).toEqual({ tier: "pro" });
    expect(warnings.map((warning) => warning.code)).toContain("system-prompt-overridden");
    expect(finishes.map((outcome) => outcome.status)).toEqual(["completed"]);

    const start = chunkOfType(chunks, "start");
    expect(start?.["messageId"]).toBe("id-2");
    expect(start?.["messageMetadata"]).toEqual({ model: "test-1" });
    const finish = chunkOfType(chunks, "finish");
    expect(finish?.["finishReason"]).toBe("stop");
    expect(finish?.["messageMetadata"]).toEqual({ model: "test-1" });

    expect(chunkOfType(chunks, "text-delta")?.["delta"]).toBe("HELLO");
    expect(chunkOfType(chunks, "reasoning-delta")?.["delta"]).toBe("thinking");
    expect(chunkOfType(chunks, "source-url")).toMatchObject({
      sourceId: "s1",
      url: "https://example.com",
    });
    const usage = chunkOfType(chunks, "data-strands-usage");
    expect(usage?.["transient"]).toBe(true);
    expect(usage?.["data"]).toMatchObject({ inputTokens: 3, totalTokens: 5 });
    expect(chunkOfType(chunks, "data-strands-lifecycle")?.["transient"]).toBe(true);

    const toolStart = chunkOfType(chunks, "tool-input-start");
    expect(toolStart?.["toolName"]).toBe("calc");
    expect(toolStart?.["dynamic"]).not.toBe(true);
    expect(chunkOfType(chunks, "tool-output-error")?.["errorText"]).toBe("Tool execution failed.");
    expect(chunkOfType(chunks, "file")?.["url"]).toBe("https://signed.example/chart.png");

    expect(finishEvent?.outcome.status).toBe("completed");
    expect(finishEvent?.messages.map((message) => message.id)).toEqual(["s1", "u1", "id-2"]);
    expect(finishEvent?.message.parts).toContainEqual({ type: "text", text: "HELLO" });
  });

  it("route-handler: formatError shapes the error chunk", async () => {
    const factory = createEventFactory();
    const handler = createRouteHandler({
      source: sourceOf([factory.runStarted(), factory.runError("kaput")]),
      formatError: (error) => `formatted:${error.code}`,
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readResponseChunks(response);
    expect(chunkOfType(chunks, "error")?.["errorText"]).toBe("formatted:unknown");
    expect(chunks.at(-1)?.["type"]).toBe("error");
    expect(chunkOfType(chunks, "finish")).toBeUndefined();
  });

  it("route-handler: a small maxToolInputBytes truncates the tool input", async () => {
    const factory = createEventFactory();
    const warnings: AdapterWarning[] = [];
    const handler = createRouteHandler({
      source: sourceOf([
        factory.runStarted(),
        factory.toolInputStart("t1", "calc"),
        factory.toolInputDelta("t1", '{"argument":"a long value"}'),
        factory.runFinished(),
      ]),
      maxToolInputBytes: 8,
      observers: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readResponseChunks(response);
    const toolError = chunkOfType(chunks, "tool-input-error");
    expect(toolError?.["toolCallId"]).toBe("t1");
    expect(String(toolError?.["errorText"])).toContain("exceeded the 8 byte cap");
    expect(warnings.map((warning) => warning.code)).toContain("tool-input-truncated");
    expect(chunkOfType(chunks, "finish")).toBeDefined();
  });

  it("route-handler: onProtocolViolation fail errors the stream on a violation", async () => {
    const factory = createEventFactory();
    const handler = createRouteHandler({
      source: sourceOf([
        factory.runStarted(),
        factory.textDelta("b1", "orphan"),
        factory.runFinished(),
      ]),
      onProtocolViolation: "fail",
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readResponseChunks(response);
    expect(chunkOfType(chunks, "error")).toBeDefined();
    expect(chunks.at(-1)?.["type"]).toBe("error");
    expect(chunkOfType(chunks, "text-delta")).toBeUndefined();
  });

  it("route-handler: a file over maxFileBytes degrades to location data", async () => {
    const factory = createEventFactory();
    const warnings: AdapterWarning[] = [];
    const handler = createRouteHandler({
      source: sourceOf([
        factory.runStarted(),
        {
          type: "file",
          runId: "run-1",
          sequence: 1,
          file: { mediaType: "text/plain", data: "aGVsbG8gd29ybGQ=", filename: "note.txt" },
        },
        factory.runFinished(),
      ]),
      maxFileBytes: 4,
      observers: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readResponseChunks(response);
    expect(chunkOfType(chunks, "file")).toBeUndefined();
    expect(chunkOfType(chunks, "data-strands-file-location")).toBeDefined();
    expect(warnings.map((warning) => warning.code)).toContain("unsupported-media-dropped");
  });

  it("route-handler: interruptedFinishReason shapes an aborted finish", async () => {
    const factory = createEventFactory();
    const handler = createRouteHandler({
      source: sourceOf([factory.runStarted(), factory.runAborted()]),
      interruptedFinishReason: "other",
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readResponseChunks(response);
    expect(chunkOfType(chunks, "finish")?.["finishReason"]).toBe("other");
  });

  it("route-handler: keepAliveMs emits SSE keep-alive comments during a slow run", async () => {
    const factory = createEventFactory();
    const slowSource: CanonicalEventSource = {
      run: () =>
        (async function* (): AsyncGenerator<CanonicalEvent> {
          yield factory.runStarted();
          await new Promise((resolve) => setTimeout(resolve, 80));
          yield factory.runFinished();
        })(),
    };
    const handler = createRouteHandler({ source: slowSource, keepAliveMs: 5 });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { text, chunks } = await readResponseChunks(response);
    expect(text.toLowerCase()).toContain("keep-alive");
    expect(chunkOfType(chunks, "finish")?.["finishReason"]).toBe("stop");
  });
});

describe("route-handler: finish message merging", () => {
  function approvalAssistant(approvalId: string): UIMessage {
    return {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-calculator",
          toolCallId: "tooluse_1",
          state: "approval-responded",
          input: { a: 2, b: 3 },
          approval: { id: approvalId, approved: true },
        },
        {
          type: "data-strands-interrupt",
          id: approvalId,
          data: { approvalId, interruptId: approvalId, toolCallId: "tooluse_1" },
        },
      ],
    };
  }

  it("route-handler: an approval continuation merges into the frontier message", async () => {
    const factory = createEventFactory();
    const { source, inputs } = capturingSource([
      factory.runStarted(),
      factory.toolOutputAvailable("tooluse_1", [{ type: "json", value: 5 }], {
        toolName: "calculator",
      }),
      factory.textStart("b1"),
      factory.textDelta("b1", "The answer is 5."),
      factory.textEnd("b1"),
      factory.runFinished(),
    ]);
    let finishEvent: RouteFinishEvent | undefined;
    const handler = createRouteHandler({
      source,
      onFinish: (event) => {
        finishEvent = event;
      },
    });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [userUiMessage("u1", "add 2+3"), approvalAssistant("ap1")],
        trigger: "submit-message",
      }),
    );
    const { chunks } = await readResponseChunks(response);
    expect(inputs[0]?.turn.kind).toBe("approval-continuation");
    expect(
      chunks.some(
        (chunk) => chunk["type"] === "tool-input-start" && chunk["toolCallId"] === "tooluse_1",
      ),
    ).toBe(false);
    expect(chunkOfType(chunks, "tool-output-available")?.["toolCallId"]).toBe("tooluse_1");
    expect(finishEvent?.messages.map((message) => message.id)).toEqual(["u1", "a1"]);
    expect(finishEvent?.message.id).toBe("a1");
    expect(finishEvent?.message.parts).toContainEqual(
      expect.objectContaining({
        type: "dynamic-tool",
        toolName: "calculator",
        state: "output-available",
        output: 5,
      }),
    );
  });

  it("route-handler: a new answer appends after a different-id assistant original", async () => {
    let finishEvent: RouteFinishEvent | undefined;
    const handler = createRouteHandler({
      source: sourceOf(textRun("new answer")),
      onFinish: (event) => {
        finishEvent = event;
      },
    });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          userUiMessage("u1", "hi"),
          { id: "a1", role: "assistant", parts: [{ type: "text", text: "old" }] },
          userUiMessage("u2", "again"),
        ],
        trigger: "submit-message",
      }),
    );
    await readResponseChunks(response);
    const ids = finishEvent?.messages.map((message) => message.id);
    expect(ids?.slice(0, 3)).toEqual(["u1", "a1", "u2"]);
    expect(ids).toHaveLength(4);
    expect(finishEvent?.message.parts).toContainEqual({ type: "text", text: "new answer" });
  });

  it("route-handler: a failed run leaves history unchanged", async () => {
    const factory = createEventFactory();
    let finishEvent: RouteFinishEvent | undefined;
    const handler = createRouteHandler({
      source: sourceOf([factory.runStarted(), factory.runError("kaput")]),
      onFinish: (event) => {
        finishEvent = event;
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userUiMessage("u1", "hi")], trigger: "submit-message" }),
    );
    await readResponseChunks(response);
    expect(finishEvent?.outcome.status).toBe("error");
    expect(finishEvent?.message.parts).toEqual([]);
    expect(finishEvent?.messages.map((message) => message.id)).toEqual(["u1"]);
  });
});

describe("chat-stream: id safety and pipeline failures", () => {
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  it("chat-stream: a throwing generateId falls back to default ids", async () => {
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf(textRun()),
        generateId: () => {
          throw new Error("id boom");
        },
      }),
    );
    expect(String(chunkOfType(chunks, "start")?.["messageId"])).toMatch(UUID_PATTERN);
    expect(chunkOfType(chunks, "finish")?.["finishReason"]).toBe("stop");
  });

  it("chat-stream: a duplicate generateId is suffixed with a collision warning", async () => {
    const warnings: AdapterWarning[] = [];
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf(textRun()),
        generateId: () => "same",
        observers: {
          onWarning: (warning) => {
            warnings.push(warning);
          },
        },
      }),
    );
    expect(chunkOfType(chunks, "start")?.["messageId"]).toBe("same-2");
    expect(warnings.map((warning) => warning.code)).toContain("id-collision");
  });

  it("chat-stream: an empty generateId warns and falls back to a default id", async () => {
    const warnings: AdapterWarning[] = [];
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf(textRun()),
        generateId: () => "",
        observers: {
          onWarning: (warning) => {
            warnings.push(warning);
          },
        },
      }),
    );
    expect(String(chunkOfType(chunks, "start")?.["messageId"])).toMatch(UUID_PATTERN);
    expect(
      warnings.some(
        (warning) => warning.code === "id-collision" && warning.message.includes("empty"),
      ),
    ).toBe(true);
  });

  it("chat-stream: a non-string generateId warns and falls back to a default id", async () => {
    const warnings: AdapterWarning[] = [];
    const badGenerateId = (() => 42) as unknown as () => string;
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf(textRun()),
        generateId: badGenerateId,
        observers: {
          onWarning: (warning) => {
            warnings.push(warning);
          },
        },
      }),
    );
    expect(String(chunkOfType(chunks, "start")?.["messageId"])).toMatch(UUID_PATTERN);
    expect(warnings.map((warning) => warning.code)).toContain("id-collision");
  });

  it("chat-stream: source and transform warnings reach observers", async () => {
    const warnings: AdapterWarning[] = [];
    const source: CanonicalEventSource = {
      run: (_input, context) => {
        context.warn?.(makeWarning("history-repaired", "from source"));
        return iterate(textRun());
      },
    };
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source,
        transforms: [
          async function* (events, context) {
            context.warn(makeWarning("history-repaired", "from transform"));
            yield* events;
          },
        ],
        observers: {
          onWarning: (warning) => {
            warnings.push(warning);
          },
        },
      }),
    );
    expect(warnings.map((warning) => warning.message)).toContain("from source");
    expect(warnings.map((warning) => warning.message)).toContain("from transform");
    expect(chunkOfType(chunks, "finish")?.["finishReason"]).toBe("stop");
  });

  it("chat-stream: a synchronously throwing transform settles aborted with an observer error", async () => {
    const errors: AdapterError[] = [];
    const finishes: RunOutcome[] = [];
    let finishEvent: RouteFinishEvent | undefined;
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf(textRun()),
        transforms: [
          () => {
            throw new Error("factory boom");
          },
        ],
        observers: {
          onError: (error) => {
            errors.push(error);
          },
          onFinish: (outcome) => {
            finishes.push(outcome);
          },
        },
        onFinish: (event) => {
          finishEvent = event;
        },
      }),
    );
    expect(chunks).toEqual([]);
    expect(errors.map((error) => error.code)).toEqual(["unknown"]);
    const cause = errors[0]?.cause;
    expect(cause instanceof Error ? cause.message : "").toBe("factory boom");
    expect(finishes.map((outcome) => outcome.status)).toEqual(["aborted"]);
    expect(finishEvent?.outcome.status).toBe("aborted");
  });

  it("chat-stream: initial warnings are delivered before the run settles", async () => {
    const warnings: AdapterWarning[] = [];
    await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: sourceOf(textRun()),
        initialWarnings: [makeWarning("history-repaired", "initial note")],
        observers: {
          onWarning: (warning) => {
            warnings.push(warning);
          },
        },
      }),
    );
    expect(warnings.map((warning) => warning.message)).toContain("initial note");
  });

  it("chat-stream: the request option reaches the source context", async () => {
    const { source, contexts } = capturingSource(textRun());
    const request = new Request("http://localhost/api/agent", { method: "POST" });
    await drainChunks(createChatStream(SUBMIT_INPUT, { source, request }));
    expect(contexts[0]?.request).toBe(request);
  });

  it("chat-stream: a server system prompt overrides the input prompt with a warning", async () => {
    const { source, inputs } = capturingSource(textRun());
    const warnings: AdapterWarning[] = [];
    await drainChunks(
      createChatStream(
        { ...SUBMIT_INPUT, systemPrompt: "client" },
        {
          source,
          systemPrompt: "server",
          observers: {
            onWarning: (warning) => {
              warnings.push(warning);
            },
          },
        },
      ),
    );
    expect(inputs[0]?.systemPrompt).toBe("server");
    expect(warnings.map((warning) => warning.code)).toContain("system-prompt-overridden");
  });

  it("chat-stream: an equal or server-only system prompt raises no override warning", async () => {
    const { source, inputs } = capturingSource(textRun());
    const warnings: AdapterWarning[] = [];
    const observers = {
      onWarning: (warning: AdapterWarning) => {
        warnings.push(warning);
      },
    };
    await drainChunks(
      createChatStream(
        { ...SUBMIT_INPUT, systemPrompt: "same" },
        { source, systemPrompt: "same", observers },
      ),
    );
    await drainChunks(
      createChatStream(SUBMIT_INPUT, { source, systemPrompt: "server", observers }),
    );
    expect(inputs.map((input) => input.systemPrompt)).toEqual(["same", "server"]);
    expect(warnings.map((warning) => warning.code)).not.toContain("system-prompt-overridden");
  });

  it("chat-stream: a pre-aborted signal never invokes the source", async () => {
    const controller = new AbortController();
    controller.abort();
    let runs = 0;
    let finishEvent: RouteFinishEvent | undefined;
    const chunks = await drainChunks(
      createChatStream(SUBMIT_INPUT, {
        source: {
          run: () => {
            runs += 1;
            return iterate(textRun());
          },
        },
        signal: controller.signal,
        onFinish: (event) => {
          finishEvent = event;
        },
      }),
    );
    expect(runs).toBe(0);
    expect(chunks).toEqual([]);
    expect(finishEvent?.outcome.status).toBe("aborted");
  });

  it("chat-stream: an invalid timeoutMs is a configuration error", () => {
    expect(() => createChatStream(SUBMIT_INPUT, { source: sourceOf([]), timeoutMs: 0 })).toThrow(
      AdapterConfigurationError,
    );
    expect(() => createChatStream(SUBMIT_INPUT, { source: sourceOf([]), timeoutMs: 1.5 })).toThrow(
      AdapterConfigurationError,
    );
  });
});

describe("chat-seeds: approval continuation seeding", () => {
  function continuationInput(
    approval: { status: "requested" | "approved" | "denied"; reason?: string } | undefined,
    toolCallId = "t1",
  ): CanonicalRunInput {
    return {
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "calc" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-call",
              toolCallId,
              toolName: "calc",
              input: { a: 1 },
              ...(approval === undefined
                ? {}
                : {
                    approval: {
                      approvalId: "ap1",
                      status: approval.status,
                      ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
                    },
                  }),
            },
          ],
        },
      ],
      turn: { kind: "approval-continuation", approvalIds: ["ap1"] },
    };
  }

  it("chat-seeds: seededToolCallIds is empty outside approval continuations", () => {
    expect(seededToolCallIds(SUBMIT_INPUT).size).toBe(0);
  });

  it("chat-seeds: only responded frontier calls seed", () => {
    expect([...seededToolCallIds(continuationInput({ status: "approved" }))]).toEqual(["t1"]);
    expect([...seededToolCallIds(continuationInput({ status: "denied" }))]).toEqual(["t1"]);
    expect(seededToolCallIds(continuationInput({ status: "requested" })).size).toBe(0);
    expect(seededToolCallIds(continuationInput(undefined)).size).toBe(0);
  });

  it("chat-seeds: stale approved calls in older turns never seed", () => {
    const input: CanonicalRunInput = {
      messages: [
        {
          id: "a0",
          role: "assistant",
          parts: [
            {
              type: "tool-call",
              toolCallId: "t0",
              toolName: "calc",
              input: {},
              approval: { approvalId: "ap0", status: "approved" },
            },
          ],
        },
        { id: "u1", role: "user", parts: [{ type: "text", text: "again" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-call",
              toolCallId: "t1",
              toolName: "calc",
              input: {},
              approval: { approvalId: "ap1", status: "approved" },
            },
          ],
        },
      ],
      turn: { kind: "approval-continuation", approvalIds: ["ap1"] },
    };
    expect([...seededToolCallIds(input)]).toEqual(["t1"]);
  });

  it("chat-seeds: an approved frontier call replays after run-started", async () => {
    const factory = createEventFactory();
    const events = await collect(
      seedContinuationEvents(
        iterate([factory.runStarted(), factory.textDelta("b1", "x")]),
        continuationInput({ status: "approved", reason: "ok" }),
        "run-1",
      ),
    );
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "tool-input-start",
      "tool-input-available",
      "tool-approval-responded",
      "step-finished",
      "text-delta",
    ]);
    expect(events[1]).toMatchObject({ stepId: "continuation" });
    expect(events[2]).toMatchObject({ toolCallId: "t1", providerExecuted: true });
    expect(events[3]).toMatchObject({ toolCallId: "t1", input: { a: 1 }, providerExecuted: true });
    expect(events[4]).toMatchObject({
      approvalId: "ap1",
      toolCallId: "t1",
      approved: true,
      reason: "ok",
    });
    expect(events[5]).toMatchObject({ stepId: "continuation", finishReason: "tool-calls" });
  });

  it("chat-seeds: a denied frontier call replays its denial", async () => {
    const factory = createEventFactory();
    const events = await collect(
      seedContinuationEvents(
        iterate([factory.runStarted()]),
        continuationInput({ status: "denied", reason: "too risky" }),
        "run-1",
      ),
    );
    expect(events[4]).toMatchObject({ approved: false, reason: "too risky" });
  });

  it("chat-seeds: without run-started no seeds are emitted", async () => {
    const factory = createEventFactory();
    const events = await collect(
      seedContinuationEvents(
        iterate([factory.textDelta("b1", "x")]),
        continuationInput({ status: "approved" }),
        "run-1",
      ),
    );
    expect(events.map((event) => event.type)).toEqual(["text-delta"]);
  });

  it("chat-seeds: non-continuation streams pass through unchanged", async () => {
    const factory = createEventFactory();
    const input = [factory.runStarted(), factory.runFinished()];
    const events = await collect(seedContinuationEvents(iterate(input), SUBMIT_INPUT, "run-1"));
    expect(events).toEqual(input);
  });
});
