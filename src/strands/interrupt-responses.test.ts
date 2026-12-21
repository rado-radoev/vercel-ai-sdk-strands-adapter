/**
 * Frontier-scoped interrupt-response extraction (ADR-038.7, QA2-D10).
 */
import { describe, expect, it } from "vitest";
import type { CanonicalMessage } from "../core/messages.js";
import { extractInterruptResponses } from "./interrupt-responses.js";

const linkedApproval = (
  status: "approved" | "denied" | "requested",
  overrides: Record<string, unknown> = {},
): CanonicalMessage => ({
  role: "assistant",
  parts: [
    {
      type: "tool-call",
      toolCallId: "t1",
      toolName: "calculator",
      input: { a: 2, b: 3 },
      approval: {
        approvalId: "tool:t1:approval",
        status,
        interruptId: "tool:t1:approval",
        ...overrides,
      },
    },
  ],
});

const resultFor = (toolCallId: string): CanonicalMessage => ({
  role: "tool",
  parts: [
    {
      type: "tool-result",
      toolCallId,
      toolName: "calculator",
      status: "success",
      content: [{ type: "text", text: "5" }],
    },
  ],
});

const dataResponse = (interruptId: string): CanonicalMessage => ({
  role: "user",
  parts: [
    {
      type: "data",
      name: "strands-interrupt-response",
      data: { interruptId, response: "yes" },
    },
  ],
});

describe("extractInterruptResponses (ADR-038.7)", () => {
  it("extracts decided interrupt-linked frontier approvals", () => {
    const responses = extractInterruptResponses([
      { role: "user", parts: [{ type: "text", text: "2+3?" }] },
      linkedApproval("approved"),
    ]);
    expect(responses).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:t1:approval",
          response: { approved: true },
        },
      },
    ]);
  });

  it("denied frontier approvals carry approved:false and the reason", () => {
    const responses = extractInterruptResponses([linkedApproval("denied", { reason: "not now" })]);
    expect(responses).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:t1:approval",
          response: { approved: false, reason: "not now" },
        },
      },
    ]);
  });

  it("requested approvals and unlinked approvals produce no responses", () => {
    expect(extractInterruptResponses([linkedApproval("requested")])).toEqual([]);
    const unlinked: CanonicalMessage = {
      role: "assistant",
      parts: [
        {
          type: "tool-call",
          toolCallId: "t1",
          toolName: "calculator",
          input: {},
          approval: { approvalId: "appr-1", status: "approved" },
        },
      ],
    };
    expect(extractInterruptResponses([unlinked])).toEqual([]);
  });

  it("resolved approvals are never re-extracted on later turns (QA2-D10)", () => {
    const history: CanonicalMessage[] = [
      { role: "user", parts: [{ type: "text", text: "2+3?" }] },
      linkedApproval("approved"),
      resultFor("t1"),
      { role: "assistant", parts: [{ type: "text", text: "5" }] },
      { role: "user", parts: [{ type: "text", text: "and 4+4?" }] },
    ];
    expect(extractInterruptResponses(history)).toEqual([]);
  });

  it("approvals in non-frontier assistant messages are not extracted", () => {
    const history: CanonicalMessage[] = [
      linkedApproval("approved"),
      resultFor("t1"),
      {
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t2",
            toolName: "calculator",
            input: {},
            approval: { approvalId: "appr-2", status: "requested" },
          },
        ],
      },
    ];
    expect(extractInterruptResponses(history)).toEqual([]);
  });

  it("data responses pass through only from the new-turn region", () => {
    const history: CanonicalMessage[] = [
      dataResponse("stale"),
      { role: "assistant", parts: [{ type: "text", text: "waiting" }] },
      dataResponse("fresh"),
    ];
    expect(extractInterruptResponses(history)).toEqual([
      { interruptResponse: { interruptId: "fresh", response: "yes" } },
    ]);
  });

  it("data responses before any assistant message are new-turn responses", () => {
    expect(extractInterruptResponses([dataResponse("i1")])).toEqual([
      { interruptResponse: { interruptId: "i1", response: "yes" } },
    ]);
  });

  it("TC-S-HOOK3 response shape splits by id grammar (ADR-052)", () => {
    const hookApproved = extractInterruptResponses([
      linkedApproval("approved", {
        approvalId: "hook:beforeToolCall:t1:approval",
        interruptId: "hook:beforeToolCall:t1:approval",
      }),
    ]);
    expect(hookApproved).toEqual([
      { interruptResponse: { interruptId: "hook:beforeToolCall:t1:approval", response: true } },
    ]);
    const hookDenied = extractInterruptResponses([
      linkedApproval("denied", {
        approvalId: "hook:beforeToolCall:t1:approval",
        interruptId: "hook:beforeToolCall:t1:approval",
        reason: "too risky",
      }),
    ]);
    // Denial reasons are not forwarded to hooks.
    expect(hookDenied).toEqual([
      { interruptResponse: { interruptId: "hook:beforeToolCall:t1:approval", response: false } },
    ]);
    const toolDenied = extractInterruptResponses([linkedApproval("denied", { reason: "no" })]);
    expect(toolDenied).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:t1:approval",
          response: { approved: false, reason: "no" },
        },
      },
    ]);
  });

  it("malformed data responses are skipped", () => {
    const history: CanonicalMessage[] = [
      {
        role: "user",
        parts: [
          { type: "data", name: "strands-interrupt-response", data: { nope: true } },
          { type: "data", name: "strands-interrupt-response", data: "text" },
          { type: "data", name: "other", data: { interruptId: "i2", response: 1 } },
        ],
      },
    ];
    expect(extractInterruptResponses(history)).toEqual([]);
  });
});
