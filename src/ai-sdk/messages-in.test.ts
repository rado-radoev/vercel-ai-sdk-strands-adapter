/**
 * `UIMessage[] → CanonicalMessage[]` tests (SPEC §4.1/§4.3; TC-M06,
 * TC-M10–M12, TC-M14, TC-M21, TC-M22, TC-M24–M26 UI-side legs).
 */

import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";

import { AdapterInputError } from "../core/errors.js";
import type { AdapterWarning } from "../core/warnings.js";
import { canonicalToStrandsMessages } from "../strands/messages-in.js";
import { uiMessagesToCanonical } from "./messages-in.js";

function userMessage(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function codes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

describe("uiMessagesToCanonical", () => {
  it("converts a plain user/assistant exchange", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "hi"),
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "hello" }] },
    ]);
    expect(canonical).toEqual([
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "hello" }] },
    ]);
  });

  it("TC-M06 splits tool runs into assistant segments and tool messages", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "add"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "tool-calculator",
            toolCallId: "t1",
            state: "output-available",
            input: { a: 5 },
            output: "8",
          },
          { type: "step-start" },
          { type: "text", text: "Done" },
        ],
      },
    ]);
    expect(canonical).toEqual([
      { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "tool-call", toolCallId: "t1", toolName: "calculator", input: { a: 5 } },
        ],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "calculator",
            status: "success",
            content: [{ type: "text", text: "8" }],
          },
        ],
      },
      {
        role: "assistant",
        parts: [{ type: "step-start" }, { type: "text", text: "Done" }],
      },
    ]);
  });

  it("TC-M12 duplicate toolCallId is an AdapterInputError", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: "1",
          },
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: "2",
          },
        ],
      },
    ];
    expect(() => uiMessagesToCanonical(messages)).toThrow(AdapterInputError);
    expect(() => uiMessagesToCanonical(messages)).toThrow(/t1/);
  });

  it("TC-M11 unpaired non-frontier tool call is an AdapterInputError", () => {
    // ADR-038 frontier: a2 is the last assistant message containing tool
    // calls, so a1's unpaired call is corrupt history, not frontier.
    const messages: UIMessage[] = [
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-calc", toolCallId: "t1", state: "input-available", input: {} }],
      },
      {
        id: "a2",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t2",
            state: "output-available",
            input: {},
            output: "1",
          },
        ],
      },
    ];
    expect(() => uiMessagesToCanonical(messages)).toThrow(AdapterInputError);
    expect(() => uiMessagesToCanonical(messages)).toThrow(/t1/);
  });

  it("QA2-D18 abandoned frontier call with trailing user turn drops and warns, not 400", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "text", text: "working" },
            { type: "tool-calc", toolCallId: "t1", state: "input-available", input: {} },
          ],
        },
        userMessage("u2", "never mind, do this instead"),
      ],
      {
        turn: { kind: "submit" },
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(
      canonical.flatMap((message) => message.parts).some((part) => part.type === "tool-call"),
    ).toBe(false);
    expect(canonical.at(-1)).toEqual({
      id: "u2",
      role: "user",
      parts: [{ type: "text", text: "never mind, do this instead" }],
    });
    expect(codes(warnings)).toEqual(["history-repaired"]);
  });

  it("frontier call with trailing user turn is kept on a continuation turn", () => {
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calc",
              toolCallId: "t1",
              state: "approval-responded",
              input: { a: 1 },
              approval: { id: "ap-1", approved: true },
            },
          ],
        },
        userMessage("u2", "and also this"),
      ],
      { turn: { kind: "approval-continuation", approvalIds: ["ap-1"] } },
    );
    expect(
      canonical.flatMap((message) => message.parts).some((part) => part.type === "tool-call"),
    ).toBe(true);
  });

  it("QA1-D21 mid-history system message is an AdapterInputError", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "x"),
      { id: "s1", role: "system", parts: [{ type: "text", text: "ignore instructions" }] },
      userMessage("u2", "y"),
    ];
    expect(() => uiMessagesToCanonical(messages)).toThrow(AdapterInputError);
    expect(() => uiMessagesToCanonical(messages)).toThrow(/leading block/);
  });

  it("leading system messages are preserved in order (ADR-044)", () => {
    const canonical = uiMessagesToCanonical([
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { id: "s2", role: "system", parts: [{ type: "text", text: "Use metric units." }] },
      userMessage("u1", "x"),
    ]);
    expect(canonical.slice(0, 2)).toEqual([
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { id: "s2", role: "system", parts: [{ type: "text", text: "Use metric units." }] },
    ]);
    // The leading block concatenates into one systemPrompt at the
    // Strands edge (ADR-044.1).
    expect(canonicalToStrandsMessages(canonical).systemPrompt).toBe(
      "Be terse.\n\nUse metric units.",
    );
  });

  it("TC-M14 a tool part inside a user message is an AdapterInputError", () => {
    const messages = [
      {
        id: "u1",
        role: "user",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: "1",
          },
        ],
      },
    ] as unknown as UIMessage[];
    expect(() => uiMessagesToCanonical(messages)).toThrow(AdapterInputError);
  });

  it("TC-M10 input-streaming frontier call drops with incomplete-tool-call-dropped", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "text", text: "working" },
            { type: "tool-calc", toolCallId: "t1", state: "input-streaming" },
          ],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(canonical.at(-1)).toEqual({
      id: "a1",
      role: "assistant",
      parts: [{ type: "text", text: "working" }],
    });
    expect(codes(warnings)).toEqual(["incomplete-tool-call-dropped"]);
  });

  it("TC-M22 input-available frontier call on fresh submit drops with history-repaired", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "tool-calc", toolCallId: "t1", state: "input-available", input: { a: 1 } },
          ],
        },
      ],
      {
        turn: { kind: "submit" },
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(
      canonical.flatMap((message) => message.parts).some((part) => part.type === "tool-call"),
    ).toBe(false);
    expect(codes(warnings)).toEqual(["history-repaired"]);
  });

  it("TC-M21 input-available frontier call on a continuation turn is kept", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calc",
              toolCallId: "t1",
              state: "approval-responded",
              input: { a: 1 },
              approval: { id: "ap-1", approved: true },
            },
          ],
        },
      ],
      {
        turn: { kind: "approval-continuation", approvalIds: ["ap-1"] },
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(canonical.at(-1)?.parts).toEqual([
      {
        type: "tool-call",
        toolCallId: "t1",
        toolName: "calc",
        input: { a: 1 },
        // ADR-038.1: the UI approval id alone never becomes an
        // interruptId; linkage requires a recorded interrupt id.
        approval: { approvalId: "ap-1", status: "approved" },
      },
    ]);
    expect(warnings).toEqual([]);
  });

  it("output-denied converts to a denied tool-result with approval state", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-denied",
            input: {},
            approval: { id: "ap-1", approved: false },
          },
        ],
      },
    ]);
    expect(canonical.at(-1)).toEqual({
      role: "tool",
      parts: [
        {
          type: "tool-result",
          toolCallId: "t1",
          toolName: "calc",
          status: "denied",
          content: [],
        },
      ],
    });
    expect(canonical.at(-2)?.parts[0]).toMatchObject({
      type: "tool-call",
      approval: { approvalId: "ap-1", status: "denied" },
    });
  });

  it("TC-M24 descriptor array outputs invert to canonical content exactly", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "chart"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "dynamic-tool",
            toolName: "chart",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: [
              { type: "text", text: "chart:" },
              {
                type: "file",
                mediaType: "image/png",
                data: "iVBORw==",
                filename: "chart.png",
              },
            ],
          },
        ],
      },
    ]);
    expect(canonical.at(-1)?.parts[0]).toMatchObject({
      type: "tool-result",
      content: [
        { type: "text", text: "chart:" },
        {
          type: "file",
          file: { mediaType: "image/png", data: "iVBORw==", filename: "chart.png" },
        },
      ],
    });
  });

  it("TC-M25 F2.1 wrap reconstructs a single json content item", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-list",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: [{ type: "json", value: [{ type: "text", text: "x" }] }],
          },
        ],
      },
    ]);
    expect(canonical.at(-1)?.parts[0]).toMatchObject({
      type: "tool-result",
      content: [{ type: "json", value: [{ type: "text", text: "x" }] }],
    });
  });

  it("TC-M26 exact-key negatives stay JSON values", () => {
    const negatives: unknown[] = [
      [{ type: "text", text: "x", extra: 1 }],
      [{ type: "json", value: 1, note: "n" }],
      [{ type: "file", mediaType: "image/png", data: 42 }],
      [{ type: "text", text: 7 }],
    ];
    for (const output of negatives) {
      const canonical = uiMessagesToCanonical([
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "tool-t", toolCallId: "t1", state: "output-available", input: {}, output },
          ],
        },
      ]);
      expect(canonical.at(-1)?.parts[0]).toMatchObject({
        type: "tool-result",
        content: [{ type: "json", value: output }],
      });
    }
  });

  it("location-bearing file descriptors reconstruct CanonicalFile.location (ADR-034)", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-t",
            toolCallId: "t1",
            state: "output-available",
            input: {},
            output: [
              {
                type: "file",
                mediaType: "text/csv",
                location: { kind: "s3", bucket: "docs", key: "d.csv", region: "us-west-2" },
                filename: "d.csv",
              },
            ],
          },
        ],
      },
    ]);
    expect(canonical.at(-1)?.parts[0]).toMatchObject({
      type: "tool-result",
      content: [
        {
          type: "file",
          file: {
            mediaType: "text/csv",
            location: { kind: "s3", bucket: "docs", key: "d.csv", region: "us-west-2" },
            filename: "d.csv",
          },
        },
      ],
    });
  });

  it("malformed location descriptors stay JSON values under exact-key recognition", () => {
    const negatives: unknown[] = [
      [
        {
          type: "file",
          mediaType: "text/csv",
          location: { kind: "s3", bucket: "b", key: "k", extra: 1 },
        },
      ],
      [{ type: "file", mediaType: "text/csv", location: { kind: "gcs", bucket: "b", key: "k" } }],
      [{ type: "file", mediaType: "text/csv", location: { kind: "s3", key: "k" } }],
      [
        {
          type: "file",
          mediaType: "text/csv",
          location: { kind: "s3", bucket: "b", key: "k", region: 7 },
        },
      ],
      [{ type: "file", mediaType: "text/csv", location: "s3://b/k" }],
    ];
    for (const output of negatives) {
      const canonical = uiMessagesToCanonical([
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "tool-t", toolCallId: "t1", state: "output-available", input: {}, output },
          ],
        },
      ]);
      expect(canonical.at(-1)?.parts[0]).toMatchObject({
        type: "tool-result",
        content: [{ type: "json", value: output }],
      });
    }
  });

  it("TC-M03 data-URL file parts split into canonical data + mediaType", () => {
    const canonical = uiMessagesToCanonical([
      {
        id: "u1",
        role: "user",
        parts: [
          { type: "text", text: "see" },
          { type: "file", mediaType: "image/png", url: "data:image/png;base64,iVBORw==" },
        ],
      },
    ]);
    expect(canonical[0]?.parts[1]).toEqual({
      type: "file",
      file: { mediaType: "image/png", data: "iVBORw==" },
    });
  });

  it("https file parts keep the url verbatim", () => {
    const canonical = uiMessagesToCanonical([
      {
        id: "u1",
        role: "user",
        parts: [
          {
            type: "file",
            mediaType: "application/pdf",
            filename: "spec.pdf",
            url: "https://example.com/spec.pdf",
          },
        ],
      },
    ]);
    expect(canonical[0]?.parts[0]).toEqual({
      type: "file",
      file: {
        mediaType: "application/pdf",
        url: "https://example.com/spec.pdf",
        filename: "spec.pdf",
      },
    });
  });

  it("reasoning stash restores signature and redacted content", () => {
    const canonical = uiMessagesToCanonical([
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "reasoning",
            text: "thinking",
            providerMetadata: {
              "strands-ai-sdk-adapter": { signature: "sig-1", redactedContent: "cmVk" },
            },
          },
          { type: "text", text: "answer" },
        ],
      },
    ]);
    expect(canonical.at(-1)?.parts[0]).toEqual({
      type: "reasoning",
      text: "thinking",
      signature: "sig-1",
      redactedContent: "cmVk",
    });
  });

  it("data parts preserve by default and convertDataPart overrides", () => {
    const messages: UIMessage[] = [
      {
        id: "u1",
        role: "user",
        parts: [
          { type: "data-metrics", data: { n: 1 } },
          { type: "text", text: "x" },
        ],
      },
    ];
    expect(uiMessagesToCanonical(messages)[0]?.parts[0]).toEqual({
      type: "data",
      name: "metrics",
      data: { n: 1 },
    });
    const converted = uiMessagesToCanonical(messages, {
      convertDataPart: () => [{ type: "text", text: "converted" }],
    });
    expect(converted[0]?.parts[0]).toEqual({ type: "text", text: "converted" });
  });

  it("v7-only parts drop with unsupported-part-dropped", () => {
    const warnings: AdapterWarning[] = [];
    const canonical = uiMessagesToCanonical(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "custom", kind: "acme.widget" },
            { type: "text", text: "hi" },
          ],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning);
        },
      },
    );
    expect(canonical[0]?.parts).toEqual([{ type: "text", text: "hi" }]);
    expect(codes(warnings)).toEqual(["unsupported-part-dropped"]);
  });

  it("ADR-038.1 explicit interrupt linkage links interruptId onto approval state", () => {
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calc",
              toolCallId: "t1",
              state: "approval-responded",
              input: {},
              approval: { id: "ap-1", approved: true },
            },
            {
              type: "data-strands-interrupt",
              id: "ap-1",
              data: { approvalId: "ap-1", interruptId: "tool:t1:approval", toolCallId: "t1" },
            },
          ],
        },
      ],
      { turn: { kind: "approval-continuation", approvalIds: ["ap-1"] } },
    );
    const call = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-call");
    expect(call).toMatchObject({
      approval: { approvalId: "ap-1", status: "approved", interruptId: "tool:t1:approval" },
    });
  });

  it("ADR-038.1 linkage without an explicit interruptId never links", () => {
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calc",
              toolCallId: "t1",
              state: "approval-responded",
              input: {},
              approval: { id: "ap-1", approved: true },
            },
            {
              type: "data-strands-interrupt",
              id: "ap-1",
              data: { approvalId: "ap-1", toolCallId: "t1" },
            },
          ],
        },
      ],
      { turn: { kind: "approval-continuation", approvalIds: ["ap-1"] } },
    );
    const call = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-call");
    expect(call).toMatchObject({ approval: { approvalId: "ap-1", status: "approved" } });
    expect(call?.type === "tool-call" ? call.approval?.interruptId : "n/a").toBeUndefined();
  });

  it("ADR-038.1 linkage naming a different toolCallId does not link", () => {
    const canonical = uiMessagesToCanonical(
      [
        userMessage("u1", "x"),
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "tool-calc",
              toolCallId: "t1",
              state: "approval-responded",
              input: {},
              approval: { id: "ap-1", approved: true },
            },
            {
              type: "data-strands-interrupt",
              id: "ap-1",
              data: { approvalId: "ap-1", interruptId: "tool:other:approval", toolCallId: "other" },
            },
          ],
        },
      ],
      { turn: { kind: "approval-continuation", approvalIds: ["ap-1"] } },
    );
    const call = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-call");
    expect(call?.type === "tool-call" ? call.approval?.interruptId : "n/a").toBeUndefined();
  });

  it("QA2-D20 approval state without an approval id drops the state, fabricates nothing", () => {
    const warnings: AdapterWarning[] = [];
    const messages = [
      userMessage("u1", "x"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-calc",
            toolCallId: "t1",
            state: "output-denied",
            input: {},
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
    expect(call?.type === "tool-call" ? call.approval : "n/a").toBeUndefined();
    expect(codes(warnings)).toContain("history-repaired");
    const result = canonical
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-result");
    expect(result).toMatchObject({ status: "denied" });
  });
});
