/**
 * Branch-coverage tests for the ai-sdk edge: stash fidelity fields,
 * emitter degrade paths, terminal usage/lifecycle, tool descriptors,
 * and request/turn classification branches.
 */

import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { AdapterWarning } from "../core/warnings.js";
import { iterate } from "../test-utils/events.js";
import { createChunkEmitter } from "./chunk-emitter.js";
import { canonicalToUIMessageChunks, type CanonicalToChunkOptions } from "./chunks.js";
import { uiMessagesToCanonical } from "./messages-in.js";
import { canonicalToUIMessages } from "./messages-out.js";
import { parseChatRequest } from "./request.js";
import { classifyTurn } from "./turn.js";

async function collectChunks(
  events: readonly CanonicalEvent[],
  options?: CanonicalToChunkOptions,
): Promise<{ chunks: UIMessageChunk[]; warnings: AdapterWarning[] }> {
  const warnings: AdapterWarning[] = [];
  const chunks: UIMessageChunk[] = [];
  for await (const chunk of canonicalToUIMessageChunks(iterate(events), {
    onWarning: (warning) => {
      warnings.push(warning);
    },
    ...options,
  })) {
    chunks.push(chunk);
  }
  return { chunks, warnings };
}

function types(chunks: readonly UIMessageChunk[]): string[] {
  return chunks.map((chunk) => chunk.type);
}

describe("stash fidelity round-trips", () => {
  it("redactedContent and providerData survive messages-out → messages-in", () => {
    const [message] = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "reasoning",
            text: "",
            redactedContent: "redacted-blob",
            providerData: { provider: "anthropic", modelId: "m1", data: { sig: "x" } },
          },
          { type: "text", text: "answer" },
        ],
      },
    ]);
    if (message === undefined) {
      throw new Error("expected a converted message");
    }
    const canonical = uiMessagesToCanonical([message]);
    expect(canonical[0]?.parts).toContainEqual(
      expect.objectContaining({
        type: "reasoning",
        redactedContent: "redacted-blob",
        providerData: { provider: "anthropic", modelId: "m1", data: { sig: "x" } },
      }),
    );
  });

  it("malformed stashes degrade to no fidelity fields", () => {
    const junkMetadata = "junk" as unknown as Record<string, never>;
    const canonical = uiMessagesToCanonical([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "reasoning",
            text: "thinking",
            providerMetadata: { "strands-ai-sdk-adapter": { providerData: { provider: 7 } } },
          },
          { type: "reasoning", text: "more", providerMetadata: junkMetadata },
        ],
      },
    ]);
    expect(canonical[0]?.parts).toEqual([
      { type: "reasoning", text: "thinking" },
      { type: "reasoning", text: "more" },
    ]);
  });

  it("tool reasoningSignature stashes on the tool part and reads back", () => {
    const [message] = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "calculator",
            input: { a: 1 },
            reasoningSignature: "tool-sig",
          },
        ],
      },
      {
        id: "tm1",
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "calculator",
            status: "success",
            content: [{ type: "text", text: "2" }],
          },
        ],
      },
    ]);
    if (message === undefined) {
      throw new Error("expected a converted message");
    }
    const canonical = uiMessagesToCanonical([message]);
    const call = canonical
      .flatMap((entry) => entry.parts)
      .find((part) => part.type === "tool-call");
    expect(call).toMatchObject({ reasoningSignature: "tool-sig" });
  });
});

let sequenceCounter = 0;
function ev(draft: Record<string, unknown>): CanonicalEvent {
  const event: Record<string, unknown> = { runId: "run-1", sequence: sequenceCounter, ...draft };
  sequenceCounter += 1;

  return event as unknown as CanonicalEvent;
}
function runStarted(): CanonicalEvent {
  return ev({ type: "run-started", protocolVersion: "1" });
}
function stepStarted(stepId = "s1"): CanonicalEvent {
  return ev({ type: "step-started", stepId });
}
function stepFinished(finishReason = "stop"): CanonicalEvent {
  return ev({ type: "step-finished", stepId: "s1", finishReason });
}
function runFinished(finishReason = "stop"): CanonicalEvent {
  return ev({ type: "run-finished", finishReason });
}

