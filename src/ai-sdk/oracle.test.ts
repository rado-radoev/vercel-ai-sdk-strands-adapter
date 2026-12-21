/**
 * AI SDK oracle suite (TEST-PLAN §4.1): every fixture chunk stream is
 * proven against `readUIMessageStream` on BOTH ai v6.0.351 and
 * ai v7.1.16 — no throw, no onError (except error fixtures), final
 * message deep-equal, every chunk passes `uiMessageChunkSchema`, the
 * final message passes `validateUIMessages`, plus wire and transport
 * legs and negative-oracle proofs that the gate bites.
 */

import * as ai7 from "ai";
import * as ai6 from "ai-v6";
import { describe, expect, it } from "vitest";

import { toReadableStream } from "../core/bridge.js";
import type { CanonicalEvent } from "../core/events.js";
import { collect, createEventFactory, iterate } from "../test-utils/events.js";
import type { UIMessage } from "ai";

import { canonicalToUIMessageChunks } from "./chunks.js";
import { uiMessagesToCanonical } from "./messages-in.js";

type OracleMajor = {
  readonly name: string;
  readUIMessageStream(options: {
    stream: ReadableStream<unknown>;
    terminateOnError?: boolean;
    onError?: (error: unknown) => void;
  }): AsyncIterable<unknown>;
  readonly uiMessageChunkSchema: unknown;
  asSchema(schema: unknown): {
    validate?: (value: unknown) => Promise<{ success: boolean; error?: unknown }>;
  };
  validateUIMessages(options: { messages: unknown[] }): Promise<unknown>;
  createUIMessageStreamResponse(options: { stream: ReadableStream<unknown> }): Response;
  readonly UI_MESSAGE_STREAM_HEADERS: Record<string, string>;
  readonly DefaultChatTransport: new (options: {
    api: string;
    fetch: (input: string, init?: RequestInit) => Promise<Response>;
  }) => {
    sendMessages(options: {
      chatId: string;
      messages: unknown[];
      abortSignal: AbortSignal;
      trigger: "submit-message" | "regenerate-message";
      messageId?: string;
    }): Promise<ReadableStream<unknown>>;
  };
};

const majors: readonly OracleMajor[] = [
  ai7 as unknown as OracleMajor,
  ai6 as unknown as OracleMajor,
];
const majorNames = ["ai v7.1.16", "ai v6.0.351"];

type MajorLeg = { readonly interruptedFinishReason?: "interrupted" | "other" };

function chunkStream(events: readonly CanonicalEvent[], leg?: MajorLeg): ReadableStream<unknown> {
  return toReadableStream(
    canonicalToUIMessageChunks(iterate(events), {
      ...(leg?.interruptedFinishReason !== undefined
        ? { interruptedFinishReason: leg.interruptedFinishReason }
        : {}),
    }),
  );
}

async function collectChunks(
  events: readonly CanonicalEvent[],
  leg?: MajorLeg,
): Promise<unknown[]> {
  return collect(
    canonicalToUIMessageChunks(iterate(events), {
      ...(leg?.interruptedFinishReason !== undefined
        ? { interruptedFinishReason: leg.interruptedFinishReason }
        : {}),
    }),
  );
}

async function readFinal(
  major: OracleMajor,
  events: readonly CanonicalEvent[],
  options?: { terminateOnError?: boolean; leg?: MajorLeg },
): Promise<{ message: unknown; errors: unknown[] }> {
  const errors: unknown[] = [];
  let message: unknown;
  for await (const snapshot of major.readUIMessageStream({
    stream: chunkStream(events, options?.leg),
    terminateOnError: options?.terminateOnError ?? true,
    onError: (error) => {
      errors.push(error);
    },
  })) {
    message = snapshot;
  }
  return { message, errors };
}

async function assertSchema(major: OracleMajor, chunks: readonly unknown[]): Promise<void> {
  const schema = major.asSchema(major.uiMessageChunkSchema);
  for (const chunk of chunks) {
    const result = await schema.validate?.(chunk);
    expect(result?.success, `chunk schema: ${JSON.stringify(chunk)}`).toBe(true);
  }
}

function f01Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.textStart("txt-1"),
    f.textDelta("txt-1", "Hel"),
    f.textDelta("txt-1", "lo "),
    f.textDelta("txt-1", "world"),
    f.textEnd("txt-1"),
    f.stepFinished("stop"),
    f.runFinishedWithUsage({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
  ];
}

