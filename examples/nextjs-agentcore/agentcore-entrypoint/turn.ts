import { Message } from "@strands-agents/sdk";
import type { Agent, JSONValue, MessageData } from "@strands-agents/sdk";
import { canonicalToStrandsMessages } from "strands-ai-sdk-adapter/strands";
import type { CanonicalMessage } from "strands-ai-sdk-adapter/core";

import { findFrontierCalls } from "./payload.js";
import type { AdapterPayload, ApprovedCall } from "./payload.js";

/**
 * One stateless turn of the reference AgentCore entrypoint
 * (SPEC §11.5): execute approved frontier tool calls directly,
 * stream their results as `toolResultEvent` frames, then seed a
 * fresh agent with the canonical history (results included) and
 * stream the model loop.
 *
 * Frame contract: every yield is `{ data: <event object> }`. The
 * AgentCore runtime serializes `data` itself (JSON), so yielding a
 * pre-stringified string would double-encode the frame — the
 * adapter would see a JSON string where an event object belongs.
 * Tool results use the Strands wire shape
 * `{ type: "toolResultEvent", result }`.
 *
 * Denied executions report the shared denied text
 * `"Tool execution denied by user"` (the adapter's
 * `DENIED_TOOL_RESULT_TEXT`); the dialect maps an exact match to a
 * `tool-output-denied` UI part, so the text must match exactly —
 * no trailing period.
 */

export type ToolResultData = {
  toolUseId: string;
  status: "success" | "error";
  content: { text: string }[];
};

export type StreamTurnDeps = {
  /** Creates the agent for this turn (a fresh agent per turn). */
  readonly createAgent: () => Agent;
  /**
   * Cancellation for this turn, when the hosting runtime provides
   * one. Checked before every approved execution and forwarded to
   * the agent as `cancelSignal`. The `bedrock-agentcore` runtime
   * exposes no disconnect signal in its request context; there, a
   * client disconnect surfaces as this generator's `return()` at a
   * `yield` point, which likewise stops further executions.
   */
  readonly signal?: AbortSignal | undefined;
};

const DENIED_TEXT = "Tool execution denied by user";

function errorResult(toolUseId: string, text: string): ToolResultData {
  return { toolUseId, status: "error", content: [{ text }] };
}

async function executeApprovedCall(agent: Agent, call: ApprovedCall): Promise<ToolResultData> {
  if (!call.approved) {
    return errorResult(call.toolCallId, DENIED_TEXT);
  }
  // Exact-name guard: the agent.tool proxy normalizes names
  // (underscore→hyphen, case-insensitive); never execute a
  // normalized-match tool the model did not call.
  if (agent.toolRegistry.get(call.toolName) === undefined) {
    return errorResult(call.toolCallId, `Unknown tool: ${call.toolName}`);
  }
  const handle = agent.tool[call.toolName];
  if (handle === undefined) {
    return errorResult(call.toolCallId, `Unknown tool: ${call.toolName}`);
  }
  try {
    const block = await handle.invoke(call.input as JSONValue, { recordDirectToolCall: false });
    const wire = block.toJSON() as { toolResult: ToolResultData };
    // Re-key unconditionally: direct invocation mints its own id.
    return { ...wire.toolResult, toolUseId: call.toolCallId };
  } catch (error) {
    return errorResult(
      call.toolCallId,
      error instanceof Error ? error.message : "Tool execution failed.",
    );
  }
}

function seedMessages(
  payload: AdapterPayload,
  results: readonly ToolResultData[],
): { messages: Message[]; systemPrompt?: string } {
  const canonical = payload.messages as CanonicalMessage[];
  const converted = canonicalToStrandsMessages(canonical);
  // Boundary: adapter structural message data -> SDK Message instances
  // via a JSON round trip (the data shapes are wire-compatible).
  const messages = converted.messages.map((data) =>
    Message.fromJSON(JSON.parse(JSON.stringify(data)) as MessageData),
  );
  if (results.length > 0) {
    const resultMessage: MessageData = {
      role: "user",
      content: results.map((result) => ({ toolResult: result })),
    };
    messages.push(Message.fromJSON(resultMessage));
  }
  return converted.systemPrompt === undefined
    ? { messages }
    : { messages, systemPrompt: converted.systemPrompt };
}

/**
 * Streams one turn as AgentCore SSE frames. Approved frontier
 * calls execute sequentially; the abort signal is checked before
 * each execution, so a cancelled turn never starts another tool.
 */
export async function* streamTurn(
  payload: AdapterPayload,
  deps: StreamTurnDeps,
): AsyncGenerator<{ data: unknown }> {
  const agent = deps.createAgent();
  const results: ToolResultData[] = [];
  for (const call of findFrontierCalls(payload)) {
    if (deps.signal?.aborted === true) {
      return;
    }
    const result = await executeApprovedCall(agent, call);
    results.push(result);
    yield { data: { type: "toolResultEvent", result } };
  }
  const { messages: seed, systemPrompt } = seedMessages(payload, results);
  // Server precedence (ADR-044.4): the agent's configured system
  // prompt wins; the payload's (client-derived) prompt applies
  // only when the agent has none.
  if (systemPrompt !== undefined && agent.systemPrompt === undefined) {
    agent.systemPrompt = systemPrompt;
  }
  agent.messages = seed.slice(0, -1);
  const last = seed.at(-1);
  const args = last !== undefined ? [last.toJSON()] : payload.prompt;
  const options = deps.signal === undefined ? undefined : { cancelSignal: deps.signal };
  for await (const event of agent.stream(args, options)) {
    yield { data: event };
  }
}