describe("emitter degrade and terminal branches", () => {
  it("reasoning-end without start synthesizes the start first", () => {
    const emitter = createChunkEmitter();
    const started = emitter({ type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" });
    expect(started).toBeUndefined();
    emitter({ type: "step-started", runId: "r", sequence: 1, stepId: "s1" });
    const result = emitter({
      type: "reasoning-end",
      runId: "r",
      sequence: 2,
      blockId: "r1",
      signature: "sig",
    });
    expect(result?.outputs.map((chunk) => chunk.type)).toEqual([
      "reasoning-start",
      "reasoning-end",
    ]);
    const end = result?.outputs.find((chunk) => chunk.type === "reasoning-end") as {
      providerMetadata?: Record<string, unknown>;
    };
    expect(end.providerMetadata).toMatchObject({
      "strands-ai-sdk-adapter": { signature: "sig" },
    });
  });

  it("oversized file data degrades to file-location data", async () => {
    const { chunks, warnings } = await collectChunks(
      [
        runStarted(),
        stepStarted(),
        ev({
          type: "file",
          file: { mediaType: "image/png", data: "A".repeat(400), filename: "big.png" },
        }),
        stepFinished(),
        runFinished(),
      ],
      { maxFileBytes: 10 },
    );
    const location = chunks.find((chunk) => chunk.type === "data-strands-file-location") as
      { data: { filename?: string } } | undefined;
    expect(location?.data.filename).toBe("big.png");
    expect(warnings.map((warning) => warning.code)).toContain("unsupported-media-dropped");
  });

  it("usage and lifecycle ride error and aborted terminals", async () => {
    const usage = { inputTokens: 3, outputTokens: 2 };
    const errored = await collectChunks(
      [
        runStarted(),
        stepStarted(),
        ev({
          type: "run-error",
          error: { name: "Error", code: "upstream-transport", message: "boom", retryable: false },
          usage,
        }),
      ],
      { sendUsage: true, sendLifecycleData: true },
    );
    expect(types(errored.chunks)).toContain("data-strands-usage");
    expect(types(errored.chunks)).toContain("data-strands-lifecycle");
    expect(types(errored.chunks).at(-1)).toBe("error");

    const aborted = await collectChunks(
      [runStarted(), stepStarted(), ev({ type: "run-aborted", usage, reason: "user stopped" })],
      { sendUsage: true, sendLifecycleData: true },
    );
    expect(types(aborted.chunks)).toContain("data-strands-usage");
    expect(aborted.chunks).toContainEqual(
      expect.objectContaining({ type: "abort", reason: "user stopped" }),
    );
  });

  it("source-document chunks and sendSources=false suppression", async () => {
    const events = [
      runStarted(),
      stepStarted(),
      ev({
        type: "source",
        sourceId: "s1",
        source: { kind: "document", mediaType: "application/pdf", title: "Doc", filename: "d.pdf" },
      }),
      stepFinished(),
      runFinished(),
    ];
    const shown = await collectChunks(events);
    expect(shown.chunks).toContainEqual(
      expect.objectContaining({ type: "source-document", sourceId: "s1", filename: "d.pdf" }),
    );
    const hidden = await collectChunks(events, { sendSources: false });
    expect(types(hidden.chunks)).not.toContain("source-document");
  });

  it("tool-output descriptors: json, file, and preliminary passthrough", async () => {
    const { chunks } = await collectChunks([
      runStarted(),
      stepStarted(),
      ev({
        type: "tool-input-start",
        toolCallId: "t1",
        toolName: "calculator",
        providerExecuted: true,
      }),
      ev({
        type: "tool-input-available",
        toolCallId: "t1",
        toolName: "calculator",
        input: { a: 1 },
        providerExecuted: true,
      }),
      ev({
        type: "tool-output-available",
        toolCallId: "t1",
        content: [
          { type: "json", value: { answer: 2 } },
          {
            type: "file",
            file: { mediaType: "image/png", url: "https://x/y.png", filename: "y.png" },
          },
        ],
        preliminary: true,
      }),
      stepFinished(),
      runFinished(),
    ]);
    const output = chunks.find((chunk) => chunk.type === "tool-output-available") as {
      output: unknown;
      preliminary?: boolean;
    };
    expect(output.preliminary).toBe(true);
    expect(JSON.stringify(output.output)).toContain("answer");
  });

  it("tool-input-error chunk; approval degrade without toolCallId", async () => {
    const errored = await collectChunks([
      runStarted(),
      stepStarted(),
      ev({
        type: "tool-input-start",
        toolCallId: "t1",
        toolName: "calculator",
        providerExecuted: true,
      }),
      ev({
        type: "tool-input-error",
        toolCallId: "t1",
        toolName: "calculator",
        input: "{bad",
        errorText: "invalid json",
      }),
      stepFinished(),
      runFinished(),
    ]);
    expect(types(errored.chunks)).toContain("tool-input-error");

    const degraded = await collectChunks([
      runStarted(),
      stepStarted(),
      ev({ type: "tool-approval-requested", approvalId: "ap-9", name: "confirm" }),
      stepFinished(),
      runFinished(),
    ]);
    const interrupt = degraded.chunks.find((chunk) => chunk.type === "data-strands-interrupt") as
      { data: { approvalId?: string; name?: string } } | undefined;
    expect(interrupt?.data).toEqual({ approvalId: "ap-9", name: "confirm" });
  });

  it("invalid data names sanitize at the chunk layer; raw drops", async () => {
    const { chunks, warnings } = await collectChunks([
      runStarted(),
      stepStarted(),
      ev({ type: "data", name: "Bad Name!", data: { x: 1 } }),
      ev({ type: "raw", dialect: "test", payload: { anything: true } }),
      stepFinished(),
      runFinished(),
    ]);
    expect(types(chunks)).toContain("data-ad-ame");
    expect(warnings.map((warning) => warning.code)).toContain("data-name-invalid");
  });

  it("zero-step run-finished synthesizes step framing (F30)", async () => {
    const { chunks } = await collectChunks([runStarted(), runFinished()]);
    expect(types(chunks)).toEqual(["start", "start-step", "finish-step", "finish"]);
  });

  it("finishReason tool-calls downgrades when no client call pends", async () => {
    const { chunks } = await collectChunks([
      runStarted(),
      stepStarted(),
      stepFinished("tool-calls"),
      runFinished("tool-calls"),
    ]);
    expect(chunks.at(-1)).toEqual(
      expect.objectContaining({ type: "finish", finishReason: "other" }),
    );
  });
});

describe("messages-in tool branches", () => {
  it("input-streaming frontier drops with incomplete-tool-call-dropped", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "text", text: "working" },
            { type: "tool-calculator", toolCallId: "t1", state: "input-streaming", input: {} },
          ],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(canonical[0]?.parts).toEqual([{ type: "text", text: "working" }]);
    expect(warnings.map((warning) => warning.code)).toContain("incomplete-tool-call-dropped");
  });

  it("dynamic-tool parts and providerExecuted flags convert", () => {
    const canonical = uiMessagesToCanonical([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolName: "search",
            toolCallId: "t1",
            state: "output-available",
            input: { q: "x" },
            output: "found",
            providerExecuted: true,
          },
        ],
      },
    ]);
    const call = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-call");
    expect(call).toMatchObject({ toolName: "search", providerExecuted: true });
  });

  it("output-denied frontier converts to denied approval state", () => {
    const canonical = uiMessagesToCanonical([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calculator",
            toolCallId: "t1",
            state: "output-denied",
            input: {},
            approval: { id: "ap-1", approved: false },
          },
        ],
      },
    ]);
    const parts = canonical.flatMap((message) => message.parts);
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "tool-result", status: "denied" }),
    );
  });
});

