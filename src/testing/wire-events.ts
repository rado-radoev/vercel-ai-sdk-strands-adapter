/**
 * Strands TypeScript wire-event builders for tests and mock servers
 * (SPEC §10.8).
 *
 * Every builder returns the plain JSON shape `@strands-agents/sdk`
 * produces through `toJSON()` (R2 §9 wire catalogue, verified against
 * 1.29.0): outer `AgentStreamEvent`s wrap inner `ModelStreamEvent`s in
 * `modelStreamUpdateEvent`, content blocks use key-presence shapes
 * (`{text}`, `{toolUse:{…}}`, `{toolResult:{…}}`), and
 * `contentBlockIndex` is absent (always `undefined` in 1.29.0).
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";

/**
 * A Strands message in wire (`MessageData`) shape.
 *
 * @public
 */
export type StrandsWireMessage = {
  /** Who authored the message (`user` or `assistant`). */
  readonly role: "user" | "assistant";
  /** Wire content blocks as JSON values, in order. */
  readonly content: readonly JsonValue[];
  /** Stable message id, when the scripted message carries one. */
  readonly trackingId?: string | undefined;
};

/**
 * A Strands tool result in wire shape (the inner `toolResult` object).
 *
 * @public
 */
export type StrandsWireToolResult = {
  /** Id of the tool invocation this result answers. */
  readonly toolUseId: string;
  /** `success` when the tool ran, `error` when it failed. */
  readonly status: "success" | "error";
  /** Wire content items as JSON values. */
  readonly content: readonly JsonValue[];
};

/**
 * A Strands tool call in wire shape (name, id, parsed input).
 *
 * @public
 */
export type StrandsWireToolCall = {
  /** Name of the invoked tool. */
  readonly toolName: string;
  /** Id of this tool invocation. */
  readonly toolUseId: string;
  /** Parsed tool input. */
  readonly input: JsonValue;
};

/**
 * Builders for Strands wire events. All returned values are
 * JSON-serializable records ready for `JSON.stringify`.
 *
 * @public
 */
