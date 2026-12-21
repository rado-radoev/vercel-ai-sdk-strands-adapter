/**
 * `parseChatRequest` + `classifyTurn` tests (SPEC §7.3).
 */

import type { ToolSet, UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { AdapterInputError } from "../core/errors.js";
import { parseChatRequest } from "./request.js";
import { classifyTurn } from "./turn.js";

function chatRequest(body: unknown, headers?: Record<string, string>): Request {
  return new Request("http://localhost/api/agent", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const userTurn = {
  id: "chat-1",
  messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
  trigger: "submit-message",
};

describe("parseChatRequest", () => {
  it("parses a standard useChat body", async () => {
    const parsed = await parseChatRequest(chatRequest(userTurn));
    expect(parsed.chatId).toBe("chat-1");
    expect(parsed.trigger).toBe("submit-message");
    expect(parsed.messages).toHaveLength(1);
    expect(parsed.turn).toEqual({ kind: "submit" });
    expect(parsed.extra).toEqual({});
  });

  it("preserves unknown extra fields and classifies regenerate", async () => {
    const parsed = await parseChatRequest(
      chatRequest({
        ...userTurn,
        trigger: "regenerate-message",
        messageId: "a1",
        sessionId: "s1",
        metadata: { tenant: "acme" },
      }),
    );
    expect(parsed.trigger).toBe("regenerate-message");
    expect(parsed.messageId).toBe("a1");
    expect(parsed.turn).toEqual({ kind: "regenerate", messageId: "a1" });
    expect(parsed.extra).toEqual({ sessionId: "s1", metadata: { tenant: "acme" } });
  });

  it("rejects non-JSON content types with 415", async () => {
    const request = chatRequest(userTurn, { "content-type": "text/plain" });
    await expect(parseChatRequest(request)).rejects.toMatchObject({
      code: "invalid-input",
      statusCode: 415,
    });
  });

  it("rejects oversized bodies with 413", async () => {
    const request = chatRequest(userTurn);
    await expect(parseChatRequest(request, { maxBodyBytes: 10 })).rejects.toMatchObject({
      code: "invalid-input",
      statusCode: 413,
    });
  });

  it("rejects malformed JSON with 400", async () => {
    await expect(parseChatRequest(chatRequest("{not json"))).rejects.toMatchObject({
      code: "invalid-input",
      statusCode: 400,
    });
  });

  it("rejects structurally invalid messages with issues", async () => {
    let error: unknown;
    try {
      await parseChatRequest(
        chatRequest({ id: "c", messages: [{ id: "u1", role: "user" }], trigger: "submit-message" }),
      );
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(AdapterInputError);
    expect((error as AdapterInputError).issues?.length).toBeGreaterThan(0);
  });

  it("rejects a missing messages array", async () => {
    await expect(
      parseChatRequest(chatRequest({ id: "c", trigger: "submit-message" })),
    ).rejects.toBeInstanceOf(AdapterInputError);
  });

  it("runs validateUIMessages when tools are provided", async () => {
    const invalid = {
      id: "c",
      messages: [
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calculator",
              toolCallId: "t1",
              state: "output-available",
              input: { a: "not-a-number" },
              output: "8",
            },
          ],
        },
      ],
      trigger: "submit-message",
    };
    const tools: ToolSet = {
      calculator: {
        inputSchema: {
          "~standard": {
            version: 1,
            vendor: "test",
            validate: (value: unknown) => {
              const record: { a?: unknown } =
                typeof value === "object" && value !== null ? value : {};
              return typeof record.a === "number"
                ? { value }
                : { issues: [{ message: "a must be a number" }] };
            },
          },
        },
      },
    };
    await expect(parseChatRequest(chatRequest(invalid), { tools })).rejects.toBeInstanceOf(
      AdapterInputError,
    );
    // Without tools, structural validation alone accepts the shape.
    await expect(parseChatRequest(chatRequest(invalid))).resolves.toBeDefined();
  });
});

describe("classifyTurn", () => {
  it("classifies submit for a trailing user message", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ] as UIMessage[];
    expect(classifyTurn(messages, "submit-message")).toEqual({ kind: "submit" });
  });

  it("classifies regenerate from the trigger", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ] as UIMessage[];
    expect(classifyTurn(messages, "regenerate-message")).toEqual({ kind: "regenerate" });
  });

  it("classifies tool-continuation for a completed client tool call", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-weather",
            toolCallId: "t1",
            state: "output-available",
            input: { city: "SD" },
            output: "sunny",
          },
        ],
      },
    ] as unknown as UIMessage[];
    expect(classifyTurn(messages, "submit-message")).toEqual({
      kind: "tool-continuation",
      toolCallIds: ["t1"],
    });
  });

  it("classifies approval-continuation for approval-responded parts", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "approval-responded",
            input: {},
            approval: { id: "ap-1", approved: true },
          },
        ],
      },
    ] as unknown as UIMessage[];
    expect(classifyTurn(messages, "submit-message")).toEqual({
      kind: "approval-continuation",
      approvalIds: ["ap-1"],
    });
  });

  it("classifies interrupt-resume for interrupt + response data parts", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "data-strands-interrupt", id: "int-1", data: { interruptId: "int-1" } }],
      },
      {
        id: "u2",
        role: "user",
        parts: [
          {
            type: "data-strands-interrupt-response",
            data: { interruptId: "int-1", response: "yes" },
          },
        ],
      },
    ] as unknown as UIMessage[];
    expect(classifyTurn(messages, "submit-message")).toEqual({
      kind: "interrupt-resume",
      interruptIds: ["int-1"],
    });
  });
});
