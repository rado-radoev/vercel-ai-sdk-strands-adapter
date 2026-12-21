/**
 * Route handler integration tests (TEST-PLAN §5, TC-H01…H26).
 * Real `Request` objects against `createRouteHandler`, with a fake
 * AgentCore transport replaying scripted SSE bytes.
 */

import { readUIMessageStream, type UIMessage, type UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";

import { agentCoreSource, type AgentCoreSourceOptions } from "../agentcore/source.js";
import { createAgentCoreHttpTransport } from "../agentcore/http-transport.js";
import { createAgentCoreSdkTransport } from "../agentcore/sdk-transport.js";
import type {
  AgentCoreInvokeRequest,
  AgentCoreInvokeResult,
  AgentCoreTransport,
} from "../agentcore/transport.js";
import { UpstreamTransportError, type AdapterError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { CanonicalRunInput } from "../core/ports.js";
import { createFakeStrandsTranslator } from "../test-utils/fake-strands-translator.js";
import { createChatStream } from "./chat-stream.js";
import { createRouteHandler } from "./route-handler.js";
import type { RouteFinishEvent, RouteHandlerOptions } from "./chat-types.js";

const SESSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$/;

function sseFrame(value: unknown): string {
  return `data: ${JSON.stringify(value)}\n\n`;
}

function textDelta(text: string): string {
  return sseFrame({
    type: "modelStreamUpdateEvent",
    event: { contentBlockDelta: { delta: { text } } },
  });
}

function toolStart(): string {
  return sseFrame({
    type: "modelStreamUpdateEvent",
    event: {
      contentBlockStart: { start: { toolUse: { toolUseId: "tooluse_1", name: "calculator" } } },
    },
  });
}

function toolDelta(fragment: string): string {
  return sseFrame({
    type: "modelStreamUpdateEvent",
    event: { contentBlockDelta: { delta: { toolUse: { input: fragment } } } },
  });
}

function toolResult(): string {
  return sseFrame({
    type: "toolResultEvent",
    result: { toolUseId: "tooluse_1", status: "success", content: [{ text: "8" }] },
  });
}

function messageStopToolUse(): string {
  return sseFrame({
    type: "modelStreamUpdateEvent",
    event: { messageStop: { stopReason: "toolUse" } },
  });
}

function endTurn(): string {
  return sseFrame({ type: "agentResultEvent", stopReason: "endTurn" });
}

const F04_BYTES =
  toolStart() +
  toolDelta('{"a":5') +
  toolDelta(',"b":3}') +
  messageStopToolUse() +
  toolResult() +
  textDelta("The answer is 8.") +
  endTurn();

type FakeTransport = AgentCoreTransport & {
  readonly requests: AgentCoreInvokeRequest[];
  readonly destroys: () => number;
};

function fakeTransport(
  body: string | AsyncIterable<Uint8Array>,
  options?: { status?: number; contentType?: string },
): FakeTransport {
  const requests: AgentCoreInvokeRequest[] = [];
  let destroyCount = 0;
  return {
    requests,
    destroys: () => destroyCount,
    invoke: async (request): Promise<AgentCoreInvokeResult> => {
      requests.push(request);
      return {
        status: options?.status ?? 200,
        contentType: options?.contentType ?? "text/event-stream",
        body:
          typeof body === "string"
            ? (async function* (): AsyncGenerator<Uint8Array> {
                yield new TextEncoder().encode(body);
              })()
            : body,
        destroy: () => {
          destroyCount += 1;
        },
      };
    },
  };
}

function makeHandler(
  transport: AgentCoreTransport,
  options?: {
    source?: Partial<AgentCoreSourceOptions>;
    handler?: Partial<RouteHandlerOptions>;
  },
): (request: Request) => Promise<Response> {
  return createRouteHandler({
    source: agentCoreSource({
      transport,
      strandsTranslator: createFakeStrandsTranslator(),
      ...options?.source,
    }),
    ...options?.handler,
  });
}

function post(body: unknown, options?: { signal?: AbortSignal; headers?: HeadersInit }): Request {
  const headers = new Headers(options?.headers);
  headers.set("content-type", "application/json");
  return new Request("http://localhost/api/agent", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
}

function userMessage(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

async function readChunks(response: Response): Promise<{ text: string; chunks: UIMessageChunk[] }> {
  const text = await response.text();
  const chunks: UIMessageChunk[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("data: ") && line !== "data: [DONE]") {
      chunks.push(JSON.parse(line.slice("data: ".length)) as UIMessageChunk);
    }
  }
  return { text, chunks };
}

async function oracleMessage(
  chunks: readonly UIMessageChunk[],
  initialMessage?: UIMessage,
): Promise<UIMessage> {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  let final: UIMessage | undefined;
  for await (const snapshot of readUIMessageStream({
    stream,
    terminateOnError: true,
    ...(initialMessage !== undefined ? { message: initialMessage } : {}),
  })) {
    final = snapshot;
  }
  if (final === undefined) {
    throw new Error("oracle produced no message");
  }
  return final;
}

function payloadOf(transport: FakeTransport): Record<string, unknown> {
  return transport.requests[0]?.payload as Record<string, unknown>;
}

describe("createRouteHandler", () => {
  it("TC-H01 happy path: F04 streams, payload dual-writes, headers exact", async () => {
    const transport = fakeTransport(F04_BYTES);
    const handler = makeHandler(transport);
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "add 5+3")], trigger: "submit-message" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("connection")).toBe("keep-alive");
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(response.headers.get("x-accel-buffering")).toBe("no");

    const { text, chunks } = await readChunks(response);
    expect(text.endsWith("data: [DONE]\n\n")).toBe(true);
    const message = await oracleMessage(chunks);
    expect(message.role).toBe("assistant");
    expect(message.parts).toContainEqual(
      expect.objectContaining({
        type: "dynamic-tool",
        toolName: "calculator",
        state: "output-available",
      }),
    );
    expect(message.parts).toContainEqual(
      expect.objectContaining({ type: "text", text: "The answer is 8." }),
    );

    const payload = payloadOf(transport);
    expect(payload["version"]).toBe(1);
    expect(payload["prompt"]).toBe("add 5+3");
    expect(payload["messageId"]).toBe("u1");
    expect(payload["chatId"]).toBe("chat-1");
    expect(payload["trigger"]).toBe("submit-message");
    expect(payload["sessionId"]).toMatch(SESSION_PATTERN);
    expect(transport.requests[0]?.sessionId).toBe(payload["sessionId"]);
    const messages = payload["messages"] as { role: string; parts: unknown[] }[];
    expect(messages).toEqual([
      { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
    ]);
  });

  it("TC-H02 regenerate: truncated history passes verbatim, fresh message streams", async () => {
    const transport = fakeTransport(textDelta("fresh") + endTurn());
    const handler = makeHandler(transport);
    const response = await handler(
      post({
        id: "chat-1",
        messages: [userMessage("u1", "add 5+3")],
        trigger: "regenerate-message",
        messageId: "msg-old",
      }),
    );
    expect(response.status).toBe(200);
    const { chunks } = await readChunks(response);
    const payload = payloadOf(transport);
    expect(payload["trigger"]).toBe("regenerate-message");
    expect(payload["messages"]).toEqual([
      { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
    ]);
    const message = await oracleMessage(chunks);
    expect(message.id).not.toBe("msg-old");
    expect(message.parts).toContainEqual(expect.objectContaining({ type: "text", text: "fresh" }));
  });

  it("TC-H03 client-tool continuation carries the tool result, reuses message id", async () => {
    const transport = fakeTransport(textDelta("next step") + endTurn());
    const handler = makeHandler(transport);
    const assistant: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-calculator",
          toolCallId: "tooluse_1",
          state: "output-available",
          input: { a: 5, b: 3 },
          output: 8,
        },
      ],
    };
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "add 5+3"), assistant] }),
    );
    expect(response.status).toBe(200);
    const { chunks } = await readChunks(response);
    const payload = payloadOf(transport);
    const messages = payload["messages"] as { parts: { type: string }[] }[];
    const parts = messages.flatMap((message) => message.parts);
    expect(parts).toContainEqual(
      expect.objectContaining({ type: "tool-result", toolCallId: "tooluse_1" }),
    );
    expect(chunks[0]).toEqual(expect.objectContaining({ type: "start", messageId: "a1" }));
    const message = await oracleMessage(chunks);
    expect(message.parts).toContainEqual(
      expect.objectContaining({ type: "text", text: "next step" }),
    );
  });

  it("TC-H04 approval continuation: interruptResponses + resumed output", async () => {
    const transport = fakeTransport(toolResult() + textDelta("done") + endTurn());
    const handler = makeHandler(transport);
    const assistant: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-calculator",
          toolCallId: "tooluse_1",
          state: "approval-responded",
          input: { a: 5, b: 3 },
          approval: { id: "tool:tooluse_1:approval", approved: true },
        },
        {
          type: "data-strands-interrupt",
          id: "tool:tooluse_1:approval",
          data: {
            approvalId: "tool:tooluse_1:approval",
            interruptId: "tool:tooluse_1:approval",
            toolCallId: "tooluse_1",
          },
        },
      ],
    };
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "add 5+3"), assistant] }),
    );
    expect(response.status).toBe(200);
    const { chunks } = await readChunks(response);
    const payload = payloadOf(transport);
    expect(payload["interruptResponses"]).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:tooluse_1:approval",
          response: { approved: true },
        },
      },
    ]);
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: "tool-output-available", toolCallId: "tooluse_1" }),
    );
    // Continuation chunks attach to the history part the client
    // already renders (seeded input chunks are suppressed on the
    // wire), so the oracle starts from the original assistant message.
    const message = await oracleMessage(chunks, assistant);
    expect(message.parts).toContainEqual(expect.objectContaining({ type: "text", text: "done" }));
    expect(message.parts).toContainEqual(
      expect.objectContaining({ toolCallId: "tooluse_1", state: "output-available" }),
    );
    expect(
      chunks.some(
        (chunk) => chunk.type === "tool-input-available" && chunk.toolCallId === "tooluse_1",
      ),
    ).toBe(false);
  });

  it("TC-H04 denied variant: denial settles the part, no execution", async () => {
    const transport = fakeTransport(textDelta("understood") + endTurn());
    const handler = makeHandler(transport);
    const assistant: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-calculator",
          toolCallId: "tooluse_1",
          state: "approval-responded",
          input: { a: 5, b: 3 },
          approval: { id: "tool:tooluse_1:approval", approved: false, reason: "no" },
        },
        {
          type: "data-strands-interrupt",
          id: "tool:tooluse_1:approval",
          data: {
            approvalId: "tool:tooluse_1:approval",
            interruptId: "tool:tooluse_1:approval",
            toolCallId: "tooluse_1",
          },
        },
      ],
    };
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "add 5+3"), assistant] }),
    );
    const { chunks } = await readChunks(response);
    const payload = payloadOf(transport);
    expect(payload["interruptResponses"]).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:tooluse_1:approval",
          response: { approved: false, reason: "no" },
        },
      },
    ]);
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: "tool-output-denied", toolCallId: "tooluse_1" }),
    );
    expect(chunks.some((chunk) => chunk.type === "tool-output-available")).toBe(false);
  });

  it("TC-H05 invalid JSON → 400 invalid-input, transport untouched", async () => {
    const transport = fakeTransport(F04_BYTES);
    const handler = makeHandler(transport);
    const response = await handler(post("{not json"));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("invalid-input");
    expect(transport.requests).toHaveLength(0);
  });

  it("TC-H06 missing/non-array/empty messages → 400 each", async () => {
    const transport = fakeTransport(F04_BYTES);
    const handler = makeHandler(transport);
    for (const body of [{ id: "c" }, { id: "c", messages: "x" }, { id: "c", messages: [] }]) {
      const response = await handler(post(body));
      expect(response.status).toBe(400);
    }
    expect(transport.requests).toHaveLength(0);
  });

  it("TC-H07 validateUIMessages failure → masked 400", async () => {
    const transport = fakeTransport(F04_BYTES);
    const handler = makeHandler(transport, {
      handler: {
        tools: {
          calculator: {
            inputSchema: {
              "~standard": {
                version: 1,
                vendor: "test",
                validate: (value: unknown) =>
                  typeof value === "object" && value !== null && "a" in value
                    ? { value }
                    : { issues: [{ message: "a required" }] },
              },
            },
          },
        },
      },
    });
    const assistant: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-calculator",
          toolCallId: "tooluse_1",
          state: "input-available",
          input: { b: 3 },
        },
      ],
    };
    const response = await handler(post({ id: "c", messages: [assistant] }));
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toContain("invalid-input");
    expect(text).not.toContain("at Object");
    expect(transport.requests).toHaveLength(0);
  });

  it("TC-H08 body cap: configured cap 413s, 2 MB under default succeeds", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const capped = makeHandler(transport, { handler: { maxBodyBytes: 1024 } });
    const big = post({ id: "c", messages: [userMessage("u1", "x".repeat(2048))] });
    expect((await capped(big)).status).toBe(413);
    expect(transport.requests).toHaveLength(0);

    const handler = makeHandler(transport);
    const twoMb = post({ id: "c", messages: [userMessage("u1", "x".repeat(2_000_000))] });
    expect((await handler(twoMb)).status).toBe(200);
  });

  it("TC-H08 default cap is exactly 10_000_000 bytes", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport);
    const make = (padLength: number): string =>
      JSON.stringify({
        id: "c",
        messages: [userMessage("u1", "hi")],
        pad: "x".repeat(padLength),
      });
    const base = make(0).length;
    const atCap = post(make(10_000_000 - base));
    expect((await handler(atCap)).status).toBe(200);
    const overCap = post(make(10_000_001 - base));
    expect((await handler(overCap)).status).toBe(413);
  });

  it("TC-H09 pre-first-event 403 → 200 masked error chunk, typed onError", async () => {
    const errors: AdapterError[] = [];
    const transport: AgentCoreTransport = {
      invoke: async () => {
        throw new UpstreamTransportError("AccessDenied arn:aws:secret", {
          statusCode: 403,
          retryable: false,
        });
      },
    };
    const handler = makeHandler(transport, {
      handler: {
        // Deterministic id: a random UUID can contain "403" and
        // flake the leak assertion below.
        generateId: () => "msg-1",
        observers: {
          onError: (error) => {
            errors.push(error);
          },
        },
      },
    });
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    expect(response.status).toBe(200);
    const { text, chunks } = await readChunks(response);
    expect(chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "An error occurred." },
    ]);
    // Strip the random messageId UUID first: it can contain "403" as a
    // substring by chance; the leak check targets everything else.
    const withoutMessageId = text.replace(/"messageId":"[^"]*"/, '"messageId":""');
    expect(withoutMessageId).not.toContain("403");
    expect(withoutMessageId).not.toContain("arn:aws");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.statusCode).toBe(403);
    expect(errors[0]?.code).toBe("upstream-transport");
  });

  it("TC-H10 424 hint stays server-side", async () => {
    const errors: AdapterError[] = [];
    const transport = fakeTransport("runtime client error", { status: 424 });
    const handler = makeHandler(transport, {
      handler: {
        observers: {
          onError: (error) => {
            errors.push(error);
          },
        },
      },
    });
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    expect(response.status).toBe(200);
    const { text, chunks } = await readChunks(response);
    expect(chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "An error occurred." },
    ]);
    expect(text).not.toContain("container logs");
    expect(errors[0]?.message).toContain("check agent container logs");
    expect(errors[0]?.statusCode).toBe(424);
  });

  it("TC-H11 mid-stream error frame closes text then masked error", async () => {
    const bytes =
      textDelta("partial") + `event: error\ndata: ${JSON.stringify({ error: "boom secret" })}\n\n`;
    const transport = fakeTransport(bytes);
    const handler = makeHandler(transport);
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const { text, chunks } = await readChunks(response);
    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "start",
      "start-step",
      "text-start",
      "text-delta",
      "text-end",
      "error",
    ]);
    expect(text).not.toContain("boom secret");
  });

  it("TC-H12 client disconnect: destroy once, no error chunk, no rejection", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    try {
      const gate = new Promise<void>(() => undefined);
      const body: AsyncIterable<Uint8Array> = {
        [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
          let first = true;
          return {
            async next(): Promise<IteratorResult<Uint8Array>> {
              if (first) {
                first = false;
                return {
                  done: false,
                  value: new TextEncoder().encode(textDelta("hello")),
                };
              }
              await gate;
              return { done: true, value: undefined };
            },
            return(): Promise<IteratorResult<Uint8Array>> {
              return Promise.resolve({ done: true, value: undefined });
            },
          };
        },
      };
      const transport = fakeTransport(body);
      const handler = makeHandler(transport);
      const controller = new AbortController();
      const response = await handler(
        post({ id: "c", messages: [userMessage("u1", "hi")] }, { signal: controller.signal }),
      );
      const reader = response.body?.getReader();
      if (reader === undefined) {
        throw new Error("no body");
      }
      const firstRead = await reader.read();
      expect(firstRead.done).toBe(false);
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        // Cancel after abort may reject; teardown is what matters.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(transport.destroys()).toBe(1);
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("TC-H13 pre-aborted signal: transport never invoked, zero chunk frames", async () => {
    const transport = fakeTransport(F04_BYTES);
    const handler = makeHandler(transport);
    const controller = new AbortController();
    controller.abort();
    const response = await handler(
      post({ id: "c", messages: [userMessage("u1", "hi")] }, { signal: controller.signal }),
    );
    const { chunks } = await readChunks(response);
    expect(chunks).toEqual([]);
    expect(transport.requests).toHaveLength(0);
  });

  it("TC-H14 non-streaming JSON via handler", async () => {
    const transport = fakeTransport('"Done."', { contentType: "application/json" });
    const handler = makeHandler(transport);
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const { chunks } = await readChunks(response);
    const message = await oracleMessage(chunks);
    expect(message.parts.filter((part) => part.type !== "step-start")).toEqual([
      expect.objectContaining({ type: "text", text: "Done." }),
    ]);
  });

  it("TC-H15 text/plain legs", async () => {
    const transport = fakeTransport("Done.", { contentType: "text/plain" });
    const handler = makeHandler(transport);
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const { chunks } = await readChunks(response);
    const message = await oracleMessage(chunks);
    expect(message.parts.filter((part) => part.type !== "step-start")).toEqual([
      expect.objectContaining({ type: "text", text: "Done." }),
    ]);

    const badBytes = (async function* (): AsyncGenerator<Uint8Array> {
      yield new Uint8Array([0xff, 0xfe, 0x41]);
    })();
    const badTransport = fakeTransport(badBytes, { contentType: "text/plain" });
    const badHandler = makeHandler(badTransport);
    const badResponse = await badHandler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    expect(badResponse.status).toBe(200);
    const bad = await readChunks(badResponse);
    expect(bad.chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "An error occurred." },
    ]);
  });

  it("TC-H16 slow consumer keeps transport pulls bounded", async () => {
    let pulls = 0;
    const frames = Array.from({ length: 100 }, (_unused, index) => textDelta(`t${String(index)}`));
    const body: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let index = 0;
        return {
          next(): Promise<IteratorResult<Uint8Array>> {
            pulls += 1;
            if (index < frames.length) {
              const value = new TextEncoder().encode(frames[index] ?? "");
              index += 1;
              return Promise.resolve({ done: false, value });
            }
            if (index === frames.length) {
              index += 1;
              return Promise.resolve({
                done: false,
                value: new TextEncoder().encode(endTurn()),
              });
            }
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
    const transport = fakeTransport(body);
    const handler = makeHandler(transport);
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const reader = response.body?.getReader();
    if (reader === undefined) {
      throw new Error("no body");
    }
    const decoder = new TextDecoder();
    let deltasRead = 0;
    let buffered = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffered += decoder.decode(value, { stream: true });
      deltasRead = (buffered.match(/"type":"text-delta"/g) ?? []).length;
      expect(pulls).toBeLessThanOrEqual(deltasRead + 3);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(deltasRead).toBe(100);
  });

  it("TC-H17 concurrent requests stay independent", async () => {
    const transport = fakeTransport(textDelta("shared bytes") + endTurn());
    const handler = makeHandler(transport);
    const [first, second] = await Promise.all([
      handler(post({ id: "chat-a", messages: [userMessage("u1", "one")] })),
      handler(post({ id: "chat-b", messages: [userMessage("u2", "two")] })),
    ]);
    const [firstChunks, secondChunks] = await Promise.all([readChunks(first), readChunks(second)]);
    await oracleMessage(firstChunks.chunks);
    await oracleMessage(secondChunks.chunks);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[0]?.sessionId).not.toBe(transport.requests[1]?.sessionId);
    const prompts = transport.requests.map(
      (request) => (request.payload as Record<string, unknown>)["prompt"],
    );
    expect(prompts.sort()).toEqual(["one", "two"]);
  });

  it("TC-H18 prompt-only payload is byte-exact", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport, { source: { payload: { mode: "prompt-only" } } });
    const history: UIMessage[] = [
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      userMessage("u1", "add 5+3"),
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "8" }] },
      userMessage("u2", ""),
      userMessage("u3", "now 10+20"),
    ];
    await (await handler(post({ id: "chat-1", messages: history }))).text();
    expect(transport.requests[0]?.payload).toEqual({
      prompt: "User: add 5+3\nAssistant: 8\nUser: now 10+20",
    });

    const single = fakeTransport(textDelta("ok") + endTurn());
    const singleHandler = makeHandler(single, { source: { payload: { mode: "prompt-only" } } });
    await (await singleHandler(post({ id: "c", messages: [userMessage("u1", "add 5+3")] }))).text();
    expect(single.requests[0]?.payload).toEqual({ prompt: "add 5+3" });
  });

  it("TC-H19 buildPayload hook: verbatim payload; throw → masked error", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport, {
      source: { buildPayload: () => ({ custom: "payload" }) },
    });
    await (await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }))).text();
    expect(transport.requests[0]?.payload).toEqual({ custom: "payload" });

    const errors: AdapterError[] = [];
    const throwingTransport = fakeTransport(textDelta("ok") + endTurn());
    const throwing = makeHandler(throwingTransport, {
      source: {
        buildPayload: () => {
          throw new Error("hook bug");
        },
      },
      handler: {
        observers: {
          onError: (error) => {
            errors.push(error);
          },
        },
      },
    });
    const response = await throwing(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    expect(response.status).toBe(200);
    const { chunks } = await readChunks(response);
    expect(chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "An error occurred." },
    ]);
    expect(throwingTransport.requests).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it("TC-H20 extra body fields land in payload metadata", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport);
    await (
      await handler(
        post({ id: "c", messages: [userMessage("u1", "hi")], sessionId: "s1", tenant: "acme" }),
      )
    ).text();
    const payload = payloadOf(transport);
    expect(payload["metadata"]).toEqual({ sessionId: "s1", tenant: "acme" });
    expect(payload["sessionId"]).toMatch(SESSION_PATTERN);
    expect(payload["sessionId"]).not.toBe("s1");
  });

  it("TC-H21 response resolves and first chunk flows before upstream completes", async () => {
    let openGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const body: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let step = 0;
        return {
          async next(): Promise<IteratorResult<Uint8Array>> {
            step += 1;
            if (step === 1) {
              return { done: false, value: new TextEncoder().encode(textDelta("early")) };
            }
            if (step === 2) {
              await gate;
              return { done: false, value: new TextEncoder().encode(endTurn()) };
            }
            return { done: true, value: undefined };
          },
        };
      },
    };
    const transport = fakeTransport(body);
    const handler = makeHandler(transport);
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const reader = response.body?.getReader();
    if (reader === undefined) {
      throw new Error("no body");
    }
    const firstRead = await reader.read();
    expect(new TextDecoder().decode(firstRead.value)).toContain('"type":"start"');
    openGate?.();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      rest += new TextDecoder().decode(value, { stream: true });
    }
    expect(rest).toContain("early");
  });

  it("TC-H22 GET → 204 empty", async () => {
    const handler = makeHandler(fakeTransport(F04_BYTES));
    const response = await handler(new Request("http://localhost/api/agent", { method: "GET" }));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });

  it("TC-H23 runtimeUserId is server-derived only", async () => {
    let seenInput: Record<string, unknown> | undefined;
    const client = {
      send: async (command: unknown) => {
        seenInput = (command as { input: Record<string, unknown> }).input;
        return {
          $metadata: { httpStatusCode: 200 },
          contentType: "text/event-stream",
          response: new TextEncoder().encode(textDelta("ok") + endTurn()),
        };
      },
    };
    const handler = createRouteHandler({
      source: agentCoreSource({
        transport: createAgentCoreSdkTransport({
          agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123:runtime/agent-1",
          client,
        }),
        strandsTranslator: createFakeStrandsTranslator(),
        runtimeUserId: (_input, context) =>
          context.request?.headers.get("x-auth-user") ?? undefined,
      }),
    });
    const response = await handler(
      post(
        { id: "c", messages: [userMessage("u1", "hi")], runtimeUserId: "attacker" },
        { headers: { "x-auth-user": "user-42" } },
      ),
    );
    await response.text();
    expect(seenInput?.["runtimeUserId"]).toBe("user-42");
    expect(seenInput?.["accept"]).toBe("text/event-stream");
    const payloadText = new TextDecoder().decode(seenInput?.["payload"] as Uint8Array);
    expect(payloadText).not.toContain("attacker");
  });

  it("TC-H24 cancelled ARE → abort + finish interrupted, onFinish interrupted", async () => {
    const bytes =
      textDelta("partial") + sseFrame({ type: "agentResultEvent", stopReason: "cancelled" });
    const transport = fakeTransport(bytes);
    const finishes: RouteFinishEvent[] = [];
    const handler = makeHandler(transport, {
      handler: {
        onFinish: (event) => {
          finishes.push(event);
        },
      },
    });
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const { chunks } = await readChunks(response);
    const types = chunks.map((chunk) => chunk.type);
    expect(types).toContain("abort");
    expect(chunks.at(-1)).toEqual(
      expect.objectContaining({ type: "finish", finishReason: "interrupted" }),
    );
    expect(types).not.toContain("error");
    expect(finishes).toHaveLength(1);
    expect(finishes[0]?.outcome).toMatchObject({ status: "aborted", finishReason: "interrupted" });
    expect(finishes[0]?.message.parts).toContainEqual(
      expect.objectContaining({ type: "text", text: "partial" }),
    );
  });

  it("TC-H25 sessionful payload sends only the new turn", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport, { source: { payload: { history: "sessionful" } } });
    const history: UIMessage[] = [
      userMessage("u1", "add 5+3"),
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "8" }] },
      userMessage("u3", "now 10+20"),
    ];
    await (await handler(post({ id: "chat-1", messages: history }))).text();
    const payload = payloadOf(transport);
    expect(payload["messages"]).toEqual([
      { id: "u3", role: "user", parts: [{ type: "text", text: "now 10+20" }] },
    ]);
    expect(payload["messageId"]).toBe("u3");
    expect(payload["sessionId"]).toMatch(SESSION_PATTERN);
  });

  it("TC-H26 transcript mirror vs latest mirror", async () => {
    const history: UIMessage[] = [
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      userMessage("u1", "add 5+3"),
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "8" }] },
      userMessage("u3", "now 10+20"),
    ];
    const transcriptTransport = fakeTransport(textDelta("ok") + endTurn());
    const transcriptHandler = makeHandler(transcriptTransport, {
      source: { payload: { promptMirror: "transcript" } },
    });
    await (await transcriptHandler(post({ id: "chat-1", messages: history }))).text();
    const transcriptPayload = payloadOf(transcriptTransport);
    expect(transcriptPayload["prompt"]).toBe("User: add 5+3\nAssistant: 8\nUser: now 10+20");
    expect((transcriptPayload["messages"] as unknown[]).length).toBe(4);

    const latestTransport = fakeTransport(textDelta("ok") + endTurn());
    const latestHandler = makeHandler(latestTransport);
    await (await latestHandler(post({ id: "chat-1", messages: history }))).text();
    expect(payloadOf(latestTransport)["prompt"]).toBe("now 10+20");
  });

  it("blank latest user turn → pre-stream 400 (SPEC §7.3)", async () => {
    const transport = fakeTransport(F04_BYTES);
    const handler = makeHandler(transport);
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "   ")] }));
    expect(response.status).toBe(400);
    expect(transport.requests).toHaveLength(0);
  });

  it("non-POST/GET methods → 405", async () => {
    const handler = makeHandler(fakeTransport(F04_BYTES));
    const response = await handler(new Request("http://localhost/api/agent", { method: "PUT" }));
    expect(response.status).toBe(405);
  });

  it("onFinish receives merged history with the finished message", async () => {
    const transport = fakeTransport(F04_BYTES);
    const finishes: RouteFinishEvent[] = [];
    const handler = makeHandler(transport, {
      handler: {
        onFinish: (event) => {
          finishes.push(event);
        },
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "add 5+3")] }),
    );
    await response.text();
    expect(finishes).toHaveLength(1);
    expect(finishes[0]?.messages).toHaveLength(2);
    expect(finishes[0]?.messages[0]?.id).toBe("u1");
    expect(finishes[0]?.message.role).toBe("assistant");
    expect(finishes[0]?.outcome).toMatchObject({ status: "completed" });
  });
});