export type StrandsWireFactory = {
  /**
   * Builds a `beforeInvocationEvent` wire event.
   *
   * @returns The wire event as a JSON value.
   */
  beforeInvocation(): JsonValue;
  /**
   * Builds a `messageAddedEvent` wire event.
   *
   * @param message - The message added to the conversation.
   * @returns The wire event as a JSON value.
   */
  messageAdded(message: StrandsWireMessage): JsonValue;
  /**
   * Builds a `beforeModelCallEvent` wire event.
   *
   * @returns The wire event as a JSON value.
   */
  beforeModelCall(): JsonValue;
  /**
   * Builds an `afterModelCallEvent` wire event.
   *
   * @param attemptCount - Number of model-call attempts made.
   * @param errorMessage - Model-call error message, when the call failed.
   * @returns The wire event as a JSON value.
   */
  afterModelCall(attemptCount: number, errorMessage?: string): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying `modelMessageStartEvent`.
   *
   * @returns The wire event as a JSON value.
   */
  modelMessageStart(): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying `modelContentBlockStartEvent` for a text block.
   *
   * @returns The wire event as a JSON value.
   */
  textBlockStart(): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying a text delta.
   *
   * @param text - The text fragment.
   * @returns The wire event as a JSON value.
   */
  textDelta(text: string): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying a reasoning delta.
   *
   * @param text - The reasoning fragment.
   * @param signature - Reasoning signature, when the delta carries one.
   * @returns The wire event as a JSON value.
   */
  reasoningDelta(text: string, signature?: string): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying a tool-use block start.
   *
   * @param toolName - Name of the tool whose input block opened.
   * @param toolUseId - Id of the tool invocation.
   * @returns The wire event as a JSON value.
   */
  toolUseStart(toolName: string, toolUseId: string): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying a tool-input delta.
   *
   * @param input - Raw JSON fragment of the tool input.
   * @returns The wire event as a JSON value.
   */
  toolInputDelta(input: string): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying `modelContentBlockStopEvent`.
   *
   * @returns The wire event as a JSON value.
   */
  blockStop(): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying `modelMessageStopEvent`.
   *
   * @param stopReason - Why the model stopped generating.
   * @returns The wire event as a JSON value.
   */
  modelMessageStop(stopReason: string): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying `modelMetadataEvent` usage.
   *
   * @param usage - Token counts for the model call.
   * @returns The wire event as a JSON value.
   */
  metadata(usage: {
    /** Input tokens consumed by the model call. */
    readonly inputTokens: number;
    /** Output tokens produced by the model call. */
    readonly outputTokens: number;
    /** Total tokens for the model call. */
    readonly totalTokens: number;
  }): JsonValue;
  /**
   * Builds a `modelStreamUpdateEvent` carrying `modelRedactionEvent` output redaction.
   *
   * @param replaceContent - Replacement content substituted for the redacted output.
   * @returns The wire event as a JSON value.
   */
  outputRedaction(replaceContent: string): JsonValue;
  /**
   * Builds a `contentBlockEvent` carrying a text block.
   *
   * @param text - The block's text.
   * @returns The wire event as a JSON value.
   */
  contentBlockText(text: string): JsonValue;
  /**
   * Builds a `contentBlockEvent` carrying a reasoning block.
   *
   * @param text - The reasoning text.
   * @param signature - Reasoning signature, when present.
   * @returns The wire event as a JSON value.
   */
  contentBlockReasoning(text: string, signature?: string): JsonValue;
  /**
   * Builds a `contentBlockEvent` carrying a tool-use block.
   *
   * @param toolName - Name of the invoked tool.
   * @param toolUseId - Id of the tool invocation.
   * @param input - Parsed tool input.
   * @returns The wire event as a JSON value.
   */
  contentBlockToolUse(toolName: string, toolUseId: string, input: JsonValue): JsonValue;
  /**
   * Builds a `modelMessageEvent` wire event.
   *
   * @param message - The completed model message.
   * @param stopReason - Why the model stopped.
   * @returns The wire event as a JSON value.
   */
  modelMessage(message: StrandsWireMessage, stopReason: string): JsonValue;
  /**
   * Builds a `beforeToolsEvent` wire event.
   *
   * @param message - The assistant message carrying the tool calls.
   * @returns The wire event as a JSON value.
   */
  beforeTools(message: StrandsWireMessage): JsonValue;
  /**
   * Builds a `beforeToolCallEvent` wire event.
   *
   * @param toolName - Name of the tool about to execute.
   * @param toolUseId - Id of the tool invocation.
   * @param input - Parsed tool input.
   * @returns The wire event as a JSON value.
   */
  beforeToolCall(toolName: string, toolUseId: string, input: JsonValue): JsonValue;
  /**
   * Builds a `toolStreamUpdateEvent` wire event carrying tool progress.
   *
   * @param data - The progress payload.
   * @returns The wire event as a JSON value.
   */
  toolProgress(data: JsonValue): JsonValue;
  /**
   * Builds an `afterToolCallEvent` wire event.
   *
   * @param call - The tool call that executed.
   * @param result - The tool result it produced.
   * @param errorMessage - Tool error message, when the call failed.
   * @returns The wire event as a JSON value.
   */
  afterToolCall(
    call: StrandsWireToolCall,
    result: StrandsWireToolResult,
    errorMessage?: string,
  ): JsonValue;
  /**
   * Builds a `toolResultEvent` wire event.
   *
   * @param result - The tool execution result.
   * @returns The wire event as a JSON value.
   */
  toolResult(result: StrandsWireToolResult): JsonValue;
  /**
   * Builds an `afterToolsEvent` wire event.
   *
   * @param message - The message carrying the executed tool calls.
   * @returns The wire event as a JSON value.
   */
  afterTools(message: StrandsWireMessage): JsonValue;
  /**
   * Builds an `interruptEvent` wire event.
   *
   * @param interruptId - Id of the interrupt.
   * @param name - Name of the interrupt.
   * @param source - Where the interrupt came from. Default `"tool"`.
   * @returns The wire event as a JSON value.
   */
  interrupt(interruptId: string, name: string, source?: string): JsonValue;
  /**
   * Builds an `afterInvocationEvent` wire event.
   *
   * @returns The wire event as a JSON value.
   */
  afterInvocation(): JsonValue;
  /**
   * Builds an `agentResultEvent` wire event.
   *
   * @param stopReason - Why the agent stopped.
   * @param lastMessage - The agent's final message.
   * @returns The wire event as a JSON value.
   */
  agentResult(stopReason: string, lastMessage: StrandsWireMessage): JsonValue;
  /**
   * Builds a wire message with one text block.
   *
   * @param role - Who authored the message.
   * @param text - The message text.
   * @returns The wire message.
   */
  textMessage(role: "user" | "assistant", text: string): StrandsWireMessage;
  /**
   * Builds an assistant wire message with one tool-use block.
   *
   * @param toolName - Name of the invoked tool.
   * @param toolUseId - Id of the tool invocation.
   * @param input - Parsed tool input.
   * @returns The wire message.
   */
  toolUseMessage(toolName: string, toolUseId: string, input: JsonValue): StrandsWireMessage;
  /**
   * Builds a user wire message carrying one tool result.
   *
   * @param result - The tool result to carry.
   * @returns The wire message.
   */
  toolResultMessage(result: StrandsWireToolResult): StrandsWireMessage;
  /**
   * Builds a successful wire tool result with one text item.
   *
   * @param toolUseId - Id of the tool invocation answered.
   * @param text - The result text.
   * @returns The wire tool result.
   */
  successResult(toolUseId: string, text: string): StrandsWireToolResult;
  /**
   * Builds a failed wire tool result with one text item.
   *
   * @param toolUseId - Id of the tool invocation answered.
   * @param text - The error text.
   * @returns The wire tool result.
   */
  errorResult(toolUseId: string, text: string): StrandsWireToolResult;
};

