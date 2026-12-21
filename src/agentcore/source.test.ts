/**
 * AgentCore source assembly tests (SPEC §6.6; TC-E11/E12, TC-H09–H15
 * source legs, retry and abort behavior).
 */

import { describe, expect, it } from "vitest";

import { AdapterConfigurationError, UpstreamTransportError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalRunInput, RunContext } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import { createFakeStrandsTranslator } from "../test-utils/fake-strands-translator.js";
import { agentCoreSource, type AgentCoreSourceOptions } from "./source.js";
import type { AgentCoreInvokeResult, AgentCoreTransport } from "./transport.js";

function input(): CanonicalRunInput {
  return {
    messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
    turn: { kind: "submit" },
    chatId: "chat-1",
  };
}

function context(signal?: AbortSignal): RunContext {
  return {
    runId: "run-1",
    signal: signal ?? new AbortController().signal,
    generateId: () => "gen-1",
  };
}

function bodyOf(text: string): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      let sent = false;
      return {
        next(): Promise<IteratorResult<Uint8Array>> {
          if (sent) {
            return Promise.resolve({ done: true, value: undefined });
          }
          sent = true;
          return Promise.resolve({ done: false, value: new TextEncoder().encode(text) });
        },
      };
    },
  };
}

function resultOf(
  body: string | AsyncIterable<Uint8Array>,
  options?: { status?: number; contentType?: string; destroy?: () => void },
): AgentCoreInvokeResult {
  return {
    status: options?.status ?? 200,
    contentType: options?.contentType ?? "text/event-stream",
    body: typeof body === "string" ? bodyOf(body) : body,
    ...(options?.destroy !== undefined ? { destroy: options.destroy } : {}),
  };
}

async function run(
  transport: AgentCoreTransport,
  options?: Partial<AgentCoreSourceOptions>,
  ctx?: RunContext,
): Promise<{ events: CanonicalEvent[]; warnings: AdapterWarning[]; outcome: unknown }> {
  const warnings: AdapterWarning[] = [];
  const source = agentCoreSource({
    transport,
    strandsTranslator: createFakeStrandsTranslator(),
    strands: {
      onWarning: (warning) => {
        warnings.push(warning);
      },
    },
    ...options,
  });
  const events: CanonicalEvent[] = [];
  const generator = source.run(input(), ctx ?? context()) as AsyncGenerator<
    CanonicalEvent,
    unknown
  >;
  let outcome: unknown;
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      outcome = next.value;
      break;
    }
    events.push(next.value);
  }
  return { events, warnings, outcome };
}

function types(events: readonly CanonicalEvent[]): string[] {
  return events.map((event) => event.type);
}

