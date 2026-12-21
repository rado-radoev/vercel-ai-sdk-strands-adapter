/**
 * Inbound part-conversion tests (QA2-D20 fabricated defaults,
 * QA2-D24 lossy-conversion warnings on the ai-sdk inbound path).
 */

import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import type { AdapterWarning } from "../core/warnings.js";
import { uiMessagesToCanonical } from "./messages-in.js";

function codes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

function convertWithWarnings(messages: UIMessage[]): {
  canonical: ReturnType<typeof uiMessagesToCanonical>;
  warnings: AdapterWarning[];
} {
  const warnings: AdapterWarning[] = [];
  const canonical = uiMessagesToCanonical(messages, {
    onWarning: (warning) => {
      warnings.push(warning);
    },
  });
  return { canonical, warnings };
}

function asMessages(value: unknown): UIMessage[] {
  return value as UIMessage[];
}

describe("file parts never fabricate defaults (QA2-D20)", () => {
  it("file part missing mediaType drops with a warning", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "file", url: "https://example.com/a.bin" }],
        },
      ]),
    );
    expect(canonical[0]?.parts).toEqual([]);
    expect(codes(warnings)).toEqual(["unsupported-part-dropped"]);
  });

  it("file part missing url drops with a warning", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "file", mediaType: "image/png" }],
        },
      ]),
    );
    expect(canonical[0]?.parts).toEqual([]);
    expect(codes(warnings)).toEqual(["unsupported-part-dropped"]);
  });

  it("well-formed file parts still convert", () => {
    const { canonical, warnings } = convertWithWarnings([
      {
        id: "u1",
        role: "user",
        parts: [{ type: "file", mediaType: "image/png", url: "https://example.com/a.png" }],
      },
    ]);
    expect(canonical[0]?.parts).toEqual([
      { type: "file", file: { mediaType: "image/png", url: "https://example.com/a.png" } },
    ]);
    expect(warnings).toEqual([]);
  });
});

describe("source parts never fabricate defaults (QA2-D20)", () => {
  it("source-url missing url drops with a warning", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "source-url", sourceId: "s1" }],
        },
      ]),
    );
    expect(canonical[0]?.parts).toEqual([]);
    expect(codes(warnings)).toEqual(["unsupported-part-dropped"]);
  });

  it("source-document missing mediaType drops with a warning", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "source-document", sourceId: "s1", title: "Report" }],
        },
      ]),
    );
    expect(canonical[0]?.parts).toEqual([]);
    expect(codes(warnings)).toEqual(["unsupported-part-dropped"]);
  });

  it("source part missing sourceId drops with a warning", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "source-url", url: "https://example.com" }],
        },
      ]),
    );
    expect(canonical[0]?.parts).toEqual([]);
    expect(codes(warnings)).toEqual(["unsupported-part-dropped"]);
  });

  it("well-formed source parts still convert", () => {
    const { canonical, warnings } = convertWithWarnings([
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "source-url", sourceId: "s1", url: "https://example.com", title: "Example" },
          {
            type: "source-document",
            sourceId: "s2",
            mediaType: "application/pdf",
            title: "Report",
          },
        ],
      },
    ]);
    expect(canonical[0]?.parts).toEqual([
      {
        type: "source",
        sourceId: "s1",
        source: { kind: "url", url: "https://example.com", title: "Example" },
      },
      {
        type: "source",
        sourceId: "s2",
        source: { kind: "document", title: "Report", mediaType: "application/pdf" },
      },
    ]);
    expect(warnings).toEqual([]);
  });
});

describe("lossy conversions warn inbound (QA2-D24)", () => {
  it("Date, BigInt, and function values in data parts warn", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "u1",
          role: "user",
          parts: [
            {
              type: "data-note",
              data: { when: new Date("2026-12-21T00:00:00Z"), count: 7n, fn: () => 1 },
            },
          ],
        },
      ]),
    );
    expect(canonical[0]?.parts).toEqual([
      { type: "data", name: "note", data: { when: "2026-12-21T00:00:00.000Z", count: "7" } },
    ]);
    expect(codes(warnings)).toEqual([
      "json-lossy-conversion",
      "json-lossy-conversion",
      "json-lossy-conversion",
    ]);
  });

  it("lossy message metadata warns and converts", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "hi" }],
          metadata: { at: new Date("2026-12-21T00:00:00Z") },
        },
      ]),
    );
    expect(canonical[0]?.metadata).toEqual({ at: "2026-12-21T00:00:00.000Z" });
    expect(codes(warnings)).toEqual(["json-lossy-conversion"]);
  });

  it("non-object message metadata drops with a warning, never silently", () => {
    const { canonical, warnings } = convertWithWarnings(
      asMessages([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "hi" }],
          metadata: "not-an-object",
        },
      ]),
    );
    expect(canonical[0]?.metadata).toBeUndefined();
    expect(codes(warnings)).toEqual(["json-lossy-conversion"]);
  });
});
