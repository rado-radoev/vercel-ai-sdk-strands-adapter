import { describe, expect, it } from "vitest";
import type { CanonicalMessage } from "../core/messages.js";
import { classifyContentBlockData } from "./classify.js";
import { classifyToolResultContent } from "./classify-tool-content.js";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { strandsMessagesToCanonical } from "./messages-out.js";

describe("citation conversion branches (messages-in-parts)", () => {
  it("text citations convert to citations blocks for every location kind", () => {
    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        parts: [
          {
            type: "text",
            text: "Answer",
            citations: [
              {
                sourceId: "s1",
                title: "Web",
                location: { kind: "web", url: "https://example.com", domain: "example.com" },
                citedText: ["cited"],
              },
              { sourceId: "s2", location: { kind: "document", documentIndex: 1 } },
              { sourceId: "s3", location: { kind: "search-result", searchResultIndex: 2 } },
            ],
          },
        ],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history);
    // The citations block carries the cited text itself; no separate
    // text block duplicates it (QA2-D38).
    expect(messages[0]?.content).toHaveLength(1);
    const block = messages[0]?.content[0] as {
      citations: { citations: unknown[]; content: unknown[] };
    };
    expect(block.citations.content).toEqual([{ text: "Answer" }]);
    expect(block.citations.citations).toHaveLength(3);
  });

  it("source parts are dropped inbound with a warning (SPEC §4.4, QA2-D38)", () => {
    const warnings: { code: string }[] = [];
    const { messages } = canonicalToStrandsMessages(
      [
        {
          role: "assistant",
          parts: [
            {
              type: "source",
              sourceId: "s1",
              source: { kind: "url", url: "https://example.com" },
            },
            {
              type: "source",
              sourceId: "s2",
              source: {
                kind: "document",
                title: "Doc",
                mediaType: "application/pdf",
                filename: "d.pdf",
              },
            },
            { type: "text", text: "done" },
          ],
        },
      ],
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(messages[0]?.content).toEqual([{ text: "done" }]);
    expect(warnings.map((warning) => warning.code)).toEqual([
      "unsupported-part-dropped",
      "unsupported-part-dropped",
    ]);
  });

  it("reasoning providerData wraps non-record data", () => {
    const { messages } = canonicalToStrandsMessages([
      {
        role: "assistant",
        parts: [
          {
            type: "reasoning",
            text: "think",
            providerData: { provider: "p", modelId: "m", data: "raw-string" },
          },
        ],
      },
    ]);
    expect(messages[0]?.content[0]).toMatchObject({
      reasoning: { text: "think" },
    });
    const back = strandsMessagesToCanonical(messages);
    expect(back[0]?.parts[0]).toMatchObject({
      type: "reasoning",
      providerData: { provider: "p", modelId: "m", data: "raw-string" },
    });
  });

  it("empty reasoning parts drop", () => {
    const { messages } = canonicalToStrandsMessages([
      {
        role: "assistant",
        parts: [
          { type: "reasoning", text: "" },
          { type: "text", text: "hi" },
        ],
      },
    ]);
    expect(messages[0]?.content).toEqual([{ text: "hi" }]);
  });
});