/**
 * F04 in E2 canonical order (ADR-033): the model-call step finishes
 * with tool-calls BEFORE tool execution, so `tool-output-available`
 * follows `step-finished(tool-calls)` canonically. The core
 * translator defers the UI finish-step until the output settles.
 */
function f04Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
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
  ];
}

/** F04 tolerant-inbound variant: output arrives before the step finish. */
function f04TolerantEvents(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.toolInputStartExecuted("tooluse_1", "calculator"),
    f.toolInputDelta("tooluse_1", '{"a": 5,'),
    f.toolInputDelta("tooluse_1", ' "b":'),
    f.toolInputDelta("tooluse_1", " 3}"),
    f.toolInputAvailable("tooluse_1", "calculator", { a: 5, b: 3 }),
    f.toolOutputAvailable("tooluse_1", [{ type: "text", text: "8" }]),
    f.stepFinished("tool-calls"),
    f.stepStarted("step-2"),
    f.textStart("txt-1"),
    f.textDelta("txt-1", "The answer is 8."),
    f.textEnd("txt-1"),
    f.stepFinished("stop"),
    f.runFinished("stop"),
  ];
}

/** F05 multi-tool: outputs settle out of order; finish-step follows the last. */
function f05Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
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
  ];
}

/** F07 two full tool rounds, each in E2 canonical order. */
function f07Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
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
  ];
}

/** F12 variant: run error while a tool call is executing (deferral pending). */
function f12ToolEvents(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.toolInputStartExecuted("tooluse_1", "calculator"),
    f.toolInputAvailable("tooluse_1", "calculator", { a: 5, b: 3 }),
    f.stepFinished("tool-calls"),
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
  ];
}

/** F14 variant: abort while a tool call is executing (deferral pending). */
function f14ToolEvents(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.toolInputStartExecuted("tooluse_1", "calculator"),
    f.toolInputAvailable("tooluse_1", "calculator", { a: 5, b: 3 }),
    f.stepFinished("tool-calls"),
    f.runAborted(),
  ];
}

function chunkTypes(chunks: readonly unknown[]): string[] {
  return chunks.map((chunk) => (chunk as { type: string }).type);
}

function f12Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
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
  ];
}

function f14Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.textStart("txt-1"),
    f.textDelta("txt-1", "Working"),
    f.runAborted(),
  ];
}

/**
 * F15 approval pause in E2 canonical order: the tool-calls step
 * finishes before the approval interrupt surfaces during tool
 * execution; the deferred finish-step flushes at the interrupted
 * run finish, after the approval request.
 */
function f15Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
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
    { runId: "run-1", sequence: 61, type: "run-finished", finishReason: "interrupted" },
  ];
}

function checkpointEvents(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.textStart("txt-1"),
    f.textDelta("txt-1", "Paused."),
    f.textEnd("txt-1"),
    {
      runId: "run-1",
      sequence: 70,
      type: "step-finished",
      stepId: "step-1",
      finishReason: "interrupted",
    },
    f.data("strands-checkpoint", { position: "afterTools", cycleIndex: 2 }, { transient: false }),
    { runId: "run-1", sequence: 71, type: "run-finished", finishReason: "interrupted" },
  ];
}

function s3ToolEvents(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.toolInputStartExecuted("tooluse_1", "render"),
    f.toolInputAvailable("tooluse_1", "render", {}),
    f.toolOutputAvailable("tooluse_1", [
      {
        type: "file",
        file: {
          mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          filename: "report.docx",
          location: { kind: "s3", bucket: "docs", key: "report.docx", region: "eu-west-1" },
        },
      },
    ]),
    f.stepFinished("tool-calls"),
    f.stepStarted("step-2"),
    f.textStart("txt-1"),
    f.textDelta("txt-1", "Done."),
    f.textEnd("txt-1"),
    f.stepFinished("stop"),
    f.runFinished("stop"),
  ];
}

function s3StandaloneEvents(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    {
      runId: "run-1",
      sequence: 72,
      type: "file",
      file: {
        mediaType: "image/png",
        location: { kind: "s3", bucket: "imgs", key: "k.png", region: "us-east-1" },
      },
    },
    f.stepFinished("stop"),
    f.runFinished("stop"),
  ];
}

function rc15Events(): CanonicalEvent[] {
  const f = createEventFactory();
  return [
    f.runStarted("msg-1"),
    f.stepStarted("step-1"),
    f.toolOutputAvailable("t1", [{ type: "text", text: "8" }], { toolName: "calc" }),
    f.stepFinished("stop"),
    f.runFinished("stop"),
  ];
}

