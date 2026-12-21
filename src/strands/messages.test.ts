/**
 * Strands message conversion tests (TEST-PLAN §3.2 TC-M) plus
 * property P1 (TEST-PLAN §3.6): message round-trips on the lossless
 * subset.
 *
 * Fixed seeds (gate G9 evidence): P1 = 20261221, 500 runs per leg.
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AdapterInputError } from "../core/errors.js";
import type { CanonicalMessage, JsonValue } from "../core/messages.js";
import type { AdapterWarning } from "../core/warnings.js";
import { uiMessagesToCanonical } from "../ai-sdk/messages-in.js";
import { canonicalToUIMessages } from "../ai-sdk/messages-out.js";
import { contentToUiOutput, uiOutputToContent } from "../ai-sdk/tool-output.js";
import { canonicalToStrandsMessages } from "./messages-in.js";
import { extractInterruptResponses } from "./interrupt-responses.js";
import { strandsMessagesToCanonical } from "./messages-out.js";

const user = (text: string): CanonicalMessage => ({
  role: "user",
  parts: [{ type: "text", text }],
});
const assistant = (parts: CanonicalMessage["parts"]): CanonicalMessage => ({
  role: "assistant",
  parts,
});

describe("canonicalToStrandsMessages (TC-M)", () => {
  it("converts a plain user/assistant exchange", () => {
    const { messages } = canonicalToStrandsMessages([
      user("Hi"),
      assistant([{ type: "text", text: "Hello" }]),
      user("Bye"),
    ]);
    expect(messages).toEqual([
      { role: "user", content: [{ text: "Hi" }] },
      { role: "assistant", content: [{ text: "Hello" }] },
      { role: "user", content: [{ text: "Bye" }] },
    ]);
  });

  it("extracts system messages into systemPrompt joined by blank lines", () => {
    const { messages, systemPrompt } = canonicalToStrandsMessages([
      { role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { role: "system", parts: [{ type: "text", text: "Be kind." }] },
      user("Hi"),
    ]);
    expect(systemPrompt).toBe("Be terse.\n\nBe kind.");
    expect(messages).toHaveLength(1);
  });

  it("converts tool calls and results into ToolUse/ToolResult blocks", () => {
    const { messages } = canonicalToStrandsMessages([
      user("2+3?"),
      assistant([{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: { a: 2, b: 3 } }]),
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "success",
            content: [{ type: "text", text: "5" }],
          },
        ],
      },
    ]);
    expect(messages[1]?.content).toEqual([
      { toolUse: { name: "calc", toolUseId: "t1", input: { a: 2, b: 3 } } },
    ]);
    expect(messages[2]).toEqual({
      role: "user",
      content: [{ toolResult: { toolUseId: "t1", status: "success", content: [{ text: "5" }] } }],
    });
  });

  it("error results carry errorText as a leading text block when content is empty", () => {
    const { messages } = canonicalToStrandsMessages([
      assistant([{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} }]),
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "error",
            content: [],
            errorText: "boom",
          },
        ],
      },
    ]);
    expect(messages[1]?.content).toEqual([
      { toolResult: { toolUseId: "t1", status: "error", content: [{ text: "boom" }] } },
    ]);
  });

  it("denied results become error results with the standard denial text", () => {
    const { messages } = canonicalToStrandsMessages([
      assistant([{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} }]),
      {
        role: "tool",
        parts: [{ type: "tool-result", toolCallId: "t1", status: "denied", content: [] }],
      },
    ]);
    expect(messages[1]?.content).toEqual([
      {
        toolResult: {
          toolUseId: "t1",
          status: "error",
          content: [{ text: "Tool execution denied by user" }],
        },
      },
    ]);
  });

  it("preserves reasoning signature, redacted content, and tool reasoningSignature (TC-M09)", () => {
    const { messages } = canonicalToStrandsMessages([
      assistant([
        { type: "reasoning", text: "think", signature: "sig-1", redactedContent: "aGk=" },
        {
          type: "tool-call",
          toolCallId: "t1",
          toolName: "calc",
          input: {},
          reasoningSignature: "rs-1",
        },
      ]),
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "success",
            content: [{ type: "text", text: "ok" }],
          },
        ],
      },
    ]);
    expect(messages[0]?.content[0]).toEqual({
      reasoning: { text: "think", signature: "sig-1", redactedContent: "aGk=" },
    });
    expect(messages[0]?.content[1]).toEqual({
      toolUse: { name: "calc", toolUseId: "t1", input: {}, reasoningSignature: "rs-1" },
    });
  });

  it("maps image files by bytes and URL; documents by bytes", () => {
    const { messages } = canonicalToStrandsMessages([
      {
        role: "user",
        parts: [
          { type: "file", file: { mediaType: "image/png", data: "AQID" } },
          { type: "file", file: { mediaType: "image/jpeg", url: "https://example.com/a.jpg" } },
          {
            type: "file",
            file: { mediaType: "application/pdf", data: "JVBERg==", filename: "doc.pdf" },
          },
        ],
      },
    ]);
    expect(messages[0]?.content).toEqual([
      { image: { format: "png", source: { bytes: "AQID" } } },
      { image: { format: "jpeg", source: { url: "https://example.com/a.jpg" } } },
      { document: { name: "doc", format: "pdf", source: { bytes: "JVBERg==" } } },
    ]);
  });

  it("rejects unsupported media by default and drops with a warning in drop mode", () => {
    const history: CanonicalMessage[] = [
      {
        role: "user",
        parts: [{ type: "file", file: { mediaType: "application/zip", data: "UEs=" } }],
      },
    ];
    expect(() => canonicalToStrandsMessages(history)).toThrow(AdapterInputError);
    const warnings: AdapterWarning[] = [];
    const { messages } = canonicalToStrandsMessages(history, {
      onUnsupportedMedia: "drop",
      onWarning: (warning) => warnings.push(warning),
    });
    expect(messages).toHaveLength(0);
    expect(warnings.map((warning) => warning.code)).toContain("history-repaired");
  });

  it("rejects oversized inline files with 413", () => {
    const history: CanonicalMessage[] = [
      {
        role: "user",
        parts: [{ type: "file", file: { mediaType: "image/png", data: "AQIDBAUGBwg=" } }],
      },
    ];
    try {
      canonicalToStrandsMessages(history, { maxFileBytes: 4 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AdapterInputError);
      expect((error as AdapterInputError).statusCode).toBe(413);
    }
  });

  it("passes any non-empty id as trackingId (QA2-D49)", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    const { messages } = canonicalToStrandsMessages([
      { id: uuid, role: "user", parts: [{ type: "text", text: "Hi" }] },
      { id: "msg-1", role: "assistant", parts: [{ type: "text", text: "Hello" }] },
      { id: "", role: "user", parts: [{ type: "text", text: "Again" }] },
    ]);
    expect(messages[0]?.trackingId).toBe(uuid);
    expect(messages[1]?.trackingId).toBe("msg-1");
    expect(messages[2]?.trackingId).toBeUndefined();
  });
});

describe("history validation (ADR-028)", () => {
  it("blank latest user turn throws; blank historical turns drop with a warning", () => {
    expect(() => canonicalToStrandsMessages([user("Hi"), user("   ")])).toThrow(AdapterInputError);
    const warnings: AdapterWarning[] = [];
    const { messages } = canonicalToStrandsMessages(
      [user("  "), assistant([{ type: "text", text: "ok" }]), user("Hi")],
      {
        onWarning: (warning) => warnings.push(warning),
      },
    );
    expect(messages).toHaveLength(2);
    expect(warnings.map((warning) => warning.code)).toContain("history-repaired");
  });

  it("duplicate toolCallId throws", () => {
    expect(() =>
      canonicalToStrandsMessages([
        assistant([{ type: "tool-call", toolCallId: "t1", toolName: "a", input: {} }]),
        {
          role: "tool",
          parts: [{ type: "tool-result", toolCallId: "t1", status: "success", content: [] }],
        },
        assistant([{ type: "tool-call", toolCallId: "t1", toolName: "a", input: {} }]),
      ]),
    ).toThrow(AdapterInputError);
  });

  it("unpaired non-frontier tool call throws", () => {
    expect(() =>
      canonicalToStrandsMessages([
        assistant([{ type: "tool-call", toolCallId: "t1", toolName: "a", input: {} }]),
        assistant([{ type: "tool-call", toolCallId: "t2", toolName: "a", input: {} }]),
        {
          role: "tool",
          parts: [{ type: "tool-result", toolCallId: "t2", status: "success", content: [] }],
        },
      ]),
    ).toThrow(AdapterInputError);
  });

  it("unpaired frontier tool call with a trailing user turn drops with a warning", () => {
    const warnings: AdapterWarning[] = [];
    const converted = canonicalToStrandsMessages(
      [
        assistant([{ type: "tool-call", toolCallId: "t1", toolName: "a", input: {} }]),
        user("next"),
      ],
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(JSON.stringify(converted.messages)).not.toContain("toolUse");
    expect(warnings.map((warning) => warning.code)).toContain("incomplete-tool-call-dropped");
  });

  it("tool-result part in an assistant message throws", () => {
    expect(() =>
      canonicalToStrandsMessages([
        assistant([{ type: "tool-result", toolCallId: "t1", status: "success", content: [] }]),
      ]),
    ).toThrow(AdapterInputError);
  });

  it("frontier incomplete calls drop with incomplete-tool-call-dropped", () => {
    const warnings: AdapterWarning[] = [];
    const { messages } = canonicalToStrandsMessages(
      [
        user("go"),
        assistant([
          { type: "text", text: "working" },
          { type: "tool-call", toolCallId: "t1", toolName: "a", input: {} },
        ]),
      ],
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(messages[1]?.content).toEqual([{ text: "working" }]);
    expect(warnings.map((warning) => warning.code)).toEqual(["incomplete-tool-call-dropped"]);
  });

  it("approval-requested frontier calls drop silently", () => {
    const warnings: AdapterWarning[] = [];
    canonicalToStrandsMessages(
      [
        assistant([
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "a",
            input: {},
            approval: { approvalId: "tool:t1:approval", status: "requested" },
          },
        ]),
      ],
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(warnings).toHaveLength(0);
  });
});

describe("strandsMessagesToCanonical", () => {
  it("converts tool results in user messages to tool messages", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [{ toolUse: { name: "calc", toolUseId: "t1", input: { a: 1 } } }],
      },
      {
        role: "user",
        content: [{ toolResult: { toolUseId: "t1", status: "success", content: [{ text: "2" }] } }],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({
      type: "tool-call",
      toolName: "calc",
      providerExecuted: true,
    });
    expect(messages[1]).toEqual({
      role: "tool",
      parts: [
        {
          type: "tool-result",
          toolCallId: "t1",
          toolName: "calc",
          status: "success",
          content: [{ type: "text", text: "2" }],
        },
      ],
    });
  });

  it("splits mixed user messages into user + tool messages", () => {
    const messages = strandsMessagesToCanonical([
      { role: "assistant", content: [{ toolUse: { name: "calc", toolUseId: "t1", input: {} } }] },
      {
        role: "user",
        content: [
          { text: "also this" },
          { toolResult: { toolUseId: "t1", status: "success", content: [{ text: "2" }] } },
        ],
      },
    ]);
    expect(messages.map((message) => message.role)).toEqual(["assistant", "user", "tool"]);
  });

  it("skips unknown blocks with a warning and drops cache/guard blocks silently", () => {
    const warnings: AdapterWarning[] = [];
    const messages = strandsMessagesToCanonical(
      [
        {
          role: "assistant",
          content: [
            { futureBlock: { y: 2 } },
            { cachePoint: { cacheType: "default" } },
            { text: "hi" },
          ],
        },
      ],
      { onWarning: (warning) => warnings.push(warning) },
    );
    expect(messages[0]?.parts).toEqual([{ type: "text", text: "hi" }]);
    expect(warnings.map((warning) => warning.code)).toEqual(["unknown-event"]);
  });

  it("maps S3-location media to location-bearing file parts", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "assistant",
        content: [{ image: { format: "png", source: { location: { bucket: "b", key: "k" } } } }],
      },
    ]);
    expect(messages[0]?.parts[0]).toEqual({
      type: "file",
      file: { mediaType: "image/png", location: { kind: "s3", bucket: "b", key: "k" } },
    });
  });

  it("error tool results derive errorText from text content", () => {
    const messages = strandsMessagesToCanonical([
      {
        role: "user",
        content: [
          { toolResult: { toolUseId: "t1", status: "error", content: [{ text: "boom" }] } },
        ],
      },
    ]);
    expect(messages[0]?.parts[0]).toMatchObject({ status: "error", errorText: "boom" });
  });

  it("accepts in-process class-shaped messages", () => {
    const messages = strandsMessagesToCanonical([
      { role: "assistant", content: [{ type: "textBlock", text: "hi" }] },
    ]);
    expect(messages[0]?.parts).toEqual([{ type: "text", text: "hi" }]);
  });
});

describe("P1: message round-trips (lossless subset)", () => {
  it("P1: canonical → Strands → canonical preserves text, tools, reasoning fidelity", () => {
    const history: CanonicalMessage[] = [
      user("What is 2+3?"),
      assistant([
        { type: "reasoning", text: "add", signature: "sig-1" },
        {
          type: "tool-call",
          toolCallId: "t1",
          toolName: "calc",
          input: { a: 2, b: 3 },
          providerExecuted: true,
        },
      ]),
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "calc",
            status: "success",
            content: [{ type: "text", text: "5" }],
          },
        ],
      },
      assistant([{ type: "text", text: "5" }]),
    ];
    const { messages } = canonicalToStrandsMessages(history);
    const back = strandsMessagesToCanonical(messages);
    expect(back).toEqual(history);
  });

  it("P1: reasoning providerData round-trips through the record form", () => {
    const history: CanonicalMessage[] = [
      assistant([
        {
          type: "reasoning",
          text: "think",
          providerData: { provider: "anthropic", modelId: "m1", data: { token: "abc" } },
        },
      ]),
    ];
    const { messages } = canonicalToStrandsMessages(history);
    expect(strandsMessagesToCanonical(messages)).toEqual(history);
  });

  // P1 generator: the documented lossless subset (TC-M18). Excluded
  // as lossy by design, each covered by its own tests: system
  // messages (extracted to systemPrompt), citations, data/source/
  // step-start parts, message metadata, file urls and S3 locations
  // (ADR-034), image filenames (Strands image blocks carry no name),
  // pdf filenames with extensions (document name strips them),
  // providerExecuted absent/false (Strands back-conversion sets
  // true), tool-call reasoningSignature and approval state (no
  // Strands history field), denied results, blank or
  // whitespace-only texts, and — UI leg only — message ids on tool
  // messages and post-tool assistant segments (the ADR-030 merge
  // keeps the first segment's id).
  it("P1: canonical → Strands → canonical is the identity on the lossless subset", async () => {
    await fc.assert(
      fc.property(historyArb("strands"), (history) => {
        const { messages, systemPrompt } = canonicalToStrandsMessages(history);
        expect(systemPrompt).toBeUndefined();
        expect(strandsMessagesToCanonical(messages)).toEqual(history);
      }),
      { seed: 20261221, numRuns: 500 },
    );
  });

  it("P1: canonical → UI → canonical is the identity on the lossless subset", async () => {
    await fc.assert(
      fc.property(historyArb("ui"), (history) => {
        let minted = 0;
        const uiMessages = canonicalToUIMessages(history, {
          generateId: () => {
            minted += 1;
            return `minted-${String(minted)}`;
          },
        });
        expect(minted, "every UI message carries a preserved canonical id").toBe(0);
        expect(uiMessagesToCanonical(uiMessages, { turn: { kind: "submit" } })).toEqual(history);
      }),
      { seed: 20261221, numRuns: 500 },
    );
  });

  // Regression (found by P1 shrinking, seed 20261221; fixed in B7 by
  // accepting "" as a present id inbound): a canonical
  // tool-call with toolCallId "" converts to a UI dynamic-tool part
  // with toolCallId "", but uiMessagesToCanonical then rejects that
  // same part with AdapterInputError ("Tool part in history is
  // missing its toolCallId"), so canonical → UI → canonical throws
  // instead of round-tripping. Streaming paths accept "" ids (P5),
  // and the Strands history leg round-trips them; only the UI
  // history inbound treats "" as missing. Fix belongs in
  // src/ai-sdk/messages-in-tool.ts.
  it("P1 regression: empty toolCallId round-trips through UI history", () => {
    // Message ids are part of the lossless subset (the UI leg mints
    // ids for id-less canonical messages, which then round-trip back).
    const history: CanonicalMessage[] = [
      { ...user("go"), id: "u-1" },
      {
        ...assistant([
          {
            type: "tool-call",
            toolCallId: "",
            toolName: "calc",
            input: {},
            providerExecuted: true,
          },
        ]),
        id: "a-1",
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "",
            toolName: "calc",
            status: "success",
            content: [{ type: "text", text: "ok" }],
          },
        ],
      },
    ];
    const uiMessages = canonicalToUIMessages(history);
    expect(uiMessagesToCanonical(uiMessages, { turn: { kind: "submit" } })).toEqual(history);
  });
});

/* P1 history generator (lossless subset). */

