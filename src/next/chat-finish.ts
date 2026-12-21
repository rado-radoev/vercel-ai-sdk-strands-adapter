/**
 * Settled-run finish processing (SPEC §7.2): accumulation of the
 * repaired intent stream, the §4.2 merge into the finish message, and
 * `onFinish` delivery. Nothing here may throw across the stream
 * boundary — failures route to `observers.onError` (SPEC §8).
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";

import { accumulateMessage, type AccumulateMessageResult } from "../core/accumulate.js";
import { toAdapterError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { ObserverRunner } from "../core/observers.js";
import type { CanonicalRunInput, RunOutcome } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import { canonicalToUIMessages } from "../ai-sdk/messages-out.js";
import { deserializeAdapterError } from "../ai-sdk/deserialize-error.js";
import { outcomeFromTerminalEvent } from "./chat-pipeline.js";
import type { RouteFinishEvent } from "./chat-types.js";

function iterateIntents(intents: readonly TranslatorIntent[]): AsyncIterable<CanonicalEvent> {
  let index = 0;
  return {
    [Symbol.asyncIterator](): AsyncIterator<CanonicalEvent> {
      return {
        next(): Promise<IteratorResult<CanonicalEvent>> {
          const intent = intents[index];
          index += 1;
          if (intent === undefined) {
            return Promise.resolve({ done: true, value: undefined });
          }
          return Promise.resolve({ done: false, value: intent });
        },
      };
    },
  };
}

function hasTerminalIntent(intents: readonly TranslatorIntent[]): boolean {
  return intents.some((intent) => outcomeFromTerminalEvent(intent) !== undefined);
}

function deriveOutcome(
  intents: readonly TranslatorIntent[],
  generatorOutcome: RunOutcome | undefined,
): RunOutcome {
  if (generatorOutcome !== undefined) {
    return generatorOutcome.status === "aborted" && generatorOutcome.finishReason === undefined
      ? { ...generatorOutcome, finishReason: "interrupted" }
      : generatorOutcome;
  }
  for (let index = intents.length - 1; index >= 0; index -= 1) {
    const intent = intents[index];
    if (intent === undefined) {
      continue;
    }
    const outcome = outcomeFromTerminalEvent(intent);
    if (outcome !== undefined) {
      return outcome;
    }
  }
  return { status: "aborted", finishReason: "interrupted" };
}

/**
 * Drops accumulated tool-call parts whose `toolCallId` already exists
 * in the input history (approval/tool continuations: the resumed run
 * emits outputs for calls the history already declares; keeping the
 * accumulated placeholder call would lose the recorded input at the
 * §4.2 merge). Segments left empty are dropped so the merge chain
 * stays open across the boundary.
 */
function dropHistoryCalls(
  input: CanonicalRunInput,
  accumulated: readonly CanonicalMessage[],
): CanonicalMessage[] {
  const historyCallIds = new Set<string>();
  for (const message of input.messages) {
    for (const part of message.parts) {
      if (part.type === "tool-call") {
        historyCallIds.add(part.toolCallId);
      }
    }
  }
  if (historyCallIds.size === 0) {
    return [...accumulated];
  }
  const result: CanonicalMessage[] = [];
  for (const message of accumulated) {
    if (message.role !== "assistant") {
      result.push(message);
      continue;
    }
    const parts = message.parts.filter(
      (part) => part.type !== "tool-call" || !historyCallIds.has(part.toolCallId),
    );
    // Segments left with only step-start scaffolding would break the
    // §4.2 merge adjacency between the frontier call and its result.
    if (parts.length > 0 && !parts.every((part) => part.type === "step-start")) {
      result.push({ ...message, parts });
    }
  }
  return result;
}

function emptyAssistantMessage(id: string): UIMessage {
  return { id, role: "assistant", parts: [] };
}

type FinishConversion<M extends UIMessage> = {
  readonly message: M;
  readonly messages: readonly M[];
};

function lastAssistantIndex(messages: readonly UIMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") {
      return index;
    }
  }
  return -1;
}

function convertFinish<M extends UIMessage>(args: {
  readonly input: CanonicalRunInput;
  readonly accumulated: readonly CanonicalMessage[];
  readonly messageId: string;
  readonly staticTools: readonly string[] | undefined;
  readonly generateId: () => string;
  readonly runner: ObserverRunner;
}): FinishConversion<M> {
  const deduped = dropHistoryCalls(args.input, args.accumulated);
  const convertOptions = {
    ...(args.staticTools !== undefined ? { staticTools: args.staticTools } : {}),
    generateId: args.generateId,
    onWarning: (warning: AdapterWarning) => {
      args.runner.warning(warning);
    },
  };
  // ADR-043 boundary rule: the finish message is what this run
  // produced, located relative to the input-history boundary — never
  // the previous turn's answer re-labeled as this run's output.
  const base = canonicalToUIMessages(args.input.messages, convertOptions) as M[];
  const combined = canonicalToUIMessages(
    [...args.input.messages, ...deduped],
    convertOptions,
  ) as M[];
  const boundary = base.length;
  const finishIndex = lastAssistantIndex(combined);
  const found = finishIndex >= 0 ? combined[finishIndex] : undefined;
  if (finishIndex >= boundary && found !== undefined) {
    const message: M = { ...found, id: args.messageId };
    const messages = combined.map((entry, index) => (index === finishIndex ? message : entry));
    return { message, messages };
  }
  if (finishIndex === boundary - 1 && found !== undefined) {
    const merged = found;
    const original = base[boundary - 1];
    if (original !== undefined && JSON.stringify(merged.parts) !== JSON.stringify(original.parts)) {
      // Continuation merge: the run extended the frontier assistant
      // message; it keeps its existing id.
      return { message: merged, messages: combined };
    }
  }
  const message = emptyAssistantMessage(args.messageId) as M;
  return { message, messages: combined };
}