describe.each(majors.map((major, index) => [majorNames[index] ?? "major", major] as const))(
  "oracle %s",
  (name, major) => {
    // The v6 leg pins the subset-safe interrupted reason the installed
    // -schema probe would resolve under a v6 install (v6's chunk schema
    // rejects "interrupted"; verified 2026-12-21).
    const leg: MajorLeg = name.startsWith("ai v6") ? { interruptedFinishReason: "other" } : {};
    it("F01 final message deep-equals the normative expectation", async () => {
      const { message, errors } = await readFinal(major, f01Events());
      expect(errors).toEqual([]);
      expect(message).toEqual({
        id: "msg-1",
        role: "assistant",
        parts: [{ type: "step-start" }, { type: "text", text: "Hello world", state: "done" }],
      });
      await assertSchema(major, await collectChunks(f01Events()));
      await major.validateUIMessages({ messages: [message] });
    });

    it("F04 final message carries the dynamic tool part and text", async () => {
      const { message, errors } = await readFinal(major, f04Events());
      expect(errors).toEqual([]);
      const parts = (message as { parts: unknown[] }).parts;
      expect(parts).toHaveLength(4);
      expect(parts[0]).toEqual({ type: "step-start" });
      expect(parts[1]).toMatchObject({
        type: "dynamic-tool",
        toolName: "calculator",
        state: "output-available",
        input: { a: 5, b: 3 },
        output: "8",
      });
      expect(parts[2]).toEqual({ type: "step-start" });
      expect(parts[3]).toMatchObject({ type: "text", text: "The answer is 8.", state: "done" });
      const chunks = await collectChunks(f04Events());
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "tool-input-start",
        "tool-input-delta",
        "tool-input-delta",
        "tool-input-delta",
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
      await assertSchema(major, chunks);
      await major.validateUIMessages({ messages: [message] });
    });

    it("F04 tolerant-inbound variant reaches the identical chunks and message", async () => {
      const canonical = await readFinal(major, f04Events());
      const tolerant = await readFinal(major, f04TolerantEvents());
      expect(tolerant.errors).toEqual([]);
      expect(tolerant.message).toEqual(canonical.message);
      expect(chunkTypes(await collectChunks(f04TolerantEvents()))).toEqual(
        chunkTypes(await collectChunks(f04Events())),
      );
      await assertSchema(major, await collectChunks(f04TolerantEvents()));
    });

    it("F05 multi-tool: finish-step follows the last output", async () => {
      const { message, errors } = await readFinal(major, f05Events());
      expect(errors).toEqual([]);
      const chunks = await collectChunks(f05Events());
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "tool-input-start",
        "tool-input-available",
        "tool-input-start",
        "tool-input-available",
        "tool-output-available",
        "tool-output-available",
        "finish-step",
        "start-step",
        "text-start",
        "text-delta",
        "text-end",
        "finish-step",
        "finish",
      ]);
      const parts = (message as { parts: unknown[] }).parts;
      expect(parts).toHaveLength(5);
      expect(parts[0]).toEqual({ type: "step-start" });
      expect(parts[1]).toMatchObject({
        type: "dynamic-tool",
        toolCallId: "tooluse_1",
        state: "output-available",
        output: "3",
      });
      expect(parts[2]).toMatchObject({
        type: "dynamic-tool",
        toolCallId: "tooluse_2",
        state: "output-available",
        output: "9",
      });
      expect(parts[3]).toEqual({ type: "step-start" });
      expect(parts[4]).toMatchObject({ type: "text", text: "3 and 9", state: "done" });
      await assertSchema(major, chunks);
      await major.validateUIMessages({ messages: [message] });
    });

    it("F07 two tool rounds frame three steps with no empty step", async () => {
      const { message, errors } = await readFinal(major, f07Events());
      expect(errors).toEqual([]);
      const chunks = await collectChunks(f07Events());
      expect(chunkTypes(chunks)).toEqual([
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
      const parts = (message as { parts: unknown[] }).parts;
      expect(parts).toHaveLength(6);
      expect(parts[0]).toEqual({ type: "step-start" });
      expect(parts[1]).toMatchObject({
        type: "dynamic-tool",
        state: "output-available",
        output: "8",
      });
      expect(parts[2]).toEqual({ type: "step-start" });
      expect(parts[3]).toMatchObject({
        type: "dynamic-tool",
        state: "output-available",
        output: "9",
      });
      expect(parts[4]).toEqual({ type: "step-start" });
      expect(parts[5]).toMatchObject({ type: "text", text: "8 and 9", state: "done" });
      await assertSchema(major, chunks);
      await major.validateUIMessages({ messages: [message] });
    });

    it("F12 error leg: one masked onError, partial message retained; throw leg rejects", async () => {
      const { message, errors } = await readFinal(major, f12Events(), {
        terminateOnError: false,
      });
      expect(errors).toHaveLength(1);
      expect((errors[0] as Error).message).toBe("An error occurred.");
      expect(message).toMatchObject({
        id: "msg-1",
        parts: [{ type: "step-start" }, { type: "text", text: "Partial" }],
      });
      await expect(readFinal(major, f12Events(), { terminateOnError: true })).rejects.toThrow();
      const chunks = await collectChunks(f12Events());
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "text-start",
        "text-delta",
        "text-end",
        "error",
      ]);
      await assertSchema(major, chunks);
    });

    it("F12 error during tool execution emits finish-step(error) before the error", async () => {
      const { message, errors } = await readFinal(major, f12ToolEvents(), {
        terminateOnError: false,
      });
      expect(errors).toHaveLength(1);
      expect((errors[0] as Error).message).toBe("An error occurred.");
      const parts = (message as { parts: unknown[] }).parts;
      expect(parts[0]).toEqual({ type: "step-start" });
      expect(parts[1]).toMatchObject({
        type: "dynamic-tool",
        toolCallId: "tooluse_1",
        state: "input-available",
        input: { a: 5, b: 3 },
      });
      await expect(readFinal(major, f12ToolEvents(), { terminateOnError: true })).rejects.toThrow();
      const chunks = await collectChunks(f12ToolEvents());
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "tool-input-start",
        "tool-input-available",
        "finish-step",
        "error",
      ]);
      await assertSchema(major, chunks);
    });

    it("F14 abort+finish sequence passes with partial text retained", async () => {
      const { message, errors } = await readFinal(major, f14Events(), { leg });
      expect(errors).toEqual([]);
      expect(message).toMatchObject({
        id: "msg-1",
        parts: [{ type: "step-start" }, { type: "text", text: "Working" }],
      });
      const chunks = await collectChunks(f14Events(), leg);
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "text-start",
        "text-delta",
        "text-end",
        "abort",
        "finish",
      ]);
      expect(chunks.at(-1)).toEqual({
        type: "finish",
        finishReason: name.startsWith("ai v6") ? "other" : "interrupted",
      });
      await assertSchema(major, chunks);
    });

    it("F14 abort during tool execution emits no finish-step", async () => {
      const { message, errors } = await readFinal(major, f14ToolEvents(), { leg });
      expect(errors).toEqual([]);
      const parts = (message as { parts: unknown[] }).parts;
      expect(parts[0]).toEqual({ type: "step-start" });
      expect(parts[1]).toMatchObject({
        type: "dynamic-tool",
        toolCallId: "tooluse_1",
        state: "input-available",
        input: { a: 5, b: 3 },
      });
      const chunks = await collectChunks(f14ToolEvents(), leg);
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "tool-input-start",
        "tool-input-available",
        "abort",
        "finish",
      ]);
      expect(chunkTypes(chunks)).not.toContain("finish-step");
      expect(chunks.at(-1)).toEqual({
        type: "finish",
        finishReason: name.startsWith("ai v6") ? "other" : "interrupted",
      });
      await assertSchema(major, chunks);
    });

    it("F15 approval pause leaves the tool part approval-requested", async () => {
      const { message, errors } = await readFinal(major, f15Events(), { leg });
      expect(errors).toEqual([]);
      const parts = (message as { parts: { type: string; state?: string }[] }).parts;
      const toolPart = parts.find((part) => part.type === "dynamic-tool");
      expect(toolPart).toMatchObject({
        state: "approval-requested",
        approval: { id: "tool:tooluse_1:approval" },
      });
      const chunks = await collectChunks(f15Events(), leg);
      expect(chunkTypes(chunks)).toEqual([
        "start",
        "start-step",
        "tool-input-start",
        "tool-input-available",
        "tool-approval-request",
        // ADR-038.1: the interrupt linkage persists alongside the
        // approval request so history can record the interrupt id.
        "data-strands-interrupt",
        "finish-step",
        "finish",
      ]);
      expect(chunks.at(-1)).toEqual({
        type: "finish",
        finishReason: name.startsWith("ai v6") ? "other" : "interrupted",
      });
      await assertSchema(major, chunks);
      await major.validateUIMessages({ messages: [message] });
    });

    it("ADR-038.1 linkage round-trips: approval response preserves interruptId", async () => {
      const { message, errors } = await readFinal(major, f15Events(), { leg });
      expect(errors).toEqual([]);
      const finalMessage = message as {
        id: string;
        role: "assistant";
        parts: Record<string, unknown>[];
      };
      const linkagePart = finalMessage.parts.find(
        (part) => part["type"] === "data-strands-interrupt",
      );
      expect(linkagePart).toMatchObject({
        data: {
          approvalId: "tool:tooluse_1:approval",
          interruptId: "tool:tooluse_1:approval",
          toolCallId: "tooluse_1",
        },
      });
      // Simulate the client approving: the tool part flips to
      // approval-responded, then history re-enters the adapter.
      const respondedParts = finalMessage.parts.map((part) => {
        if (part["type"] !== "dynamic-tool") {
          return part;
        }
        return {
          ...part,
          state: "approval-responded",
          approval: { id: "tool:tooluse_1:approval", approved: true },
        };
      });
      const canonical = uiMessagesToCanonical(
        [
          { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
          { ...finalMessage, parts: respondedParts },
        ] as UIMessage[],
        { turn: { kind: "approval-continuation", approvalIds: ["tool:tooluse_1:approval"] } },
      );
      const call = canonical
        .flatMap((entry) => entry.parts)
        .find((part) => part.type === "tool-call");
      expect(call).toMatchObject({
        approval: {
          approvalId: "tool:tooluse_1:approval",
          status: "approved",
          interruptId: "tool:tooluse_1:approval",
        },
      });
    });

    it("TC-H09 pre-content run-error frames start before error (ADR-041.4)", async () => {
      const f = createEventFactory();
      const events = [f.runStarted("msg-1"), f.runErrorWithUsage("boom", { totalTokens: 3 })];
      const chunks = await collectChunks(events, leg);
      expect(chunkTypes(chunks)).toEqual(["start", "error"]);
      await assertSchema(major, chunks);
      const { message, errors } = await readFinal(major, events, {
        leg,
        terminateOnError: false,
      });
      expect(errors).toHaveLength(1);
      expect(message).toMatchObject({ id: "msg-1", role: "assistant", parts: [] });
    });

    it("checkpoint pause persists the strands-checkpoint data part (ADR-035)", async () => {
      const { message, errors } = await readFinal(major, checkpointEvents(), { leg });
      expect(errors).toEqual([]);
      const parts = (message as { parts: { type: string; data?: unknown }[] }).parts;
      const checkpointPart = parts.find((part) => part.type === "data-strands-checkpoint");
      expect(checkpointPart).toMatchObject({
        data: { position: "afterTools", cycleIndex: 2 },
      });
      const chunks = (await collectChunks(checkpointEvents(), leg)) as {
        type: string;
        finishReason?: string;
      }[];
      const finish = chunks[chunks.length - 1];
      expect(finish?.type).toBe("finish");
      expect(finish?.finishReason).toBe(name.startsWith("ai v6") ? "other" : "interrupted");
      await assertSchema(major, chunks);
      await major.validateUIMessages({ messages: [message] });
    });

    it("S3 tool-result descriptor carries the location through the UI stream (ADR-034)", async () => {
      const { message, errors } = await readFinal(major, s3ToolEvents());
      expect(errors).toEqual([]);
      const parts = (message as { parts: { type: string; output?: unknown }[] }).parts;
      const toolPart = parts.find((part) => part.type === "dynamic-tool");
      expect(toolPart).toMatchObject({
        state: "output-available",
        output: [
          {
            type: "file",
            mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            location: { kind: "s3", bucket: "docs", key: "report.docx", region: "eu-west-1" },
            filename: "report.docx",
          },
        ],
      });
      await assertSchema(major, await collectChunks(s3ToolEvents()));
      await major.validateUIMessages({ messages: [message] });
    });

    it("unresolved S3 standalone file degrades to a persistent file-location part", async () => {
      const { message, errors } = await readFinal(major, s3StandaloneEvents());
      expect(errors).toEqual([]);
      const parts = (message as { parts: { type: string; data?: unknown }[] }).parts;
      const locationPart = parts.find((part) => part.type === "data-strands-file-location");
      expect(locationPart).toMatchObject({
        data: {
          mediaType: "image/png",
          uri: "s3://imgs/k.png",
          bucket: "imgs",
          key: "k.png",
          region: "us-east-1",
        },
      });
      await assertSchema(major, await collectChunks(s3StandaloneEvents()));
      await major.validateUIMessages({ messages: [message] });
    });

    it("RC-15 output-without-input repair reaches output-available", async () => {
      const { message, errors } = await readFinal(major, rc15Events());
      expect(errors).toEqual([]);
      const parts = (message as { parts: { type: string; state?: string }[] }).parts;
      const toolPart = parts.find((part) => part.type === "dynamic-tool");
      expect(toolPart).toMatchObject({ state: "output-available", output: "8" });
      await assertSchema(major, await collectChunks(rc15Events()));
    });

    it("wire leg: SSE framing, [DONE] terminator, and stream headers", async () => {
      const response = major.createUIMessageStreamResponse({ stream: chunkStream(f01Events()) });
      const body = await response.text();
      expect(body.endsWith("data: [DONE]\n\n")).toBe(true);
      for (const frame of body.split("\n\n").filter((part) => part.length > 0)) {
        expect(frame.startsWith("data: ")).toBe(true);
      }
      for (const [header, value] of Object.entries(major.UI_MESSAGE_STREAM_HEADERS)) {
        expect(response.headers.get(header)).toBe(value);
      }
    });

    it("transport leg: DefaultChatTransport yields the same chunks", async () => {
      let capturedBody: unknown;
      const transport = new major.DefaultChatTransport({
        api: "http://localhost/api/agent",
        fetch: async (_input, init) => {
          const bodyText = typeof init?.body === "string" ? init.body : "";
          capturedBody = JSON.parse(bodyText) as unknown;
          return major.createUIMessageStreamResponse({ stream: chunkStream(f01Events()) });
        },
      });
      const stream = await transport.sendMessages({
        chatId: "chat-1",
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        abortSignal: new AbortController().signal,
        trigger: "submit-message",
      });
      const chunks = await collect(
        (async function* (): AsyncGenerator {
          const reader = stream.getReader();
          for (;;) {
            const next = await reader.read();
            if (next.done) {
              return;
            }
            yield next.value;
          }
        })(),
      );
      expect(chunks).toEqual(await collectChunks(f01Events()));
      expect(capturedBody).toMatchObject({
        id: "chat-1",
        trigger: "submit-message",
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
      });
    });

    it("transport leg F14: abort sequence survives the chat transport", async () => {
      const transport = new major.DefaultChatTransport({
        api: "http://localhost/api/agent",
        fetch: async () =>
          major.createUIMessageStreamResponse({ stream: chunkStream(f14Events(), leg) }),
      });
      const stream = await transport.sendMessages({
        chatId: "chat-1",
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        abortSignal: new AbortController().signal,
        trigger: "submit-message",
      });
      const chunks = await collect(
        (async function* (): AsyncGenerator {
          const reader = stream.getReader();
          for (;;) {
            const next = await reader.read();
            if (next.done) {
              return;
            }
            yield next.value;
          }
        })(),
      );
      expect(chunks).toEqual(await collectChunks(f14Events(), leg));
    });

    it("negative oracle: invalid streams throw", async () => {
      const invalidStreams: unknown[][] = [
        // text-delta without text-start
        [
          { type: "start", messageId: "m1" },
          { type: "start-step" },
          { type: "text-delta", id: "t1", delta: "x" },
        ],
        // tool-output-available without invocation
        [
          { type: "start", messageId: "m1" },
          { type: "start-step" },
          { type: "tool-output-available", toolCallId: "t1", output: "x" },
        ],
        // text-end with unknown id
        [
          { type: "start", messageId: "m1" },
          { type: "start-step" },
          { type: "text-end", id: "nope" },
        ],
      ];
      for (const invalid of invalidStreams) {
        const stream = new ReadableStream<unknown>({
          start(controller) {
            for (const chunk of invalid) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        });
        await expect(
          collect(major.readUIMessageStream({ stream, terminateOnError: true })),
        ).rejects.toThrow();
      }
    });
  },
);

