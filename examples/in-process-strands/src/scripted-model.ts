// #region scripted-model
import { Model } from "@strands-agents/sdk";
import type {
  BaseModelConfig,
  Message,
  ModelStreamEvent,
  StreamOptions,
} from "@strands-agents/sdk";

/**
 * A deterministic stand-in for a real model provider, so this
 * example runs a genuine Strands `Agent` (tool execution, event
 * loop, cancellation) with no AWS credentials and no network.
 *
 * Behavior, keyed on the conversation it receives:
 * - last message carries a tool result → answer with that result;
 * - last user text matches `a + b` → call the calculator tool with
 *   fragmented JSON input, like a real streaming model;
 * - anything else → a short text reply.
 *
 * Swap this class for `BedrockModel` (or any provider model) to run
 * the same agent against a real LLM — nothing else changes.
 */

type ScriptedModelConfig = BaseModelConfig & { readonly modelId?: string };

const USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 } as const;

function lastToolResultText(messages: readonly Message[]): string | undefined {
  const last = messages.at(-1);
  if (last === undefined) {
    return undefined;
  }
  for (const block of last.content) {
    if (block.type !== "toolResultBlock") {
      continue;
    }
    const texts: string[] = [];
    for (const item of block.content) {
      if (item.type === "textBlock") {
        texts.push(item.text);
      }
    }
    if (texts.length > 0) {
      return texts.join("");
    }
  }
  return undefined;
}

function lastUserText(messages: readonly Message[]): string {
  let text = "";
  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    for (const block of message.content) {
      if (block.type === "textBlock") {
        text = block.text;
      }
    }
  }
  return text;
}

function* textTurn(text: string): Generator<ModelStreamEvent> {
  yield { type: "modelMessageStartEvent", role: "assistant" };
  yield { type: "modelContentBlockStartEvent" };
  const midpoint = Math.ceil(text.length / 2);
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "textDelta", text: text.slice(0, midpoint) },
  };
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "textDelta", text: text.slice(midpoint) },
  };
  yield { type: "modelContentBlockStopEvent" };
  yield { type: "modelMessageStopEvent", stopReason: "endTurn" };
  yield { type: "modelMetadataEvent", usage: { ...USAGE } };
}

function* toolTurn(a: number, b: number): Generator<ModelStreamEvent> {
  const inputJson = JSON.stringify({ a, b });
  const splitAt = Math.max(1, Math.floor(inputJson.length / 2));
  yield { type: "modelMessageStartEvent", role: "assistant" };
  yield {
    type: "modelContentBlockStartEvent",
    start: { type: "toolUseStart", name: "calculator", toolUseId: "tooluse_1" },
  };
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "toolUseInputDelta", input: inputJson.slice(0, splitAt) },
  };
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "toolUseInputDelta", input: inputJson.slice(splitAt) },
  };
  yield { type: "modelContentBlockStopEvent" };
  yield { type: "modelMessageStopEvent", stopReason: "toolUse" };
  yield { type: "modelMetadataEvent", usage: { ...USAGE } };
}

export class ScriptedModel extends Model<ScriptedModelConfig> {
  private config: ScriptedModelConfig = { modelId: "scripted-model" };

  updateConfig(modelConfig: ScriptedModelConfig): void {
    this.config = { ...this.config, ...modelConfig };
  }

  getConfig(): ScriptedModelConfig {
    return this.config;
  }

  async *stream(messages: Message[], options?: StreamOptions): AsyncGenerator<ModelStreamEvent> {
    const toolResult = lastToolResultText(messages);
    const script =
      toolResult !== undefined
        ? textTurn(`The answer is ${toolResult}.`)
        : scriptForText(lastUserText(messages));
    for (const event of script) {
      if (options?.cancelSignal?.aborted === true) {
        return;
      }
      yield event;
    }
  }
}

function scriptForText(text: string): Generator<ModelStreamEvent> {
  const match = /(\d+)\s*\+\s*(\d+)/.exec(text);
  if (match !== null) {
    return toolTurn(Number(match[1]), Number(match[2]));
  }
  return textTurn("Hello from the in-process Strands agent.");
}

// #endregion scripted-model