describe("createChatStream direct", () => {
  function input(messages?: CanonicalMessage[]): CanonicalRunInput {
    return {
      messages: messages ?? [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
      turn: { kind: "submit" },
      chatId: "chat-1",
    };
  }

  async function readAll(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
    const chunks: UIMessageChunk[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return chunks;
      }
      chunks.push(value);
    }
  }

  it("transforms apply in order and observe events", async () => {
    const seen: string[] = [];
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: fakeTransport(textDelta("hi") + endTurn()),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      transforms: [
        async function* (events) {
          for await (const event of events) {
            seen.push(event.type);
            yield event;
          }
        },
      ],
    });
    const chunks = await readAll(stream);
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(seen).toContain("run-started");
    expect(seen).toContain("text-delta");
  });

  it("factory transforms resolve per run without shared state (QA2-D32)", async () => {
    let created = 0;
    const factory = {
      create: () => {
        created += 1;
        let deltas = 0;
        return async function* (events: AsyncIterable<CanonicalEvent>) {
          for await (const event of events) {
            if (event.type === "text-delta") {
              deltas += 1;
              yield { ...event, delta: `${event.delta}#${String(deltas)}` };
              continue;
            }
            yield event;
          }
        };
      },
    };
    const runOnce = async (): Promise<string> => {
      const stream = createChatStream(input(), {
        source: agentCoreSource({
          transport: fakeTransport(textDelta("hi") + endTurn()),
          strandsTranslator: createFakeStrandsTranslator(),
        }),
        transforms: [factory],
      });
      const chunks = await readAll(stream);
      const delta = chunks.find((chunk) => chunk.type === "text-delta");
      return delta?.type === "text-delta" ? delta.delta : "";
    };
    await expect(runOnce()).resolves.toBe("hi#1");
    await expect(runOnce()).resolves.toBe("hi#1");
    expect(created).toBe(2);
  });

  it("timeoutMs aborts a gated run with a server abort chunk (ADR-050)", async () => {
    const gate = new Promise<void>(() => undefined);
    const body: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let first = true;
        return {
          async next(): Promise<IteratorResult<Uint8Array>> {
            if (first) {
              first = false;
              return { done: false, value: new TextEncoder().encode(textDelta("partial")) };
            }
            await gate;
            return { done: true, value: undefined };
          },
          return(): Promise<IteratorResult<Uint8Array>> {
            return Promise.resolve({ done: true, value: undefined });
          },
        };
      },
    };
    const finishes: RouteFinishEvent[] = [];
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: fakeTransport(body),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      timeoutMs: 30,
      onFinish: (event) => {
        finishes.push(event);
      },
    });
    const chunks = await readAll(stream);
    // ADR-050: a timeout is server provenance, so the partial text is
    // retained and the wire abort chunk carries the fixed reason;
    // the run settles aborted, never error.
    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "start",
      "start-step",
      "text-start",
      "text-delta",
      "text-end",
      "abort",
      "finish",
    ]);
    const abort = chunks.find((chunk) => chunk.type === "abort");
    expect(abort).toMatchObject({ type: "abort", reason: "The run exceeded its time limit." });
    expect(finishes[0]?.outcome).toMatchObject({ status: "aborted" });
  });

  it("consumer cancel tears down without an error chunk", async () => {
    const transport = fakeTransport(textDelta("hi") + endTurn());
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport,
        strandsTranslator: createFakeStrandsTranslator(),
      }),
    });
    const reader = stream.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
    // Bounded teardown (ADR-049) completes within one macrotask of
    // the cancel; settlement never blocks on cleanup.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(transport.destroys()).toBe(1);
  });

  it("observer warnings and errors route to onError/onWarning", async () => {
    const warnings: string[] = [];
    const errors: AdapterError[] = [];
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: {
          invoke: async () => {
            throw new UpstreamTransportError("denied", { statusCode: 403 });
          },
        },
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      observers: {
        onWarning: (warning) => {
          warnings.push(warning.code);
        },
        onError: (error) => {
          errors.push(error);
        },
      },
    });
    const chunks = await readAll(stream);
    expect(chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "An error occurred." },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.statusCode).toBe(403);
  });

  it("onFinish rejections route to observers.onError", async () => {
    const errors: AdapterError[] = [];
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: fakeTransport(textDelta("hi") + endTurn()),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      onFinish: () => {
        throw new Error("finish boom");
      },
      observers: {
        onError: (error) => {
          errors.push(error);
        },
      },
    });
    const chunks = await readAll(stream);
    expect(chunks.at(-1)?.type).toBe("finish");
    expect(errors.length).toBeGreaterThan(0);
  });

  it("source throwing synchronously settles as error chunk", async () => {
    const stream = createChatStream(input(), {
      source: {
        run: () => {
          throw new Error("sync source boom");
        },
      },
    });
    const chunks = await readAll(stream);
    expect(chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "An error occurred." },
    ]);
  });

  it("sendUsage and sendLifecycleData emit their data chunks", async () => {
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: fakeTransport(
          sseFrame({
            type: "modelStreamUpdateEvent",
            event: { contentBlockDelta: { delta: { text: "hi" } } },
          }) + endTurn(),
        ),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      sendLifecycleData: true,
    });
    const chunks = await readAll(stream);
    expect(chunks).toContainEqual(
      expect.objectContaining({ type: "data-strands-lifecycle", transient: true }),
    );
  });

  it("messageMetadata attaches to start and finish", async () => {
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: fakeTransport(textDelta("hi") + endTurn()),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      messageMetadata: (event) => (event.type === "run-started" ? { model: "test-1" } : undefined),
    });
    const chunks = await readAll(stream);
    expect(chunks[0]).toEqual(
      expect.objectContaining({ type: "start", messageMetadata: { model: "test-1" } }),
    );
  });

  it("initialWarnings replay to observers before stream warnings", async () => {
    const seen: string[] = [];
    const stream = createChatStream(input(), {
      source: agentCoreSource({
        transport: fakeTransport(textDelta("hi") + endTurn()),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      initialWarnings: [{ code: "history-repaired", message: "pre-stream" }],
      observers: {
        onWarning: (warning) => {
          seen.push(warning.code);
        },
      },
    });
    await readAll(stream);
    expect(seen[0]).toBe("history-repaired");
  });
});

