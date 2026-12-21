/**
 * Canonical event factories for tests: deterministic run id and sequences.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";

/** Builds canonical events with an auto-incrementing sequence. */
export type EventFactory = {
  runStarted(messageId?: string): CanonicalEvent;
  runFinished(finishReason?: "stop" | "tool-calls" | "error"): CanonicalEvent;
  runError(message?: string): CanonicalEvent;
  runAborted(): CanonicalEvent;
  stepStarted(stepId?: string): CanonicalEvent;
  stepFinished(finishReason?: "stop" | "tool-calls" | "error"): CanonicalEvent;
  textStart(blockId: string): CanonicalEvent;
  textDelta(blockId: string, delta: string): CanonicalEvent;
  textEnd(blockId: string): CanonicalEvent;
  reasoningStart(blockId: string): CanonicalEvent;
  reasoningDelta(blockId: string, delta: string): CanonicalEvent;
  reasoningEnd(
    blockId: string,
    extra?: { signature?: string; redactedContent?: string },
  ): CanonicalEvent;
  toolInputStart(toolCallId: string, toolName: string): CanonicalEvent;
  toolInputDelta(toolCallId: string, delta: string): CanonicalEvent;
  toolInputAvailable(toolCallId: string, toolName: string, input: unknown): CanonicalEvent;
  toolOutputAvailable(
    toolCallId: string,
    content: unknown,
    options?: { preliminary?: boolean; toolName?: string },
  ): CanonicalEvent;
  toolOutputError(toolCallId: string, errorText: string): CanonicalEvent;
  data(name: string, data: unknown, options?: { id?: string; transient?: boolean }): CanonicalEvent;
  runFinishedWithUsage(usage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  }): CanonicalEvent;
  runErrorWithUsage(message: string, usage: { totalTokens?: number }): CanonicalEvent;
  runAbortedWithUsage(usage: { totalTokens?: number }): CanonicalEvent;
  toolInputStartExecuted(toolCallId: string, toolName: string): CanonicalEvent;
  textEndWithCitations(blockId: string): CanonicalEvent;
  source(sourceId: string): CanonicalEvent;
};

/** Creates an event factory for run "run-1". */
export function createEventFactory(): EventFactory {
  let sequence = 0;
  const next = (): number => {
    const current = sequence;
    sequence += 1;
    return current;
  };
  const base = (): { runId: string; sequence: number } => ({ runId: "run-1", sequence: next() });
  return {
    runStarted: (messageId) => ({
      ...base(),
      type: "run-started",
      protocolVersion: "1",
      ...(messageId !== undefined ? { messageId } : {}),
    }),
    runFinished: (finishReason = "stop") => ({ ...base(), type: "run-finished", finishReason }),
    runError: (message = "boom") => ({
      ...base(),
      type: "run-error",
      error: { name: "AdapterError", code: "unknown", message, retryable: false },
    }),
    runAborted: () => ({ ...base(), type: "run-aborted" }),
    stepStarted: (stepId = "step-1") => ({ ...base(), type: "step-started", stepId }),
    stepFinished: (finishReason = "stop") => ({
      ...base(),
      type: "step-finished",
      stepId: "step-1",
      finishReason,
    }),
    textStart: (blockId) => ({ ...base(), type: "text-start", blockId }),
    textDelta: (blockId, delta) => ({ ...base(), type: "text-delta", blockId, delta }),
    textEnd: (blockId) => ({ ...base(), type: "text-end", blockId }),
    reasoningStart: (blockId) => ({ ...base(), type: "reasoning-start", blockId }),
    reasoningDelta: (blockId, delta) => ({ ...base(), type: "reasoning-delta", blockId, delta }),
    reasoningEnd: (blockId, extra) => ({
      ...base(),
      type: "reasoning-end",
      blockId,
      ...(extra?.signature !== undefined ? { signature: extra.signature } : {}),
      ...(extra?.redactedContent !== undefined ? { redactedContent: extra.redactedContent } : {}),
    }),
    toolInputStart: (toolCallId, toolName) => ({
      ...base(),
      type: "tool-input-start",
      toolCallId,
      toolName,
    }),
    toolInputDelta: (toolCallId, delta) => ({
      ...base(),
      type: "tool-input-delta",
      toolCallId,
      inputTextDelta: delta,
    }),
    toolInputAvailable: (toolCallId, toolName, input) => ({
      ...base(),
      type: "tool-input-available",
      toolCallId,
      toolName,
      input: input as never,
    }),
    toolOutputAvailable: (toolCallId, content, options) => ({
      ...base(),
      type: "tool-output-available",
      toolCallId,
      content: content as never,
      ...(options?.preliminary === true ? { preliminary: true } : {}),
      ...(options?.toolName !== undefined ? { toolName: options.toolName } : {}),
    }),
    toolOutputError: (toolCallId, errorText) => ({
      ...base(),
      type: "tool-output-error",
      toolCallId,
      errorText,
    }),
    runFinishedWithUsage: (usage) => ({
      ...base(),
      type: "run-finished",
      finishReason: "stop",
      usage,
    }),
    runErrorWithUsage: (message, usage) => ({
      ...base(),
      type: "run-error",
      error: { name: "AdapterError", code: "unknown", message, retryable: false },
      usage,
    }),
    runAbortedWithUsage: (usage) => ({ ...base(), type: "run-aborted", usage }),
    toolInputStartExecuted: (toolCallId, toolName) => ({
      ...base(),
      type: "tool-input-start",
      toolCallId,
      toolName,
      providerExecuted: true,
    }),
    textEndWithCitations: (blockId) => ({
      ...base(),
      type: "text-end",
      blockId,
      citations: [{ sourceId: "s-1", location: { kind: "web", url: "https://example.com" } }],
    }),
    source: (sourceId) => ({
      ...base(),
      type: "source",
      sourceId,
      source: { kind: "url", url: "https://example.com" },
    }),
    data: (name, data, options) => ({
      ...base(),
      type: "data",
      name,
      data: data as never,
      ...(options?.id !== undefined ? { id: options.id } : {}),
      ...(options?.transient === true ? { transient: true } : {}),
    }),
  };
}

/** Wraps events in an async iterable. */
export async function* iterate(events: readonly CanonicalEvent[]): AsyncGenerator<CanonicalEvent> {
  yield* events;
}

/** Collects an async iterable into an array. */
export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const results: T[] = [];
  for await (const item of iterable) {
    results.push(item);
  }
  return results;
}
