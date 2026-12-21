/**
 * Chunk emission tests (TEST-PLAN §2.3 normative sequences, §3.3
 * chunk legs TC-T15/T16/T22/T23/T25/T26, §3.5 TC-X chunk legs).
 * Explicit `toEqual` sequences; no snapshots.
 */

import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { AdapterWarning } from "../core/warnings.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";
import { createChunkEmitter } from "./chunk-emitter.js";
import { canonicalToUIMessageChunks, normalizeFinishReason } from "./chunks.js";
import type { CanonicalToChunkOptions } from "./chunks.js";

async function runChunks(
  events: readonly CanonicalEvent[],
  options?: CanonicalToChunkOptions,
): Promise<{ chunks: unknown[]; warnings: AdapterWarning[]; outcome: unknown }> {
  const warnings: AdapterWarning[] = [];
  const generator = canonicalToUIMessageChunks(iterate(events), {
    ...options,
    onWarning: (warning) => {
      warnings.push(warning);
      options?.onWarning?.(warning);
    },
  });
  const chunks: unknown[] = [];
  let outcome: unknown;
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      outcome = next.value;
      break;
    }
    chunks.push(next.value);
  }
  return { chunks, warnings, outcome };
}

function warningCodes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

describe("normative sequences (TEST-PLAN §2.3)", () => {
  it("F01 plain-text emits the exact normative chunk sequence", async () => {
    const f = createEventFactory();
    const { chunks, outcome } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "Hel"),
      f.textDelta("txt-1", "lo "),
      f.textDelta("txt-1", "world"),
      f.textEnd("txt-1"),
      f.stepFinished("stop"),
      f.runFinishedWithUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "Hel" },
      { type: "text-delta", id: "txt-1", delta: "lo " },
      { type: "text-delta", id: "txt-1", delta: "world" },
      { type: "text-end", id: "txt-1" },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(outcome).toEqual({
      status: "completed",
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
  });

  it("F04 single-tool-fragmented-json emits the exact normative chunk sequence", async () => {
    const f = createEventFactory();
    // E2 canonical order (ADR-033): step-finished(tool-calls) precedes
    // tool execution; the UI finish-step still follows the output.
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("tooluse_1", "calculator"),
      f.toolInputDelta("tooluse_1", '{"a": 5,'),
      f.toolInputDelta("tooluse_1", ' "b":'),
      f.toolInputDelta("tooluse_1", " 3}"),
      f.toolInputAvailable("tooluse_1", "calculator", { a: 5, b: 3 }),
      f.stepFinished("tool-calls"),
      f.toolOutputAvailable("tooluse_1", [{ type: "text", text: "8" }]),
      f.stepStarted("step-2"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "The answer is 8."),
      f.textEnd("txt-1"),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      {
        type: "tool-input-start",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        providerExecuted: true,
        dynamic: true,
      },
      { type: "tool-input-delta", toolCallId: "tooluse_1", inputTextDelta: '{"a": 5,' },
      { type: "tool-input-delta", toolCallId: "tooluse_1", inputTextDelta: ' "b":' },
      { type: "tool-input-delta", toolCallId: "tooluse_1", inputTextDelta: " 3}" },
      {
        type: "tool-input-available",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        input: { a: 5, b: 3 },
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-output-available",
        toolCallId: "tooluse_1",
        output: "8",
        providerExecuted: true,
        dynamic: true,
      },
      { type: "finish-step" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "The answer is 8." },
      { type: "text-end", id: "txt-1" },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop" },
    ]);
  });

  it("F05 multi-tool emits finish-step only after the last output", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("tooluse_1", "calculator"),
      f.toolInputAvailable("tooluse_1", "calculator", { a: 1, b: 2 }),
      f.toolInputStartExecuted("tooluse_2", "calculator"),
      f.toolInputAvailable("tooluse_2", "calculator", { a: 4, b: 5 }),
      f.stepFinished("tool-calls"),
      f.toolOutputAvailable("tooluse_2", [{ type: "text", text: "9" }]),
      f.toolOutputAvailable("tooluse_1", [{ type: "text", text: "3" }]),
      f.stepStarted("step-2"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "3 and 9"),
      f.textEnd("txt-1"),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      {
        type: "tool-input-start",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-input-available",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        input: { a: 1, b: 2 },
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-input-start",
        toolCallId: "tooluse_2",
        toolName: "calculator",
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-input-available",
        toolCallId: "tooluse_2",
        toolName: "calculator",
        input: { a: 4, b: 5 },
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-output-available",
        toolCallId: "tooluse_2",
        output: "9",
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-output-available",
        toolCallId: "tooluse_1",
        output: "3",
        providerExecuted: true,
        dynamic: true,
      },
      { type: "finish-step" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "3 and 9" },
      { type: "text-end", id: "txt-1" },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop" },
    ]);
  });

  it("F07 two tool rounds emit two deferred step finishes", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("tooluse_1", "calculator"),
      f.toolInputAvailable("tooluse_1", "calculator", { a: 5, b: 3 }),
      f.stepFinished("tool-calls"),
      f.toolOutputAvailable("tooluse_1", [{ type: "text", text: "8" }]),
      f.stepStarted("step-2"),
      f.toolInputStartExecuted("tooluse_2", "calculator"),
      f.toolInputAvailable("tooluse_2", "calculator", { a: 4, b: 5 }),
      f.stepFinished("tool-calls"),
      f.toolOutputAvailable("tooluse_2", [{ type: "text", text: "9" }]),
      f.stepStarted("step-3"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "8 and 9"),
      f.textEnd("txt-1"),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const types = chunks.map((chunk) => (chunk as { type: string }).type);
    expect(types).toEqual([
      "start",
      "start-step",
      "tool-input-start",
      "tool-input-available",
      "tool-output-available",
      "finish-step",
      "start-step",
      "tool-input-start",
      "tool-input-available",
      "tool-output-available",
      "finish-step",
      "start-step",
      "text-start",
      "text-delta",
      "text-end",
      "finish-step",
      "finish",
    ]);
  });

  it("F12 mid-stream-model-error closes text then emits a masked error, no finish", async () => {
    const f = createEventFactory();
    const { chunks, outcome } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "Partial"),
      {
        runId: "run-1",
        sequence: 99,
        type: "run-error",
        error: {
          name: "UpstreamProtocolError",
          code: "upstream-protocol",
          message: "ModelError: throttling",
          retryable: false,
        },
      },
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "Partial" },
      { type: "text-end", id: "txt-1" },
      { type: "error", errorText: "An error occurred." },
    ]);
    expect(outcome).toEqual({
      status: "error",
      error: {
        name: "UpstreamProtocolError",
        code: "upstream-protocol",
        message: "ModelError: throttling",
        retryable: false,
      },
    });
  });

  it("F14 cancellation closes text, emits abort then finish interrupted, no finish-step", async () => {
    const f = createEventFactory();
    const { chunks, warnings, outcome } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "Working"),
      f.runAborted(),
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "Working" },
      { type: "text-end", id: "txt-1" },
      { type: "abort" },
      { type: "finish", finishReason: "interrupted" },
    ]);
    expect(warningCodes(warnings)).toContain("text-truncated");
    expect(outcome).toEqual({ status: "aborted" });
  });

  it("F30 empty run still frames start, start-step, finish-step, finish", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted("msg-1"), f.runFinished("stop")]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop" },
    ]);
  });
});