function modelStreamUpdate(event: JsonValue): JsonValue {
  return { type: "modelStreamUpdateEvent", event };
}

function toolUseData(toolName: string, toolUseId: string, input: JsonValue): JsonValue {
  return { name: toolName, toolUseId, input };
}

function toolResultData(result: StrandsWireToolResult): JsonValue {
  // Bare ToolResultData: `toolResultEvent.result` and
  // `afterToolCallEvent.result` carry this shape; the `{toolResult: …}`
  // wrapper belongs only to message content blocks.
  return {
    toolUseId: result.toolUseId,
    status: result.status,
    content: [...result.content],
  };
}

/**
 * Creates the Strands wire-event factory. The factory is stateless;
 * one instance can build any number of event sequences.
 *
 * @returns The wire-event factory.
 * @public
 */
function createModelStreamBuilders(): Pick<
  StrandsWireFactory,
  | "modelMessageStart"
  | "textBlockStart"
  | "textDelta"
  | "reasoningDelta"
  | "toolUseStart"
  | "toolInputDelta"
  | "blockStop"
  | "modelMessageStop"
  | "metadata"
  | "outputRedaction"
> {
  return {
    modelMessageStart: () =>
      modelStreamUpdate({ type: "modelMessageStartEvent", role: "assistant" }),
    textBlockStart: () => modelStreamUpdate({ type: "modelContentBlockStartEvent" }),
    textDelta: (text) =>
      modelStreamUpdate({
        type: "modelContentBlockDeltaEvent",
        delta: { type: "textDelta", text },
      }),
    reasoningDelta: (text, signature) =>
      modelStreamUpdate({
        type: "modelContentBlockDeltaEvent",
        delta: {
          type: "reasoningContentDelta",
          text,
          ...(signature !== undefined ? { signature } : {}),
        },
      }),
    toolUseStart: (toolName, toolUseId) =>
      modelStreamUpdate({
        type: "modelContentBlockStartEvent",
        start: { type: "toolUseStart", name: toolName, toolUseId },
      }),
    toolInputDelta: (input) =>
      modelStreamUpdate({
        type: "modelContentBlockDeltaEvent",
        delta: { type: "toolUseInputDelta", input },
      }),
    blockStop: () => modelStreamUpdate({ type: "modelContentBlockStopEvent" }),
    modelMessageStop: (stopReason) =>
      modelStreamUpdate({ type: "modelMessageStopEvent", stopReason }),
    metadata: (usage) =>
      modelStreamUpdate({
        type: "modelMetadataEvent",
        usage: {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
        },
        metrics: { latencyMs: 42 },
      }),
    outputRedaction: (replaceContent) =>
      modelStreamUpdate({
        type: "modelRedactionEvent",
        outputRedaction: { replaceContent },
      }),
  };
}