const p1TextArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ minLength: 1, maxLength: 30 }).filter((text) => text.trim().length > 0),
  fc.constantFrom("😀", "e\u0301", "héllo 🌍", "__proto__", "\uD83D", "\uDE00", "a".repeat(1000)),
);

const p1JsonArb: fc.Arbitrary<JsonValue> = fc.letrec<{ json: JsonValue }>((tie) => ({
  json: fc.oneof(
    { depthSize: "small", maxDepth: 3 },
    fc.constant(null),
    fc.boolean(),
    fc.integer({ min: -1_000_000, max: 1_000_000 }),
    fc.double({ noNaN: true, noDefaultInfinity: true }).filter((value) => !Object.is(value, -0)),
    p1TextArb,
    fc.array(tie("json"), { maxLength: 3 }),
    fc
      .array(fc.tuple(p1TextArb, tie("json")), { maxLength: 3 })
      .map((entries) => Object.fromEntries(entries) as Record<string, JsonValue>),
    fc.constant<JsonValue>([[[["deep"]]]]),
  ),
})).json;

const p1BaseNameArb: fc.Arbitrary<string> = fc
  .array(
    fc
      .integer({ min: 0, max: 36 })
      .map((code) => "abcdefghijklmnopqrstuvwxyz0123456789-".charAt(code)),
    { minLength: 1, maxLength: 10 },
  )
  .map((chars) => chars.join(""));