describe("tool chunk mapping", () => {
  it("TC-T23 tool-result files stay in descriptors; file events emit file chunks", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("t1", "chart"),
      f.toolInputAvailable("t1", "chart", {}),
      f.toolOutputAvailable("t1", [
        { type: "text", text: "chart:" },
        { type: "file", file: { mediaType: "image/png", url: "https://cdn.example/c.png" } },
      ]),
      {
        runId: "run-1",
        sequence: 90,
        type: "file",
        file: { mediaType: "image/png", url: "https://cdn.example/standalone.png" },
      },
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const outputs = chunks.filter(
      (chunk) => (chunk as { type: string }).type === "tool-output-available",
    );
    expect(outputs).toEqual([
      {
        type: "tool-output-available",
        toolCallId: "t1",
        output: [
          { type: "text", text: "chart:" },
          { type: "file", mediaType: "image/png", url: "https://cdn.example/c.png" },
        ],
        providerExecuted: true,
        dynamic: true,
      },
    ]);
    const files = chunks.filter((chunk) => (chunk as { type: string }).type === "file");
    expect(files).toEqual([
      { type: "file", url: "https://cdn.example/standalone.png", mediaType: "image/png" },
    ]);
  });

  it("F2.1 lone JSON values map directly; descriptor-shaped arrays wrap", async () => {
    const run = async (value: unknown): Promise<unknown> => {
      const f = createEventFactory();
      const { chunks } = await runChunks([
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.toolInputStartExecuted("t1", "list"),
        f.toolInputAvailable("t1", "list", {}),
        f.toolOutputAvailable("t1", [{ type: "json", value }]),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ]);
      const output = chunks.find(
        (chunk) => (chunk as { type: string }).type === "tool-output-available",
      ) as { output: unknown };
      return output.output;
    };
    // Plain array value: maps to the JSON value itself.
    expect(await run([1, 2])).toEqual([1, 2]);
    // Empty array: wraps so inbound reconstruction stays exact.
    expect(await run([])).toEqual([{ type: "json", value: [] }]);
    // Descriptor-shaped array: wraps (would otherwise be reinterpreted).
    expect(await run([{ type: "text", text: "x" }])).toEqual([
      { type: "json", value: [{ type: "text", text: "x" }] },
    ]);
    // Plain object value: maps directly.
    expect(await run({ ok: true })).toEqual({ ok: true });
  });

  it("TC-T25 preliminary output then final output for the same call", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("t1", "search"),
      f.toolInputAvailable("t1", "search", { q: "x" }),
      f.toolOutputAvailable("t1", [{ type: "text", text: "partial" }], { preliminary: true }),
      f.toolOutputAvailable("t1", [{ type: "text", text: "final" }]),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const outputs = chunks.filter(
      (chunk) => (chunk as { type: string }).type === "tool-output-available",
    );
    expect(outputs).toEqual([
      {
        type: "tool-output-available",
        toolCallId: "t1",
        output: "partial",
        providerExecuted: true,
        dynamic: true,
        preliminary: true,
      },
      {
        type: "tool-output-available",
        toolCallId: "t1",
        output: "final",
        providerExecuted: true,
        dynamic: true,
      },
    ]);
  });

  it("TC-T22 providerExecuted locks at start and forwards verbatim", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        {
          runId: "run-1",
          sequence: 50,
          type: "tool-input-start",
          toolCallId: "t1",
          toolName: "clientTool",
          providerExecuted: false,
        },
        {
          runId: "run-1",
          sequence: 51,
          type: "tool-input-available",
          toolCallId: "t1",
          toolName: "clientTool",
          input: {},
          providerExecuted: true,
        },
        f.stepFinished("tool-calls"),
        f.runFinished("tool-calls"),
      ],
      { clientTools: ["clientTool"] },
    );
    const start = chunks.find((chunk) => (chunk as { type: string }).type === "tool-input-start");
    const available = chunks.find(
      (chunk) => (chunk as { type: string }).type === "tool-input-available",
    );
    expect(start).toMatchObject({ providerExecuted: false });
    expect(available).toMatchObject({ providerExecuted: false });
    // Pending client tool call keeps finishReason tool-calls.
    expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "tool-calls" });
  });

  it("finishReason tool-calls downgrades to other without a pending client call (QA2-D48)", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("t1", "calc"),
      f.toolInputAvailable("t1", "calc", {}),
      f.toolOutputAvailable("t1", [{ type: "text", text: "8" }]),
      f.stepFinished("tool-calls"),
      f.runFinished("tool-calls"),
    ]);
    expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "other" });
  });

  it("QA1-D11 circular tool output emits tool-output-error with a warning", async () => {
    const f = createEventFactory();
    const circular: Record<string, unknown> = { name: "loop" };
    circular["self"] = circular;
    const { chunks, warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("t1", "calc"),
      f.toolInputAvailable("t1", "calc", {}),
      f.toolOutputAvailable("t1", [{ type: "json", value: circular }]),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    expect(chunks).toContainEqual({
      type: "tool-output-error",
      toolCallId: "t1",
      errorText: "Tool output could not be serialized as JSON.",
      providerExecuted: true,
      dynamic: true,
    });
    expect(
      chunks.some((chunk) => (chunk as { type: string }).type === "tool-output-available"),
    ).toBe(false);
    expect(warningCodes(warnings)).toContain("json-lossy-conversion");
  });

  it("static tools omit dynamic; dynamic tools carry dynamic true", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.toolInputStartExecuted("t1", "known"),
        f.toolInputAvailable("t1", "known", {}),
        f.toolInputStartExecuted("t2", "mystery"),
        f.toolInputAvailable("t2", "mystery", {}),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      { staticTools: ["known"] },
    );
    const starts = chunks.filter(
      (chunk) => (chunk as { type: string }).type === "tool-input-start",
    ) as { toolCallId: string; dynamic?: boolean }[];
    expect(starts[0]).toEqual({
      type: "tool-input-start",
      toolCallId: "t1",
      toolName: "known",
      providerExecuted: true,
    });
    expect(starts[1]).toMatchObject({ toolCallId: "t2", dynamic: true });
  });

  it("tool-output-error forwards error text by default; redactToolErrors masks it", async () => {
    const build = (): CanonicalEvent[] => {
      const f = createEventFactory();
      return [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.toolInputStartExecuted("t1", "calc"),
        f.toolInputAvailable("t1", "calc", {}),
        f.toolOutputError("t1", "division by zero in /srv/secret"),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ];
    };
    const forwarded = await runChunks(build());
    expect(
      forwarded.chunks.find((chunk) => (chunk as { type: string }).type === "tool-output-error"),
    ).toEqual({
      type: "tool-output-error",
      toolCallId: "t1",
      errorText: "division by zero in /srv/secret",
      providerExecuted: true,
      dynamic: true,
    });
    const masked = await runChunks(build(), { redactToolErrors: true });
    expect(
      masked.chunks.find((chunk) => (chunk as { type: string }).type === "tool-output-error"),
    ).toMatchObject({ errorText: "Tool execution failed." });
  });
});

