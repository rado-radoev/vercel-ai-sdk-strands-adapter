/**
 * Builders for Strands wire events and messages, shared by dialect
 * tests. Shapes mirror the SDK's `toJSON()` wire form (R2 catalogue).
 */

import type { CanonicalEvent } from "../core/events.js";
import type { AdapterWarning } from "../core/warnings.js";
import { strandsEventsToCanonical, type StrandsToCanonicalOptions } from "../strands/events.js";

export const msu = (event: unknown): unknown => ({ type: "modelStreamUpdateEvent", event });
export const msgStart: unknown = msu({ type: "modelMessageStartEvent", role: "assistant" });
export const blockStart = (start?: unknown): unknown =>
  msu({ type: "modelContentBlockStartEvent", ...(start === undefined ? {} : { start }) });
export const toolStart = (name: string, toolUseId: string): unknown =>
  blockStart({ type: "toolUseStart", name, toolUseId });
export const textDelta = (text: string): unknown =>
  msu({ type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text } });
export const toolDelta = (input: string): unknown =>
  msu({ type: "modelContentBlockDeltaEvent", delta: { type: "toolUseInputDelta", input } });
export const reasoningDelta = (delta: Record<string, unknown>): unknown =>
  msu({ type: "modelContentBlockDeltaEvent", delta: { type: "reasoningContentDelta", ...delta } });
export const citationsDelta = (citations: unknown, content: unknown): unknown =>
  msu({
    type: "modelContentBlockDeltaEvent",
    delta: { type: "citationsDelta", citations, content },
  });
export const blockStop: unknown = msu({ type: "modelContentBlockStopEvent" });
export const msgStop = (stopReason: string): unknown =>
  msu({ type: "modelMessageStopEvent", stopReason });
export const metadata = (usage: unknown): unknown => msu({ type: "modelMetadataEvent", usage });
export const redaction = (payload: Record<string, unknown>): unknown =>
  msu({ type: "modelRedactionEvent", ...payload });
export const cbe = (contentBlock: unknown): unknown => ({
  type: "contentBlockEvent",
  contentBlock,
});
export const mme = (message: unknown): unknown => ({ type: "modelMessageEvent", message });
export const are = (result: unknown): unknown => ({ type: "agentResultEvent", result });
export const bmc: unknown = { type: "beforeModelCallEvent" };
export const amc = (error?: unknown): unknown => ({
  type: "afterModelCallEvent",
  ...(error === undefined ? {} : { error, attemptCount: 1 }),
});
export const btc = (toolUse: unknown): unknown => ({ type: "beforeToolCallEvent", toolUse });
export const atc = (toolUse: unknown, error?: unknown): unknown => ({
  type: "afterToolCallEvent",
  toolUse,
  ...(error === undefined ? {} : { error }),
});
export const tre = (result: unknown): unknown => ({ type: "toolResultEvent", result });
export const tsue = (event: unknown): unknown => ({ type: "toolStreamUpdateEvent", event });
export const interruptEv = (interrupt: unknown): unknown => ({ type: "interruptEvent", interrupt });

export const textBlock = (text: string): unknown => ({ text });
export const toolUseBlock = (name: string, toolUseId: string, input: unknown): unknown => ({
  toolUse: { name, toolUseId, input },
});
export const reasoningBlock = (reasoning: unknown): unknown => ({ reasoning });
export const assistantMsg = (content: unknown[], usage?: unknown): unknown => ({
  role: "assistant",
  content,
  ...(usage === undefined ? {} : { metadata: { usage } }),
});
export const toolResult = (toolUseId: string, status: string, content: unknown[]): unknown => ({
  toolUseId,
  status,
  content,
});

/**
 * Wraps an array as an async iterable, honoring `{ __throw }` markers.
 *
 * @param events - The events (with optional throw markers).
 * @returns The async iterable.
 */
export async function* streamOf(
  events: readonly unknown[],
): AsyncGenerator<unknown, void, undefined> {
  for (const event of events) {
    if (
      typeof event === "object" &&
      event !== null &&
      "__throw" in event &&
      typeof event.__throw === "object" &&
      event.__throw !== null
    ) {
      const marker = event.__throw as { name: string; message: string } & Record<string, unknown>;
      const error = new Error(marker.message);
      error.name = marker.name;
      for (const [key, value] of Object.entries(marker)) {
        if (key !== "name" && key !== "message") {
          Object.assign(error, { [key]: value });
        }
      }
      throw error;
    }
    yield event;
  }
}

/**
 * Runs the dialect over events and collects canonical events + warnings.
 *
 * @param events - The Strands events.
 * @param options - Dialect options (run/message ids defaulted).
 * @returns The canonical events and warning codes.
 */
export async function collectCanonical(
  events: readonly unknown[],
  options?: StrandsToCanonicalOptions,
): Promise<{ events: CanonicalEvent[]; warnings: AdapterWarning[] }> {
  const warnings: AdapterWarning[] = [];
  const canonical: CanonicalEvent[] = [];
  const merged: StrandsToCanonicalOptions = {
    runId: "run-1",
    messageId: "msg-1",
    onWarning: (warning) => {
      warnings.push(warning);
    },
    ...options,
  };
  for await (const event of strandsEventsToCanonical(streamOf(events), merged)) {
    canonical.push(event);
  }
  return { events: canonical, warnings };
}

/**
 * The event types of a canonical stream, in order.
 *
 * @param events - The canonical events.
 * @returns The type list.
 */
export function eventTypes(events: readonly CanonicalEvent[]): string[] {
  return events.map((event) => event.type);
}
