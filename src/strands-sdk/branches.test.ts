import {
  Agent,
  Model,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  type ModelStreamEvent,
} from "@strands-agents/sdk";
import { describe, expect, it } from "vitest";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { RunContext } from "../core/ports.js";
import { agentSource, toStrandsSdkMessages } from "./index.js";

class MinimalModel extends Model {
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- fake model takes no config
  updateConfig(): void {}

  getConfig(): { modelId: string } {
    return { modelId: "fake-model" };
  }

  async *stream(): AsyncGenerator<ModelStreamEvent, void, undefined> {
    yield new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });
    yield new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "endTurn" });
  }
}

function context(signal?: AbortSignal): RunContext {
  return {
    runId: "run-1",
    signal: signal ?? new AbortController().signal,
    generateId: () => "msg-1",
  };
}

async function collect(
  agent: Agent,
  history: readonly CanonicalMessage[],
  signal?: AbortSignal,
): Promise<CanonicalEvent[]> {
  const events: CanonicalEvent[] = [];
  for await (const event of agentSource(() => agent).run(
    { messages: history, turn: { kind: "submit" } },
    context(signal),
  )) {
    events.push(event);
  }
  return events;
}

describe("agentSource branches", () => {
  it("sessionful interrupt-response histories resume through the SDK interrupt path", async () => {
    const agent = new Agent({ model: new MinimalModel(), printer: false });
    const events: CanonicalEvent[] = [];
    for await (const event of agentSource(() => agent, { history: "sessionful" }).run(
      {
        messages: [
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
        ],
        turn: { kind: "interrupt-resume", interruptIds: ["i1"] },
      },
      context(),
    )) {
      events.push(event);
    }
    expect(events[0]?.type).toBe("run-started");
    // The SDK rejects responses for interrupts it does not hold; the
    // adapter forwards them alone (never mixed with messages), so the
    // run settles as run-error rather than a mixing TypeError.
    expect(events[events.length - 1]?.type).toBe("run-error");
  });

  it("stateless histories never forward interrupt responses to a fresh agent", async () => {
    const agent = new Agent({ model: new MinimalModel(), printer: false });
    const events = await collect(agent, [
      { role: "user", parts: [{ type: "text", text: "hi" }] },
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
    // A fresh stateless agent holds no pending interrupt; the run
    // proceeds from seeded history instead of a doomed resume.
    expect(events[events.length - 1]?.type).toBe("run-finished");
  });

  it("pre-aborted signals settle as run-aborted", async () => {
    const agent = new Agent({ model: new MinimalModel(), printer: false });
    const events = await collect(
      agent,
      [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
      AbortSignal.abort(),
    );
    expect(events[events.length - 1]?.type).toBe("run-aborted");
  });

  it("toStrandsSdkMessages surfaces the extracted system prompt", () => {
    const result = toStrandsSdkMessages([
      { role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { role: "user", parts: [{ type: "text", text: "hi" }] },
    ]);
    expect(result.systemPrompt).toBe("Be terse.");
    expect(result.messages).toHaveLength(1);
  });
});
