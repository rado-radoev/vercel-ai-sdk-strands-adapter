/**
 * Edge-branch tests for the ai-sdk layer: part conversion variants,
 * stash round-trips, tool-output descriptors, chunk-session settling,
 * request parsing branches, and turn classification.
 */

import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { AdapterWarning } from "../core/warnings.js";
import { canonicalToUIMessageChunks } from "./chunks.js";
import { canonicalToUIMessages } from "./messages-out.js";
import { uiMessagesToCanonical } from "./messages-in.js";
import { parseChatRequest } from "./request.js";
import { classifyTurn } from "./turn.js";

function ui(parts: UIMessage["parts"], role: "user" | "assistant" = "user"): UIMessage {
  return { id: "m1", role, parts };
}

function codes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

describe("uiMessagesToCanonical part branches", () => {
  it("file parts: data URLs decode, plain URLs pass, defaults apply", () => {
    const canonical = uiMessagesToCanonical([
      ui([
        { type: "file", mediaType: "image/png", url: "data:image/png;base64,AA==" },
        { type: "file", mediaType: "text/plain", url: "data:text/plain,hello%20world" },
        { type: "file", mediaType: "application/pdf", url: "https://x/y.pdf", filename: "y.pdf" },
        { type: "file", mediaType: "application/octet-stream", url: "data:," },
      ]),
    ]);
    expect(canonical[0]?.parts).toEqual([
      { type: "file", file: { mediaType: "image/png", data: "AA==" } },
      { type: "file", file: { mediaType: "text/plain", data: "aGVsbG8gd29ybGQ=" } },
      {
        type: "file",
        file: { mediaType: "application/pdf", url: "https://x/y.pdf", filename: "y.pdf" },
      },
      { type: "file", file: { mediaType: "application/octet-stream", data: "" } },
    ]);
  });

  it("reasoning parts read the stash; empty fidelity-free reasoning drops", () => {
    const canonical = uiMessagesToCanonical([
      ui(
        [
          {
            type: "reasoning",
            text: "thinking",
            providerMetadata: { "strands-ai-sdk-adapter": { signature: "sig-1" } },
          },
          { type: "reasoning", text: "" },
          { type: "text", text: "answer" },
        ],
        "assistant",
      ),
    ]);
    expect(canonical[0]?.parts).toEqual([
      { type: "reasoning", text: "thinking", signature: "sig-1" },
      { type: "text", text: "answer" },
    ]);
  });

  it("source parts convert url and document kinds", () => {
    const canonical = uiMessagesToCanonical([
      ui(
        [
          { type: "source-url", sourceId: "s1", url: "https://example.com", title: "Ex" },
          { type: "source-document", sourceId: "s2", mediaType: "application/pdf", title: "Doc" },
        ],
        "assistant",
      ),
    ]);
    expect(canonical[0]?.parts).toEqual([
      {
        type: "source",
        sourceId: "s1",
        source: { kind: "url", url: "https://example.com", title: "Ex" },
      },
      {
        type: "source",
        sourceId: "s2",
        source: { kind: "document", mediaType: "application/pdf", title: "Doc" },
      },
    ]);
  });

  it("data parts: convertDataPart hook, invalid names, reserved names", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        ui([
          { type: "data-custom", data: { a: 1 } },
          { type: "data-Invalid Name", data: 1 },
          { type: "data-strands-unregistered", data: 2 },
        ]),
      ],
      {
        convertDataPart: (part) =>
          part.type === "data-custom" ? [{ type: "text", text: "converted" }] : undefined,
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    const parts = canonical[0]?.parts ?? [];
    expect(parts).toContainEqual({ type: "text", text: "converted" });
    expect(parts.some((part) => part.type === "data" && part.name === "strands-unregistered")).toBe(
      true,
    );
    expect(codes(warnings)).toContain("data-name-invalid");
    expect(codes(warnings)).toContain("data-name-reserved");
  });

  it("step-start parts and metadata sanitize", () => {
    const canonical = uiMessagesToCanonical([
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "step-start" }, { type: "text", text: "hi" }],
        metadata: { nested: { ok: true }, fn: (() => 1) as unknown },
      },
    ]);
    expect(canonical[0]?.parts).toEqual([{ type: "step-start" }, { type: "text", text: "hi" }]);
    expect(canonical[0]?.metadata).toMatchObject({ nested: { ok: true } });
  });

  it("tool parts: input-error and output-error states convert", () => {
    const canonical = uiMessagesToCanonical([
      ui(
        [
          {
            type: "tool-calculator",
            toolCallId: "t1",
            state: "output-error",
            input: { a: 1 },
            errorText: "calc failed",
          },
        ],
        "assistant",
      ),
    ]);
    const parts = canonical.flatMap((message) => message.parts);
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "tool-result", toolCallId: "t1", status: "error" }),
    );
  });

  it("duplicate toolCallIds and tool parts in user messages throw", () => {
    expect(() =>
      uiMessagesToCanonical([
        ui(
          [
            {
              type: "tool-calculator",
              toolCallId: "t1",
              state: "output-available",
              input: {},
              output: 1,
            },
            {
              type: "tool-calculator",
              toolCallId: "t1",
              state: "output-available",
              input: {},
              output: 2,
            },
          ],
          "assistant",
        ),
      ]),
    ).toThrow(/duplicate/i);
    expect(() =>
      uiMessagesToCanonical([
        ui([{ type: "tool-calculator", toolCallId: "t1", state: "input-available", input: {} }]),
      ]),
    ).toThrow();
  });
});