describe.each(majors.map((major, index) => [majorNames[index] ?? "major", major] as const))(
  "B1 emitter rulings oracle (%s)",
  (_name, major) => {
    it("QA2-D16: pre-content run-error frames [start, error], schema-clean", async () => {
      const f = createEventFactory();
      const events = [f.runStarted("msg-1"), f.runError("early failure")];
      const chunks = await collectChunks(events);
      expect(chunks.map((chunk) => (chunk as { type: string }).type)).toEqual(["start", "error"]);
      await assertSchema(major, chunks);
    });

    it("QA2-D17: server abort emits the abort chunk; signal abort suppresses it", async () => {
      const f = createEventFactory();
      const events = [f.runStarted("msg-1"), f.stepStarted("step-1"), f.runAborted()];
      const serverChunks = await collectChunks(events);
      expect(serverChunks.map((chunk) => (chunk as { type: string }).type)).toContain("abort");

      const controller = new AbortController();
      controller.abort();
      const signalChunks = await collect(
        canonicalToUIMessageChunks(iterate(events), { signal: controller.signal }),
      );
      expect(signalChunks.map((chunk) => (chunk as { type: string }).type)).not.toContain("abort");
    });

    it("ADR-050: timeout abort emits the abort chunk with the fixed reason; disconnect does not", async () => {
      const f = createEventFactory();
      // No terminal event: the driver synthesizes the abort settlement.
      // The abort fires mid-stream (a pre-aborted signal pulls nothing).
      const events = [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.textStart("txt-1"),
        f.textDelta("txt-1", "Partial"),
      ];
      const abortingEvents = (
        controller: AbortController,
        reason?: unknown,
      ): AsyncIterable<CanonicalEvent> => ({
        async *[Symbol.asyncIterator](): AsyncGenerator<CanonicalEvent> {
          yield* events;
          controller.abort(reason);
          await new Promise<void>(() => undefined);
        },
      });

      const timeout = new AbortController();
      const timeoutChunks = await collect(
        canonicalToUIMessageChunks(
          abortingEvents(timeout, new DOMException("timed out", "TimeoutError")),
          {
            signal: timeout.signal,
            ...(_name.startsWith("ai v6") ? { interruptedFinishReason: "other" as const } : {}),
          },
        ),
      );
      expect(chunkTypes(timeoutChunks)).toEqual([
        "start",
        "start-step",
        "text-start",
        "text-delta",
        "text-end",
        "abort",
        "finish",
      ]);
      expect(timeoutChunks.find((chunk) => chunk.type === "abort")).toMatchObject({
        type: "abort",
        reason: "The run exceeded its time limit.",
      });
      expect(timeoutChunks.at(-1)).toEqual({
        type: "finish",
        finishReason: _name.startsWith("ai v6") ? "other" : "interrupted",
      });
      await assertSchema(major, timeoutChunks);
      // The real oracle retains the partial text and reports no error:
      // the abort chunk is what marks the Chat state aborted.
      const errors: unknown[] = [];
      let message: unknown;
      const oracleTimeout = new AbortController();
      for await (const snapshot of major.readUIMessageStream({
        stream: toReadableStream(
          canonicalToUIMessageChunks(
            abortingEvents(oracleTimeout, new DOMException("timed out", "TimeoutError")),
            {
              signal: oracleTimeout.signal,
              ...(_name.startsWith("ai v6") ? { interruptedFinishReason: "other" as const } : {}),
            },
          ),
        ),
        terminateOnError: true,
        onError: (error: unknown) => {
          errors.push(error);
        },
      })) {
        message = snapshot;
      }
      expect(errors).toEqual([]);
      expect(message).toMatchObject({
        id: "msg-1",
        parts: [{ type: "step-start" }, { type: "text", text: "Partial" }],
      });

      const disconnect = new AbortController();
      const disconnectChunks = await collect(
        canonicalToUIMessageChunks(abortingEvents(disconnect), {
          signal: disconnect.signal,
          ...(_name.startsWith("ai v6") ? { interruptedFinishReason: "other" as const } : {}),
        }),
      );
      expect(chunkTypes(disconnectChunks)).not.toContain("abort");
      await assertSchema(major, disconnectChunks);
    });

    it("QA2 V2: repair client-tool call resolves providerExecuted false", async () => {
      const f = createEventFactory();
      const events = [
        f.runStarted("msg-1"),
        f.toolInputDelta("t1", '{"city":"SF"}'),
        f.toolInputAvailable("t1", "getWeather", { city: "SF" }),
        f.runFinished("tool-calls"),
      ];
      const stream = toReadableStream(
        canonicalToUIMessageChunks(iterate(events), { clientTools: ["getWeather"] }),
      );
      let finalMessage: unknown;
      for await (const snapshot of major.readUIMessageStream({
        stream,
        terminateOnError: true,
      })) {
        finalMessage = snapshot;
      }
      const parts = (finalMessage as { parts: Record<string, unknown>[] }).parts;
      const toolPart = parts.find((part) => part["toolCallId"] === "t1");
      expect(toolPart?.["toolName"]).toBe("getWeather");
      expect(toolPart?.["providerExecuted"]).toBe(false);
    });

    it("QA2-D21: input-error part keeps the reasoning signature stash", async () => {
      const f = createEventFactory();
      const start = { ...f.toolInputStart("t1", "search"), reasoningSignature: "sig-1" };
      const events: CanonicalEvent[] = [
        f.runStarted("msg-1"),
        start,
        f.toolInputDelta("t1", "{bad"),
        {
          runId: "run-1",
          sequence: 44,
          type: "tool-input-error",
          toolCallId: "t1",
          toolName: "search",
          inputText: "{bad",
          error: {
            name: "ToolInputParseError",
            code: "tool-input-parse",
            message: "bad",
            retryable: false,
          },
        },
        f.runFinished("stop"),
      ];
      const { message } = await readFinal(major, events);
      const parts = (message as { parts: Record<string, unknown>[] }).parts;
      const toolPart = parts.find((part) => part["toolCallId"] === "t1");
      expect(JSON.stringify(toolPart?.["callProviderMetadata"])).toContain("sig-1");
    });

    it("D21 second leg: repair-path signature survives the oracle round-trip", async () => {
      const f = createEventFactory();
      // No genuine start: fragments arrive first and do not parse;
      // the authoritative available event (carrying the signature)
      // reconciles the call on the repair path.
      const available = {
        ...f.toolInputAvailable("t1", "search", { q: "x" }),
        reasoningSignature: "sig-1",
      };
      const events: CanonicalEvent[] = [
        f.runStarted("msg-1"),
        f.stepStarted("step-1"),
        f.toolInputDelta("t1", '{"q":'),
        available,
        f.toolOutputAvailable("t1", [{ type: "text", text: "ok" }]),
        f.stepFinished("stop"),
        f.runFinished("stop"),
      ];
      const { message, errors } = await readFinal(major, events);
      expect(errors).toEqual([]);
      const canonical = uiMessagesToCanonical(
        [
          { id: "u1", role: "user", parts: [{ type: "text", text: "search" }] },
          message as UIMessage,
        ],
        { turn: { kind: "submit" } },
      );
      const call = canonical
        .flatMap((entry) => entry.parts)
        .find((part) => part.type === "tool-call");
      expect(call).toMatchObject({ toolCallId: "t1", reasoningSignature: "sig-1" });
    });

    it("D21 second leg: inbound stash falls back to resultProviderMetadata, call-side wins", () => {
      const stash = (signature: string): Record<string, unknown> => ({
        "strands-ai-sdk-adapter": { reasoningSignature: signature },
      });
      const historyWith = (part: Record<string, unknown>): UIMessage[] =>
        [
          { id: "u1", role: "user", parts: [{ type: "text", text: "search" }] },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolName: "search",
                toolCallId: "t1",
                state: "output-available",
                input: { q: "x" },
                output: "ok",
                ...part,
              },
            ],
          },
        ] as UIMessage[];
      const signatureOf = (messages: UIMessage[]): unknown =>
        uiMessagesToCanonical(messages, { turn: { kind: "submit" } })
          .flatMap((entry) => entry.parts)
          .find((part) => part.type === "tool-call")?.reasoningSignature;

      // Result-side only (the repair path's placement): preserved.
      expect(signatureOf(historyWith({ resultProviderMetadata: stash("sig-result") }))).toBe(
        "sig-result",
      );
      // Both sides present: call-side wins.
      expect(
        signatureOf(
          historyWith({
            callProviderMetadata: stash("sig-call"),
            resultProviderMetadata: stash("sig-result"),
          }),
        ),
      ).toBe("sig-call");
    });

    it("QA1 P10: circular tool output becomes a tool-output-error chunk", async () => {
      const f = createEventFactory();
      const circular: Record<string, unknown> = {};
      circular["self"] = circular;
      const events = [
        f.runStarted("msg-1"),
        f.toolInputAvailable("t1", "search", {}),
        f.toolOutputAvailable("t1", [{ type: "json", value: circular }]),
        f.runFinished("stop"),
      ];
      const chunks = await collectChunks(events);
      const types = chunks.map((chunk) => (chunk as { type: string }).type);
      expect(types).toContain("tool-output-error");
      expect(types).not.toContain("tool-output-available");
      await assertSchema(major, chunks);
      const { errors } = await readFinal(major, events);
      expect(errors).toEqual([]);
    });
  },
);
