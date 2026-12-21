import { describe, expect, it } from "vitest";
import {
  amc,
  are,
  assistantMsg,
  bmc,
  cbe,
  collectCanonical,
  mme,
  msgStart,
  msgStop,
  toolResult,
  toolStart,
  toolDelta,
  blockStop,
  toolUseBlock,
  tre,
  tsue,
} from "../test-utils/strands-events.js";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { strandsMessagesToCanonical } from "./messages-out.js";

describe("media location branches (messages-out)", () => {
  it("audio/video/document S3 locations become location-bearing file parts", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [
          { audio: { format: "mp3", source: { location: { bucket: "b", key: "a" } } } },
          { video: { format: "mp4", source: { location: { bucket: "b", key: "v" } } } },
          {
            document: {
              name: "d.pdf",
              format: "pdf",
              source: { location: { bucket: "b", key: "d" } },
            },
          },
        ],
      },
    ]);
    expect(messages[0]?.parts).toEqual([
      {
        type: "file",
        file: { mediaType: "audio/mpeg", location: { kind: "s3", bucket: "b", key: "a" } },
      },
      {
        type: "file",
        file: { mediaType: "video/mp4", location: { kind: "s3", bucket: "b", key: "v" } },
      },
      {
        type: "file",
        file: {
          mediaType: "application/pdf",
          location: { kind: "s3", bucket: "b", key: "d" },
          filename: "d.pdf",
        },
      },
    ]);
  });

  it("S3 locations with unknown formats become strands-file-location data parts", () => {
    const warnings: { code: string }[] = [];
    const messages = strandsMessagesToCanonical(
      [
        {
          role: "assistant",
          content: [{ audio: { format: "xyz", source: { location: { bucket: "b", key: "a" } } } }],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(messages[0]?.parts).toEqual([
      {
        type: "data",
        name: "strands-file-location",
        data: { bucket: "b", key: "a", format: "xyz" },
      },
    ]);
    expect(warnings.map((warning) => warning.code)).toEqual(["unsupported-media-dropped"]);
  });

  it("remaining document/audio formats map both ways", () => {
    const pairs: [string, string][] = [
      ["application/msword", "doc"],
      ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
      ["application/vnd.ms-excel", "xls"],
      ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
      ["text/plain", "txt"],
      ["audio/wav", "wav"],
      ["audio/ogg", "ogg"],
      ["video/webm", "webm"],
      ["video/quicktime", "mov"],
    ];
    for (const [mediaType, format] of pairs) {
      const { messages } = canonicalToStrandsMessages([
        { role: "user", parts: [{ type: "file", file: { mediaType, data: "AA==" } }] },
      ]);
      const block = messages[0]?.content[0] as Record<string, { format: string }>;
      expect(Object.values(block)[0]?.format).toBe(format);
      const back = strandsMessagesToCanonical(messages);
      expect(back[0]?.parts[0]).toMatchObject({ type: "file", file: { mediaType } });
    }
  });
});

describe("tool progress attribution branches", () => {
  it("progress with multiple open calls is unattributed with a warning", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("a", "t1"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("a", "t1", {})),
      toolStart("b", "t2"),
      toolDelta("{}"),
      blockStop,
      cbe(toolUseBlock("b", "t2", {})),
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      tsue({ type: "toolStreamEvent", data: { pct: 10 } }),
      tre(toolResult("t1", "success", [{ text: "1" }])),
      tre(toolResult("t2", "success", [{ text: "2" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const progress = events.find((event) => event.type === "tool-progress");
    expect(progress).toBeDefined();
    expect(progress).not.toHaveProperty("toolCallId");
    expect(warnings.map((warning) => warning.code)).toContain("unattributed-tool-progress");
  });

  it("progress for the hidden structured-output tool is dropped", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      toolStart("strands_structured_output", "t1"),
      toolDelta('{"x":1}'),
      blockStop,
      cbe(toolUseBlock("strands_structured_output", "t1", { x: 1 })),
      msgStop("toolUse"),
      mme(assistantMsg([])),
      amc(),
      tsue({ pct: 10 }),
      tre(toolResult("t1", "success", [{ json: { x: 1 } }])),
      are({ stopReason: "endTurn", structuredOutput: { x: 1 }, lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "tool-progress")).toBe(false);
    expect(events.some((event) => event.type === "tool-input-start")).toBe(false);
  });
});

describe("block-only model synthesis branches", () => {
  it("message with only assembled blocks synthesizes the full sequence", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      msgStop("toolUse"),
      mme(
        assistantMsg([
          { reasoning: { text: "think", signature: "s1" } },
          toolUseBlock("calculator", "t1", { a: 1 }),
        ]),
      ),
      amc(),
      tre(toolResult("t1", "success", [{ text: "1" }])),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    const types = events.map((event) => event.type);
    expect(types).toContain("reasoning-start");
    expect(types).toContain("tool-input-available");
    expect(types).toContain("tool-output-available");
  });

  it("cache and guard blocks in assembled messages are skipped silently", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      msgStop("endTurn"),
      mme(
        assistantMsg([
          { cachePoint: { cacheType: "default" } },
          { guardContent: { text: "g" } },
          { text: "Hi" },
        ]),
      ),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "text-delta")).toBe(true);
    expect(warnings).toHaveLength(0);
  });
});
