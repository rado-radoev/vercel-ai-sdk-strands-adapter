/**
 * Canonical event factories for tests (SPEC §10.8).
 *
 * The factory mints canonical events with a fixed run id and
 * auto-incrementing sequences, so scripted sources and transform tests
 * state their event sequences compactly and deterministically.
 *
 * @packageDocumentation
 */

import { CANONICAL_PROTOCOL_VERSION } from "../core/events.js";
import type { CanonicalEvent, CanonicalFinishReason, TokenUsage } from "../core/events.js";
import type { CanonicalCitation, CanonicalSource, JsonValue } from "../core/messages.js";

/**
 * Options for {@link createCanonicalEventFactory}.
 *
 * @public
 */
export type CanonicalEventFactoryOptions = {
  /** Run id stamped on every event. Default `"run-1"`. */
  readonly runId?: string | undefined;
  /** First sequence value. Default `0`. */
  readonly startSequence?: number | undefined;
};

/**
 * Builders for the canonical events tests script most often. Every
 * builder stamps the factory's run id and the next sequence value.
 *
 * @public
 */
export type CanonicalEventFactory = {
  /** Run id stamped on every event this factory builds. */
  readonly runId: string;
  /**
   * Builds a `run-started` event.
   *
   * @param options - Optional message id for the run.
   * @returns The `run-started` event.
   */
  runStarted(options?: {
    /** Message id carried on the event; omitted when absent. */
    readonly messageId?: string;
  }): CanonicalEvent;
  /**
   * Builds a `run-finished` terminal event.
   *
   * @param options - Optional finish reason and usage.
   * @returns The `run-finished` event.
   */
  runFinished(options?: {
    /** Finish reason for the run. Default `"stop"`. */
    readonly finishReason?: CanonicalFinishReason;
    /** Run token usage, when the script reports it. */
    readonly usage?: TokenUsage;
  }): CanonicalEvent;
  /**
   * Builds a `run-error` terminal event.
   *
   * @param message - Error message for the serialized failure. Default `"boom"`.
   * @returns The `run-error` event.
   */
  runError(message?: string): CanonicalEvent;
  /**
   * Builds a `run-aborted` terminal event.
   *
   * @param reason - Cancellation reason, when the script supplies one.
   * @returns The `run-aborted` event.
   */
  runAborted(reason?: string): CanonicalEvent;
  /**
   * Builds a `step-started` event.
   *
   * @param stepId - Step id. Default `"step-1"`.
   * @returns The `step-started` event.
   */
  stepStarted(stepId?: string): CanonicalEvent;
  /**
   * Builds a `step-finished` event.
   *
   * @param options - Optional step id, finish reason, and usage.
   * @returns The `step-finished` event.
   */
  stepFinished(options?: {
    /** Step id. Default `"step-1"`. */
    readonly stepId?: string;
    /** Why the step's model call stopped. Default `"stop"`. */
    readonly finishReason?: CanonicalFinishReason;
    /** Step token usage, when the script reports it. */
    readonly usage?: TokenUsage;
  }): CanonicalEvent;
  /**
   * Builds a `text-start` event.
   *
   * @param blockId - Id of the text block opening.
   * @returns The `text-start` event.
   */
  textStart(blockId: string): CanonicalEvent;
  /**
   * Builds a `text-delta` event.
   *
   * @param blockId - Id of the open text block.
   * @param delta - Text fragment appended to the block.
   * @returns The `text-delta` event.
   */
  textDelta(blockId: string, delta: string): CanonicalEvent;
  /**
   * Builds a `text-end` event.
   *
   * @param blockId - Id of the text block closing.
   * @param citations - Citations anchored to the block's text, when present.
   * @returns The `text-end` event.
   */
  textEnd(blockId: string, citations?: readonly CanonicalCitation[]): CanonicalEvent;
  /**
   * Builds a `reasoning-start` event.
   *
   * @param blockId - Id of the reasoning block opening.
   * @returns The `reasoning-start` event.
   */
  reasoningStart(blockId: string): CanonicalEvent;
  /**
   * Builds a `reasoning-delta` event.
   *
   * @param blockId - Id of the open reasoning block.
   * @param delta - Reasoning fragment appended to the block.
   * @returns The `reasoning-delta` event.
   */
  reasoningDelta(blockId: string, delta: string): CanonicalEvent;
  /**
   * Builds a `reasoning-end` event.
   *
   * @param blockId - Id of the reasoning block closing.
   * @param options - Optional signature and redacted content.
   * @returns The `reasoning-end` event.
   */
  reasoningEnd(
    blockId: string,
    options?: {
      /** Provider signature over the reasoning content. */
      readonly signature?: string;
      /** Base64-encoded redacted reasoning content. */
      readonly redactedContent?: string;
    },
  ): CanonicalEvent;
  /**
   * Builds a `tool-input-start` event.
   *
   * @param toolCallId - Id of the tool call.
   * @param toolName - Name of the tool being invoked.
   * @param options - Optional provider-executed flag.
   * @returns The `tool-input-start` event.
   */
  toolInputStart(
    toolCallId: string,
    toolName: string,
    options?: {
      /** True when the source executes this tool itself. */
      readonly providerExecuted?: boolean;
    },
  ): CanonicalEvent;
  /**
   * Builds a `tool-input-delta` event.
   *
   * @param toolCallId - Id of the tool call.
   * @param inputTextDelta - Raw JSON fragment of the tool input.
   * @returns The `tool-input-delta` event.
   */
  toolInputDelta(toolCallId: string, inputTextDelta: string): CanonicalEvent;
  /**
   * Builds a `tool-input-available` event.
   *
   * @param toolCallId - Id of the tool call.
   * @param toolName - Name of the invoked tool.
   * @param input - Parsed tool input.
   * @param options - Optional provider-executed flag.
   * @returns The `tool-input-available` event.
   */
  toolInputAvailable(
    toolCallId: string,
    toolName: string,
    input: JsonValue,
    options?: {
      /** True when the source executes this tool itself. */
      readonly providerExecuted?: boolean;
    },
  ): CanonicalEvent;
  /**
   * Builds a `tool-output-available` event.
   *
   * @param toolCallId - Id of the tool call that produced output.
   * @param content - Text content items the tool returned.
   * @returns The `tool-output-available` event.
   */
  toolOutputAvailable(
    toolCallId: string,
    content: readonly {
      /** Discriminant: this content item is text. */
      readonly type: "text";
      /** The returned text. */
      readonly text: string;
    }[],
  ): CanonicalEvent;
  /**
   * Builds a `tool-output-error` event.
   *
   * @param toolCallId - Id of the tool call that failed.
   * @param errorText - Human-readable error text.
   * @returns The `tool-output-error` event.
   */
  toolOutputError(toolCallId: string, errorText: string): CanonicalEvent;
  /**
   * Builds a `tool-approval-requested` event.
   *
   * @param approvalId - Id of the approval request.
   * @param toolCallId - Id of the tool call awaiting approval.
   * @param options - Optional underlying interrupt id.
   * @returns The `tool-approval-requested` event.
   */
  toolApprovalRequested(
    approvalId: string,
    toolCallId: string,
    options?: {
      /** Id of the underlying interrupt, when the request came from one. */
      readonly interruptId?: string;
    },
  ): CanonicalEvent;
  /**
   * Builds a `source` event.
   *
   * @param sourceId - Id of the source.
   * @param source - The citation source that became available.
   * @returns The `source` event.
   */
  source(sourceId: string, source: CanonicalSource): CanonicalEvent;
  /**
   * Builds a `data` event.
   *
   * @param name - Data name in dash form.
   * @param data - The custom data payload.
   * @param options - Optional stable id and transient flag.
   * @returns The `data` event.
   */
  data(
    name: string,
    data: JsonValue,
    options?: {
      /** Stable id for the data event. */
      readonly id?: string;
      /** True when the data must not persist into history. */
      readonly transient?: boolean;
    },
  ): CanonicalEvent;
};

