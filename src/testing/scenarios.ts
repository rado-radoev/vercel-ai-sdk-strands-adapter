/**
 * Scripted Strands scenarios shared by unit tests, integration tests,
 * the mock AgentCore server, and the E2E suite (SPEC §10.8, §11.2):
 * every layer exercises identical event sequences.
 *
 * Scenario shapes follow the TEST-PLAN fixture catalogue (F01 plain
 * text, F02 reasoning, F04 fragmented tool JSON, F12 mid-stream model
 * error, F15 tool-approval interrupt).
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";
import { createStrandsWireFactory } from "./wire-events.js";
import type { StrandsWireFactory } from "./wire-events.js";

/**
 * The scripted scenario names understood by the testing helpers and
 * the mock AgentCore server.
 *
 * @public
 */
export type MockScenario =
  "text" | "tool" | "reasoning" | "error" | "slow" | "approval" | "hook-approval";

/**
 * Every {@link MockScenario} name, in catalogue order.
 *
 * @public
 */
export const MOCK_SCENARIOS: readonly MockScenario[] = [
  "text",
  "tool",
  "reasoning",
  "error",
  "slow",
  "approval",
  "hook-approval",
];

const DEFAULT_USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 } as const;

function textTurn(wire: StrandsWireFactory, deltas: readonly string[]): JsonValue[] {
  const fullText = deltas.join("");
  const events: JsonValue[] = [
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
  ];
  for (const delta of deltas) {
    events.push(wire.textDelta(delta));
  }
  events.push(
    wire.blockStop(),
    wire.contentBlockText(fullText),
    wire.modelMessageStop("endTurn"),
    wire.metadata(DEFAULT_USAGE),
    wire.modelMessage(wire.textMessage("assistant", fullText), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", fullText)),
  );
  return events;
}

function reasoningTurn(wire: StrandsWireFactory): JsonValue[] {
  const reasoningText = "Let me think about this.";
  const answerText = "Here is the answer.";
  return [
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.reasoningDelta("Let me think", undefined),
    wire.reasoningDelta(" about this.", "sig-123"),
    wire.blockStop(),
    wire.contentBlockReasoning(reasoningText, "sig-123"),
    wire.textBlockStart(),
    wire.textDelta("Here is"),
    wire.textDelta(" the answer."),
    wire.blockStop(),
    wire.contentBlockText(answerText),
    wire.modelMessageStop("endTurn"),
    wire.metadata(DEFAULT_USAGE),
    wire.modelMessage(
      {
        role: "assistant",
        content: [
          { reasoning: { text: reasoningText, signature: "sig-123" } },
          { text: answerText },
        ],
      },
      "endTurn",
    ),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", answerText)),
  ];
}

function toolTurn(wire: StrandsWireFactory): JsonValue[] {
  const input: JsonValue = { a: 5, b: 3 };
  const result = wire.successResult("tooluse_1", "8");
  const toolMessage = wire.toolUseMessage("calculator", "tooluse_1", input);
  const resultMessage = wire.toolResultMessage(result);
  const answerText = "The answer is 8.";
  return [
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.toolUseStart("calculator", "tooluse_1"),
    wire.toolInputDelta('{"a": 5,'),
    wire.toolInputDelta(' "b":'),
    wire.toolInputDelta(" 3}"),
    wire.blockStop(),
    wire.contentBlockToolUse("calculator", "tooluse_1", input),
    wire.modelMessageStop("toolUse"),
    wire.metadata(DEFAULT_USAGE),
    wire.modelMessage(toolMessage, "toolUse"),
    wire.afterModelCall(1),
    wire.beforeTools(toolMessage),
    wire.beforeToolCall("calculator", "tooluse_1", input),
    wire.afterToolCall({ toolName: "calculator", toolUseId: "tooluse_1", input }, result),
    wire.toolResult(result),
    wire.afterTools(resultMessage),
    wire.messageAdded(resultMessage),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta(answerText),
    wire.blockStop(),
    wire.contentBlockText(answerText),
    wire.modelMessageStop("endTurn"),
    wire.metadata(DEFAULT_USAGE),
    wire.modelMessage(wire.textMessage("assistant", answerText), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", answerText)),
  ];
}

function approvalTurn(
  wire: StrandsWireFactory,
  interruptId = "tool:tooluse_1:approval",
  source = "tool",
): JsonValue[] {
  const input: JsonValue = { a: 5, b: 3 };
  const interrupted = wire.errorResult("tooluse_1", "Tool execution interrupted");
  const toolMessage = wire.toolUseMessage("calculator", "tooluse_1", input);
  const resultMessage = wire.toolResultMessage(interrupted);
  return [
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.toolUseStart("calculator", "tooluse_1"),
    wire.toolInputDelta('{"a": 5,'),
    wire.toolInputDelta(' "b": 3}'),
    wire.blockStop(),
    wire.contentBlockToolUse("calculator", "tooluse_1", input),
    wire.modelMessageStop("toolUse"),
    wire.metadata(DEFAULT_USAGE),
    wire.modelMessage(toolMessage, "toolUse"),
    wire.afterModelCall(1),
    wire.beforeTools(toolMessage),
    wire.beforeToolCall("calculator", "tooluse_1", input),
    wire.afterToolCall({ toolName: "calculator", toolUseId: "tooluse_1", input }, interrupted),
    wire.toolResult(interrupted),
    wire.afterTools(resultMessage),
    wire.interrupt(interruptId, "approval", source),
    wire.afterInvocation(),
    wire.agentResult("interrupt", toolMessage),
  ];
}

function errorTurn(wire: StrandsWireFactory): JsonValue[] {
  return [
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta("Partial ans"),
    wire.afterModelCall(1, "ModelError: boom"),
  ];
}

function slowTurn(wire: StrandsWireFactory): JsonValue[] {
  const deltas: string[] = [];
  for (let index = 1; index <= 20; index += 1) {
    deltas.push(index === 1 ? "Streaming slowly: 1" : ` ${String(index)}`);
  }
  return textTurn(wire, deltas);
}

/**
 * Returns the full Strands wire-event sequence for a scenario, as
 * plain JSON values in emission order.
 *
 * The `"error"` scenario returns the events emitted before the model
 * failure; {@link scriptedStrandsEvents} throws after them, mirroring
 * the SDK behavior where model failures throw out of the generator
 * with no `agentResultEvent` (R2 §8.3).
 *
 * @param scenario - The scenario to script.
 * @returns The wire events for the scenario.
 * @public
 */
export function strandsScenarioEvents(scenario: MockScenario): readonly JsonValue[] {
  const wire = createStrandsWireFactory();
  switch (scenario) {
    case "text":
      return textTurn(wire, ["Hello", " from", " the", " mock", " agent", "."]);
    case "reasoning":
      return reasoningTurn(wire);
    case "tool":
      return toolTurn(wire);
    case "approval":
      return approvalTurn(wire);
    case "hook-approval":
      return approvalTurn(wire, "hook:beforeToolCall:tooluse_1:approval", "hook");
    case "error":
      return errorTurn(wire);
    case "slow":
      return slowTurn(wire);
    default: {
      const exhaustive: never = scenario;
      throw new Error(`Unknown mock scenario: ${String(exhaustive)}`);
    }
  }
}

/**
 * Options for {@link scriptedStrandsEvents}.
 *
 * @public
 */
export type ScriptedStrandsEventsOptions = {
  /** Delay between events, in milliseconds. Default `0`. */
  readonly delayMs?: number | undefined;
  /** Abort signal checked before each event. */
  readonly signal?: AbortSignal | undefined;
};

/**
 * Streams a scenario's Strands wire events as an async generator,
 * shaped like `agent.stream()` output after `toJSON()` serialization.
 *
 * The `"error"` scenario throws a `ModelError` after its partial text,
 * exactly as the real SDK throws model failures out of the generator.
 *
 * @param scenario - The scenario to stream.
 * @param options - Optional pacing and abort signal.
 * @returns An async generator of wire events.
 * @public
 */
export async function* scriptedStrandsEvents(
  scenario: MockScenario,
  options?: ScriptedStrandsEventsOptions,
): AsyncGenerator {
  const delayMs = options?.delayMs ?? 0;
  for (const event of strandsScenarioEvents(scenario)) {
    if (options?.signal?.aborted === true) {
      return;
    }
    if (delayMs > 0) {
      await new Promise((resolve) => {
        setTimeout(() => {
          resolve(undefined);
        }, delayMs);
      });
    }
    yield event;
  }
  if (scenario === "error") {
    const failure = new Error("ModelError: boom");
    failure.name = "ModelError";
    throw failure;
  }
}
