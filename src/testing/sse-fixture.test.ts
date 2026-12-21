import { describe, expect, it } from "vitest";

import {
  jsonSseFrame,
  parseSseFixture,
  sseFixtureToBytes,
  sseFixtureToText,
} from "./sse-fixture.js";

describe("parseSseFixture", () => {
  it("parses data frames", () => {
    const frames = parseSseFixture('data: {"a":1}\n\ndata: {"b":2}\n\n');
    expect(frames).toEqual([{ data: '{"a":1}' }, { data: '{"b":2}' }]);
  });

  it("parses event and id fields and joins multi-line data", () => {
    const frames = parseSseFixture("event: error\nid: 7\ndata: line one\ndata: line two\n\n");
    expect(frames).toEqual([{ event: "error", id: "7", data: "line one\nline two" }]);
  });

  it("ignores heartbeat comments and handles CRLF", () => {
    const frames = parseSseFixture(": ping\r\n\r\ndata: hello\r\n\r\n");
    expect(frames).toEqual([{ data: "hello" }]);
  });

  it("returns a trailing frame without a final blank line", () => {
    expect(parseSseFixture("data: tail")).toEqual([{ data: "tail" }]);
  });

  it("returns no frames for empty text", () => {
    expect(parseSseFixture("")).toEqual([]);
    expect(parseSseFixture("\n\n")).toEqual([]);
  });
});

describe("sseFixtureToText / sseFixtureToBytes", () => {
  it("round-trips through the parser", () => {
    const frames = [
      { data: '{"a":1}' },
      { event: "error", data: '{"error":"boom"}' },
      { data: "multi\nline" },
    ];
    expect(parseSseFixture(sseFixtureToText(frames))).toEqual(frames);
  });

  it("encodes one byte chunk per frame", () => {
    const chunks = sseFixtureToBytes([{ data: "x" }, { data: "y" }]);
    expect(chunks).toHaveLength(2);
    const decoder = new TextDecoder();
    expect(chunks.map((chunk) => decoder.decode(chunk))).toEqual(["data: x\n\n", "data: y\n\n"]);
  });
});

describe("jsonSseFrame", () => {
  it("serializes the value as frame data", () => {
    expect(jsonSseFrame({ type: "done" })).toEqual({ data: '{"type":"done"}' });
    expect(jsonSseFrame({ error: "boom" }, "error")).toEqual({
      event: "error",
      data: '{"error":"boom"}',
    });
  });
});