describe("approvals, interrupts, and progress", () => {
  it("F15 approval with available input emits tool-approval-request", async () => {
    const f = createEventFactory();
    // E2 canonical order (ADR-033): the tool-calls step finishes before
    // the approval interrupt; the approval request still precedes the
    // deferred finish-step, and finish{interrupted} is last.
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("tooluse_1", "calculator"),
      f.toolInputAvailable("tooluse_1", "calculator", { a: 5, b: 3 }),
      f.stepFinished("tool-calls"),
      {
        runId: "run-1",
        sequence: 60,
        type: "tool-approval-requested",
        approvalId: "tool:tooluse_1:approval",
        toolCallId: "tooluse_1",
        interruptId: "tool:tooluse_1:approval",
      },
      {
        runId: "run-1",
        sequence: 61,
        type: "run-finished",
        finishReason: "interrupted",
      },
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      {
        type: "tool-input-start",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-input-available",
        toolCallId: "tooluse_1",
        toolName: "calculator",
        input: { a: 5, b: 3 },
        providerExecuted: true,
        dynamic: true,
      },
      {
        type: "tool-approval-request",
        approvalId: "tool:tooluse_1:approval",
        toolCallId: "tooluse_1",
      },
      // ADR-038.1: the linkage persists in UI history in the chunk
      // branch too, not only in the degrade branch.
      {
        type: "data-strands-interrupt",
        id: "tool:tooluse_1:approval",
        data: {
          approvalId: "tool:tooluse_1:approval",
          interruptId: "tool:tooluse_1:approval",
          toolCallId: "tooluse_1",
        },
      },
      { type: "finish-step" },
      { type: "finish", finishReason: "interrupted" },
    ]);
    expect(chunks.some((chunk) => (chunk as { type: string }).type === "tool-output-error")).toBe(
      false,
    );
  });

  it("F15b approval without available input degrades to persistent interrupt data", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      {
        runId: "run-1",
        sequence: 60,
        type: "tool-approval-requested",
        approvalId: "int-1",
        name: "confirm",
      },
      { runId: "run-1", sequence: 61, type: "run-finished", finishReason: "interrupted" },
    ]);
    expect(chunks).toContainEqual({
      type: "data-strands-interrupt",
      id: "int-1",
      data: { approvalId: "int-1", name: "confirm" },
    });
    expect(
      chunks.some((chunk) => (chunk as { type: string }).type === "tool-approval-request"),
    ).toBe(false);
  });

  it("interrupt-requested emits persistent data-strands-interrupt", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      {
        runId: "run-1",
        sequence: 60,
        type: "interrupt-requested",
        interruptId: "int-9",
        name: "ask-user",
        reason: "need input",
      },
      { runId: "run-1", sequence: 61, type: "run-finished", finishReason: "interrupted" },
    ]);
    expect(chunks).toContainEqual({
      type: "data-strands-interrupt",
      id: "int-9",
      data: { interruptId: "int-9", name: "ask-user", reason: "need input" },
    });
  });

  it("F08 tool progress emits transient data with the toolCallId as id", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.toolInputStartExecuted("t1", "search"),
      f.toolInputAvailable("t1", "search", {}),
      { runId: "run-1", sequence: 60, type: "tool-progress", toolCallId: "t1", data: { pct: 40 } },
      f.toolOutputAvailable("t1", [{ type: "text", text: "done" }]),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    expect(chunks).toContainEqual({
      type: "data-strands-tool-progress",
      id: "t1",
      data: { pct: 40 },
      transient: true,
    });
  });
});

