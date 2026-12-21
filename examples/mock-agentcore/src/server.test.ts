import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMockAgentCoreServer } from "./server.js";
import type { MockAgentCoreServer } from "./server.js";

const SESSION_ID = "chat-test-session-id-0123456789abcdef";

let mock: MockAgentCoreServer;
let baseUrl: string;

beforeAll(async () => {
  mock = createMockAgentCoreServer({ port: 0, frameDelayMs: 1 });
  const { url } = await mock.listen();
  baseUrl = url;
});

afterAll(async () => {
  await mock.close();
});

function invoke(body: unknown, headers?: Record<string, string>): Promise<Response> {
  return fetch(`${baseUrl}/invocations`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-amzn-bedrock-agentcore-runtime-session-id": SESSION_ID,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function payload(scenario: string, text = "hello"): Record<string, unknown> {
  return {
    version: 1,
    messages: [{ id: "u1", role: "user", parts: [{ type: "text", text }] }],
    prompt: text,
    sessionId: SESSION_ID,
    trigger: "submit-message",
    metadata: { scenario },
  };
}

describe("mock AgentCore server", () => {
  it("answers /ping Healthy", async () => {
    const response = await fetch(`${baseUrl}/ping`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "Healthy" });
  });

  it("rejects a short session id with 400", async () => {
    const response = await invoke(payload("text"), {
      "x-amzn-bedrock-agentcore-runtime-session-id": "short",
    });
    expect(response.status).toBe(400);
  });

  it("rejects a missing SSE accept header with 406", async () => {
    const response = await invoke(payload("text"), { accept: "application/json" });
    expect(response.status).toBe(406);
  });

  it("streams the text scenario as SSE Strands events", async () => {
    mock.reset();
    const response = await invoke(payload("text"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const body = await response.text();
    expect(body).toContain('"type":"beforeInvocationEvent"');
    expect(body).toContain('"type":"agentResultEvent"');
    expect(body).toContain("Hello");
    const requests = mock.log.filter((entry) => entry.kind === "request");
    expect(requests).toHaveLength(1);
    expect(mock.log.some((entry) => entry.kind === "complete")).toBe(true);
  });

  it("selects the scenario by keyword when metadata is absent", async () => {
    const response = await invoke({
      version: 1,
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "please calculate 2+2" }] },
      ],
      prompt: "please calculate 2+2",
      sessionId: SESSION_ID,
      trigger: "submit-message",
    });
    const body = await response.text();
    expect(body).toContain("tooluse_1");
    expect(body).toContain("The answer is 4.");
  });

  it("streams fragmented tool input for the tool scenario", async () => {
    const response = await invoke(payload("tool", "add 5+3"));
    const body = await response.text();
    expect(body).toContain("toolUseInputDelta");
    expect(body).toContain("The answer is 8.");
  });

  it("runs the approval two-turn flow with direct execution", async () => {
    const first = await invoke(payload("approval", "add 5+3"));
    const firstBody = await first.text();
    expect(firstBody).toContain("tool:tooluse_1:approval");
    expect(firstBody).toContain('"stopReason":"interrupt"');

    const resume = {
      ...payload("approval", "add 5+3"),
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-call",
              toolCallId: "tooluse_1",
              toolName: "calculator",
              input: { a: 5, b: 3 },
              approval: { approvalId: "tool:tooluse_1:approval", status: "approved" },
            },
          ],
        },
      ],
      interruptResponses: [
        {
          interruptResponse: {
            interruptId: "tool:tooluse_1:approval",
            response: { approved: true },
          },
        },
      ],
    };
    const second = await invoke(resume);
    const secondBody = await second.text();
    expect(secondBody).toContain('"type":"toolResultEvent"');
    expect(secondBody).toContain("The answer is 8.");
  });

  it("denied approval resume carries the shared denied text (no period)", async () => {
    const resume = {
      ...payload("approval", "add 5+3"),
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-call",
              toolCallId: "tooluse_1",
              toolName: "calculator",
              input: { a: 5, b: 3 },
              approval: { approvalId: "tool:tooluse_1:approval", status: "denied" },
            },
          ],
        },
      ],
      interruptResponses: [
        {
          interruptResponse: {
            interruptId: "tool:tooluse_1:approval",
            response: { approved: false },
          },
        },
      ],
    };
    const response = await invoke(resume);
    const body = await response.text();
    // Exact match required: the dialect maps only this text to
    // `tool-output-denied`; a trailing period would render as an
    // ordinary tool error.
    expect(body).toContain('"text":"Tool execution denied by user"');
    expect(body).not.toContain("Tool execution denied by user.");
    expect(body).toContain("Understood — I will not run the calculator.");
  });

  it("rejects oversized request bodies with 413", async () => {
    const capped = createMockAgentCoreServer({ port: 0, maxBodyBytes: 64 });
    const { url } = await capped.listen();
    try {
      const response = await fetch(`${url}/invocations`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          "x-amzn-bedrock-agentcore-runtime-session-id": SESSION_ID,
        },
        body: JSON.stringify(payload("text", "x".repeat(200))),
      });
      expect(response.status).toBe(413);
    } finally {
      await capped.close();
    }
  });

  it("emits the legacy WireEvent frames verbatim", async () => {
    const response = await invoke(payload("legacy-wire"));
    const body = await response.text();
    expect(body).toContain('{"type":"text-delta","text":"Let me check. "}');
    expect(body).toContain('{"data":{"type":"tool-input-delta"');
    expect(body).toContain('{"type":"done","stopReason":"endTurn"}');
  });

  it("returns 424 for the pre-stream-error scenario", async () => {
    const response = await invoke(payload("pre-stream-error"));
    expect(response.status).toBe(424);
  });

  it("emits an event: error frame mid-stream for mid-stream-error", async () => {
    const response = await invoke(payload("mid-stream-error"));
    const body = await response.text();
    expect(body).toContain("Partial");
    expect(body).toContain("event: error");
  });

  it("records client disconnects on the slow scenario", async () => {
    mock.reset();
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/invocations`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-amzn-bedrock-agentcore-runtime-session-id": SESSION_ID,
      },
      body: JSON.stringify(payload("slow")),
      signal: controller.signal,
    });
    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    await reader?.read();
    controller.abort();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    const disconnects = mock.log.filter((entry) => entry.kind === "disconnect");
    expect(disconnects.length).toBeGreaterThanOrEqual(1);
  });

  it("serves the request log over /__log and clears it on /__reset", async () => {
    await invoke(payload("text"));
    const logResponse = await fetch(`${baseUrl}/__log`);
    const logBody = (await logResponse.json()) as { entries: unknown[] };
    expect(logBody.entries.length).toBeGreaterThan(0);
    await fetch(`${baseUrl}/__reset`, { method: "POST" });
    const cleared = (await (await fetch(`${baseUrl}/__log`)).json()) as { entries: unknown[] };
    expect(cleared.entries).toEqual([]);
  });
});