type P1FileSpec = {
  readonly mediaType: string;
  readonly data: string;
  readonly filename?: string;
};

const p1FileArb: fc.Arbitrary<P1FileSpec> = fc.oneof(
  fc.constant<P1FileSpec>({ mediaType: "image/png", data: "aGk=" }),
  // Pdf files always carry an extensionless filename: Strands
  // document blocks require a name, so a nameless pdf gains one on
  // the way back and is outside the lossless subset.
  p1BaseNameArb.map((filename): P1FileSpec => ({
    mediaType: "application/pdf",
    data: "aGk=",
    filename,
  })),
);

type P1ReasoningSpec =
  | { readonly kind: "signed"; readonly text: string; readonly signature: string }
  | { readonly kind: "signature-only"; readonly signature: string }
  | { readonly kind: "provider-data"; readonly text: string; readonly data: JsonValue }
  | { readonly kind: "redacted" }
  | { readonly kind: "plain"; readonly text: string };

const p1ReasoningArb: fc.Arbitrary<P1ReasoningSpec> = fc.oneof(
  fc.record({
    kind: fc.constant("signed" as const),
    text: p1TextArb,
    signature: p1TextArb,
  }),
  fc.record({ kind: fc.constant("signature-only" as const), signature: p1TextArb }),
  fc.record({
    kind: fc.constant("provider-data" as const),
    text: p1TextArb,
    data: p1JsonArb,
  }),
  fc.constant<P1ReasoningSpec>({ kind: "redacted" }),
  fc.record({ kind: fc.constant("plain" as const), text: p1TextArb }),
);