type EventBase = { readonly runId: string; readonly sequence: number };

function createToolBuilders(
  base: () => EventBase,
): Pick<
  CanonicalEventFactory,
  | "toolInputStart"
  | "toolInputDelta"
  | "toolInputAvailable"
  | "toolOutputAvailable"
  | "toolOutputError"
  | "toolApprovalRequested"
> {
  return {
    toolInputStart: (toolCallId, toolName, started) => ({
      ...base(),
      type: "tool-input-start",
      toolCallId,
      toolName,
      ...(started?.providerExecuted !== undefined
        ? { providerExecuted: started.providerExecuted }
        : {}),
    }),
    toolInputDelta: (toolCallId, inputTextDelta) => ({
      ...base(),
      type: "tool-input-delta",
      toolCallId,
      inputTextDelta,
    }),
    toolInputAvailable: (toolCallId, toolName, input, available) => ({
      ...base(),
      type: "tool-input-available",
      toolCallId,
      toolName,
      input,
      ...(available?.providerExecuted !== undefined
        ? { providerExecuted: available.providerExecuted }
        : {}),
    }),
    toolOutputAvailable: (toolCallId, content) => ({
      ...base(),
      type: "tool-output-available",
      toolCallId,
      content,
    }),
    toolOutputError: (toolCallId, errorText) => ({
      ...base(),
      type: "tool-output-error",
      toolCallId,
      errorText,
    }),
    toolApprovalRequested: (approvalId, toolCallId, requested) => ({
      ...base(),
      type: "tool-approval-requested",
      approvalId,
      toolCallId,
      ...(requested?.interruptId !== undefined ? { interruptId: requested.interruptId } : {}),
    }),
  };
}