describe("handler branches", () => {
  it("non-JSON content type → 415 JSON error", async () => {
    const handler = makeHandler(fakeTransport(F04_BYTES));
    const response = await handler(
      new Request("http://localhost/api/agent", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "hello",
      }),
    );
    expect(response.status).toBe(415);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("invalid-input");
  });

  it("multiple system messages lift into one systemPrompt", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport);
    const history: UIMessage[] = [
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { id: "s2", role: "system", parts: [{ type: "text", text: "Use metric." }] },
      userMessage("u1", "hi"),
    ];
    await (await handler(post({ id: "c", messages: history }))).text();
    const payload = payloadOf(transport);
    const messages = payload["messages"] as CanonicalMessage[];
    expect(messages[0]).toEqual({
      role: "system",
      parts: [{ type: "text", text: "Be terse.\n\nUse metric." }],
    });
  });

  it("metadata object in extra merges over rest fields", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport);
    await (
      await handler(
        post({
          id: "c",
          messages: [userMessage("u1", "hi")],
          tenant: "acme",
          metadata: { tenant: "override", region: "us" },
        }),
      )
    ).text();
    expect(payloadOf(transport)["metadata"]).toEqual({ tenant: "override", region: "us" });
  });

  it("custom headers and keepAliveMs reach the response", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport, {
      handler: { headers: { "x-custom": "yes" }, keepAliveMs: 1000 },
    });
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    expect(response.headers.get("x-custom")).toBe("yes");
    await response.text();
  });

  it("invalid source configuration throws at factory time", () => {
    expect(() => createRouteHandler({ source: undefined as never })).toThrow();
    expect(() =>
      createRouteHandler({
        source: agentCoreSource({ transport: fakeTransport("") }),
        maxBodyBytes: -1,
      }),
    ).toThrow();
  });

  it("formatError customizes the error chunk text", async () => {
    const handler = makeHandler(
      {
        invoke: async () => {
          throw new UpstreamTransportError("denied", { statusCode: 403 });
        },
      },
      { handler: { formatError: () => "Custom failure text." } },
    );
    const response = await handler(post({ id: "c", messages: [userMessage("u1", "hi")] }));
    const { chunks } = await readChunks(response);
    expect(chunks).toEqual([
      expect.objectContaining({ type: "start" }),
      { type: "error", errorText: "Custom failure text." },
    ]);
  });

  it("regenerate with messageId does not reuse the old id", async () => {
    const transport = fakeTransport(textDelta("fresh") + endTurn());
    const handler = makeHandler(transport, { handler: { generateId: () => "new-id" } });
    const response = await handler(
      post({
        id: "c",
        messages: [userMessage("u1", "hi")],
        trigger: "regenerate-message",
        messageId: "old-id",
      }),
    );
    const { chunks } = await readChunks(response);
    // The constant generator collides runId/messageId; per-run dedupe
    // suffixes the message id (QA2-D50) — still never the old id.
    expect(chunks[0]).toEqual(expect.objectContaining({ type: "start", messageId: "new-id-2" }));
  });
});

