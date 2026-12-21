import { describe, expect, it } from "vitest";

import { collect } from "./collect.js";
import { mockAgentCoreTransport } from "./mock-transport.js";
import type { MockAgentCoreInvokeRequest } from "./mock-transport.js";
import { parseSseFixture } from "./sse-fixture.js";

function makeRequest(signal?: AbortSignal): MockAgentCoreInvokeRequest {
  return {
    payload: { version: 1, prompt: "hi" },
    sessionId: "chat-test-session-id-0123456789",
    signal: signal ?? new AbortController().signal,
  };
}

async function readBodyText(body: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks = await collect(body);
  const decoder = new TextDecoder();
  return chunks.map((chunk) => decoder.decode(chunk)).join("");
}

describe("mockAgentCoreTransport", () => {
  it("streams the scenario as SSE frames and records the request", async () => {
    const transport = mockAgentCoreTransport("tool");
    const request = makeRequest();
    const result = await transport.invoke(request);
    expect(result.status).toBe(200);
    expect(result.contentType).toBe("text/event-stream");
    expect(result.sessionId).toBe(request.sessionId);
    const frames = parseSseFixture(await readBodyText(result.body));
    expect(frames.length).toBeGreaterThan(10);
    const first = JSON.parse(frames[0]?.data ?? "{}") as { type?: string };
    expect(first.type).toBe("beforeInvocationEvent");
    expect(transport.requests).toEqual([request]);
  });

  it("appends an event: error frame in the error scenario", async () => {
    const transport = mockAgentCoreTransport("error");
    const result = await transport.invoke(makeRequest());
    const frames = parseSseFixture(await readBodyText(result.body));
    const last = frames.at(-1);
    expect(last?.event).toBe("error");
    expect(last?.data).toContain("boom");
  });

  it("returns a plain-text body for failure statuses", async () => {
    const transport = mockAgentCoreTransport("text", { status: 424 });
    const result = await transport.invoke(makeRequest());
    expect(result.status).toBe(424);
    await expect(readBodyText(result.body)).resolves.toBe("mock failure");
  });

  it("streams explicit frames when provided", async () => {
    const transport = mockAgentCoreTransport("text", {
      frames: [{ data: '{"type":"custom"}' }],
    });
    const result = await transport.invoke(makeRequest());
    const frames = parseSseFixture(await readBodyText(result.body));
    expect(frames).toEqual([{ data: '{"type":"custom"}' }]);
  });

  it("stops streaming when the request signal aborts", async () => {
    const controller = new AbortController();
    const transport = mockAgentCoreTransport("slow", { delayMs: 5 });
    const result = await transport.invoke(makeRequest(controller.signal));
    const chunks: Uint8Array[] = [];
    for await (const chunk of result.body) {
      chunks.push(chunk);
      controller.abort();
    }
    expect(chunks).toHaveLength(1);
  });

  it("reports destroy calls", async () => {
    const transport = mockAgentCoreTransport("text");
    const result = await transport.invoke(makeRequest());
    expect(transport.destroyed).toBe(false);
    result.destroy?.();
    expect(transport.destroyed).toBe(true);
  });
});