/**
 * Creates a canonical event factory with deterministic run id and
 * sequences.
 *
 * @param options - Run id and first sequence value.
 * @returns The event factory.
 * @public
 */
export function createCanonicalEventFactory(
  options?: CanonicalEventFactoryOptions,
): CanonicalEventFactory {
  const runId = options?.runId ?? "run-1";
  let sequence = options?.startSequence ?? 0;
  const base = (): EventBase => {
    const current = sequence;
    sequence += 1;
    return { runId, sequence: current };
  };
  return {
    ...createToolBuilders(base),
    runId,
    runStarted: (started) => ({
      ...base(),
      type: "run-started",
      protocolVersion: CANONICAL_PROTOCOL_VERSION,
      ...(started?.messageId !== undefined ? { messageId: started.messageId } : {}),
    }),
    runFinished: (finished) => ({
      ...base(),
      type: "run-finished",
      finishReason: finished?.finishReason ?? "stop",
      ...(finished?.usage !== undefined ? { usage: finished.usage } : {}),
    }),
    runError: (message = "boom") => ({
      ...base(),
      type: "run-error",
      error: { name: "AdapterError", code: "unknown", message, retryable: false },
    }),
    runAborted: (reason) => ({
      ...base(),
      type: "run-aborted",
      ...(reason !== undefined ? { reason } : {}),
    }),
    stepStarted: (stepId = "step-1") => ({ ...base(), type: "step-started", stepId }),
    stepFinished: (finished) => ({
      ...base(),
      type: "step-finished",
      stepId: finished?.stepId ?? "step-1",
      finishReason: finished?.finishReason ?? "stop",
      ...(finished?.usage !== undefined ? { usage: finished.usage } : {}),
    }),
    textStart: (blockId) => ({ ...base(), type: "text-start", blockId }),
    textDelta: (blockId, delta) => ({ ...base(), type: "text-delta", blockId, delta }),
    textEnd: (blockId, citations) => ({
      ...base(),
      type: "text-end",
      blockId,
      ...(citations !== undefined ? { citations } : {}),
    }),
    reasoningStart: (blockId) => ({ ...base(), type: "reasoning-start", blockId }),
    reasoningDelta: (blockId, delta) => ({
      ...base(),
      type: "reasoning-delta",
      blockId,
      delta,
    }),
    reasoningEnd: (blockId, ended) => ({
      ...base(),
      type: "reasoning-end",
      blockId,
      ...(ended?.signature !== undefined ? { signature: ended.signature } : {}),
      ...(ended?.redactedContent !== undefined ? { redactedContent: ended.redactedContent } : {}),
    }),
    source: (sourceId, source) => ({ ...base(), type: "source", sourceId, source }),
    data: (name, data, dataOptions) => ({
      ...base(),
      type: "data",
      name,
      data,
      ...(dataOptions?.id !== undefined ? { id: dataOptions.id } : {}),
      ...(dataOptions?.transient === true ? { transient: true } : {}),
    }),
  };
}

/**
 * Builds a complete, well-formed canonical run that streams the given
 * text deltas in one step: `run-started`, `step-started`, one text
 * block, `step-finished`, `run-finished`.
 *
 * @param deltas - Text fragments, in order.
 * @param options - Factory options plus message/block ids and usage.
 * @returns The canonical event sequence.
 * @public
 */
export function canonicalTextRun(
  deltas: readonly string[],
  options?: CanonicalEventFactoryOptions & {
    /** Message id carried on `run-started`; omitted when absent. */
    readonly messageId?: string;
    /** Text block id. Default `"text-0"`. */
    readonly blockId?: string;
    /** Token usage carried on `step-finished` and `run-finished`, when supplied. */
    readonly usage?: TokenUsage;
  },
): CanonicalEvent[] {
  const factory = createCanonicalEventFactory(options);
  const blockId = options?.blockId ?? "text-0";
  const events: CanonicalEvent[] = [
    factory.runStarted(
      options?.messageId !== undefined ? { messageId: options.messageId } : undefined,
    ),
    factory.stepStarted(),
    factory.textStart(blockId),
  ];
  for (const delta of deltas) {
    events.push(factory.textDelta(blockId, delta));
  }
  events.push(factory.textEnd(blockId));
  events.push(
    factory.stepFinished(options?.usage !== undefined ? { usage: options.usage } : undefined),
  );
  events.push(
    factory.runFinished(options?.usage !== undefined ? { usage: options.usage } : undefined),
  );
  return events;
}