describe("data, sources, files, reasoning", () => {
  it("TC-T15 data names validate, sanitize, and flag reserved names", async () => {
    const f = createEventFactory();
    const { chunks, warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.data("metrics", { n: 1 }),
      f.data("my_metrics", { n: 2 }),
      f.data("strands-custom", { n: 3 }),
      f.data("strands-usage", { n: 4 }),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const dataChunks = chunks.filter((chunk) =>
      (chunk as { type: string }).type.startsWith("data-"),
    );
    expect(dataChunks).toEqual([
      { type: "data-metrics", data: { n: 1 } },
      { type: "data-my-metrics", data: { n: 2 } },
      { type: "data-strands-custom", data: { n: 3 } },
      { type: "data-strands-usage", data: { n: 4 } },
    ]);
    expect(warningCodes(warnings)).toEqual(["data-name-invalid", "data-name-reserved"]);
  });

  it("TC-T16 raw events drop silently at the edge", async () => {
    const f = createEventFactory();
    const { chunks, warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      { runId: "run-1", sequence: 2, type: "raw", dialect: "strands", payload: { x: 1 } },
      { ...f.stepFinished("stop"), sequence: 3 },
      { ...f.runFinished("stop"), sequence: 4 },
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop" },
    ]);
    expect(warnings).toEqual([]);
  });

  it("TC-T26 tracker warnings precede emitter warnings in one transition", async () => {
    const f = createEventFactory();
    // delta-without-start (tracker repair) + duplicate source (emitter
    // dedup) in the same run: tracker warning must come first.
    const { warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.textDelta("txt-1", "x"),
      f.source("s-1"),
      f.source("s-1"),
      f.textEnd("txt-1"),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const codes = warningCodes(warnings);
    expect(codes.indexOf("delta-without-start")).toBeLessThan(codes.indexOf("source-deduped"));
  });

  it("F09 duplicate sources dedupe with a source-deduped warning", async () => {
    const f = createEventFactory();
    const { chunks, warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.source("s-1"),
      f.source("s-1"),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const sources = chunks.filter((chunk) => (chunk as { type: string }).type === "source-url");
    expect(sources).toEqual([{ type: "source-url", sourceId: "s-1", url: "https://example.com" }]);
    expect(warningCodes(warnings)).toEqual(["source-deduped"]);
  });

  it("sendSources false drops source chunks", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.source("s-1"),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      { sendSources: false },
    );
    expect(chunks.some((chunk) => (chunk as { type: string }).type === "source-url")).toBe(false);
  });

  it("s3 files degrade to strands-file-location data with a warning", async () => {
    const f = createEventFactory();
    const { chunks, warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      {
        runId: "run-1",
        sequence: 60,
        type: "file",
        file: { mediaType: "image/png", url: "s3://bucket/key.png" },
      },
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    expect(chunks).toContainEqual({
      type: "data-strands-file-location",
      data: { mediaType: "image/png", uri: "s3://bucket/key.png" },
    });
    expect(warningCodes(warnings)).toContain("unsupported-media-dropped");
  });

  it("resolveFileUrl rescues an s3 file into a file chunk", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        {
          runId: "run-1",
          sequence: 60,
          type: "file",
          file: { mediaType: "image/png", url: "s3://bucket/key.png" },
        },
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      { resolveFileUrl: () => "https://signed.example/key.png" },
    );
    expect(chunks).toContainEqual({
      type: "file",
      url: "https://signed.example/key.png",
      mediaType: "image/png",
    });
  });

  it("location-only files degrade to strands-file-location data with the full S3 identity", async () => {
    const f = createEventFactory();
    const { chunks, warnings } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      {
        runId: "run-1",
        sequence: 60,
        type: "file",
        file: {
          mediaType: "application/pdf",
          filename: "doc.pdf",
          location: { kind: "s3", bucket: "docs", key: "a/doc.pdf", region: "eu-west-1" },
        },
      },
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    expect(chunks).toContainEqual({
      type: "data-strands-file-location",
      data: {
        mediaType: "application/pdf",
        uri: "s3://docs/a/doc.pdf",
        bucket: "docs",
        key: "a/doc.pdf",
        region: "eu-west-1",
        filename: "doc.pdf",
      },
    });
    expect(warningCodes(warnings)).toContain("unsupported-media-dropped");
  });

  it("resolveFileUrl receives the location-bearing file and rescues it into a file chunk", async () => {
    const f = createEventFactory();
    const seen: unknown[] = [];
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        {
          runId: "run-1",
          sequence: 60,
          type: "file",
          file: {
            mediaType: "image/png",
            location: { kind: "s3", bucket: "imgs", key: "k.png" },
          },
        },
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      {
        resolveFileUrl: (file) => {
          seen.push(file.location);
          return file.location?.kind === "s3"
            ? `https://signed.example/${file.location.bucket}/${file.location.key}`
            : undefined;
        },
      },
    );
    expect(seen).toEqual([{ kind: "s3", bucket: "imgs", key: "k.png" }]);
    expect(chunks).toContainEqual({
      type: "file",
      url: "https://signed.example/imgs/k.png",
      mediaType: "image/png",
    });
    expect(
      chunks.some((chunk) => (chunk as { type: string }).type === "data-strands-file-location"),
    ).toBe(false);
  });

  it("reasoning carries the fidelity stash on reasoning-end providerMetadata", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.reasoningStart("rsn-1"),
      f.reasoningDelta("rsn-1", "thinking"),
      f.reasoningEnd("rsn-1", { signature: "sig-abc" }),
      f.stepFinished("stop"),
      f.runFinished("stop"),
    ]);
    const end = chunks.find((chunk) => (chunk as { type: string }).type === "reasoning-end");
    expect(end).toEqual({
      type: "reasoning-end",
      id: "rsn-1",
      providerMetadata: { "strands-ai-sdk-adapter": { signature: "sig-abc" } },
    });
  });

  it("sendReasoning false drops all reasoning chunks", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.reasoningStart("rsn-1"),
        f.reasoningDelta("rsn-1", "thinking"),
        f.reasoningEnd("rsn-1"),
        f.textStart("txt-1"),
        f.textDelta("txt-1", "answer"),
        f.textEnd("txt-1"),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      { sendReasoning: false },
    );
    expect(chunks.some((chunk) => (chunk as { type: string }).type.startsWith("reasoning"))).toBe(
      false,
    );
    expect(chunks).toContainEqual({ type: "text-delta", id: "txt-1", delta: "answer" });
  });

  it("sendUsage emits transient usage data before finish", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.textStart("txt-1"),
        f.textDelta("txt-1", "x"),
        f.textEnd("txt-1"),
        f.stepFinished("stop"),
        f.runFinishedWithUsage({ inputTokens: 3, outputTokens: 2, totalTokens: 5 }),
      ],
      { sendUsage: true },
    );
    expect(chunks.at(-2)).toEqual({
      type: "data-strands-usage",
      data: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      transient: true,
    });
    expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "stop" });
  });

  it("sendLifecycleData emits transient lifecycle data", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      { sendLifecycleData: true },
    );
    const lifecycle = chunks.filter(
      (chunk) => (chunk as { type: string }).type === "data-strands-lifecycle",
    );
    expect(lifecycle.length).toBeGreaterThan(0);
    expect(lifecycle[0]).toMatchObject({ transient: true });
  });
});