type P1ResultSpec =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "json"; readonly value: JsonValue }
  | { readonly kind: "mixed"; readonly text: string; readonly value: JsonValue }
  | { readonly kind: "file"; readonly file: P1FileSpec }
  | { readonly kind: "error"; readonly errorText: string };

const p1ResultArb: fc.Arbitrary<P1ResultSpec> = fc.oneof(
  fc.record({ kind: fc.constant("text" as const), text: p1TextArb }),
  fc.record({ kind: fc.constant("json" as const), value: p1JsonArb }),
  fc.record({ kind: fc.constant("mixed" as const), text: p1TextArb, value: p1JsonArb }),
  fc.record({ kind: fc.constant("file" as const), file: p1FileArb }),
  fc.record({ kind: fc.constant("error" as const), errorText: p1TextArb }),
);

type P1CallSpec = {
  readonly toolName: string;
  readonly input: JsonValue;
  readonly result: P1ResultSpec;
};

const p1CallArb: fc.Arbitrary<P1CallSpec> = fc.record({
  toolName: fc.constantFrom("calc", "search", "render"),
  input: p1JsonArb,
  result: p1ResultArb,
});

type P1TurnSpec = {
  readonly userText: string;
  readonly files: readonly P1FileSpec[];
  readonly reasoning: readonly P1ReasoningSpec[];
  readonly preToolText: string | undefined;
  readonly calls: readonly P1CallSpec[];
  readonly replyTexts: readonly string[];
  readonly finalText: string | undefined;
};

