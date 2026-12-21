/**
 * `CanonicalMessage[] → UIMessage[]` tests (SPEC §4.2 + ADR-030 merge
 * rule; TC-M24/M25 reverse legs, TC-D04 merge leg, round-trip subset).
 */

import { describe, expect, it } from "vitest";

import { AdapterInputError } from "../core/errors.js";
import type { CanonicalMessage } from "../core/messages.js";
import { canonicalToUIMessages } from "./messages-out.js";
import { uiMessagesToCanonical } from "./messages-in.js";

describe("canonicalToUIMessages", () => {
  it("converts a plain exchange", () => {
    const ui = canonicalToUIMessages([
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "hello" }] },
    ]);
    expect(ui).toEqual([
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "hello" }] },
    ]);
  });

  it("TC-D04 merge rule folds assistant/tool/assistant into one UI message", () => {
    const ui = canonicalToUIMessages([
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
    expect(ui).toHaveLength(2);
    expect(ui[1]).toEqual({
      id: "a1",
      role: "assistant",
      parts: [
        { type: "step-start" },
        {
          type: "dynamic-tool",
          toolName: "calculator",
          toolCallId: "t1",
          state: "output-available",
          input: { a: 5 },
          output: "8",
        },
        { type: "step-start" },
        { type: "text", text: "Done" },
      ],
    });
  });

  it("static tools render typed parts; unknown tools render dynamic", () => {
    const ui = canonicalToUIMessages(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "tool-call", toolCallId: "t1", toolName: "known", input: {} },
            { type: "tool-call", toolCallId: "t2", toolName: "mystery", input: {} },
          ],
        },
      ],
      { staticTools: ["known"] },
    );
    expect(ui[0]?.parts[0]).toMatchObject({ type: "tool-known", state: "input-available" });
    expect(ui[0]?.parts[1]).toMatchObject({ type: "dynamic-tool", toolName: "mystery" });
  });

  it("denied results render output-denied with the approval id", () => {
    const ui = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "calc",
            input: {},
            approval: { approvalId: "ap-1", status: "denied", reason: "no" },
          },
        ],
      },
      {
        role: "tool",
        parts: [{ type: "tool-result", toolCallId: "t1", status: "denied", content: [] }],
      },
    ]);
    expect(ui[0]?.parts[0]).toMatchObject({
      state: "output-denied",
      approval: { id: "ap-1", approved: false, reason: "no" },
    });
  });

  it("error results render output-error with errorText fallback chain", () => {
    const ui = canonicalToUIMessages([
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
            status: "error",
            content: [{ type: "text", text: "boom detail" }],
          },
        ],
      },
    ]);
    expect(ui[0]?.parts[0]).toMatchObject({ state: "output-error", errorText: "boom detail" });
  });

  it("TC-M24 descriptor content reproduces the descriptor array exactly", () => {
    const ui = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "chart", input: {} }],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "success",
            content: [
              { type: "text", text: "chart:" },
              {
                type: "file",
                file: { mediaType: "image/png", data: "iVBORw==", filename: "chart.png" },
              },
            ],
          },
        ],
      },
    ]);
    expect(ui[0]?.parts[0]).toMatchObject({
      output: [
        { type: "text", text: "chart:" },
        { type: "file", mediaType: "image/png", data: "iVBORw==", filename: "chart.png" },
      ],
    });
  });

  it("TC-M25 descriptor-shaped JSON wraps on the way out", () => {
    const ui = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-call", toolCallId: "t1", toolName: "list", input: {} }],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool-result",
            toolCallId: "t1",
            status: "success",
            content: [{ type: "json", value: [{ type: "text", text: "x" }] }],
          },
        ],
      },
    ]);
    expect(ui[0]?.parts[0]).toMatchObject({
      output: [{ type: "json", value: [{ type: "text", text: "x" }] }],
    });
  });

  it("reasoning fidelity writes the stash providerMetadata", () => {
    const ui = canonicalToUIMessages([
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "thinking", signature: "sig-1" },
          { type: "text", text: "answer" },
        ],
      },
    ]);
    expect(ui[0]?.parts[0]).toEqual({
      type: "reasoning",
      text: "thinking",
      providerMetadata: { "strands-ai-sdk-adapter": { signature: "sig-1" } },
    });
  });

  it("a tool message with no preceding assistant is an AdapterInputError", () => {
    expect(() =>
      canonicalToUIMessages([
        {
          role: "tool",
          parts: [{ type: "tool-result", toolCallId: "t1", status: "success", content: [] }],
        },
      ]),
    ).toThrow(AdapterInputError);
  });

  it("a result for an unknown toolCallId is an AdapterInputError", () => {
    expect(() =>
      canonicalToUIMessages([
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "hi" }] },
        {
          role: "tool",
          parts: [{ type: "tool-result", toolCallId: "nope", status: "success", content: [] }],
        },
      ]),
    ).toThrow(AdapterInputError);
  });

  it("round-trips the lossless subset UI → canonical → UI", () => {
    const original = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "dynamic-tool",
            toolName: "calculator",
            toolCallId: "t1",
            state: "output-available",
            input: { a: 5, b: 3 },
            output: "8",
          },
          { type: "step-start" },
          { type: "text", text: "The answer is 8." },
        ],
      },
    ] as never[];
    const canonical: CanonicalMessage[] = uiMessagesToCanonical(original);
    const back = canonicalToUIMessages(canonical);
    expect(back).toEqual(original);
  });

  it("ADR-034: location-only file part degrades to strands-file-location data", () => {
    const warnings: string[] = [];
    const ui = canonicalToUIMessages(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "file",
              file: {
                mediaType: "application/pdf",
                location: { kind: "s3", bucket: "docs", key: "report.pdf", region: "us-east-1" },
                filename: "report.pdf",
              },
            },
          ],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning.code);
        },
      },
    );
    expect(ui[0]?.parts).toEqual([
      {
        type: "data-strands-file-location",
        data: {
          mediaType: "application/pdf",
          uri: "s3://docs/report.pdf",
          bucket: "docs",
          key: "report.pdf",
          region: "us-east-1",
          filename: "report.pdf",
        },
      },
    ]);
    expect(warnings).toContain("unsupported-media-dropped");
  });

  it("QA2-D20 denied result without approval state fabricates no approval id", () => {
    const warnings: string[] = [];
    const ui = canonicalToUIMessages(
      [
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "tool-call", toolCallId: "t1", toolName: "calc", input: {} }],
        },
        {
          role: "tool",
          parts: [{ type: "tool-result", toolCallId: "t1", status: "denied", content: [] }],
        },
      ],
      {
        onWarning: (warning) => {
          warnings.push(warning.code);
        },
      },
    );
    const part = ui[0]?.parts[0] as Record<string, unknown>;
    expect(part["state"]).toBe("output-error");
    expect(part["errorText"]).toBe("Tool execution denied by user");
    expect(part["approval"]).toBeUndefined();
    expect(warnings).toContain("history-repaired");
  });

  it("ADR-038.1 interrupt linkage persists as a data part and round-trips", () => {
    const history: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "x" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "calc",
            input: { a: 1 },
            approval: {
              approvalId: "ap-1",
              status: "approved",
              interruptId: "tool:t1:approval",
            },
          },
        ],
      },
    ];
    const ui = canonicalToUIMessages(history);
    expect(ui[1]?.parts).toContainEqual({
      type: "data-strands-interrupt",
      id: "ap-1",
      data: { approvalId: "ap-1", interruptId: "tool:t1:approval", toolCallId: "t1" },
    });
    const roundTripped = uiMessagesToCanonical(ui, {
      turn: { kind: "approval-continuation", approvalIds: ["ap-1"] },
    });
    const call = roundTripped
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-call");
    expect(call).toMatchObject({
      approval: { approvalId: "ap-1", status: "approved", interruptId: "tool:t1:approval" },
    });
  });
});
