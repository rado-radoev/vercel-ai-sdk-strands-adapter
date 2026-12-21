/**
 * Transport tests (SPEC §6.2): SDK transport command shape and HTTP
 * transport header merging, with fake clients/fetch.
 */

import { describe, expect, it } from "vitest";

import {
  AdapterConfigurationError,
  UpstreamTransportError,
  serializeError,
} from "../core/errors.js";
import { createAgentCoreHttpTransport, fromFetchResponse } from "./http-transport.js";
import { createAgentCoreSdkTransport, fromSdkOutput } from "./sdk-transport.js";
import type { AgentCoreInvokeResult, AgentCoreSdkClientLike } from "./transport.js";

describe("createAgentCoreSdkTransport", () => {
  it("sends InvokeAgentRuntimeCommand with SSE accept and session id", async () => {
    let seenCommand: { input: Record<string, unknown> } | undefined;
    let seenOptions: { abortSignal?: AbortSignal } | undefined;
    const client: AgentCoreSdkClientLike = {
      send: async (command, options) => {
        seenCommand = command as { input: Record<string, unknown> };
        seenOptions = options;
        return {
          $metadata: { httpStatusCode: 200 },
          contentType: "text/event-stream",
          response: new TextEncoder().encode('data: {"text":"hi"}\n\n'),
        };
      },
    };
    const transport = createAgentCoreSdkTransport({
      agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123:runtime/agent-1",
      client,
    });
    const controller = new AbortController();
    const result = await transport.invoke({
      payload: { prompt: "hi" },
      sessionId: "s".repeat(40),
      signal: controller.signal,
      runtimeUserId: "user-1",
    });
    expect(result.status).toBe(200);
    expect(seenCommand?.input["agentRuntimeArn"]).toBe(
      "arn:aws:bedrock-agentcore:us-east-1:123:runtime/agent-1",
    );
    expect(seenCommand?.input["accept"]).toBe("text/event-stream");
    expect(seenCommand?.input["runtimeSessionId"]).toBe("s".repeat(40));
    expect(seenCommand?.input["runtimeUserId"]).toBe("user-1");
    expect(seenOptions?.abortSignal).toBe(controller.signal);
    const body = new TextDecoder().decode(seenCommand?.input["payload"] as Uint8Array);
    expect(JSON.parse(body)).toEqual({ prompt: "hi" });
  });

  it("option runtimeUserId is the fallback; request value wins", async () => {
    const seen: (string | undefined)[] = [];
    const client: AgentCoreSdkClientLike = {
      send: async (command) => {
        seen.push((command as { input: Record<string, unknown> }).input["runtimeUserId"] as string);
        return { $metadata: { httpStatusCode: 200 }, response: new Uint8Array() };
      },
    };
    const transport = createAgentCoreSdkTransport({
      agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/agent-1",
      client,
      runtimeUserId: "option-user",
    });
    await transport.invoke({
      payload: {},
      sessionId: "s".repeat(40),
      signal: new AbortController().signal,
    });
    await transport.invoke({
      payload: {},
      sessionId: "s".repeat(40),
      signal: new AbortController().signal,
      runtimeUserId: "request-user",
    });
    expect(seen).toEqual(["option-user", "request-user"]);
  });

  it("SDK exceptions map to UpstreamTransportError with status", async () => {
    const client: AgentCoreSdkClientLike = {
      send: async () => {
        const error = new Error("throttled") as Error & {
          $metadata: { httpStatusCode: number };
        };
        error.$metadata = { httpStatusCode: 429 };
        throw error;
      },
    };
    const transport = createAgentCoreSdkTransport({
      agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/agent-1",
      client,
    });
    await expect(
      transport.invoke({
        payload: {},
        sessionId: "s".repeat(40),
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "upstream-transport", statusCode: 429, retryable: true });
  });
});

describe("createAgentCoreHttpTransport", () => {
  it("posts JSON with session/user headers and merges header sources", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = input instanceof Request ? input.url : input.toString();
      seenInit = init;
      return new Response('data: {"text":"hi"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;
    const transport = createAgentCoreHttpTransport({
      url: "http://localhost:8080/invocations",
      fetch: fetchImpl,
      headers: { "x-base": "1", authorization: "Bearer base" },
      getHeaders: async () => ({ authorization: "Bearer jwt" }),
    });
    const result = await transport.invoke({
      payload: { prompt: "hi" },
      sessionId: "s".repeat(40),
      signal: new AbortController().signal,
      runtimeUserId: "user-9",
      headers: { "x-request": "2" },
    });
    expect(result.status).toBe(200);
    expect(result.contentType).toBe("text/event-stream");
    expect(seenUrl).toBe("http://localhost:8080/invocations");
    const headers = new Headers(seenInit?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("accept")).toBe("text/event-stream");
    expect(headers.get("x-amzn-bedrock-agentcore-runtime-session-id")).toBe("s".repeat(40));
    expect(headers.get("x-amzn-bedrock-agentcore-runtime-user-id")).toBe("user-9");
    expect(headers.get("authorization")).toBe("Bearer jwt");
    expect(headers.get("x-base")).toBe("1");
    expect(headers.get("x-request")).toBe("2");
    const bodyText = typeof seenInit?.body === "string" ? seenInit.body : "";
    expect(JSON.parse(bodyText)).toEqual({ prompt: "hi" });
  });

  it("network failures map to retryable UpstreamTransportError", async () => {
    const transport = createAgentCoreHttpTransport({
      url: "http://localhost:8080/invocations",
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await expect(
      transport.invoke({
        payload: {},
        sessionId: "s".repeat(40),
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "upstream-transport", retryable: true });
  });

  it("aborts rethrow the original abort error", async () => {
    const controller = new AbortController();
    const transport = createAgentCoreHttpTransport({
      url: "http://localhost:8080/invocations",
      fetch: async (_input: string | URL | Request, init?: RequestInit) => {
        await new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        });
        return new Response("");
      },
    });
    const pending = transport.invoke({
      payload: {},
      sessionId: "s".repeat(40),
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("fromSdkOutput body adaptation", () => {
  it("adapts string, ArrayBuffer, web-stream, and iterable bodies", async () => {
    const { fromSdkOutput } = await import("./sdk-transport.js");
    const collect = async (result: AgentCoreInvokeResult): Promise<string> => {
      const decoder = new TextDecoder();
      let text = "";
      for await (const chunk of result.body) {
        text += decoder.decode(chunk, { stream: true });
      }
      return text + decoder.decode();
    };
    expect(await collect(fromSdkOutput({ response: "abc" }))).toBe("abc");
    expect(await collect(fromSdkOutput({ response: new TextEncoder().encode("xy").buffer }))).toBe(
      "xy",
    );
    expect(await collect(fromSdkOutput({ response: undefined }))).toBe("");
    expect(await collect(fromSdkOutput(null))).toBe("");
    const webStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("web"));
        controller.close();
      },
    });
    expect(
      await collect(fromSdkOutput({ response: { transformToWebStream: () => webStream } })),
    ).toBe("web");
    const iterable = (async function* (): AsyncGenerator {
      yield "a";
      yield new TextEncoder().encode("b");
      yield 42;
    })();
    expect(await collect(fromSdkOutput({ response: iterable }))).toBe("ab");
  });

  it("status falls back through statusCode then $metadata then 200", async () => {
    const { fromSdkOutput } = await import("./sdk-transport.js");
    expect(fromSdkOutput({ statusCode: 201 }).status).toBe(201);
    expect(fromSdkOutput({ $metadata: { httpStatusCode: 202 } }).status).toBe(202);
    expect(fromSdkOutput({}).status).toBe(200);
    expect(fromSdkOutput({ runtimeSessionId: "s-1" }).sessionId).toBe("s-1");
  });

  it("destroy delegates to the response stream", async () => {
    const { fromSdkOutput } = await import("./sdk-transport.js");
    let destroyed = 0;
    const result = fromSdkOutput({
      response: {
        destroy: () => {
          destroyed += 1;
        },
      },
    });
    result.destroy?.();
    expect(destroyed).toBe(1);
  });

  it("qualifier and accountId pass through to the command", async () => {
    let seen: Record<string, unknown> | undefined;
    const client: AgentCoreSdkClientLike = {
      send: async (command) => {
        seen = (command as { input: Record<string, unknown> }).input;
        return { $metadata: { httpStatusCode: 200 }, response: new Uint8Array() };
      },
    };
    const transport = createAgentCoreSdkTransport({
      agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/agent-1",
      client,
      qualifier: "v2",
      accountId: "123456789012",
    });
    await transport.invoke({
      payload: {},
      sessionId: "s".repeat(40),
      signal: new AbortController().signal,
    });
    expect(seen?.["qualifier"]).toBe("v2");
    expect(seen?.["accountId"]).toBe("123456789012");
  });

  it("non-Error SDK throws map with UnknownError name", async () => {
    const client: AgentCoreSdkClientLike = {
      send: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- exercising the non-Error mapping
        throw "string failure";
      },
    };
    const transport = createAgentCoreSdkTransport({
      agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/agent-1",
      client,
    });
    await expect(
      transport.invoke({
        payload: {},
        sessionId: "s".repeat(40),
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "upstream-transport" });
  });
});

describe("createAgentCoreHttpTransport branches", () => {
  it("non-2xx responses pass status through for the source to map", async () => {
    const transport = createAgentCoreHttpTransport({
      url: "http://localhost:8080/invocations",
      fetch: async () => new Response("nope", { status: 503 }),
    });
    const result = await transport.invoke({
      payload: {},
      sessionId: "s".repeat(40),
      signal: new AbortController().signal,
    });
    expect(result.status).toBe(503);
  });

  it("null-body responses adapt to an empty body; destroy cancels the reader", async () => {
    const { fromFetchResponse } = await import("./http-transport.js");
    const empty = fromFetchResponse(new Response(null, { status: 204 }));
    const chunks: Uint8Array[] = [];
    for await (const chunk of empty.body) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([]);

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x"));
      },
    });
    const result = fromFetchResponse(new Response(stream, { status: 200 }));
    const iterator = result.body[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    result.destroy?.();
    await iterator.return?.(undefined);
  });

  it("session header on the response is surfaced", async () => {
    const { fromFetchResponse } = await import("./http-transport.js");
    const result = fromFetchResponse(
      new Response("x", {
        status: 200,
        headers: { "x-amzn-bedrock-agentcore-runtime-session-id": "sess-9" },
      }),
    );
    expect(result.sessionId).toBe("sess-9");
  });
});

describe("transport B4 regressions (QA2-D30/D46, ADR-045)", () => {
  it("contract headers survive case-variant consumer overrides", async () => {
    let seenInit: RequestInit | undefined;
    const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
      seenInit = init;
      return new Response('data: {"text":"hi"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;
    const transport = createAgentCoreHttpTransport({
      url: "https://runtime.example.com/invocations",
      fetch: fetchImpl,
      headers: { Accept: "text/plain", "CONTENT-TYPE": "text/plain" },
      getHeaders: async () => ({
        "x-amzn-bedrock-agentcore-runtime-session-id": "forged-session",
        ACCEPT: "application/json",
      }),
    });
    await transport.invoke({
      payload: { prompt: "hi" },
      sessionId: "s".repeat(40),
      signal: new AbortController().signal,
      headers: { accept: "text/html" },
    });
    const headers = new Headers(seenInit?.headers);
    expect(headers.get("accept")).toBe("text/event-stream");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-amzn-bedrock-agentcore-runtime-session-id")).toBe("s".repeat(40));
  });

  it("HTTP factory rejects invalid and non-http URLs", () => {
    expect(() => createAgentCoreHttpTransport({ url: "not a url" })).toThrow(
      AdapterConfigurationError,
    );
    expect(() => createAgentCoreHttpTransport({ url: "ftp://example.com/x" })).toThrow(
      AdapterConfigurationError,
    );
  });

  it("SDK factory rejects malformed ARNs", () => {
    expect(() => createAgentCoreSdkTransport({ agentRuntimeArn: "arn:x" })).toThrow(
      AdapterConfigurationError,
    );
    expect(() => createAgentCoreSdkTransport({ agentRuntimeArn: "runtime-1" })).toThrow(
      AdapterConfigurationError,
    );
  });

  it("SDK exception serializes fixed text with statusCode, AWS text in cause only", async () => {
    const awsError = Object.assign(new Error("ThrottlingException: slow down arn:secret"), {
      name: "ThrottlingException",
      $metadata: { httpStatusCode: 429 },
    });
    const client: AgentCoreSdkClientLike = {
      send: async () => {
        throw awsError;
      },
    };
    const transport = createAgentCoreSdkTransport({
      agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123:runtime/agent-1",
      client,
    });
    let thrown: unknown;
    try {
      await transport.invoke({
        payload: {},
        sessionId: "s".repeat(40),
        signal: new AbortController().signal,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(UpstreamTransportError);
    const serialized = serializeError(thrown);
    expect(serialized.message).toBe("AgentCore invocation failed.");
    expect(serialized.statusCode).toBe(429);
    expect(JSON.stringify(serialized)).not.toContain("ThrottlingException");
    expect(JSON.stringify(serialized)).not.toContain("arn:secret");
    expect((thrown as UpstreamTransportError).cause).toBe(awsError);
  });

  it("early terminal break destroys the SDK response body", async () => {
    let destroyed = false;
    const body: AsyncIterable<Uint8Array> & { destroy: () => void } = {
      destroy: () => {
        destroyed = true;
      },
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let sent = false;
        return {
          next(): Promise<IteratorResult<Uint8Array>> {
            if (!sent) {
              sent = true;
              return Promise.resolve({ done: false, value: new TextEncoder().encode("chunk") });
            }
            return new Promise<IteratorResult<Uint8Array>>(() => undefined);
          },
        };
      },
    };
    const result = fromSdkOutput({
      $metadata: { httpStatusCode: 200 },
      response: body,
    });
    const iterator = result.body[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await iterator.return?.();
    expect(destroyed).toBe(true);
  });

  it("fetch body early break cancels the reader", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("chunk"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const result = fromFetchResponse(
      new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    );
    const iterator = result.body[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await iterator.return?.();
    expect(cancelled).toBe(true);
  });
});