function fallbackFinish<M extends UIMessage>(args: {
  readonly accumulated: readonly CanonicalMessage[];
  readonly messageId: string;
  readonly staticTools: readonly string[] | undefined;
  readonly generateId: () => string;
  readonly runner: ObserverRunner;
}): FinishConversion<M> {
  try {
    const converted = canonicalToUIMessages(args.accumulated, {
      ...(args.staticTools !== undefined ? { staticTools: args.staticTools } : {}),
      generateId: args.generateId,
      onWarning: (warning) => {
        args.runner.warning(warning);
      },
    }) as M[];
    const finishIndex = lastAssistantIndex(converted);
    const found = finishIndex >= 0 ? converted[finishIndex] : undefined;
    if (found !== undefined) {
      const message: M = { ...found, id: args.messageId };
      return { message, messages: [message] };
    }
  } catch (thrown) {
    args.runner.error(toAdapterError(thrown));
  }
  const message = emptyAssistantMessage(args.messageId) as M;
  return { message, messages: [message] };
}

/** Inputs for {@link processFinish}. */
export type FinishProcessing<M extends UIMessage> = {
  readonly input: CanonicalRunInput;
  readonly intents: readonly TranslatorIntent[];
  readonly generatorOutcome: RunOutcome | undefined;
  readonly runId: string;
  readonly messageId: string;
  readonly staticTools: readonly string[] | undefined;
  readonly generateId: () => string;
  readonly runner: ObserverRunner;
  readonly terminalObserved: boolean;
  readonly onFinish: ((event: RouteFinishEvent<M>) => void | Promise<void>) | undefined;
};

async function accumulateIntents<M extends UIMessage>(
  processing: FinishProcessing<M>,
): Promise<{
  readonly intents: readonly TranslatorIntent[];
  readonly accumulated: AccumulateMessageResult;
  readonly accumulatedMessages: readonly CanonicalMessage[];
}> {
  const intents = hasTerminalIntent(processing.intents)
    ? processing.intents
    : [
        ...processing.intents,
        {
          type: "run-aborted",
          runId: processing.runId,
          sequence: processing.intents.length,
        } satisfies CanonicalEvent,
      ];
  const accumulated = await accumulateMessage(iterateIntents(intents));
  const accumulatedMessages: readonly CanonicalMessage[] = accumulated.messages;
  return { intents, accumulated, accumulatedMessages };
}

/**
 * Runs settled-run finish processing: accumulates the intent stream,
 * builds the finish message and message list, waits for outstanding
 * observer promises, then delivers `onFinish`. Never throws.
 *
 * @param processing - Finish inputs.
 */
export async function processFinish<M extends UIMessage>(
  processing: FinishProcessing<M>,
): Promise<void> {
  const { runner } = processing;
  try {
    const { intents, accumulated, accumulatedMessages } = await accumulateIntents(processing);
    const outcome = deriveOutcome(intents, processing.generatorOutcome ?? accumulated.outcome);
    const settledOutcome: RunOutcome = { ...outcome, messages: accumulated.messages };
    if (!processing.terminalObserved) {
      if (settledOutcome.status === "error" && settledOutcome.error !== undefined) {
        runner.error(deserializeAdapterError(settledOutcome.error));
      }
      runner.finish(settledOutcome);
    }
    let conversion: FinishConversion<M>;
    try {
      conversion = convertFinish({
        input: processing.input,
        accumulated: accumulatedMessages,
        messageId: processing.messageId,
        staticTools: processing.staticTools,
        generateId: processing.generateId,
        runner,
      });
    } catch (thrown) {
      runner.error(toAdapterError(thrown));
      conversion = fallbackFinish({
        accumulated: accumulatedMessages,
        messageId: processing.messageId,
        staticTools: processing.staticTools,
        generateId: processing.generateId,
        runner,
      });
    }
    await runner.settle();
    if (processing.onFinish !== undefined) {
      await processing.onFinish({
        message: conversion.message,
        messages: conversion.messages,
        outcome: settledOutcome,
        ...(processing.input.chatId !== undefined ? { chatId: processing.input.chatId } : {}),
      });
    }
  } catch (thrown) {
    runner.error(toAdapterError(thrown));
  }
}
