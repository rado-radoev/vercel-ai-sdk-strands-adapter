import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  blockStop,
  bmc,
  cbe,
  collectCanonical,
  mme,
  msgStart,
  msgStop,
  reasoningDelta,
  textBlock,
  textDelta,
  toolDelta,
  toolResult,
  toolStart,
  toolUseBlock,
  tre,
} from "../test-utils/strands-events.js";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { strandsMessagesToCanonical } from "./messages-out.js";
import { strandsAgentSource } from "./source.js";
import type { RunContext } from "../core/ports.js";

describe("tool-result conversion branches", () => {
  it("S3 media in tool results becomes a location-bearing file part", () => {
    const warnings: { code: string }[] = [];
    const messages = strandsMessagesToCanonical(
      [
        {
          role: "user",
          content: [
            {
              toolResult: {
                toolUseId: "t1",
                status: "success",
                content: [
                  {
                    image: {
                      format: "png",
                      source: { location: { bucket: "b", key: "k", region: "eu-west-1" } },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(messages[0]?.parts[0]).toMatchObject({
      content: [
        {
          type: "file",
          file: {
            mediaType: "image/png",
            location: { kind: "s3", bucket: "b", key: "k", region: "eu-west-1" },
          },
        },
      ],
    });
    expect(warnings).toEqual([]);
  });

  it("tool results with json and document content convert", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "user",
        content: [
          {
            toolResult: {
              toolUseId: "t1",
              status: "success",
              content: [
                { json: [1, 2] },
                { document: { name: "d.pdf", format: "pdf", source: { bytes: "AA==" } } },
                { toolReference: { name: "calc" } },
              ],
            },
          },
        ],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({
      content: [
        { type: "json", value: [1, 2] },
        { type: "file", file: { mediaType: "application/pdf", filename: "d.pdf" } },
        { type: "json", value: { toolReference: { name: "calc" } } },
      ],
    });
  });

  it("canonical tool results with file content convert to media blocks", () => {
    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} }],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "success",
            content: [
              {
                type: "file",
                file: { mediaType: "application/pdf", data: "AA==", filename: "d.pdf" },
              },
            ],
          },
        ],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history);
    expect(messages[1]?.content).toEqual([
      {
        toolResult: {
          toolUseId: "t1",
          status: "success",
          content: [{ document: { name: "d", format: "pdf", source: { bytes: "AA==" } } }],
        },
      },
    ]);
  });
});

describe("media format tables", () => {
  it("maps every image/document format both ways", () => {
    const formats: [string, string][] = [
      ["image/png", "png"],
      ["image/gif", "gif"],
      ["image/webp", "webp"],
      ["application/pdf", "pdf"],
      ["text/csv", "csv"],
      ["text/html", "html"],
      ["text/markdown", "md"],
      ["application/json", "json"],
      ["application/xml", "xml"],
    ];
    for (const [mediaType, format] of formats) {
      const { messages } = canonicalToStrandsMessages([
        { role: "user", parts: [{ type: "file", file: { mediaType, data: "AA==" } }] },
      ]);
      const block = messages[0]?.content[0] as Record<string, { format: string }>;
      const inner = Object.values(block)[0];
      expect(inner?.format).toBe(format);
      const back = strandsMessagesToCanonical(messages);
      expect(back[0]?.parts[0]).toMatchObject({ type: "file", file: { mediaType } });
    }
  });
});

describe("text block reconciliation branches", () => {
  it("assembled text mismatch warns; streamed deltas win", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Helo"),
      blockStop,
      cbe(textBlock("Hello")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hello")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hello")]) }),
    ]);
    const deltas = events.filter(
      (event): event is Extract<CanonicalEvent, { type: "text-delta" }> =>
        event.type === "text-delta",
    );
    expect(deltas.map((event) => event.delta)).toEqual(["Helo"]);
    expect(warnings.map((warning) => warning.code)).toContain("assembled-text-mismatch");
  });

  it("empty text blocks emit nothing", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      blockStop,
      cbe(textBlock("")),
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(events.filter((event) => event.type === "text-start")).toHaveLength(1);
  });

  it("reasoning signature-only deltas emit start/end with signature", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      reasoningDelta({ signature: "sig-1" }),
      blockStop,
      cbe({ reasoning: { signature: "sig-1" } }),
      blockStart(),
      textDelta("Done"),
      blockStop,
      cbe(textBlock("Done")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Done")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Done")]) }),
    ]);
    const end = events.find((event) => event.type === "reasoning-end");
    expect(end).toMatchObject({ signature: "sig-1" });
  });

  it("anonymous blocks resolve by delta kind (reasoning first)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      reasoningDelta({ text: "think" }),
      blockStop,
      cbe({ reasoning: { text: "think" } }),
      blockStart(),
      textDelta("answer"),
      blockStop,
      cbe(textBlock("answer")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("answer")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("answer")]) }),
    ]);
    expect(events.map((event) => event.type)).toContain("reasoning-start");
    expect(events.map((event) => event.type)).toContain("text-start");
  });
});

