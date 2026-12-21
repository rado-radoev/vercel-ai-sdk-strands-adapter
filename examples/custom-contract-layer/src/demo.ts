import { accumulateMessage, composeTransforms } from "strands-ai-sdk-adapter/core";
import type { CanonicalEvent, TransformContext } from "strands-ai-sdk-adapter/core";
import { collect, createCanonicalEventFactory } from "strands-ai-sdk-adapter/testing";

import { citationTransform } from "./citations";
import { redactionTransform } from "./redact";
import { createUsageLogger } from "./usage-logger";
import type { UsageLogEntry } from "./usage-logger";

/**
 * Runnable contract-layer demo (no Next.js, no network): a scripted
 * canonical event stream — text containing an email address split
 * across deltas, a citation source, and usage — flows through the
 * redaction + citation transforms while the usage observer taps it.
 * Run with `npm run demo`.
 */

function scriptedEvents(): CanonicalEvent[] {
  const factory = createCanonicalEventFactory({ runId: "demo-run" });
  return [
    factory.runStarted(),
    factory.stepStarted("step-1"),
    factory.textStart("text-1"),
    factory.textDelta("text-1", "Reach me at ada@"),
    factory.textDelta("text-1", "example.com or call 555-123-4567."),
    factory.textEnd("text-1"),
    factory.source("src-1", {
      kind: "url",
      url: "https://example.com/docs",
      title: "Example Docs",
    }),
    factory.stepFinished({
      stepId: "step-1",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    }),
    factory.runFinished({
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    }),
  ];
}

async function main(): Promise<void> {
  const usageLog: UsageLogEntry[] = [];
  const observers = createUsageLogger(usageLog);
  const transform = composeTransforms([redactionTransform(), citationTransform()]);
  const context: TransformContext = {
    runId: "demo-run",
    signal: new AbortController().signal,
    input: {
      messages: [],
      turn: { kind: "submit" },
    },
    warn: (warning) => {
      console.log(`warning: ${warning.code}`);
    },
  };

  async function* tapped(events: readonly CanonicalEvent[]): AsyncGenerator<CanonicalEvent> {
    for (const event of events) {
      await observers.onEvent?.(event);
      yield event;
    }
  }

  const transformed = await collect(transform(tapped(scriptedEvents()), context));
  console.log("transformed events:");
  for (const event of transformed) {
    console.log(`  ${event.type}`);
  }

  async function* replay(): AsyncGenerator<CanonicalEvent> {
    yield* transformed;
  }
  const { messages } = await accumulateMessage(replay());
  const parts = messages.flatMap((message) => message.parts);
  console.log("final message parts:");
  for (const part of parts) {
    console.log(`  ${JSON.stringify(part)}`);
  }
  console.log(`usage entries recorded: ${String(usageLog.length)}`);

  const text = parts
    .filter((part) => part.type === "text")
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
  if (text.includes("ada@example.com") || text.includes("555-123-4567")) {
    throw new Error("redaction failed: sensitive text leaked");
  }
  if (!text.includes("[redacted-email]") || !text.includes("[redacted-phone]")) {
    throw new Error("redaction markers missing");
  }
  const citation = parts.find((part) => part.type === "data" && part.name === "citation");
  if (citation === undefined) {
    throw new Error("citation data part missing");
  }
  if (usageLog.length !== 2) {
    throw new Error("usage observer did not record step + run usage");
  }
  console.log("demo OK");
}

await main();
