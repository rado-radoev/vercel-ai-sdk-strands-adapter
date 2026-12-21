/**
 * Scripted scenarios for the mock AgentCore server.
 *
 * Event shapes are the Strands TypeScript wire shapes
 * (`@strands-agents/sdk@1.29.0` `toJSON()` output, R2 §9), built with
 * the adapter's own testing factory so the mock, the unit fixtures,
 * and the E2E suite exercise identical sequences (SPEC §11.2).
 * Scenario selection: payload `metadata.scenario` first, keyword
 * fallback on the latest user text (RC-17).
 */

import { createStrandsWireFactory, strandsScenarioEvents } from "strands-ai-sdk-adapter/testing";
import type { StrandsWireFactory } from "strands-ai-sdk-adapter/testing";

import { calculatorInputFrom, parseAddition } from "./payload.js";
import type { MockPayload } from "./payload.js";

export type MockFrame = {
  readonly event?: string | undefined;
  readonly data: string;
};

export type MockScenarioScript = {
  readonly scenario: string;
  readonly frames: readonly MockFrame[];
  readonly delayMs: number;
};

const DEFAULT_DELAY_MS = 40;
const SLOW_DELAY_MS = 300;
const USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 } as const;

const SCENARIO_ALIASES: Readonly<Record<string, string>> = {
  "text-stream": "text",
  "reasoning+text": "reasoning",
  "reasoning-text": "reasoning",
  "tool-call": "tool",
  "multi-turn": "tool",
  "approval-interrupt": "approval",
  "slow-stream": "slow",
  "legacy-wire": "legacy-tool",
};

const KEYWORD_SCENARIOS: readonly (readonly [string, string])[] = [
  ["approval", "approval"],
  ["approve", "approval"],
  ["legacy", "legacy-tool"],
  ["parallel", "parallel-tools"],
  ["weather", "parallel-tools"],
  ["redact", "redaction"],
  ["secret", "redaction"],
  ["slow", "slow"],
  ["cancel", "server-cancel"],
  ["fail", "mid-stream-error"],
  ["error", "mid-stream-error"],
  ["think", "reasoning"],
  ["reason", "reasoning"],
  ["calculate", "tool"],
  ["add", "tool"],
  ["tool", "tool"],
];

/** Resolves the scenario for a payload: metadata first, keywords second. */
export function resolveScenario(payload: MockPayload): string {
  if (payload.scenario !== undefined && payload.scenario !== "") {
    return SCENARIO_ALIASES[payload.scenario] ?? payload.scenario;
  }
  const text = payload.latestUserText.toLowerCase();
  for (const [keyword, scenario] of KEYWORD_SCENARIOS) {
    if (text.includes(keyword)) {
      return scenario;
    }
  }
  return "text";
}

function jsonFrame(value: unknown): MockFrame {
  return { data: JSON.stringify(value) };
}

function framesFrom(events: readonly unknown[]): MockFrame[] {
  return events.map((event) => jsonFrame(event));
}