describe("canonicalToUIMessages branches", () => {
  it("file, source, reasoning, and data parts convert", () => {
    const messages: CanonicalMessage[] = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "thinking", signature: "sig-9" },
          {
            type: "file",
            file: { mediaType: "image/png", url: "https://x/y.png", filename: "y.png" },
          },
          { type: "file", file: { mediaType: "image/png", data: "AA==" } },
          {
            type: "source",
            sourceId: "s1",
            source: { kind: "url", url: "https://e.com", title: "E" },
          },
          {
            type: "source",
            sourceId: "s2",
            source: { kind: "document", mediaType: "application/pdf", title: "D" },
          },
          { type: "data", name: "custom-thing", data: { n: 1 }, id: "d1" },
          { type: "text", text: "done" },
        ],
      },
    ];
    const [message] = canonicalToUIMessages(messages);
    const parts = message?.parts ?? [];
    const reasoning = parts.find((part) => part.type === "reasoning") as
      { providerMetadata?: Record<string, { signature?: string }> } | undefined;
    expect(reasoning?.providerMetadata?.["strands-ai-sdk-adapter"]?.signature).toBe("sig-9");
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "file", mediaType: "image/png", url: "https://x/y.png" }),
    );
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "file", url: "data:image/png;base64,AA==" }),
    );
    expect(parts).toContainEqual(expect.objectContaining({ type: "source-url", sourceId: "s1" }));
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "source-document", sourceId: "s2" }),
    );
    expect(parts).toContainEqual(expect.objectContaining({ type: "data-custom-thing", id: "d1" }));
  });

  it("files without url or data drop with a warning; s3 urls pass through", () => {
    const warnings: AdapterWarning[] = [];
    const [message] = canonicalToUIMessages(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "file", file: { mediaType: "image/png" } },
            { type: "file", file: { mediaType: "image/png", url: "s3://bucket/key.png" } },
          ],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(message?.parts).toEqual([
      expect.objectContaining({ type: "file", url: "s3://bucket/key.png" }),
    ]);
    expect(codes(warnings)).toContain("unsupported-media-dropped");
  });

  it("tool results: error text falls back through content to the mask", () => {
    const [message] = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "calculator", input: {} }],
      },
      {
        id: "tm1",
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "calculator",
            status: "error",
            content: [],
          },
        ],
      },
    ]);
    expect(message?.parts).toContainEqual(
      expect.objectContaining({ state: "output-error", errorText: "Tool execution failed." }),
    );
  });

  it("orphan tool results and unknown call ids throw", () => {
    expect(() =>
      canonicalToUIMessages([
        {
          id: "tm1",
          role: "tool",
          parts: [
            {
              type: "tool-result",
              toolCallId: "t1",
              toolName: "c",
              status: "success",
              content: [],
            },
          ],
        },
      ]),
    ).toThrow();
    expect(() =>
      canonicalToUIMessages([
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "x" }] },
        {
          id: "tm1",
          role: "tool",
          parts: [
            {
              type: "tool-result",
              toolCallId: "nope",
              toolName: "c",
              status: "success",
              content: [],
            },
          ],
        },
      ]),
    ).toThrow();
  });

  it("system and user messages pass through with metadata", () => {
    const messages = canonicalToUIMessages([
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }], metadata: { k: "v" } },
    ]);
    expect(messages[0]?.role).toBe("system");
    expect(messages[1]?.metadata).toEqual({ k: "v" });
  });
});