describe("error formatting and message ids", () => {
  it("TC-X01 formatError customizes the error chunk text", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted("msg-1"), f.runError("db down")], {
      formatError: (error) => `failed: ${error.code}`,
    });
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "failed: unknown" });
  });

  it("TC-X02 a throwing formatError falls back to the masked text", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted("msg-1"), f.runError("db down")], {
      formatError: () => {
        throw new Error("formatter bug");
      },
    });
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "An error occurred." });
  });

  it("messageId option wins over run-started messageId (continuation)", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted("msg-other"), f.runFinished("stop")], {
      messageId: "msg-continuation",
    });
    expect(chunks[0]).toEqual({ type: "start", messageId: "msg-continuation" });
  });

  it("generateId mints the message id when run-started carries none", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted(), f.runFinished("stop")], {
      generateId: () => "msg-generated",
    });
    expect(chunks[0]).toEqual({ type: "start", messageId: "msg-generated" });
  });

  it("messageMetadata attaches to start and finish chunks", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted("msg-1"), f.runFinished("stop")], {
      messageMetadata: () => ({ model: "test" }),
    });
    expect(chunks[0]).toEqual({
      type: "start",
      messageId: "msg-1",
      messageMetadata: { model: "test" },
    });
    expect(chunks.at(-1)).toEqual({
      type: "finish",
      finishReason: "stop",
      messageMetadata: { model: "test" },
    });
  });

  it("EOF without a terminal settles as a protocol-violation error chunk", async () => {
    const f = createEventFactory();
    const { chunks, outcome } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "x"),
    ]);
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "An error occurred." });
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("an upstream throw settles as run-error without throwing", async () => {
    async function* throwing(): AsyncGenerator<CanonicalEvent> {
      const f = createEventFactory();
      yield f.runStarted("msg-1");
      throw new Error("socket reset");
    }
    const chunks = await collect(canonicalToUIMessageChunks(throwing()));
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "An error occurred." });
  });

  it("interruptedFinishReason override pins the subset-safe reason", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [f.runStarted("msg-1"), f.stepStarted("step-1"), f.runAborted()],
      { interruptedFinishReason: "other" },
    );
    expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "other" });
  });

  it("normalizeFinishReason maps known reasons and defaults to other", () => {
    expect(normalizeFinishReason("stop")).toBe("stop");
    expect(normalizeFinishReason("tool-calls")).toBe("tool-calls");
    expect(normalizeFinishReason("interrupted")).toBe("other");
    expect(normalizeFinishReason("something-else")).toBe("other");
  });

  it("QA2-D11 normalizeFinishReason is prototype-key safe", () => {
    expect(normalizeFinishReason("__proto__")).toBe("other");
    expect(normalizeFinishReason("constructor")).toBe("other");
    expect(normalizeFinishReason("toString")).toBe("other");
  });
});

