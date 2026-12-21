import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import {
  are,
  assistantMsg,
  blockStart,
  bmc,
  cbe,
  collectCanonical,
  mme,
  msgStart,
  msgStop,
  amc,
  textDelta,
} from "../test-utils/strands-events.js";
import { classifyContentBlockData } from "./classify.js";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { strandsMessagesToCanonical } from "./messages-out.js";

const throwMarker = (name: string, message: string, extras?: Record<string, unknown>): unknown => ({
  __throw: { name, message, ...extras },
});

describe("assembled media events (media-events)", () => {
  it("emits file events for assembled image/document/video blocks", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      cbe({ image: { format: "png", source: { bytes: "AQID" } } }),
      cbe({ document: { name: "doc.pdf", format: "pdf", source: { bytes: "JVBERg==" } } }),
      cbe({ video: { format: "mp4", source: { bytes: "AAAA" } } }),
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const files = events.filter((event) => event.type === "file");
    expect(files).toHaveLength(3);
    expect(files[0]).toMatchObject({ file: { mediaType: "image/png", data: "AQID" } });
    expect(files[1]).toMatchObject({ file: { mediaType: "application/pdf", filename: "doc.pdf" } });
    expect(files[2]).toMatchObject({ file: { mediaType: "video/mp4", data: "AAAA" } });
  });

  it("emits a location-bearing file event for S3 media with a known format", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      cbe({
        image: {
          format: "png",
          source: { location: { bucket: "b", key: "k", region: "us-east-1" } },
        },
      }),
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const file = events.find((event) => event.type === "file");
    expect(file).toMatchObject({
      file: {
        mediaType: "image/png",
        location: { kind: "s3", bucket: "b", key: "k", region: "us-east-1" },
      },
    });
    expect(events.some((event) => event.type === "data")).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("degrades S3 media with an unknown format to strands-file-location data", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      cbe({ image: { format: "xyz", source: { location: { bucket: "b", key: "k" } } } }),
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "file")).toBe(false);
    const data = events.find((event) => event.type === "data");
    expect(data).toMatchObject({
      name: "strands-file-location",
      transient: false,
      data: { bucket: "b", key: "k", format: "xyz" },
    });
    // No media type is invented for the unknown format.
    expect(JSON.stringify(data)).not.toContain("mediaType");
    expect(warnings.map((warning) => warning.code)).toEqual(["unsupported-media-dropped"]);
  });

  it("unknown-format inline media is ignored with an unknown-event warning", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      cbe({ image: { format: "xyz", source: { bytes: "AQID" } } }),
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "file" || event.type === "data")).toBe(false);
    expect(warnings.map((warning) => warning.code)).toEqual(["unknown-event"]);
  });

  it("media in the assembled message (no CBE) still emits file events", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      msgStop("endTurn"),
      mme(assistantMsg([{ image: { format: "gif", source: { bytes: "R0lG" } } }])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "file")).toBe(true);
  });
});

describe("thrown error classification (throw-classify)", () => {
  it("MaxTokensError-shaped throws finish with length and retain partial text", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Partial"),
      throwMarker("MaxTokensError", "too long", {
        partialMessage: { role: "assistant", content: [{ text: "Partial" }] },
      }),
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "length",
    });
    expect(events.some((event) => event.type === "text-delta")).toBe(true);
    expect(events.some((event) => event.type === "text-end")).toBe(true);
  });

  it("a bare MaxTokensError name without partialMessage does not hijack the finish (QA2-D49)", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Partial"),
      throwMarker("MaxTokensError", "too long"),
    ]);
    const terminal = events[events.length - 1];
    expect(terminal?.type).toBe("run-error");
    if (terminal?.type === "run-error") {
      expect(terminal.error.code).toBe("upstream-transport");
    }
    // Partial content is still flushed before the error.
    expect(events.some((event) => event.type === "text-end")).toBe(true);
  });

  it("InterruptError-shaped throws finish interrupted", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      throwMarker("InterruptError", "paused"),
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "run-finished",
      finishReason: "interrupted",
    });
  });

  it("abort-shaped throws settle as run-aborted", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      throwMarker("AbortError", "aborted"),
    ]);
    expect(events[events.length - 1]?.type).toBe("run-aborted");
  });

  it("validation throws are upstream-protocol; generic throws are transport", async () => {
    const validation = await collectCanonical([
      bmc,
      msgStart,
      throwMarker("ValidationException", "bad"),
    ]);
    expect(validation.events[validation.events.length - 1]).toMatchObject({
      type: "run-error",
      error: { code: "upstream-protocol" },
    });
    const generic = await collectCanonical([bmc, msgStart, throwMarker("Error", "socket closed")]);
    expect(generic.events[generic.events.length - 1]).toMatchObject({
      type: "run-error",
      error: { code: "upstream-transport" },
    });
  });

  it("non-Error throws settle as transport errors", async () => {
    async function* bad(): AsyncGenerator<unknown, void, undefined> {
      yield { type: "beforeModelCallEvent" };
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- exercising non-Error throw classification
      throw "string failure";
    }
    const events: CanonicalEvent[] = [];
    const { strandsEventsToCanonical } = await import("./events.js");
    for await (const event of strandsEventsToCanonical(bad(), {
      runId: "run-1",
      messageId: "msg-1",
    })) {
      events.push(event);
    }
    expect(events[events.length - 1]).toMatchObject({
      type: "run-error",
      error: { code: "upstream-transport" },
    });
  });
});