const p1TurnArb: fc.Arbitrary<P1TurnSpec> = fc.record({
  userText: p1TextArb,
  files: fc.array(p1FileArb, { maxLength: 2 }),
  reasoning: fc.array(p1ReasoningArb, { maxLength: 2 }),
  preToolText: fc.option(p1TextArb, { nil: undefined }),
  calls: fc.array(p1CallArb, { maxLength: 3 }),
  replyTexts: fc.array(p1TextArb, { minLength: 1, maxLength: 2 }),
  finalText: fc.option(p1TextArb, { nil: undefined }),
});

// The UI pool excludes the empty id: inbound history validation
// rejects tool parts whose toolCallId is "" (see the skipped P1
// regression below), so empty ids are outside the UI lossless
// subset. The Strands pool keeps "" (toolUseId round-trips verbatim).
const P1_ID_POOLS = {
  strands: ["t-1", "__proto__", "", "t-4", "t-5", "t-6", "t-7", "t-8", "t-9"],
  ui: ["t-1", "__proto__", "t-3", "t-4", "t-5", "t-6", "t-7", "t-8", "t-9"],
} as const;

function p1ReasoningPart(spec: P1ReasoningSpec): CanonicalMessage["parts"][number] {
  switch (spec.kind) {
    case "signed":
      return { type: "reasoning", text: spec.text, signature: spec.signature };
    case "signature-only":
      return { type: "reasoning", text: "", signature: spec.signature };
    case "provider-data":
      return {
        type: "reasoning",
        text: spec.text,
        providerData: { provider: "anthropic", modelId: "m1", data: spec.data },
      };
    case "redacted":
      return { type: "reasoning", text: "", redactedContent: "QUJD" };
    case "plain":
      return { type: "reasoning", text: spec.text };
  }
}