describe("framing and held-content flush (ADR-041.4, QA3-D1 edge)", () => {
  it("TC-H09 pre-content run-error emits start before error", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runStarted("msg-1"), f.runError("boom")]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "error", errorText: "An error occurred." },
    ]);
  });

  it("TC-H09 terminal usage data follows start, never precedes it", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [f.runStarted("msg-1"), f.runErrorWithUsage("boom", { totalTokens: 3 })],
      { sendUsage: true },
    );
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "data-strands-usage", data: { totalTokens: 3 }, transient: true },
      { type: "error", errorText: "An error occurred." },
    ]);
  });

  it("run-error without run-started still frames a start chunk", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([f.runError("boom")]);
    expect(chunks[0]).toMatchObject({ type: "start" });
    expect(chunks.at(-1)).toEqual({ type: "error", errorText: "An error occurred." });
  });

  it("QA2-D47 emitter-synthesized starts warn repair-synthesized-start", () => {
    const emitter = createChunkEmitter();
    const terminal = emitter({
      runId: "run-1",
      sequence: 1,
      type: "run-error",
      error: {
        name: "UpstreamProtocolError",
        code: "upstream-protocol",
        message: "boom",
        retryable: false,
      },
    });
    expect(terminal?.outputs[0]).toMatchObject({ type: "start" });
    expect(warningCodes(terminal?.warnings ?? [])).toContain("repair-synthesized-start");

    const reasoningEmitter = createChunkEmitter();
    reasoningEmitter({
      runId: "run-1",
      sequence: 1,
      type: "run-started",
      protocolVersion: "1",
      messageId: "msg-1",
    });
    const reasoningEnd = reasoningEmitter({
      runId: "run-1",
      sequence: 2,
      type: "reasoning-end",
      blockId: "rsn-1",
    });
    expect(
      (reasoningEnd?.outputs ?? []).map((chunk) => (chunk as { type: string }).type),
    ).toContain("reasoning-start");
    expect(warningCodes(reasoningEnd?.warnings ?? [])).toContain("repair-synthesized-start");
  });

  it("client tool call runs to output-available with providerExecuted false", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks(
      [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.toolInputStart("t1", "calc"),
        f.toolInputAvailable("t1", "calc", { a: 1 }),
        f.stepFinished("tool-calls"),
        f.toolOutputAvailable("t1", [{ type: "text", text: "2" }]),
        f.stepStarted("step-2"),
        f.textStart("txt-1"),
        f.textDelta("txt-1", "done"),
        f.textEnd("txt-1"),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ],
      { clientTools: ["calc"] },
    );
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: "tool-input-available",
        toolCallId: "t1",
        providerExecuted: false,
      }),
    );
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: "tool-output-available",
        toolCallId: "t1",
        providerExecuted: false,
        output: "2",
      }),
    );
    expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "stop" });
  });

  it("QA3-D1 edge: last text delta flushes before the error terminal", async () => {
    const f = createEventFactory();
    const { chunks } = await runChunks([
      f.runStarted("msg-1"),
      f.stepStarted("step-1"),
      f.textStart("txt-1"),
      f.textDelta("txt-1", "Partial "),
      f.textDelta("txt-1", "ans"),
      f.runError("boom"),
    ]);
    expect(chunks).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "start-step" },
      { type: "text-start", id: "txt-1" },
      { type: "text-delta", id: "txt-1", delta: "Partial " },
      { type: "text-delta", id: "txt-1", delta: "ans" },
      { type: "text-end", id: "txt-1" },
      { type: "error", errorText: "An error occurred." },
    ]);
  });

  it("QA2-D11 unknown intent types drop with a warning, never resolve prototypes", () => {
    const emitter = createChunkEmitter();
    const bogus = {
      runId: "run-1",
      sequence: 1,
      type: "__proto__",
    } as unknown as CanonicalEvent;
    const result = emitter(bogus);
    expect(result?.outputs).toEqual([]);
    expect(warningCodes(result?.warnings ?? [])).toEqual(["unknown-event"]);
  });

  it("ADR-041 emitter legs: unresolved repair start, resolution at available", () => {
    const emitter = createChunkEmitter();
    const started = emitter({
      runId: "run-1",
      sequence: 1,
      type: "run-started",
      protocolVersion: "1",
      messageId: "msg-1",
    });
    expect(started).toBeUndefined();
    const repairStart = emitter({
      runId: "run-1",
      sequence: 2,
      type: "tool-input-start",
      toolCallId: "t1",
      toolName: "unknown",
    });
    expect(repairStart?.outputs).toEqual([
      { type: "start", messageId: "msg-1" },
      { type: "tool-input-start", toolCallId: "t1", toolName: "unknown", dynamic: true },
    ]);
    const available = emitter({
      runId: "run-1",
      sequence: 3,
      type: "tool-input-available",
      toolCallId: "t1",
      toolName: "calc",
      input: { a: 1 },
      providerExecuted: false,
    });
    expect(available?.outputs).toEqual([
      {
        type: "tool-input-available",
        toolCallId: "t1",
        toolName: "calc",
        input: { a: 1 },
        providerExecuted: false,
        dynamic: true,
      },
    ]);
  });
});