function createMessageBuilders(): Pick<
  StrandsWireFactory,
  "textMessage" | "toolUseMessage" | "toolResultMessage" | "successResult" | "errorResult"
> {
  return {
    textMessage: (role, text) => ({ role, content: [{ text }] }),
    toolUseMessage: (toolName, toolUseId, input) => ({
      role: "assistant",
      content: [{ toolUse: toolUseData(toolName, toolUseId, input) }],
    }),
    toolResultMessage: (result) => ({
      role: "user",
      content: [{ toolResult: toolResultData(result) }],
    }),
    successResult: (toolUseId, text) => ({
      toolUseId,
      status: "success",
      content: [{ text }],
    }),
    errorResult: (toolUseId, text) => ({
      toolUseId,
      status: "error",
      content: [{ text }],
    }),
  };
}

/**
 * Creates a factory for Strands TypeScript wire events (the shapes a
 * Strands agent's `agent.stream()` yields and AgentCore frames carry),
 * for building scripted streams in tests and mocks.
 *
 * @returns The wire-event factory.
 * @public
 */
export function createStrandsWireFactory(): StrandsWireFactory {
  return {
    ...createModelStreamBuilders(),
    beforeInvocation: () => ({ type: "beforeInvocationEvent" }),
    messageAdded: (message) => ({
      type: "messageAddedEvent",
      message: { role: message.role, content: [...message.content] },
    }),
    beforeModelCall: () => ({ type: "beforeModelCallEvent" }),
    afterModelCall: (attemptCount, errorMessage) => ({
      type: "afterModelCallEvent",
      attemptCount,
      ...(errorMessage !== undefined ? { error: { message: errorMessage } } : {}),
    }),
    contentBlockText: (text) => ({
      type: "contentBlockEvent",
      contentBlock: { text },
    }),
    contentBlockReasoning: (text, signature) => ({
      type: "contentBlockEvent",
      contentBlock: {
        reasoning: {
          text,
          ...(signature !== undefined ? { signature } : {}),
        },
      },
    }),
    contentBlockToolUse: (toolName, toolUseId, input) => ({
      type: "contentBlockEvent",
      contentBlock: { toolUse: toolUseData(toolName, toolUseId, input) },
    }),
    modelMessage: (message, stopReason) => ({
      type: "modelMessageEvent",
      message: { role: message.role, content: [...message.content] },
      stopReason,
    }),
    beforeTools: (message) => ({
      type: "beforeToolsEvent",
      message: { role: message.role, content: [...message.content] },
    }),
    beforeToolCall: (toolName, toolUseId, input) => ({
      type: "beforeToolCallEvent",
      toolUse: toolUseData(toolName, toolUseId, input),
    }),
    toolProgress: (data) => ({
      type: "toolStreamUpdateEvent",
      event: { type: "toolStreamEvent", data },
    }),
    afterToolCall: (call, result, errorMessage) => ({
      type: "afterToolCallEvent",
      toolUse: toolUseData(call.toolName, call.toolUseId, call.input),
      result: toolResultData(result),
      ...(errorMessage !== undefined ? { error: { message: errorMessage } } : {}),
    }),
    toolResult: (result) => ({ type: "toolResultEvent", result: toolResultData(result) }),
    afterTools: (message) => ({
      type: "afterToolsEvent",
      message: { role: message.role, content: [...message.content] },
    }),
    interrupt: (interruptId, name, source = "tool") => ({
      type: "interruptEvent",
      interrupt: { id: interruptId, name, source },
    }),
    afterInvocation: () => ({ type: "afterInvocationEvent" }),
    agentResult: (stopReason, lastMessage) => ({
      type: "agentResultEvent",
      result: {
        type: "agentResult",
        stopReason,
        lastMessage: { role: lastMessage.role, content: [...lastMessage.content] },
      },
    }),
    ...createMessageBuilders(),
  };
}