function p1ResultPart(
  spec: P1CallSpec,
  toolCallId: string,
  leg: "strands" | "ui",
): CanonicalMessage["parts"][number] {
  const result = spec.result;
  switch (result.kind) {
    case "text":
      return {
        type: "tool-result",
        toolCallId,
        toolName: spec.toolName,
        status: "success",
        content: [{ type: "text", text: result.text }],
      };
    case "json":
      return {
        type: "tool-result",
        toolCallId,
        toolName: spec.toolName,
        status: "success",
        content: [{ type: "json", value: result.value }],
      };
    case "mixed":
      return {
        type: "tool-result",
        toolCallId,
        toolName: spec.toolName,
        status: "success",
        content: [
          { type: "text", text: result.text },
          { type: "json", value: result.value },
        ],
      };
    case "file":
      return {
        type: "tool-result",
        toolCallId,
        toolName: spec.toolName,
        status: "success",
        content: [{ type: "file", file: result.file }],
      };
    case "error":
      // The Strands form carries the error text as text content; the
      // UI form carries it as errorText with empty content. Each leg
      // generates its own lossless form.
      return leg === "strands"
        ? {
            type: "tool-result",
            toolCallId,
            toolName: spec.toolName,
            status: "error",
            content: [{ type: "text", text: result.errorText }],
            errorText: result.errorText,
          }
        : {
            type: "tool-result",
            toolCallId,
            toolName: spec.toolName,
            status: "error",
            content: [],
            errorText: result.errorText,
          };
  }
}