describe("handler B4 regressions (ADR-043/044/045, QA2-D5/D28/D31/D50, QA3-D2)", () => {
  function assistantMessage(id: string, text: string): UIMessage {
    return { id, role: "assistant", parts: [{ type: "text", text }] };
  }

  it("failed run onFinish returns an empty assistant, never the previous answer (QA2-D5)", async () => {
    const transport = fakeTransport("internal error", { status: 500, contentType: "text/plain" });
    let finishEvent: RouteFinishEvent | undefined;
    const handler = makeHandler(transport, {
      handler: {
        onFinish: (event) => {
          finishEvent = event;
        },
      },
    });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          userMessage("u1", "first question"),
          assistantMessage("a1", "FIRST ANSWER"),
          userMessage("u2", "second question"),
        ],
        trigger: "submit-message",
      }),
    );
    await readChunks(response);
    expect(finishEvent).toBeDefined();
    expect(finishEvent?.outcome.status).toBe("error");
    expect(finishEvent?.message.role).toBe("assistant");
    expect(finishEvent?.message.id).not.toBe("a1");
    expect(finishEvent?.message.parts).toEqual([]);
    expect(finishEvent?.messages.map((message) => message.id)).toEqual(["u1", "a1", "u2"]);
  });

  it("error terminal retains the full partial text (TEST-PLAN E6)", async () => {
    const body = textDelta("Partial ans") + "event: error\ndata: boom\n\n";
    const transport = fakeTransport(body);
    let finishEvent: RouteFinishEvent | undefined;
    const handler = makeHandler(transport, {
      handler: {
        onFinish: (event) => {
          finishEvent = event;
        },
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "hi")], trigger: "submit-message" }),
    );
    await readChunks(response);
    expect(finishEvent?.outcome.status).toBe("error");
    const texts = (finishEvent?.message.parts ?? [])
      .filter((part) => part.type === "text")
      .map((part) => (part as { text: string }).text);
    expect(texts.join("")).toBe("Partial ans");
  });

  it("dead URL: observers get the live cause, the wire stays clean (QA3-D2)", async () => {
    const errors: AdapterError[] = [];
    const handler = createRouteHandler({
      source: agentCoreSource({
        transport: createAgentCoreHttpTransport({ url: "http://127.0.0.1:49152/invocations" }),
        strandsTranslator: createFakeStrandsTranslator(),
      }),
      observers: {
        onError: (error) => {
          errors.push(error);
        },
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { text, chunks } = await readChunks(response);
    expect(errors.length).toBeGreaterThan(0);
    const chain: string[] = [];
    let current: unknown = errors[0];
    while (current instanceof Error) {
      chain.push(
        `${current.name}:${current.message}:${typeof (current as { code?: unknown }).code === "string" ? String((current as { code?: unknown }).code) : ""}`,
      );
      current = current.cause;
    }
    expect(chain.join(" ")).toContain("ECONNREFUSED");
    expect(text).not.toContain("127.0.0.1");
    const errorChunk = chunks.find((chunk) => chunk.type === "error");
    expect(errorChunk).toBeDefined();
  });

  it("resolveFileUrl resolves S3 file locations through the route handler", async () => {
    const source = {
      async *run(): AsyncGenerator<CanonicalEvent> {
        yield { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" };
        yield { type: "step-started", runId: "r", sequence: 1, stepId: "s1" };
        yield {
          type: "file",
          runId: "r",
          sequence: 2,
          file: {
            mediaType: "image/png",
            location: { kind: "s3", bucket: "b", key: "f.png" },
          },
        };
        yield {
          type: "step-finished",
          runId: "r",
          sequence: 3,
          stepId: "s1",
          finishReason: "stop",
        };
        yield { type: "run-finished", runId: "r", sequence: 4, finishReason: "stop" };
      },
    };
    const handler = createRouteHandler({
      source,
      resolveFileUrl: (file) =>
        file.location?.kind === "s3" ? "https://cdn.example.com/f.png" : undefined,
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readChunks(response);
    const fileChunk = chunks.find((chunk) => chunk.type === "file");
    expect(fileChunk).toMatchObject({ url: "https://cdn.example.com/f.png" });
  });

  it("server systemPrompt wins and the override warning reaches observers (ADR-044)", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const warningCodes: string[] = [];
    const handler = makeHandler(transport, {
      handler: {
        systemPrompt: "Server rules.",
        observers: {
          onWarning: (warning) => {
            warningCodes.push(warning.code);
          },
        },
      },
    });
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          { id: "s1", role: "system", parts: [{ type: "text", text: "client rules" }] },
          userMessage("u1", "hi"),
        ],
        trigger: "submit-message",
      }),
    );
    await readChunks(response);
    expect(warningCodes).toContain("system-prompt-overridden");
    const payload = payloadOf(transport);
    const messages = payload["messages"] as CanonicalMessage[];
    const systems = messages.filter((message) => message.role === "system");
    expect(systems).toHaveLength(1);
    expect(systems[0]?.parts).toEqual([{ type: "text", text: "Server rules." }]);
  });

  it("mid-history system message is a pre-stream 400 (ADR-044.1)", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const handler = makeHandler(transport);
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          userMessage("u1", "hi"),
          { id: "s1", role: "system", parts: [{ type: "text", text: "late rules" }] },
          userMessage("u2", "again"),
        ],
        trigger: "submit-message",
      }),
    );
    expect(response.status).toBe(400);
    expect(transport.requests).toHaveLength(0);
  });

  it("stale approval never replays on a new user turn (QA2-D31)", async () => {
    const transport = fakeTransport(textDelta("fresh") + endTurn());
    const handler = makeHandler(transport);
    const response = await handler(
      post({
        id: "chat-1",
        messages: [
          userMessage("u1", "calc"),
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolName: "calc",
                toolCallId: "t1",
                state: "output-available",
                input: { a: 1 },
                output: 8,
                approval: { id: "ap1", approved: true },
              },
            ],
          },
          userMessage("u2", "new question"),
        ],
        trigger: "submit-message",
      }),
    );
    const { chunks } = await readChunks(response);
    const payload = payloadOf(transport);
    expect(payload["approvals"]).toBeUndefined();
    expect(payload["prompt"]).toBe("new question");
    expect(chunks.some((chunk) => chunk.type === "text-delta")).toBe(true);
  });

  it("transforms and observers receive frozen canonical events", async () => {
    const frozenSeen: boolean[] = [];
    const source = {
      async *run(): AsyncGenerator<CanonicalEvent> {
        yield { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" };
        yield { type: "run-finished", runId: "r", sequence: 1, finishReason: "stop" };
      },
    };
    const stream = createChatStream(
      {
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        turn: { kind: "submit" },
      },
      {
        source,
        transforms: [
          async function* (events) {
            for await (const event of events) {
              frozenSeen.push(Object.isFrozen(event));
              yield event;
            }
          },
        ],
        observers: {
          onEvent: (event) => {
            frozenSeen.push(Object.isFrozen(event));
          },
        },
      },
    );
    const reader = stream.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
    }
    expect(frozenSeen.length).toBeGreaterThan(0);
    expect(frozenSeen.every((frozen) => frozen)).toBe(true);
  });

  it("generateId collisions and empties are repaired with warnings (QA2-D50)", async () => {
    const transport = fakeTransport(textDelta("ok") + endTurn());
    const warningCodes: string[] = [];
    let calls = 0;
    const handler = makeHandler(transport, {
      handler: {
        generateId: () => {
          calls += 1;
          return calls === 1 ? "" : "dup";
        },
        observers: {
          onWarning: (warning) => {
            warningCodes.push(warning.code);
          },
        },
      },
    });
    const response = await handler(
      post({ id: "chat-1", messages: [userMessage("u1", "hi")], trigger: "submit-message" }),
    );
    const { chunks } = await readChunks(response);
    const start = chunks.find((chunk) => chunk.type === "start");
    expect(start).toMatchObject({ messageId: "dup" });
    expect(warningCodes).toContain("id-collision");
  });

  it("observer onFinish runs after a delayed async onEvent settles (QA2-D50)", async () => {
    const order: string[] = [];
    const source = {
      async *run(): AsyncGenerator<CanonicalEvent> {
        yield { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" };
        yield { type: "run-finished", runId: "r", sequence: 1, finishReason: "stop" };
      },
    };
    const stream = createChatStream(
      {
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        turn: { kind: "submit" },
      },
      {
        source,
        observers: {
          onEvent: async (event) => {
            if (event.type === "run-finished") {
              await new Promise((resolve) => setTimeout(resolve, 30));
              order.push("onEvent-settled");
            }
          },
          onFinish: () => {
            order.push("onFinish");
          },
        },
      },
    );
    const reader = stream.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
    }
    expect(order).toEqual(["onEvent-settled", "onFinish"]);
  });

  it("NaN timeoutMs throws synchronously from createChatStream", () => {
    const source = {
      run: () =>
        (async function* (): AsyncGenerator<CanonicalEvent> {
          yield { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" };
        })(),
    };
    expect(() =>
      createChatStream(
        {
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
          turn: { kind: "submit" },
        },
        { source, timeoutMs: Number.NaN },
      ),
    ).toThrow("timeoutMs must be a positive integer.");
  });
});
