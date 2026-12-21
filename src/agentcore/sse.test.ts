/**
 * SSE parser tests (TEST-PLAN §3.4 TC-P01…P14, property P3 split
 * invariance). Branch coverage target: 100% for `sse.ts`.
 *
 * Fixed seeds (gate G9 evidence): P3 = 20261223, 500 runs. The F24
 * every-single-offset leg replays the recorded
 * `fixtures/F24-agentcore-ts-envelope.sse.txt` bytes (F27).
 */

import { readFileSync } from "node:fs";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { UpstreamProtocolError } from "../core/errors.js";
import { parseSseStream, type SseFrame } from "./sse.js";

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

async function* chunksOf(parts: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* parts;
}

async function parse(parts: readonly Uint8Array[]): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  for await (const frame of parseSseStream(chunksOf(parts))) {
    frames.push(frame);
  }
  return frames;
}

describe("parseSseStream", () => {
  it("TC-P01 basic framing", async () => {
    expect(await parse([bytes('data: {"a":1}\n\n')])).toEqual([{ data: '{"a":1}' }]);
  });

  it("TC-P02 multi-line data joins with newline", async () => {
    expect(await parse([bytes("data: line1\ndata: line2\n\n")])).toEqual([
      { data: "line1\nline2" },
    ]);
  });

  it("TC-P03 captures event, id, and retry fields", async () => {
    expect(await parse([bytes("event: custom\nid: 7\nretry: 100\ndata: x\n\n")])).toEqual([
      { event: "custom", id: "7", retry: 100, data: "x" },
    ]);
  });

  it("TC-P04 heartbeat comments produce no frame", async () => {
    expect(await parse([bytes(": heartbeat\n\ndata: x\n\n")])).toEqual([{ data: "x" }]);
  });

  it("TC-P05 CRLF framing equals LF framing", async () => {
    expect(await parse([bytes("data: x\r\n\r\n")])).toEqual([{ data: "x" }]);
  });

  it("TC-P06 final frame without trailing blank line flushes at EOF", async () => {
    expect(await parse([bytes("data: x")])).toEqual([{ data: "x" }]);
    expect(await parse([bytes("data: x\n")])).toEqual([{ data: "x" }]);
  });

  it("TC-P07 UTF-8 BOM is stripped", async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    expect(await parse([bom, bytes("data: x\n\n")])).toEqual([{ data: "x" }]);
    // BOM split across chunks: first byte decodes empty, rest completes it.
    const split = [new Uint8Array([0xef]), new Uint8Array([0xbb, 0xbf]), bytes("data: x\n\n")];
    expect(await parse(split)).toEqual([{ data: "x" }]);
  });

  it("frame cap trips on an over-long unterminated line", async () => {
    const frames: SseFrame[] = [];
    await expect(async () => {
      for await (const frame of parseSseStream(chunksOf([bytes(`data: ${"x".repeat(64)}`)]), {
        maxFrameBytes: 16,
      })) {
        frames.push(frame);
      }
    }).rejects.toBeInstanceOf(UpstreamProtocolError);
    expect(frames).toEqual([]);
  });

  it("TC-P10 exactly one leading space is stripped", async () => {
    expect(await parse([bytes("data:x\n\n")])).toEqual([{ data: "x" }]);
    expect(await parse([bytes("data:  x\n\n")])).toEqual([{ data: " x" }]);
  });

  it("TC-P11 unknown fields are ignored", async () => {
    expect(await parse([bytes("foo: bar\ndata: x\n\n")])).toEqual([{ data: "x" }]);
  });

  it("TC-P12 empty stream yields zero frames", async () => {
    expect(await parse([])).toEqual([]);
    expect(await parse([bytes("")])).toEqual([]);
  });

  it("TC-P13 bare CR is a line terminator", async () => {
    expect(await parse([bytes("data: x\r\r")])).toEqual([{ data: "x" }]);
    expect(await parse([bytes("data: a\rdata: b\r\r")])).toEqual([{ data: "a\nb" }]);
  });

  it("TC-P09 an oversized frame throws UpstreamProtocolError", async () => {
    const frames: SseFrame[] = [];
    await expect(async () => {
      for await (const frame of parseSseStream(chunksOf([bytes(`data: ${"x".repeat(64)}\n\n`)]), {
        maxFrameBytes: 32,
      })) {
        frames.push(frame);
      }
    }).rejects.toBeInstanceOf(UpstreamProtocolError);
    expect(frames).toEqual([]);
  });

  it("id persists across frames; ids containing NUL are ignored", async () => {
    const frames = await parse([
      bytes("id: 1\ndata: a\n\ndata: b\n\nid: bad\u0000id\ndata: c\n\n"),
    ]);
    expect(frames).toEqual([
      { id: "1", data: "a" },
      { id: "1", data: "b" },
      { id: "1", data: "c" },
    ]);
  });

  it("non-numeric retry values are ignored", async () => {
    expect(await parse([bytes("retry: soon\ndata: x\n\n")])).toEqual([{ data: "x" }]);
  });

  it("event-only blocks without data dispatch nothing", async () => {
    expect(await parse([bytes("event: ping\n\ndata: x\n\n")])).toEqual([{ data: "x" }]);
  });

  it("a field line without a colon is a field name with empty value", async () => {
    expect(await parse([bytes("data\n\n")])).toEqual([{ data: "" }]);
  });

  it("multi-byte UTF-8 split across chunks decodes intact", async () => {
    const whole = bytes("data: héllo 🌍\n\n");
    const frames = await parse([whole.slice(0, 8), whole.slice(8, 11), whole.slice(11)]);
    expect(frames).toEqual([{ data: "héllo 🌍" }]);
  });

  it("TC-P08 split invariance at every byte offset", async () => {
    const payload = bytes(
      'event: msg\r\nid: 42\ndata: {"text":"héllo"}\r\ndata: second\n\n: ping\ndata: tail\r\r',
    );
    const reference = await parse([payload]);
    expect(reference.length).toBeGreaterThan(0);
    for (let offset = 1; offset < payload.length; offset += 1) {
      const frames = await parse([payload.slice(0, offset), payload.slice(offset)]);
      expect(frames, `split at ${String(offset)}`).toEqual(reference);
    }
  });

  it(
    "P3: F24 fixture bytes parse identically at every single byte offset",
    { timeout: 60_000 },
    async () => {
      const payload = new Uint8Array(
        readFileSync(new URL("./fixtures/F24-agentcore-ts-envelope.sse.txt", import.meta.url)),
      );
      expect(payload.length).toBeGreaterThan(0);
      const reference = await parse([payload]);
      expect(reference.length).toBeGreaterThan(0);
      expect(
        reference.some((frame) => frame.data.includes("😀")),
        "F24 carries the 4-byte emoji split case",
      ).toBe(true);
      for (let offset = 1; offset < payload.length; offset += 1) {
        const frames = await parse([payload.slice(0, offset), payload.slice(offset)]);
        expect(frames, `split at ${String(offset)}`).toEqual(reference);
      }
    },
  );

  it("P3: generated frames with random chunkings preserve frames", async () => {
    const dataTextArb = fc.constantFrom(
      "one",
      '{"a":1}',
      "héllo 🌍",
      "😀😀",
      "e\u0301 combined",
      "  spaced  ",
      "",
      "__proto__",
      "日本語",
    );
    const frameArb = fc.record({
      event: fc.option(fc.constantFrom("message", "custom", "error"), { nil: undefined }),
      id: fc.option(fc.integer({ min: 0, max: 999 }).map(String), { nil: undefined }),
      comment: fc.boolean(),
      lines: fc.array(dataTextArb, { minLength: 1, maxLength: 3 }),
      eol: fc.constantFrom("\n", "\r\n", "\r"),
    });
    await fc.assert(
      fc.property(
        fc.array(frameArb, { minLength: 1, maxLength: 6 }),
        fc.array(fc.integer({ min: 1, max: 11 }), { minLength: 1, maxLength: 16 }),
        async (frames, sizes) => {
          const serialized = frames
            .map((frame) => {
              const lines: string[] = [];
              if (frame.comment) {
                lines.push(": heartbeat");
              }
              if (frame.event !== undefined) {
                lines.push(`event: ${frame.event}`);
              }
              if (frame.id !== undefined) {
                lines.push(`id: ${frame.id}`);
              }
              for (const line of frame.lines) {
                lines.push(`data: ${line}`);
              }
              return lines.join(frame.eol) + frame.eol + frame.eol;
            })
            .join("");
          const payload = bytes(serialized);
          const reference = await parse([payload]);
          expect(reference.length).toBeGreaterThan(0);
          const parts: Uint8Array[] = [];
          let position = 0;
          let index = 0;
          while (position < payload.length) {
            const size = sizes[index % sizes.length] ?? 1;
            parts.push(payload.slice(position, position + size));
            position += size;
            index += 1;
          }
          expect(await parse(parts)).toEqual(reference);
        },
      ),
      { seed: 20261223, numRuns: 500 },
    );
  });

  it("TC-P14 parser pulls upstream only as downstream pulls", async () => {
    let pulls = 0;
    const total = 50;
    async function* source(): AsyncGenerator<Uint8Array> {
      for (let index = 0; index < total; index += 1) {
        pulls += 1;
        yield bytes(`data: ${String(index)}\n\n`);
      }
    }
    const iterator = parseSseStream(source())[Symbol.asyncIterator]();
    let consumed = 0;
    for (let index = 0; index < 5; index += 1) {
      const next = await iterator.next();
      expect(next.done).toBe(false);
      consumed += 1;
      expect(pulls).toBeLessThanOrEqual(consumed + 1);
    }
    await iterator.return(undefined);
    const settledPulls = pulls;
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(pulls).toBe(settledPulls);
  });
});