describe("chunk session settling branches", () => {
  async function collect(
    events: AsyncIterable<CanonicalEvent>,
    options?: Parameters<typeof canonicalToUIMessageChunks>[1],
  ): Promise<{ chunks: UIMessageChunk[]; outcome: unknown }> {
    const chunks: UIMessageChunk[] = [];
    const generator = canonicalToUIMessageChunks(events, options);
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        return { chunks, outcome: next.value };
      }
      chunks.push(next.value);
    }
  }

  function eventsOf(list: readonly CanonicalEvent[]): AsyncIterable<CanonicalEvent> {
    return (async function* (): AsyncGenerator<CanonicalEvent> {
      yield* list;
    })();
  }

  const started: CanonicalEvent = {
    type: "run-started",
    runId: "r",
    sequence: 0,
    protocolVersion: "1",
  };

  it("upstream throw settles as masked run-error", async () => {
    async function* throwing(): AsyncGenerator<CanonicalEvent> {
      yield started;
      throw new Error("upstream exploded");
    }
    const { chunks, outcome } = await collect(throwing());
    // `start` is always emitted, even before a pre-content error
    // (ADR-041, QA2-D16): [start, error], never a bare error chunk.
    expect(chunks.map((chunk) => chunk.type)).toEqual(["start", "error"]);
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "An error occurred." });
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("EOF without terminal settles as protocol run-error", async () => {
    const { chunks } = await collect(eventsOf([started]));
    expect(chunks.map((chunk) => chunk.type)).toEqual(["start", "error"]);
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "An error occurred." });
  });

  it("abort signal settles aborted; the abort chunk is suppressed (QA2-D17)", async () => {
    const controller = new AbortController();
    async function* gated(): AsyncGenerator<CanonicalEvent> {
      yield started;
      yield { type: "step-started", runId: "r", sequence: 1, stepId: "s1" };
      yield { type: "text-start", runId: "r", sequence: 2, blockId: "b1" };
      yield { type: "text-delta", runId: "r", sequence: 3, blockId: "b1", delta: "hi" };
      controller.abort();
      yield { type: "text-delta", runId: "r", sequence: 4, blockId: "b1", delta: "more" };
    }
    const { chunks, outcome } = await collect(gated(), { signal: controller.signal });
    // Signal-provenance abort: the consumer caused it, so no abort
    // chunk — just the interrupted finish.
    expect(chunks.map((chunk) => chunk.type)).not.toContain("abort");
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(outcome).toMatchObject({ status: "aborted" });
  });

  it("throwing messageMetadata is contained; the run still finishes", async () => {
    const { chunks } = await collect(
      eventsOf([
        started,
        { type: "step-started", runId: "r", sequence: 1, stepId: "s1" },
        { type: "run-finished", runId: "r", sequence: 2, finishReason: "stop" },
      ]),
      {
        messageMetadata: () => {
          throw new Error("metadata boom");
        },
      },
    );
    expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
    expect(chunks.at(-1)).toEqual(expect.objectContaining({ type: "finish" }));
  });

  it("onIntent and onWarning observers fire in order", async () => {
    const intents: string[] = [];
    const warnings: AdapterWarning[] = [];
    await collect(
      eventsOf([
        started,
        { type: "step-started", runId: "r", sequence: 1, stepId: "s1" },
        { type: "run-finished", runId: "r", sequence: 2, finishReason: "stop" },
      ]),
      {
        onIntent: (intent) => {
          intents.push(intent.type);
        },
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(intents).toEqual(["run-started", "step-started", "step-finished", "run-finished"]);
    expect(warnings).toEqual([]);
  });
});

describe("parseChatRequest branches", () => {
  function request(body: unknown, headers?: Record<string, string>): Request {
    return new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  it("non-JSON content type → 415", async () => {
    await expect(
      parseChatRequest(request("{}", { "content-type": "text/plain" })),
    ).rejects.toMatchObject({ statusCode: 415 });
  });

  it("extra fields sanitize to JSON values", async () => {
    const parsed = await parseChatRequest(
      request({
        id: "c",
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        weird: { nested: [1, "two", null] },
      }),
    );
    expect(parsed.extra["weird"]).toEqual({ nested: [1, "two", null] });
  });

  it("regenerate without messageId stays bare", async () => {
    const parsed = await parseChatRequest(
      request({
        id: "c",
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        trigger: "regenerate-message",
      }),
    );
    expect(parsed.turn).toEqual({ kind: "regenerate" });
  });

  it("missing chat id parses with undefined id", async () => {
    const parsed = await parseChatRequest(
      request({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }] }),
    );
    expect(parsed.chatId).toBeUndefined();
  });
});

describe("classifyTurn branches", () => {
  it("interrupt-resume data parts classify as interrupt-resume", () => {
    const turn = classifyTurn(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "data-strands-interrupt",
              id: "int-1",
              data: { interruptId: "int-1", name: "ask" },
            },
          ],
        },
        {
          id: "u1",
          role: "user",
          parts: [
            {
              type: "data-strands-interrupt-response",
              data: { interruptId: "int-1", response: {} },
            },
          ],
        },
      ],
      "submit-message",
    );
    expect(turn).toEqual({ kind: "interrupt-resume", interruptIds: ["int-1"] });
  });

  it("approval-responded frontier classifies as approval-continuation", () => {
    const turn = classifyTurn(
      [
        { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calculator",
              toolCallId: "t1",
              state: "approval-responded",
              input: {},
              approval: { id: "ap-1", approved: true },
            },
          ],
        },
      ] as UIMessage[],
      "submit-message",
    );
    expect(turn.kind).toBe("approval-continuation");
  });
});