function toolScript(wire: StrandsWireFactory, payload: MockPayload): MockFrame[] {
  const { a, b } = parseAddition(payload.latestUserText);
  const sum = a + b;
  const toolUseId = `tooluse_${String(payload.historyToolCalls.length + 1)}`;
  const input = { a, b };
  const result = wire.successResult(toolUseId, String(sum));
  const toolMessage = wire.toolUseMessage("calculator", toolUseId, input);
  const resultMessage = wire.toolResultMessage(result);
  const answerText = `The answer is ${String(sum)}.`;
  const inputJson = JSON.stringify(input);
  const splitAt = Math.max(1, Math.floor(inputJson.length / 2));
  return framesFrom([
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.toolUseStart("calculator", toolUseId),
    wire.toolInputDelta(inputJson.slice(0, splitAt)),
    wire.toolInputDelta(inputJson.slice(splitAt)),
    wire.blockStop(),
    wire.contentBlockToolUse("calculator", toolUseId, input),
    wire.modelMessageStop("toolUse"),
    wire.metadata(USAGE),
    wire.modelMessage(toolMessage, "toolUse"),
    wire.afterModelCall(1),
    wire.beforeTools(toolMessage),
    wire.beforeToolCall("calculator", toolUseId, input),
    wire.afterToolCall({ toolName: "calculator", toolUseId, input }, result),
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
    wire.metadata(USAGE),
    wire.modelMessage(wire.textMessage("assistant", answerText), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", answerText)),
  ]);
}

function parallelToolsScript(wire: StrandsWireFactory): MockFrame[] {
  const weatherInput = { city: "San Diego" };
  const timeInput = { timezone: "America/Los_Angeles" };
  const weatherResult = wire.successResult("tooluse_1", "Sunny, 72°F in San Diego");
  const timeResult = wire.successResult("tooluse_2", "12:00 PM");
  const toolMessage = {
    role: "assistant" as const,
    content: [
      { toolUse: { name: "weather", toolUseId: "tooluse_1", input: weatherInput } },
      { toolUse: { name: "time", toolUseId: "tooluse_2", input: timeInput } },
    ],
  };
  const resultMessage = {
    role: "user" as const,
    content: [
      {
        toolResult: { toolUseId: "tooluse_2", status: "success", content: [{ text: "12:00 PM" }] },
      },
      {
        toolResult: {
          toolUseId: "tooluse_1",
          status: "success",
          content: [{ text: "Sunny, 72°F in San Diego" }],
        },
      },
    ],
  };
  const answerText = "San Diego is sunny at 72°F, and it is 12:00 PM there.";
  return framesFrom([
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.toolUseStart("weather", "tooluse_1"),
    wire.toolInputDelta('{"city": "San'),
    wire.toolInputDelta(' Diego"}'),
    wire.blockStop(),
    wire.contentBlockToolUse("weather", "tooluse_1", weatherInput),
    wire.toolUseStart("time", "tooluse_2"),
    wire.toolInputDelta('{"timezone": "America/Los_Angeles"}'),
    wire.blockStop(),
    wire.contentBlockToolUse("time", "tooluse_2", timeInput),
    wire.modelMessageStop("toolUse"),
    wire.metadata(USAGE),
    wire.modelMessage(toolMessage, "toolUse"),
    wire.afterModelCall(1),
    wire.beforeTools(toolMessage),
    wire.beforeToolCall("weather", "tooluse_1", weatherInput),
    wire.beforeToolCall("time", "tooluse_2", timeInput),
    wire.afterToolCall({ toolName: "time", toolUseId: "tooluse_2", input: timeInput }, timeResult),
    wire.toolResult(timeResult),
    wire.afterToolCall(
      { toolName: "weather", toolUseId: "tooluse_1", input: weatherInput },
      weatherResult,
    ),
    wire.toolResult(weatherResult),
    wire.afterTools(resultMessage),
    wire.messageAdded(resultMessage),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta(answerText),
    wire.blockStop(),
    wire.contentBlockText(answerText),
    wire.modelMessageStop("endTurn"),
    wire.metadata(USAGE),
    wire.modelMessage(wire.textMessage("assistant", answerText), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", answerText)),
  ]);
}

function toolErrorScript(wire: StrandsWireFactory): MockFrame[] {
  const input = { a: 5, b: 3 };
  const failed = wire.errorResult("tooluse_1", "Error: tool exploded");
  const toolMessage = wire.toolUseMessage("calculator", "tooluse_1", input);
  const resultMessage = wire.toolResultMessage(failed);
  const recoveryText = "The calculator failed, so here is the answer directly: 8.";
  return framesFrom([
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.toolUseStart("calculator", "tooluse_1"),
    wire.toolInputDelta('{"a": 5, "b": 3}'),
    wire.blockStop(),
    wire.contentBlockToolUse("calculator", "tooluse_1", input),
    wire.modelMessageStop("toolUse"),
    wire.metadata(USAGE),
    wire.modelMessage(toolMessage, "toolUse"),
    wire.afterModelCall(1),
    wire.beforeTools(toolMessage),
    wire.beforeToolCall("calculator", "tooluse_1", input),
    wire.afterToolCall(
      { toolName: "calculator", toolUseId: "tooluse_1", input },
      failed,
      "tool exploded",
    ),
    wire.toolResult(failed),
    wire.afterTools(resultMessage),
    wire.messageAdded(resultMessage),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta(recoveryText),
    wire.blockStop(),
    wire.contentBlockText(recoveryText),
    wire.modelMessageStop("endTurn"),
    wire.metadata(USAGE),
    wire.modelMessage(wire.textMessage("assistant", recoveryText), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", recoveryText)),
  ]);
}

function approvalResumeScript(wire: StrandsWireFactory, payload: MockPayload): MockFrame[] {
  const call = payload.historyToolCalls.find((entry) => entry.toolCallId === "tooluse_1");
  const input = calculatorInputFrom(call) ?? { a: 5, b: 3 };
  const sum = input.a + input.b;
  const approvalIds = ["tool:tooluse_1:approval", "hook:beforeToolCall:tooluse_1:approval"];
  const approved =
    payload.interruptResponses.some(
      (entry) => approvalIds.includes(entry.interruptId) && entry.approved === true,
    ) ||
    payload.approvals.some((entry) => approvalIds.includes(entry.approvalId) && entry.approved);
  if (!approved) {
    // The denied text must match the adapter's shared constant
    // ("Tool execution denied by user", no trailing period) so the
    // dialect maps it to a `tool-output-denied` UI part.
    const denied = wire.errorResult("tooluse_1", "Tool execution denied by user");
    const deniedText = "Understood — I will not run the calculator.";
    return framesFrom([
      wire.beforeInvocation(),
      wire.toolResult(denied),
      wire.beforeModelCall(),
      wire.modelMessageStart(),
      wire.textBlockStart(),
      wire.textDelta(deniedText),
      wire.blockStop(),
      wire.contentBlockText(deniedText),
      wire.modelMessageStop("endTurn"),
      wire.metadata(USAGE),
      wire.modelMessage(wire.textMessage("assistant", deniedText), "endTurn"),
      wire.afterModelCall(1),
      wire.afterInvocation(),
      wire.agentResult("endTurn", wire.textMessage("assistant", deniedText)),
    ]);
  }
  // Direct execution, mirroring the §11.5 reference entrypoint: the
  // tool result frame is emitted before the model loop continues.
  const result = wire.successResult("tooluse_1", String(sum));
  const answerText = `The answer is ${String(sum)}.`;
  return framesFrom([
    wire.beforeInvocation(),
    wire.toolResult(result),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta(answerText),
    wire.blockStop(),
    wire.contentBlockText(answerText),
    wire.modelMessageStop("endTurn"),
    wire.metadata(USAGE),
    wire.modelMessage(wire.textMessage("assistant", answerText), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", answerText)),
  ]);
}

function isApprovalResume(payload: MockPayload): boolean {
  return payload.interruptResponses.length > 0 || payload.approvals.length > 0;
}

function legacyToolScript(): MockFrame[] {
  // TEST-PLAN F31 frames verbatim, including one {data:…}-wrapped frame.
  const rawFrames: readonly string[] = [
    '{"type":"text-delta","text":"Let me check. "}',
    '{"type":"tool-input-start","toolCallId":"tooluse_1","toolName":"calculator"}',
    '{"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":"{\\"a\\": 5,"}',
    '{"data":{"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":" \\"b\\": 3}"}}',
    '{"type":"tool-call","toolCallId":"tooluse_1","toolName":"calculator","input":{"a":5,"b":3}}',
    '{"type":"tool-output","toolCallId":"tooluse_1","output":"8"}',
    '{"type":"text-delta","text":"The answer is 8."}',
    '{"type":"done","stopReason":"endTurn"}',
  ];
  return rawFrames.map((data) => ({ data }));
}

function redactionScript(wire: StrandsWireFactory): MockFrame[] {
  return framesFrom([
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta("Secret "),
    wire.textDelta("answer"),
    wire.blockStop(),
    wire.contentBlockText("Secret answer"),
    wire.modelMessageStop("endTurn"),
    wire.outputRedaction("[redacted]"),
    wire.metadata(USAGE),
    wire.modelMessage(wire.textMessage("assistant", "Secret answer"), "endTurn"),
    wire.afterModelCall(1),
    wire.afterInvocation(),
    wire.agentResult("endTurn", wire.textMessage("assistant", "Secret answer")),
  ]);
}

function serverCancelScript(wire: StrandsWireFactory): MockFrame[] {
  return framesFrom([
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta("Working"),
    wire.textDelta(" on it"),
    wire.afterInvocation(),
    wire.agentResult("cancelled", wire.textMessage("assistant", "Cancelled by user")),
  ]);
}

function midStreamErrorScript(wire: StrandsWireFactory): MockFrame[] {
  const frames = framesFrom([
    wire.beforeInvocation(),
    wire.beforeModelCall(),
    wire.modelMessageStart(),
    wire.textBlockStart(),
    wire.textDelta("Partial "),
    wire.textDelta("ans"),
  ]);
  frames.push({ event: "error", data: JSON.stringify({ error: "boom" }) });
  return frames;
}

/** Builds the frame script for a resolved scenario name. */
export function buildScenarioScript(scenario: string, payload: MockPayload): MockScenarioScript {
  const wire = createStrandsWireFactory();
  switch (scenario) {
    case "reasoning":
      return {
        scenario,
        frames: framesFrom(strandsScenarioEvents("reasoning")),
        delayMs: DEFAULT_DELAY_MS,
      };
    case "tool":
      return { scenario, frames: toolScript(wire, payload), delayMs: DEFAULT_DELAY_MS };
    case "parallel-tools":
      return { scenario, frames: parallelToolsScript(wire), delayMs: DEFAULT_DELAY_MS };
    case "tool-error":
      return { scenario, frames: toolErrorScript(wire), delayMs: DEFAULT_DELAY_MS };
    case "approval":
    case "hook-approval":
      if (isApprovalResume(payload)) {
        return { scenario, frames: approvalResumeScript(wire, payload), delayMs: DEFAULT_DELAY_MS };
      }
      return {
        scenario,
        frames: framesFrom(strandsScenarioEvents(scenario)),
        delayMs: DEFAULT_DELAY_MS,
      };
    case "mid-stream-error":
      return { scenario, frames: midStreamErrorScript(wire), delayMs: DEFAULT_DELAY_MS };
    case "slow":
      return {
        scenario,
        frames: framesFrom(strandsScenarioEvents("slow")),
        delayMs: SLOW_DELAY_MS,
      };
    case "server-cancel":
      return { scenario, frames: serverCancelScript(wire), delayMs: DEFAULT_DELAY_MS };
    case "legacy-tool":
      return { scenario, frames: legacyToolScript(), delayMs: DEFAULT_DELAY_MS };
    case "redaction":
      return { scenario, frames: redactionScript(wire), delayMs: DEFAULT_DELAY_MS };
    case "text":
    default:
      return {
        scenario: "text",
        frames: framesFrom(strandsScenarioEvents("text")),
        // Slower than the default so incremental rendering is reliably
        // observable in the browser (E1 asserts >= 3 DOM text states).
        delayMs: 150,
      };
  }
}
