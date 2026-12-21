/**
 * Tool-output descriptor mapping tests (SPEC §4.1/§5.6; QA2-D19,
 * QA1-D11 edge legs, QA2-D24 tool-path warnings).
 */

import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { AdapterInputError } from "../core/errors.js";
import type { CanonicalToolResultContent, JsonValue } from "../core/messages.js";
import type { AdapterWarning } from "../core/warnings.js";
import { canonicalToUIMessages } from "./messages-out.js";
import { uiMessagesToCanonical } from "./messages-in.js";
import { contentToUiOutput, uiOutputToContent } from "./tool-output.js";

function codes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

function roundTrip(content: readonly CanonicalToolResultContent[]): CanonicalToolResultContent[] {
  return uiOutputToContent(contentToUiOutput(content));
}

describe("descriptor mapping exactness (QA2-D19)", () => {
  it("single json string wraps and round-trips as json, not text", () => {
    expect(contentToUiOutput([{ type: "json", value: "hi" }])).toEqual([
      { type: "json", value: "hi" },
    ]);
    expect(roundTrip([{ type: "json", value: "hi" }])).toEqual([{ type: "json", value: "hi" }]);
  });

  it("single text still maps to the bare string", () => {
    expect(contentToUiOutput([{ type: "text", text: "hi" }])).toBe("hi");
    expect(roundTrip([{ type: "text", text: "hi" }])).toEqual([{ type: "text", text: "hi" }]);
  });

  it("json descriptor with a string value reconstructs as json", () => {
    expect(uiOutputToContent([{ type: "json", value: "hi" }])).toEqual([
      { type: "json", value: "hi" },
    ]);
  });

  it("descriptor-shaped arrays still wrap (F2.1)", () => {
    const value: JsonValue = [{ type: "text", text: "x" }];
    expect(roundTrip([{ type: "json", value }])).toEqual([{ type: "json", value }]);
  });

  it("empty json array wraps and round-trips", () => {
    expect(roundTrip([{ type: "json", value: [] }])).toEqual([{ type: "json", value: [] }]);
    expect(roundTrip([])).toEqual([]);
  });

  it("text descriptor with an extra key is a json value, not a descriptor", () => {
    expect(uiOutputToContent([{ type: "text", text: "x", extra: 1 }])).toEqual([
      { type: "json", value: [{ type: "text", text: "x", extra: 1 }] },
    ]);
  });

  it("file descriptor with empty mediaType is a json value, not a file", () => {
    expect(uiOutputToContent([{ type: "file", mediaType: "", url: "https://x/y" }])).toEqual([
      { type: "json", value: [{ type: "file", mediaType: "", url: "https://x/y" }] },
    ]);
  });

  it("file descriptor with empty url is a json value, not a file", () => {
    expect(uiOutputToContent([{ type: "file", mediaType: "image/png", url: "" }])).toEqual([
      { type: "json", value: [{ type: "file", mediaType: "image/png", url: "" }] },
    ]);
  });

  it("multi-item content round-trips through descriptors", () => {
    const content: CanonicalToolResultContent[] = [
      { type: "text", text: "see" },
      { type: "json", value: { ok: true } },
      { type: "file", file: { mediaType: "image/png", data: "aGk=" } },
    ];
    expect(roundTrip(content)).toEqual(content);
  });
});

describe("circular tool paths (QA1-D11)", () => {
  function circularValue(): Record<string, unknown> {
    const value: Record<string, unknown> = { name: "loop" };
    value["self"] = value;
    return value;
  }

  it("contentToUiOutput throws on circular json content", () => {
    const content = [
      { type: "json", value: circularValue() },
    ] as unknown as CanonicalToolResultContent[];
    expect(() => contentToUiOutput(content)).toThrow(/Circular/);
  });

  it("uiOutputToContent throws on circular output", () => {
    expect(() => uiOutputToContent(circularValue())).toThrow(/Circular/);
  });

  it("circular UI output settles as a tool error with a warning, never stripped success", () => {
    const warnings: AdapterWarning[] = [];
    const messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: circularValue(),
          },
        ],
      },
    ] as unknown as UIMessage[];
    const canonical = uiMessagesToCanonical(messages, {
      onWarning: (warning) => {
        warnings.push(warning);
      },
    });
    const result = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-result");
    expect(result).toMatchObject({
      status: "error",
      errorText: "Tool output could not be serialized.",
    });
    expect(codes(warnings)).toContain("json-lossy-conversion");
  });

  it("circular tool input is an AdapterInputError", () => {
    const messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "input-available",
            input: circularValue(),
          },
        ],
      },
    ] as unknown as UIMessage[];
    expect(() => uiMessagesToCanonical(messages)).toThrow(AdapterInputError);
  });

  it("circular canonical content fails canonicalToUIMessages loudly", () => {
    expect(() =>
      canonicalToUIMessages([
        {
          id: "a1",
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
                { type: "json", value: circularValue() },
              ] as unknown as CanonicalToolResultContent[],
            },
          ],
        },
      ]),
    ).toThrow(AdapterInputError);
  });
});

describe("lossy conversion warnings on tool paths (QA2-D24)", () => {
  it("Date and BigInt in tool input warn json-lossy-conversion", () => {
    const warnings: AdapterWarning[] = [];
    const messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-available",
            input: { when: new Date("2026-12-21T00:00:00Z"), count: 10n },
            output: "ok",
          },
        ],
      },
    ] as unknown as UIMessage[];
    const canonical = uiMessagesToCanonical(messages, {
      onWarning: (warning) => {
        warnings.push(warning);
      },
    });
    const call = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-call");
    expect(call).toMatchObject({ input: { when: "2026-12-21T00:00:00.000Z", count: "10" } });
    expect(codes(warnings)).toEqual(["json-lossy-conversion", "json-lossy-conversion"]);
  });
});