describe("usage and step branches", () => {
  it("run usage omits fields missing from any step", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("calculator", "tooluse_1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("calculator", "tooluse_1", {})),
      {
        type: "modelStreamUpdateEvent",
        event: {
          type: "modelMetadataEvent",
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cacheReadInputTokens: 3 },
        },
      },
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      tre(toolResult("tooluse_1", "success", [{ text: "8" }])),
      bmc,
      msgStart,
      blockStart(),
      textDelta("Done"),
      blockStop,
      cbe(textBlock("Done")),
      {
        type: "modelStreamUpdateEvent",
        event: {
          type: "modelMetadataEvent",
          usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
        },
      },
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Done")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Done")]) }),
    ]);
    const finished = events[events.length - 1];
    expect(finished).toMatchObject({
      type: "run-finished",
      usage: { inputTokens: 15, outputTokens: 7, totalTokens: 22 },
    });
    if (finished?.type === "run-finished") {
      expect(finished.usage?.cacheReadInputTokens).toBeUndefined();
    }
  });

  it("usage falls back to message metadata when no metadata event arrives", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme({
        role: "assistant",
        content: [{ text: "Hi" }],
        metadata: { usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
      }),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
    });
  });
});

describe("source failure branches", () => {
  const context: RunContext = {
    runId: "run-1",
    signal: new AbortController().signal,
    generateId: () => "msg-1",
  };

  it("agent.stream throwing synchronously settles as run-error after run-started", async () => {
    const source = strandsAgentSource({
      createAgent: () => ({
        stream: () => {
          throw new Error("agent exploded");
        },
      }),
    });
    const events = [];
    for await (const event of source.run(
      {
        messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
        turn: { kind: "submit" },
      },
      context,
    )) {
      events.push(event);
    }
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
  });

  it("invokeTool returning a malformed result settles as an error result", async () => {
    const source = strandsAgentSource({
      createAgent: () => ({
        stream: async function* () {
          yield {
            type: "agentResultEvent",
            result: { stopReason: "endTurn", lastMessage: { role: "assistant", content: [] } },
          };
        },
        invokeTool: async () =>
          JSON.parse('{"nope":true}') as { toolUseId: string; status: "success"; content: [] },
      }),
    });
    const events = [];
    for await (const event of source.run(
      {
        messages: [
          {
            role: "assistant",
            parts: [
              {
                type: "tool-call",
                toolCallId: "t1",
                toolName: "calc",
                input: {},
                approval: { approvalId: "tool:t1:approval", status: "approved" },
              },
            ],
          },
        ],
        turn: { kind: "submit" },
      },
      context,
    )) {
      events.push(event);
    }
    expect(events.some((event) => event.type === "tool-output-error")).toBe(true);
  });
});