describe("message part conversion coverage (messages-in-parts)", () => {
  it("strands-file-location data parts convert back to located media", () => {
    const { messages } = canonicalToStrandsMessages([
      {
        role: "user",
        parts: [
          { type: "data", name: "strands-file-location", data: { bucket: "b", key: "k" } },
          { type: "text", text: "see attached" },
        ],
      },
    ]);
    expect(messages[0]?.content).toContainEqual({ text: "see attached" });
  });

  it("step and source parts drop; reasoning without text keeps signature blocks", () => {
    const history: CanonicalMessage[] = [
      {
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "reasoning", text: "", signature: "sig-only" },
          { type: "text", text: "done" },
        ],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history);
    expect(messages[0]?.content).toEqual([
      { reasoning: { signature: "sig-only" } },
      { text: "done" },
    ]);
  });

  it("video and audio files map through the media tables; video URLs are unrepresentable", () => {
    const { messages } = canonicalToStrandsMessages([
      {
        role: "user",
        parts: [
          { type: "file", file: { mediaType: "video/mp4", data: "AAAA" } },
          { type: "file", file: { mediaType: "audio/mpeg", data: "SUQz" } },
        ],
      },
    ]);
    expect(messages[0]?.content).toEqual([
      { video: { format: "mp4", source: { bytes: "AAAA" } } },
      { audio: { format: "mp3", source: { bytes: "SUQz" } } },
    ]);
    expect(() =>
      canonicalToStrandsMessages([
        {
          role: "user",
          parts: [
            { type: "file", file: { mediaType: "video/mp4", url: "https://example.com/v.mp4" } },
          ],
        },
      ]),
    ).toThrow(/cannot be represented/);
  });

  it("tool results with json and file content convert both ways", () => {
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
              { type: "json", value: { total: 8 } },
              { type: "file", file: { mediaType: "image/png", data: "AQID" } },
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
          content: [
            { json: { total: 8 } },
            { image: { format: "png", source: { bytes: "AQID" } } },
          ],
        },
      },
    ]);
    const back = strandsMessagesToCanonical(messages);
    expect(back[1]?.parts[0]).toMatchObject({
      content: [
        { type: "json", value: { total: 8 } },
        { type: "file", file: { mediaType: "image/png", data: "AQID" } },
      ],
    });
  });
});

describe("classify remaining block kinds", () => {
  it("classifies video/audio/document class forms and interrupt blocks", () => {
    expect(
      classifyContentBlockData({ type: "videoBlock", format: "mp4", source: { bytes: "AAAA" } }),
    ).toMatchObject({ kind: "video" });
    expect(
      classifyContentBlockData({ type: "audioBlock", format: "mp3", source: { bytes: "AA==" } }),
    ).toMatchObject({ kind: "audio" });
    expect(
      classifyContentBlockData({
        type: "documentBlock",
        name: "d",
        format: "pdf",
        source: { bytes: "AA==" },
      }),
    ).toMatchObject({ kind: "document" });
    expect(
      classifyContentBlockData({ interruptResponse: { interruptId: "i1", response: "yes" } }),
    ).toMatchObject({ kind: "interruptResponse" });
    expect(classifyContentBlockData({ type: "summaryBlock", text: "s" })).toMatchObject({
      kind: "summary",
    });
    expect(classifyContentBlockData({ type: "guardContentBlock", text: "g" })).toMatchObject({
      kind: "guard",
    });
  });
});

describe("messages-out extras", () => {
  it("summary and injected blocks become text; metadata custom round-trips", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [{ summary: { text: "summary text" } }, { injected: { text: "note" } }],
        metadata: { custom: { trace: "abc" } },
      },
    ]);
    expect(messages[0]?.parts).toEqual([
      { type: "text", text: "summary text" },
      { type: "text", text: "note" },
    ]);
    expect(messages[0]?.metadata).toEqual({ trace: "abc" });
  });

  it("interruptResponse blocks become strands-interrupt-response data parts", () => {
    const messages = strandsMessagesToCanonical([
      { role: "user", content: [{ interruptResponse: { interruptId: "i1", response: "yes" } }] },
    ]);
    expect(messages[0]?.parts[0]).toEqual({
      type: "data",
      name: "strands-interrupt-response",
      data: { interruptId: "i1", response: "yes" },
    });
  });
});