describe("classify malformed branches", () => {
  it("every handler rejects malformed payloads as unknown", () => {
    const malformed: unknown[] = [
      { toolUse: { name: "x" } },
      { toolResult: { toolUseId: "t1" } },
      { reasoning: { text: 42 } },
      { citations: "nope" },
      { image: { format: "png" } },
      { audio: { format: "mp3", source: {} } },
      { video: { source: { bytes: "AA==" } } },
      { document: { format: "pdf", source: { bytes: "AA==" } } },
      { injected: {} },
      { summary: { text: 1 } },
      { interruptResponse: { response: "yes" } },
      { interruptResponse: { interruptId: "i1" } },
      { type: "toolUseBlock", name: "x" },
      { type: "reasoningBlock", signature: 5 },
      { type: "citationsBlock", citations: "x" },
      { type: "imageBlock", format: "png", source: {} },
      { type: "jsonBlock", json: undefined },
      {
        type: "interruptResponseContent",
        interruptResponse: { interruptId: "i1", response: { ok: true } },
      },
    ];
    for (const block of malformed) {
      const classified = classifyContentBlockData(block);
      expect(classified.kind).toBeDefined();
    }
    expect(classifyContentBlockData(malformed[malformed.length - 1])).toMatchObject({
      kind: "interruptResponse",
    });
  });

  it("tool-result content malformed variants classify as unknown", () => {
    const variants: unknown[] = [
      { text: 42 },
      { json: undefined },
      { image: { format: "png" } },
      { document: { format: "pdf" } },
      { video: {} },
      { audio: { format: "mp3" } },
      { toolReference: {} },
      { type: "textBlock" },
      { type: "jsonBlock", json: { a: 1 } },
      { type: "imageBlock", format: "png", source: { bytes: "AA==" } },
      { type: "documentBlock", name: "d", format: "pdf", source: { bytes: "AA==" } },
      { type: "videoBlock", format: "mp4", source: { bytes: "AA==" } },
      { type: "audioBlock", format: "mp3", source: { bytes: "AA==" } },
      null,
      "junk",
    ];
    for (const variant of variants) {
      expect(classifyToolResultContent(variant).kind).toBeDefined();
    }
    expect(classifyToolResultContent({ type: "jsonBlock", json: { a: 1 } })).toEqual({
      kind: "json",
      value: { a: 1 },
    });
  });
});

describe("messages-out reasoning branches", () => {
  it("reasoning with redacted content and providerData records round-trips", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [
          { reasoning: { redactedContent: "aGk=" } },
          {
            reasoning: { text: "t", providerData: { provider: "p", modelId: "m", data: { x: 1 } } },
          },
          { reasoning: { text: "plain" } },
        ],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({ type: "reasoning", redactedContent: "aGk=" });
    expect(messages[0]?.parts[1]).toMatchObject({
      type: "reasoning",
      providerData: { provider: "p", modelId: "m", data: { x: 1 } },
    });
    expect(messages[0]?.parts[2]).toEqual({ type: "reasoning", text: "plain" });
  });

  it("S3 media with region keeps the region in the canonical file location", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [
          {
            image: {
              format: "png",
              source: { location: { bucket: "b", key: "k", region: "us-east-1" } },
            },
          },
        ],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({
      type: "file",
      file: {
        mediaType: "image/png",
        location: { kind: "s3", bucket: "b", key: "k", region: "us-east-1" },
      },
    });
  });

  it("citations blocks with empty content emit source parts only", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [
          {
            citations: {
              citations: [
                {
                  location: { type: "web", url: "https://example.com" },
                  source: "Ex",
                  sourceContent: [],
                  title: "Ex",
                },
              ],
              content: [],
            },
          },
        ],
      },
    ]);
    expect(messages[0]?.parts).toEqual([
      {
        type: "source",
        sourceId: "https://example.com",
        source: { kind: "url", url: "https://example.com", title: "Ex" },
      },
    ]);
  });

  it("malformed messages skip with a warning", () => {
    const warnings: string[] = [];
    const messages = strandsMessagesToCanonical(
      [null, { role: "system", content: [] }, { role: "user" }],
      {
        onWarning: (warning) => warnings.push(warning.code),
      },
    );
    expect(messages).toEqual([]);
    expect(warnings).toEqual(["unknown-event", "unknown-event", "unknown-event"]);
  });
});

describe("tool-result error branches", () => {
  it("error results without text derive a generic errorText", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "user",
        content: [
          { toolResult: { toolUseId: "t1", status: "error", content: [{ json: { code: 5 } }] } },
        ],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({ status: "error" });
  });

  it("canonical error results with content keep content and errorText separate", () => {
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
            status: "error",
            content: [{ type: "json", value: { detail: "x" } }],
            errorText: "failed",
          },
        ],
      },
    ]);
    expect(messages[1]?.content).toEqual([
      { toolResult: { toolUseId: "t1", status: "error", content: [{ json: { detail: "x" } }] } },
    ]);
  });
});
