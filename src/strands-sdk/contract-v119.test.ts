/**
 * Contract leg against the Strands SDK 1.19.0 (the `strands-sdk-v119`
 * dev alias): the dialect guards accept 1.19 in-process events and its
 * Message.fromJSON accepts our wire output.
 */
import * as sdk119 from "strands-sdk-v119";
import { describe, expect, it } from "vitest";
import { isStrandsStreamEvent } from "../strands/guards.js";
import { canonicalToStrandsMessages } from "../strands/messages-in.js";
import { classifyContentBlockData } from "../strands/classify.js";

type Sdk119 = {
  Agent: new (options: Record<string, unknown>) => {
    stream: (input: string) => AsyncGenerator<unknown, unknown, undefined>;
  };
  Model: new () => {
    stream(): AsyncGenerator<unknown, void, undefined>;
    updateConfig(): void;
    getConfig(): Record<string, unknown>;
  };
  Message: { fromJSON: (data: unknown) => { role: string } };
  ModelMessageStartEvent: new (data: unknown) => unknown;
  ModelContentBlockStartEvent: new (data: unknown) => unknown;
  ModelContentBlockDeltaEvent: new (data: unknown) => unknown;
  ModelContentBlockStopEvent: new (data: unknown) => unknown;
  ModelMessageStopEvent: new (data: unknown) => unknown;
  ModelMetadataEvent: new (data: unknown) => unknown;
};

const sdk = sdk119 as unknown as Sdk119;

class FakeModel119 extends sdk.Model {
  // eslint-disable-next-line @typescript-eslint/no-empty-function -- fake model takes no config
  override updateConfig(): void {}

  override getConfig(): Record<string, unknown> {
    return { modelId: "fake-model" };
  }

  override async *stream(): AsyncGenerator<unknown, void, undefined> {
    yield new sdk.ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });
    yield new sdk.ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent" });
    yield new sdk.ModelContentBlockDeltaEvent({
      type: "modelContentBlockDeltaEvent",
      delta: { type: "textDelta", text: "Hi" },
    });
    yield new sdk.ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
    yield new sdk.ModelMetadataEvent({
      type: "modelMetadataEvent",
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    });
    yield new sdk.ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason: "endTurn" });
  }
}

describe("contract: Strands SDK 1.19.0 leg", () => {
  it("dialect guards accept 1.19 in-process stream events", async () => {
    const agent = new sdk.Agent({ model: new FakeModel119(), printer: false });
    let count = 0;
    for await (const event of agent.stream("Hi")) {
      expect(isStrandsStreamEvent(event)).toBe(true);
      count += 1;
    }
    expect(count).toBeGreaterThan(3);
  });

  it("1.19 Message.fromJSON accepts our wire output", () => {
    const { messages } = canonicalToStrandsMessages([
      { role: "user", parts: [{ type: "text", text: "Hi" }] },
    ]);
    const parsed = sdk.Message.fromJSON(messages[0]);
    expect(parsed.role).toBe("user");
  });

  it("classify accepts 1.19 class-shaped blocks", () => {
    expect(classifyContentBlockData({ type: "textBlock", text: "hi" })).toEqual({
      kind: "text",
      text: "hi",
    });
  });
});