describe("request and turn branches", () => {
  function request(body: unknown): Request {
    return new Request("http://localhost/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  it("body over the configured cap → 413", async () => {
    await expect(
      parseChatRequest(request({ id: "c", messages: [], pad: "x".repeat(200) }), {
        maxBodyBytes: 64,
      }),
    ).rejects.toMatchObject({ statusCode: 413 });
  });

  it("unknown trigger values are rejected", async () => {
    await expect(
      parseChatRequest(
        request({
          id: "c",
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
          trigger: "explode",
        }),
      ),
    ).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("non-object message entries are rejected with issues", async () => {
    await expect(parseChatRequest(request({ id: "c", messages: ["nope"] }))).rejects.toMatchObject({
      code: "invalid-input",
    });
  });

  it("metadataSchema validation failures are 400s", async () => {
    await expect(
      parseChatRequest(
        request({
          id: "c",
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        }),
        {
          metadataSchema: {
            "~standard": {
              version: 1,
              vendor: "test",
              validate: () => ({ issues: [{ message: "metadata required" }] }),
            },
          },
        },
      ),
    ).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("classifyTurn: tool-continuation and submit fallbacks", () => {
    const toolMessages: UIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calculator",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: 2,
          },
        ],
      },
    ];
    const toolTurn = classifyTurn(toolMessages, "submit-message");
    expect(toolTurn.kind).toBe("tool-continuation");

    const submit = classifyTurn(
      [{ id: "a1", role: "assistant", parts: [{ type: "text", text: "hi" }] }],
      "submit-message",
    );
    expect(submit).toEqual({ kind: "submit" });
  });
});