function historyArb(leg: "strands" | "ui"): fc.Arbitrary<CanonicalMessage[]> {
  return fc.array(p1TurnArb, { minLength: 1, maxLength: 3 }).map((turns) => {
    const history: CanonicalMessage[] = [];
    let messageCounter = 0;
    let callCounter = 0;
    const nextId = (): string => {
      const id = `m-${String(messageCounter)}`;
      messageCounter += 1;
      return id;
    };
    for (const turn of turns) {
      history.push({
        id: nextId(),
        role: "user",
        parts: [
          { type: "text", text: turn.userText },
          ...turn.files.map((file) => ({ type: "file" as const, file })),
        ],
      });
      const reasoningParts = turn.reasoning.map(p1ReasoningPart);
      if (turn.calls.length === 0) {
        history.push({
          id: nextId(),
          role: "assistant",
          parts: [
            ...reasoningParts,
            ...turn.replyTexts.map((text) => ({ type: "text" as const, text })),
          ],
        });
        continue;
      }
      const callIds = turn.calls.map(() => {
        const id = P1_ID_POOLS[leg][callCounter] ?? `t-${String(callCounter)}`;
        callCounter += 1;
        return id;
      });
      history.push({
        id: nextId(),
        role: "assistant",
        parts: [
          ...reasoningParts,
          ...(turn.preToolText === undefined
            ? []
            : [{ type: "text" as const, text: turn.preToolText }]),
          ...turn.calls.map((call, index) => ({
            type: "tool-call" as const,
            toolCallId: callIds[index] ?? "",
            toolName: call.toolName,
            input: call.input,
            providerExecuted: true,
          })),
        ],
      });
      const toolMessageId = leg === "strands" ? nextId() : undefined;
      history.push({
        ...(toolMessageId === undefined ? {} : { id: toolMessageId }),
        role: "tool",
        parts: turn.calls.map((call, index) => p1ResultPart(call, callIds[index] ?? "", leg)),
      });
      if (turn.finalText !== undefined) {
        const finalId = leg === "strands" ? nextId() : undefined;
        history.push({
          ...(finalId === undefined ? {} : { id: finalId }),
          role: "assistant",
          parts: [{ type: "text", text: turn.finalText }],
        });
      }
    }
    return history;
  });
}

describe("extractInterruptResponses", () => {
  it("passes strands-interrupt-response data parts through", () => {
    const responses = extractInterruptResponses([
      {
        role: "user",
        parts: [
          {
            type: "data",
            name: "strands-interrupt-response",
            data: { interruptId: "i1", response: "yes" },
          },
        ],
      },
    ]);
    expect(responses).toEqual([{ interruptResponse: { interruptId: "i1", response: "yes" } }]);
  });

  it("converts interrupt-linked approval decisions", () => {
    const responses = extractInterruptResponses([
      assistant([
        {
          type: "tool-call",
          toolCallId: "t1",
          toolName: "calc",
          input: {},
          approval: {
            approvalId: "tool:t1:approval",
            status: "denied",
            reason: "nope",
            interruptId: "tool:t1:approval",
          },
        },
      ]),
    ]);
    expect(responses).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:t1:approval",
          response: { approved: false, reason: "nope" },
        },
      },
    ]);
  });

  it("ignores stateless approvals and requested states", () => {
    const responses = extractInterruptResponses([
      assistant([
        {
          type: "tool-call",
          toolCallId: "t1",
          toolName: "calc",
          input: {},
          approval: { approvalId: "tool:t1:approval", status: "approved" },
        },
        {
          type: "tool-call",
          toolCallId: "t2",
          toolName: "calc",
          input: {},
          approval: {
            approvalId: "tool:t2:approval",
            status: "requested",
            interruptId: "tool:t2:approval",
          },
        },
      ]),
    ]);
    expect(responses).toEqual([]);
  });
});

