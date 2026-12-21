import { describe, expect, it } from "vitest";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { strandsMessagesToCanonical } from "./messages-out.js";
import { strandsEventSource } from "./source.js";
import { streamOf } from "../test-utils/strands-events.js";

describe("message metadata branches", () => {
  it("canonical metadata becomes Strands metadata.custom", () => {
    const { messages } = canonicalToStrandsMessages([
      { role: "user", parts: [{ type: "text", text: "hi" }], metadata: { trace: "abc" } },
    ]);
    expect(messages[0]?.metadata).toEqual({ custom: { trace: "abc" } });
  });

  it("trackingId becomes the canonical message id", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "user",
        content: [{ text: "hi" }],
        trackingId: "123e4567-e89b-12d3-a456-426614174000",
      },
    ]);
    expect(messages[0]?.id).toBe("123e4567-e89b-12d3-a456-426614174000");
  });

  it("strandsEventSource accepts a plain async iterable", async () => {
    const source = strandsEventSource(
      streamOf([
        {
          type: "agentResultEvent",
          result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
        },
      ]),
    );
    const types: string[] = [];
    for await (const event of source.run(
      {
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        turn: { kind: "submit" },
      },
      { runId: "run-1", signal: new AbortController().signal, generateId: () => "msg-1" },
    )) {
      types.push(event.type);
    }
    expect(types).toEqual(["run-started", "step-started", "step-finished", "run-finished"]);
  });

  it("denied results use the standard denial text", () => {
    const { messages } = canonicalToStrandsMessages([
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
            status: "denied",
            content: [],
            errorText: "not allowed",
          },
        ],
      },
    ]);
    expect(messages[1]?.content).toEqual([
      {
        toolResult: {
          toolUseId: "t1",
          status: "error",
          content: [{ text: "Tool execution denied by user: not allowed" }],
        },
      },
    ]);
  });
});
