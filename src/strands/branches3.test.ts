import { describe, expect, it } from "vitest";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  blockStop,
  bmc,
  cbe,
  citationsDelta,
  collectCanonical,
  mme,
  msgStart,
  msgStop,
  redaction,
  textBlock,
  textDelta,
} from "../test-utils/strands-events.js";

describe("citation parse branches", () => {
  it("documentPage locations map to document citations", async () => {
    const citation = {
      location: { type: "documentPage", documentIndex: 0, start: 2, end: 3 },
      source: "Doc",
      sourceContent: [{ text: "page text" }],
      title: "Doc",
    };
    const { events } = await collectCanonical(
      [
        bmc,
        msgStart,
        blockStart(),
        citationsDelta([citation], [{ text: "page text" }]),
        blockStop,
        cbe({ citations: { citations: [citation], content: [{ text: "page text" }] } }),
        msgStop("endTurn"),
        mme(assistantMsg([textBlock("page text")])),
        amc(),
        are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("page text")]) }),
      ],
      { documents: { 0: { title: "Doc", mediaType: "application/pdf" } } },
    );
    const textEnd = events.find((event) => event.type === "text-end");
    expect(textEnd).toMatchObject({
      citations: [{ location: { kind: "document", documentIndex: 0 } }],
    });
  });

  it("malformed citations in deltas are skipped without crashing", async () => {
    const { events } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      citationsDelta([{ nope: true }, { location: { type: "web" } }], [{ text: "x" }]),
      blockStop,
      cbe(textBlock("x")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("x")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("x")]) }),
    ]);
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });
});

describe("model event branches", () => {
  it("input redaction warns per redaction event (QA2-D47)", async () => {
    const { warnings } = await collectCanonical([
      bmc,
      msgStart,
      redaction({ inputRedaction: { replaceContent: "[redacted input]" } }),
      redaction({ inputRedaction: { replaceContent: "[redacted input]" } }),
      blockStart(),
      textDelta("Hi"),
      blockStop,
      cbe(textBlock("Hi")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Hi")]) }),
    ]);
    expect(warnings.filter((warning) => warning.code === "input-redacted")).toHaveLength(2);
  });

  it("output redaction emits transient data and keeps streaming", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      blockStart(),
      textDelta("Safe "),
      blockStop,
      cbe(textBlock("Safe ")),
      redaction({ outputRedaction: { replaceContent: "[redacted]" } }),
      blockStart(),
      textDelta("text"),
      blockStop,
      cbe(textBlock("text")),
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("Safe text")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("Safe text")]) }),
    ]);
    expect(
      events.some((event) => event.type === "data" && event.name === "strands-redaction"),
    ).toBe(true);
    expect(warnings.map((warning) => warning.code)).toContain("output-redacted");
  });

  it("assembled media with unknown format warns and skips", async () => {
    const { events, warnings } = await collectCanonical([
      bmc,
      msgStart,
      cbe({ image: { format: "tiff", source: { bytes: "AA==" } } }),
      msgStop("endTurn"),
      mme(assistantMsg([])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([]) }),
    ]);
    expect(events.some((event) => event.type === "file")).toBe(false);
    expect(warnings.map((warning) => warning.code)).toContain("unknown-event");
  });
});