describe("S3 media locations (ADR-034)", () => {
  const s3ToolResultHistory = (content: unknown[]): unknown[] => [
    {
      role: "assistant",
      content: [{ toolUse: { name: "render", toolUseId: "t1", input: {} } }],
    },
    {
      role: "user",
      content: [{ toolResult: { toolUseId: "t1", status: "success", content } }],
    },
  ];

  it("maps docx and csv S3 documents to their real media types", () => {
    const messages = strandsMessagesToCanonical(
      s3ToolResultHistory([
        {
          document: {
            name: "report.docx",
            format: "docx",
            source: { location: { bucket: "docs", key: "report.docx" } },
          },
        },
        {
          document: {
            name: "data.csv",
            format: "csv",
            source: { location: { bucket: "docs", key: "data.csv", region: "us-west-2" } },
          },
        },
      ]),
    );
    expect(messages[1]?.parts[0]).toMatchObject({
      content: [
        {
          type: "file",
          file: {
            mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            location: { kind: "s3", bucket: "docs", key: "report.docx" },
            filename: "report.docx",
          },
        },
        {
          type: "file",
          file: {
            mediaType: "text/csv",
            location: { kind: "s3", bucket: "docs", key: "data.csv", region: "us-west-2" },
            filename: "data.csv",
          },
        },
      ],
    });
  });

  it("drops unknown-format S3 tool-result media without fabricating a file", () => {
    const warnings: AdapterWarning[] = [];
    const messages = strandsMessagesToCanonical(
      s3ToolResultHistory([
        { image: { format: "xyz", source: { location: { bucket: "b", key: "k" } } } },
        { text: "done" },
      ]),
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(messages[1]?.parts[0]).toMatchObject({
      content: [{ type: "text", text: "done" }],
    });
    expect(warnings.map((warning) => warning.code)).toEqual(["unsupported-media-dropped"]);
  });

  it("round-trips Strands S3 tool result → canonical → UI descriptor → canonical → Strands", () => {
    const canonical = strandsMessagesToCanonical(
      s3ToolResultHistory([
        {
          document: {
            name: "report.docx",
            format: "docx",
            source: { location: { bucket: "docs", key: "report.docx", region: "eu-west-1" } },
          },
        },
      ]),
    );
    const resultPart = canonical[1]?.parts[0];
    expect(resultPart?.type).toBe("tool-result");
    if (resultPart?.type !== "tool-result") {
      return;
    }
    const uiOutput = contentToUiOutput(resultPart.content);
    expect(uiOutput).toEqual([
      {
        type: "file",
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        location: { kind: "s3", bucket: "docs", key: "report.docx", region: "eu-west-1" },
        filename: "report.docx",
      },
    ]);
    const backContent = uiOutputToContent(uiOutput);
    expect(backContent).toEqual(resultPart.content);
    const history: CanonicalMessage[] = [
      assistant([{ type: "tool-call", toolCallId: "t1", toolName: "render", input: {} }]),
      {
        role: "tool",
        parts: [{ type: "tool-result", toolCallId: "t1", status: "success", content: backContent }],
      },
    ];
    const { messages } = canonicalToStrandsMessages(history);
    expect(messages[1]?.content).toEqual([
      {
        toolResult: {
          toolUseId: "t1",
          status: "success",
          content: [
            {
              document: {
                name: "report",
                format: "docx",
                source: {
                  location: { bucket: "docs", key: "report.docx", region: "eu-west-1" },
                },
              },
            },
          ],
        },
      },
    ]);
  });

  it("reconstructs S3 sources from canonical file locations for every media kind", () => {
    const { messages } = canonicalToStrandsMessages([
      {
        role: "user",
        parts: [
          {
            type: "file",
            file: {
              mediaType: "image/png",
              location: { kind: "s3", bucket: "b", key: "i.png" },
            },
          },
          {
            type: "file",
            file: {
              mediaType: "audio/mpeg",
              location: { kind: "s3", bucket: "b", key: "a.mp3", region: "us-east-1" },
            },
          },
          {
            type: "file",
            file: { mediaType: "video/mp4", location: { kind: "s3", bucket: "b", key: "v.mp4" } },
          },
          {
            type: "file",
            file: {
              mediaType: "text/csv",
              filename: "d.csv",
              location: { kind: "s3", bucket: "b", key: "d.csv" },
            },
          },
        ],
      },
    ]);
    expect(messages[0]?.content).toEqual([
      { image: { format: "png", source: { location: { bucket: "b", key: "i.png" } } } },
      {
        audio: {
          format: "mp3",
          source: { location: { bucket: "b", key: "a.mp3", region: "us-east-1" } },
        },
      },
      { video: { format: "mp4", source: { location: { bucket: "b", key: "v.mp4" } } } },
      {
        document: {
          name: "d",
          format: "csv",
          source: { location: { bucket: "b", key: "d.csv" } },
        },
      },
    ]);
  });

  it("drops an unmappable media type carrying a location with unsupported-media-dropped", () => {
    const warnings: AdapterWarning[] = [];
    const { messages } = canonicalToStrandsMessages(
      [
        assistant([{ type: "tool-call", toolCallId: "t1", toolName: "render", input: {} }]),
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
                  file: {
                    mediaType: "application/zip",
                    location: { kind: "s3", bucket: "b", key: "a.zip" },
                  },
                },
              ],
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
    expect(messages[1]?.content).toEqual([
      { toolResult: { toolUseId: "t1", status: "success", content: [] } },
    ]);
    expect(warnings.map((warning) => warning.code)).toEqual(["unsupported-media-dropped"]);
  });
});