describe("agentCoreSource", () => {
  it("streams SSE Strands frames to canonical events", async () => {
    const sse =
      `data: ${JSON.stringify({ type: "modelStreamUpdateEvent", event: { contentBlockDelta: { delta: { text: "Hi" } } } })}\n\n` +
      `data: ${JSON.stringify({ type: "agentResultEvent", stopReason: "endTurn" })}\n\n`;
    const { events, outcome } = await run({ invoke: async () => resultOf(sse) });
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "Hi" }));
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("TC-H09 pre-first-event 500 becomes run-error with retryable status", async () => {
    const { events, outcome } = await run({
      invoke: async () => resultOf("internal error", { status: 500, contentType: "text/plain" }),
    });
    expect(types(events)).toEqual(["run-started", "run-error"]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.code).toBe("upstream-transport");
    expect(error.error.statusCode).toBe(500);
    expect(error.error.retryable).toBe(true);
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("TC-H10 424 carries the container-logs hint server-side", async () => {
    const { events } = await run({
      invoke: async () => resultOf("runtime client error", { status: 424 }),
    });
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.message).toContain("check agent container logs");
    expect(error.error.statusCode).toBe(424);
  });

  it("TC-E11 NDJSON content-type parses line frames", async () => {
    const ndjson = '{"type":"text-delta","text":"hi"}\n{"type":"done"}\n';
    const { events } = await run({
      invoke: async () => resultOf(ndjson, { contentType: "application/x-ndjson" }),
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "hi" }));
    expect(types(events).at(-1)).toBe("run-finished");
  });

  it("TC-E11 NDJSON sniffing works under an SSE content-type", async () => {
    const ndjson = '{"text":"hi"}\n{"text":" there"}\n';
    const { events } = await run({
      invoke: async () => resultOf(ndjson, { contentType: "text/event-stream" }),
    });
    const deltas = events.filter((event) => event.type === "text-delta");
    expect(deltas.map((event) => (event as { delta: string }).delta)).toEqual(["hi", " there"]);
  });

  it("TC-E12 genuine SSE is never mis-sniffed as NDJSON", async () => {
    const sse = ': heartbeat\n\ndata: {"text":"hi"}\n\n';
    const { events } = await run({
      invoke: async () => resultOf(sse, { contentType: "text/event-stream" }),
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "hi" }));
    expect(events.some((event) => event.type === "raw")).toBe(false);
  });

  it("TC-H14/F26 non-streaming JSON string becomes a text terminal", async () => {
    const { events, warnings } = await run({
      invoke: async () => resultOf('"Done."', { contentType: "application/json" }),
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "Done." }));
    expect(warnings.map((warning) => warning.code)).toContain("non-streaming-response");
  });

  it("F26b non-streaming JSON object becomes strands-response data", async () => {
    const { events } = await run({
      invoke: async () => resultOf('{"answer":42}', { contentType: "application/json" }),
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "data", name: "strands-response", data: { answer: 42 } }),
    );
  });

  it("TC-H15a text/plain body becomes shorthand text", async () => {
    const { events, warnings } = await run({
      invoke: async () => resultOf("Done.", { contentType: "text/plain" }),
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "Done." }));
    expect(warnings.map((warning) => warning.code)).toContain("non-streaming-response");
  });

  it("TC-H15b invalid UTF-8 becomes run-error, no raw bytes forwarded", async () => {
    const invalid = new Uint8Array([0xff, 0xfe, 0x41]);
    const { events } = await run({
      invoke: async () =>
        resultOf(
          {
            [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
              let sent = false;
              return {
                next(): Promise<IteratorResult<Uint8Array>> {
                  if (sent) {
                    return Promise.resolve({ done: true, value: undefined });
                  }
                  sent = true;
                  return Promise.resolve({ done: false, value: invalid });
                },
              };
            },
          },
          { contentType: "text/plain" },
        ),
    });
    expect(types(events).at(-1)).toBe("run-error");
    expect(events.some((event) => event.type === "text-delta")).toBe(false);
  });

  it("retries retryable pre-first-event failures when opted in", async () => {
    let attempts = 0;
    const { events, outcome } = await run(
      {
        invoke: async () => {
          attempts += 1;
          if (attempts < 3) {
            return resultOf("busy", { status: 429 });
          }
          return resultOf('data: {"text":"ok"}\n\n');
        },
      },
      { retry: { maxAttempts: 3, baseDelayMs: 1 } },
    );
    expect(attempts).toBe(3);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "ok" }));
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("does not retry after the first event", async () => {
    let attempts = 0;
    const { outcome } = await run(
      {
        invoke: async () => {
          attempts += 1;
          return resultOf('data: {"text":"x"}\n\n', { status: 200 });
        },
      },
      { retry: { maxAttempts: 3, baseDelayMs: 1 } },
    );
    expect(attempts).toBe(1);
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("TC-H19 buildPayload throwing settles run-error without invoking transport", async () => {
    let invoked = false;
    const { events, outcome } = await run(
      {
        invoke: async () => {
          invoked = true;
          return resultOf("");
        },
      },
      {
        buildPayload: () => {
          throw new Error("payload bug");
        },
      },
    );
    expect(invoked).toBe(false);
    expect(types(events)).toEqual(["run-started", "run-error"]);
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("custom buildPayload output reaches the transport verbatim", async () => {
    let seen: unknown;
    await run(
      {
        invoke: async (request) => {
          seen = request.payload;
          return resultOf('data: {"text":"ok"}\n\n');
        },
      },
      { buildPayload: () => ({ custom: true }) },
    );
    expect(seen).toEqual({ custom: true });
  });

  it("abort destroys the invoke result exactly once", async () => {
    const controller = new AbortController();
    let destroys = 0;
    const gate = new Promise<void>(() => undefined);
    const body: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let first = true;
        return {
          async next(): Promise<IteratorResult<Uint8Array>> {
            if (first) {
              first = false;
              return { done: false, value: new TextEncoder().encode('data: {"text":"x"}\n\n') };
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
    const source = agentCoreSource({
      transport: {
        invoke: async () =>
          resultOf(body, {
            destroy: () => {
              destroys += 1;
            },
          }),
      },
      strandsTranslator: createFakeStrandsTranslator(),
    });
    const generator = source.run(input(), context(controller.signal)) as AsyncGenerator<
      CanonicalEvent,
      unknown
    >;
    const first = await generator.next();
    expect(first.done).toBe(false);
    controller.abort();
    await generator.return(undefined);
    expect(destroys).toBe(1);
  });

  it("consumer return destroys the body and tears down the downstream normalizer (ADR-049)", async () => {
    let destroys = 0;
    let translatorTornDown = false;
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
                value: new TextEncoder().encode(
                  `data: ${JSON.stringify({ type: "modelStreamUpdateEvent", event: { contentBlockDelta: { delta: { text: "x" } } } })}\n\n`,
                ),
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
    const fake = createFakeStrandsTranslator();
    const source = agentCoreSource({
      transport: {
        invoke: async () =>
          resultOf(body, {
            destroy: () => {
              destroys += 1;
            },
          }),
      },
      strandsTranslator: {
        isEvent: (value) => fake.isEvent(value),
        async *translate(events, options) {
          try {
            return yield* fake.translate(events, options);
          } finally {
            translatorTornDown = true;
          }
        },
      },
    });
    const generator = source.run(input(), context()) as AsyncGenerator<CanonicalEvent, unknown>;
    // Drive until the frame's text delta surfaces, so the translator
    // pump is definitely started and suspended awaiting more input.
    let sawDelta = false;
    for (let pull = 0; pull < 10 && !sawDelta; pull += 1) {
      const step = await generator.next();
      expect(step.done).toBe(false);
      sawDelta = step.done === false && step.value.type === "text-delta";
    }
    expect(sawDelta).toBe(true);
    await generator.return(undefined);
    // One macrotask flush: bounded teardown completes within it.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(destroys).toBe(1);
    expect(translatorTornDown).toBe(true);
  });

  it("session id derives from chatId and reaches the transport", async () => {
    let seenSession: string | undefined;
    await run({
      invoke: async (request) => {
        seenSession = request.sessionId;
        return resultOf('data: {"text":"ok"}\n\n');
      },
    });
    expect(seenSession).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$/);
  });

  it("runtimeUserId function derives from the run context request", async () => {
    let seenUser: string | undefined;
    const request = new Request("http://localhost/api/agent", {
      headers: { "x-user-id": "user-42" },
    });
    const ctx: RunContext = { ...context(), request };
    await run(
      {
        invoke: async (invokeRequest) => {
          seenUser = invokeRequest.runtimeUserId;
          return resultOf('data: {"text":"ok"}\n\n');
        },
      },
      {
        runtimeUserId: (_input, runContext) =>
          runContext.request?.headers.get("x-user-id") ?? undefined,
      },
      ctx,
    );
    expect(seenUser).toBe("user-42");
  });
});

describe("agentCoreSource branches", () => {
  it("parseEvent hook intercepts frames before normalization", async () => {
    const { events } = await run(
      { invoke: async () => resultOf('data: {"custom":true}\n\ndata: {"text":"after"}\n\n') },
      {
        parseEvent: (frame) =>
          frame.data.includes("custom")
            ? [
                {
                  type: "data",
                  name: "custom-thing",
                  data: { ok: true },
                  runId: "run-1",
                  sequence: 0,
                },
              ]
            : undefined,
      },
    );
    expect(events).toContainEqual(expect.objectContaining({ type: "data", name: "custom-thing" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "after" }));
  });

  it("strictEnvelopes surfaces unknown frames as run-error", async () => {
    const { events } = await run(
      { invoke: async () => resultOf('data: {"mystery":1}\n\n') },
      { strictEnvelopes: true },
    );
    expect(types(events).at(-1)).toBe("run-error");
  });

  it("retry exhaustion settles run-error after maxAttempts", async () => {
    let attempts = 0;
    const { events } = await run(
      {
        invoke: async () => {
          attempts += 1;
          return resultOf("busy", { status: 500 });
        },
      },
      { retry: { maxAttempts: 2, baseDelayMs: 1 } },
    );
    expect(attempts).toBe(2);
    expect(types(events)).toEqual(["run-started", "run-error"]);
  });

  it("non-retryable statuses do not retry", async () => {
    let attempts = 0;
    await run(
      {
        invoke: async () => {
          attempts += 1;
          return resultOf("bad request", { status: 400 });
        },
      },
      { retry: { maxAttempts: 3, baseDelayMs: 1 } },
    );
    expect(attempts).toBe(1);
  });

  it("abort during retry backoff settles aborted", async () => {
    const controller = new AbortController();
    const pending = run(
      { invoke: async () => resultOf("busy", { status: 500 }) },
      { retry: { maxAttempts: 5, baseDelayMs: 60_000 } },
      context(controller.signal),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    const { events, outcome } = await pending;
    expect(types(events)).toContain("run-aborted");
    expect(outcome).toMatchObject({ status: "aborted" });
  });

  it("JSON body holding a canonical event streams it", async () => {
    const body = JSON.stringify({
      type: "run-finished",
      finishReason: "stop",
      runId: "wire",
      sequence: 3,
    });
    const { events } = await run({
      invoke: async () => resultOf(body, { contentType: "application/json" }),
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "run-finished" }));
  });

  it("JSON array body becomes strands-response data", async () => {
    const { events } = await run({
      invoke: async () => resultOf("[1,2,3]", { contentType: "application/json" }),
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "data", name: "strands-response", data: [1, 2, 3] }),
    );
  });

  it("invalid JSON body under JSON content-type is run-error", async () => {
    const { events } = await run({
      invoke: async () => resultOf("{not json", { contentType: "application/json" }),
    });
    expect(types(events).at(-1)).toBe("run-error");
  });

  it("empty body settles run-error upstream-protocol (ADR-042)", async () => {
    const { events, outcome } = await run({ invoke: async () => resultOf("") });
    expect(types(events)).toEqual(["run-started", "run-error"]);
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("transport throwing synchronously settles run-error", async () => {
    const { events } = await run({
      invoke: () => {
        throw new Error("sync boom");
      },
    });
    expect(types(events)).toEqual(["run-started", "run-error"]);
  });

  it("runtimeUserId string option passes through", async () => {
    let seenUser: string | undefined;
    await run(
      {
        invoke: async (request) => {
          seenUser = request.runtimeUserId;
          return resultOf('data: {"text":"ok"}\n\n');
        },
      },
      { runtimeUserId: "static-user" },
    );
    expect(seenUser).toBe("static-user");
  });

  it("error status body is capped and included server-side", async () => {
    const { events } = await run({
      invoke: async () => resultOf("x".repeat(200_000), { status: 500 }),
    });
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.message.length).toBeLessThan(70_000);
    expect(error.error.statusCode).toBe(500);
  });

  it("unwrapped source without a translator fails loudly on Strands frames (ADR-037)", async () => {
    const sse =
      `data: ${JSON.stringify({ type: "modelStreamUpdateEvent", event: { type: "modelMessageStartEvent", role: "assistant" } })}\n\n` +
      `data: ${JSON.stringify({ type: "agentResultEvent", result: { stopReason: "endTurn" } })}\n\n`;
    const warnings: AdapterWarning[] = [];
    const source = agentCoreSource({
      transport: { invoke: async () => resultOf(sse) },
      strands: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    });
    const events: CanonicalEvent[] = [];
    const generator = source.run(input(), context()) as AsyncGenerator<CanonicalEvent, unknown>;
    let outcome: unknown;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        outcome = next.value;
        break;
      }
      events.push(next.value);
    }
    expect(types(events)).not.toContain("text-delta");
    const terminal = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(terminal.type).toBe("run-error");
    expect(terminal.error.code).toBe("configuration");
    expect(terminal.error.message).toContain("strandsTranslator");
    expect(outcome).toMatchObject({ status: "error" });
  });
});

describe("agentCoreSource B4 regressions (QA2-D26/D27/D28/D30/D46, QA1-D7)", () => {
  async function runWith(
    transport: AgentCoreTransport,
    runInput: CanonicalRunInput,
    options?: Partial<AgentCoreSourceOptions>,
    ctx?: RunContext,
  ): Promise<{ events: CanonicalEvent[]; warnings: AdapterWarning[]; outcome: unknown }> {
    const warnings: AdapterWarning[] = [];
    const source = agentCoreSource({
      transport,
      strandsTranslator: createFakeStrandsTranslator(),
      strands: {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
      ...options,
    });
    const events: CanonicalEvent[] = [];
    const generator = source.run(runInput, ctx ?? context()) as AsyncGenerator<
      CanonicalEvent,
      unknown
    >;
    let outcome: unknown;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        outcome = next.value;
        break;
      }
      events.push(next.value);
    }
    return { events, warnings, outcome };
  }

  it("pre-aborted signal settles run-aborted with zero transport invokes (ADR-039.4)", async () => {
    const controller = new AbortController();
    controller.abort();
    let invokes = 0;
    const { events, outcome } = await run(
      {
        invoke: async () => {
          invokes += 1;
          return resultOf("");
        },
      },
      undefined,
      context(controller.signal),
    );
    expect(invokes).toBe(0);
    expect(types(events)).toEqual(["run-started", "run-aborted"]);
    expect(outcome).toMatchObject({ status: "aborted" });
  });

  it("empty SSE body settles run-error upstream-protocol (QA1-D7)", async () => {
    const { events, outcome } = await run({ invoke: async () => resultOf("") });
    expect(types(events)).toEqual(["run-started", "run-error"]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.code).toBe("upstream-protocol");
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("invalid JSON body settles run-started + run-error (QA2-D27)", async () => {
    const { events } = await run({
      invoke: async () => resultOf("not json{", { contentType: "application/json" }),
    });
    expect(types(events)).toEqual(["run-started", "run-error"]);
  });

  it("strict-envelopes two-frame stream settles run-error without hanging (QA2-D4)", async () => {
    const sse = 'data: {"bogus":1}\n\ndata: {"text":"hello"}\n\n';
    const { events, outcome } = await run(
      { invoke: async () => resultOf(sse) },
      { strictEnvelopes: true },
    );
    expect(types(events)).toEqual(["run-started", "run-error"]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.code).toBe("upstream-protocol");
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("parseEvent terminal is re-stamped and ends the run once (QA2-D26)", async () => {
    const sse = 'data: {"custom":1}\n\ndata: {"text":"late"}\n\n';
    const { events, outcome } = await run(
      { invoke: async () => resultOf(sse) },
      {
        parseEvent: (frame) =>
          frame.data.includes("custom")
            ? {
                type: "run-finished",
                finishReason: "stop",
                runId: "foreign",
                sequence: 99,
              }
            : undefined,
      },
    );
    expect(types(events)).toEqual(["run-started", "run-finished"]);
    expect(events.map((event) => event.sequence)).toEqual([0, 1]);
    expect(events.every((event) => event.runId === "run-1")).toBe(true);
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("NDJSON line over the frame cap settles run-error (QA2-D30)", async () => {
    const { events } = await run(
      {
        invoke: async () =>
          resultOf('{"type":"text-delta","text":"way too long"}\n', {
            contentType: "application/x-ndjson",
          }),
      },
      { maxFrameBytes: 8 },
    );
    expect(types(events)).toEqual(["run-started", "run-error"]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.message).toContain("NDJSON frame exceeds");
  });

  it("retryable body failure before the first event retries (QA2-D46)", async () => {
    let attempts = 0;
    const failingBody: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        return {
          next: () =>
            Promise.reject(
              new UpstreamTransportError("AgentCore invocation failed.", { statusCode: 503 }),
            ),
        };
      },
    };
    const { events, outcome } = await run(
      {
        invoke: async () => {
          attempts += 1;
          return attempts === 1 ? resultOf(failingBody) : resultOf('data: {"text":"ok"}\n\n');
        },
      },
      { retry: { maxAttempts: 2, baseDelayMs: 1 } },
    );
    expect(attempts).toBe(2);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "ok" }));
    expect(outcome).toMatchObject({ status: "completed" });
  });

  it("503 retries and 402 does not (retryable set)", async () => {
    let attempts503 = 0;
    await run(
      {
        invoke: async () => {
          attempts503 += 1;
          return resultOf("busy", { status: 503, contentType: "text/plain" });
        },
      },
      { retry: { maxAttempts: 2, baseDelayMs: 1 } },
    );
    expect(attempts503).toBe(2);
    let attempts402 = 0;
    await run(
      {
        invoke: async () => {
          attempts402 += 1;
          return resultOf("payment", { status: 402, contentType: "text/plain" });
        },
      },
      { retry: { maxAttempts: 2, baseDelayMs: 1 } },
    );
    expect(attempts402).toBe(1);
  });

  it("context.warn wins the single warning sink (QA2-D28)", async () => {
    const contextWarnings: AdapterWarning[] = [];
    const { warnings } = await run(
      { invoke: async () => resultOf('data: {"totally":"unknown"}\n\n') },
      undefined,
      { ...context(), warn: (warning) => contextWarnings.push(warning) },
    );
    expect(contextWarnings.map((warning) => warning.code)).toContain("unknown-envelope");
    expect(warnings).toEqual([]);
  });

  it("sessionful history without chatId settles a configuration run-error", async () => {
    const noChat: CanonicalRunInput = {
      messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
      turn: { kind: "submit" },
    };
    const { events } = await runWith(
      { invoke: async () => resultOf('data: {"text":"x"}\n\n') },
      noChat,
      { payload: { history: "sessionful" } },
    );
    expect(types(events)).toEqual(["run-started", "run-error"]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.code).toBe("configuration");
  });

  it("server system prompt overriding client system messages warns (ADR-044)", async () => {
    const withSystem: CanonicalRunInput = {
      messages: [
        { id: "s1", role: "system", parts: [{ type: "text", text: "client rules" }] },
        { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ],
      systemPrompt: "server rules",
      turn: { kind: "submit" },
      chatId: "chat-1",
    };
    const { warnings } = await runWith(
      { invoke: async () => resultOf('data: {"text":"x"}\n\n') },
      withSystem,
    );
    expect(warnings.map((warning) => warning.code)).toContain("system-prompt-overridden");
  });

  it("factory rejects invalid retry and frame-cap options (QA2-D46)", () => {
    const transport: AgentCoreTransport = { invoke: async () => resultOf("") };
    expect(() => agentCoreSource({ transport, retry: { maxAttempts: 0 } })).toThrow(
      AdapterConfigurationError,
    );
    expect(() => agentCoreSource({ transport, retry: { maxAttempts: Number.NaN } })).toThrow(
      AdapterConfigurationError,
    );
    expect(() => agentCoreSource({ transport, retry: { baseDelayMs: 1.5 } })).toThrow(
      AdapterConfigurationError,
    );
    expect(() => agentCoreSource({ transport, maxFrameBytes: 0 })).toThrow(
      AdapterConfigurationError,
    );
  });

  it("abort mid-shorthand closes the text block before run-aborted (QA2-D27)", async () => {
    const controller = new AbortController();
    const hangingBody: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
        let sent = false;
        return {
          next(): Promise<IteratorResult<Uint8Array>> {
            if (!sent) {
              sent = true;
              return Promise.resolve({
                done: false,
                value: new TextEncoder().encode('data: {"text":"partial"}\n\n'),
              });
            }
            return new Promise<IteratorResult<Uint8Array>>(() => undefined);
          },
        };
      },
    };
    const consuming = run(
      { invoke: async () => resultOf(hangingBody) },
      undefined,
      context(controller.signal),
    );
    setTimeout(() => {
      controller.abort();
    }, 20);
    const { events, outcome } = await consuming;
    expect(types(events)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-aborted",
    ]);
    expect(outcome).toMatchObject({ status: "aborted" });
  });
});
