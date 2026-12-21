/**
 * Tool-call canonical events (SPEC §3.3).
 *
 * Split from `events.ts` to keep modules short; the `CanonicalEvent` union
 * in `events.ts` composes these variants.
 *
 * @packageDocumentation
 */

import type { CanonicalEventBase } from "./event-base.js";
import type { SerializedAdapterError } from "./errors.js";
import type { CanonicalToolResultContent, JsonValue } from "./messages.js";

/**
 * Tool input streaming began for a tool call.
 *
 * @public
 */
export type ToolInputStartEvent = CanonicalEventBase & {
  /** Discriminant: tool input streaming began. */
  readonly type: "tool-input-start";
  /** Id of the tool call whose input began streaming. */
  readonly toolCallId: string;
  /** Name of the tool being invoked. */
  readonly toolName: string;
  /** Reasoning signature attached to this tool call, when present. */
  readonly reasoningSignature?: string | undefined;
  /**
   * True when the emitting source executes this tool itself (the Strands
   * dialect sets `true` at start). The `tool-input-start` chunk needs the
   * value before the available event exists, so the field lives on both
   * events; the chunk layer resolves it once and locks it at start.
   */
  readonly providerExecuted?: boolean | undefined;
};

/**
 * A raw JSON fragment of tool input, forwarded verbatim.
 *
 * @public
 */
export type ToolInputDeltaEvent = CanonicalEventBase & {
  /** Discriminant: a raw JSON fragment of tool input. */
  readonly type: "tool-input-delta";
  /** Id of the tool call this fragment belongs to. */
  readonly toolCallId: string;
  /** Raw JSON fragment of the tool input, forwarded verbatim. */
  readonly inputTextDelta: string;
};

/**
 * Tool input is complete and parsed.
 *
 * @public
 */
export type ToolInputAvailableEvent = CanonicalEventBase & {
  /** Discriminant: tool input is complete and parsed. */
  readonly type: "tool-input-available";
  /** Id of the tool call whose input completed. */
  readonly toolCallId: string;
  /** Name of the invoked tool. */
  readonly toolName: string;
  /** Parsed tool input (the authoritative JSON value). */
  readonly input: JsonValue;
  /** Reasoning signature attached to this tool call, when present. */
  readonly reasoningSignature?: string | undefined;
  /**
   * True when the emitting source executes this tool itself (the Strands
   * dialect always sets `true`). Drives the chunk-layer `providerExecuted`
   * resolution (SPEC §5.6, ADR-009).
   */
  readonly providerExecuted?: boolean | undefined;
};

/**
 * Tool input could not be completed (parse failure or size cap). Tool-level channel; the run continues.
 *
 * @public
 */
export type ToolInputErrorEvent = CanonicalEventBase & {
  /** Discriminant: tool input could not be completed. */
  readonly type: "tool-input-error";
  /** Id of the tool call whose input failed. */
  readonly toolCallId: string;
  /** Name of the tool that was being invoked. */
  readonly toolName: string;
  /** Accumulated input text that could not be completed. */
  readonly inputText: string;
  /** The serialized input failure (parse error or size cap). */
  readonly error: SerializedAdapterError;
};

/**
 * A tool produced output. `preliminary` outputs may be replaced by a final one.
 *
 * @public
 */
export type ToolOutputAvailableEvent = CanonicalEventBase & {
  /** Discriminant: a tool produced output. */
  readonly type: "tool-output-available";
  /** Id of the tool call that produced this output. */
  readonly toolCallId: string;
  /** Content items the tool returned. */
  readonly content: readonly CanonicalToolResultContent[];
  /** True when this output is preliminary and may be replaced by a final one. */
  readonly preliminary?: boolean | undefined;
  /** Tool name when the source knows it; used only by the output-without-input repair. */
  readonly toolName?: string | undefined;
};

/**
 * A tool execution failed. Tool-level channel; never promoted to a run error.
 *
 * @public
 */
export type ToolOutputErrorEvent = CanonicalEventBase & {
  /** Discriminant: a tool execution failed. */
  readonly type: "tool-output-error";
  /** Id of the tool call that failed. */
  readonly toolCallId: string;
  /** Human-readable error text from the failed execution. */
  readonly errorText: string;
};

/**
 * A tool execution was denied by the user.
 *
 * @public
 */
export type ToolOutputDeniedEvent = CanonicalEventBase & {
  /** Discriminant: a tool execution was denied by the user. */
  readonly type: "tool-output-denied";
  /** Id of the tool call the user denied. */
  readonly toolCallId: string;
  /** Reason for the denial, when the user supplied one. */
  readonly reason?: string | undefined;
};

/**
 * A tool call awaits a human approval decision.
 *
 * @public
 */
export type ToolApprovalRequestedEvent = CanonicalEventBase & {
  /** Discriminant: a tool call awaits a human approval decision. */
  readonly type: "tool-approval-requested";
  /** Id of this approval request. */
  readonly approvalId: string;
  /** Id of the tool call awaiting approval, when attributed to one call. */
  readonly toolCallId?: string | undefined;
  /** Id of the underlying interrupt, when the request came from one. */
  readonly interruptId?: string | undefined;
  /** Name of the tool or interrupt awaiting approval, when known. */
  readonly name?: string | undefined;
  /** Reason payload for the approval request, when supplied. */
  readonly reason?: JsonValue | undefined;
  /** Tool input awaiting approval, when known. */
  readonly input?: JsonValue | undefined;
};

/**
 * A human answered an approval request.
 *
 * @public
 */
export type ToolApprovalRespondedEvent = CanonicalEventBase & {
  /** Discriminant: a human answered an approval request. */
  readonly type: "tool-approval-responded";
  /** Id of the approval request being answered. */
  readonly approvalId: string;
  /** Id of the tool call the decision applies to, when attributed. */
  readonly toolCallId?: string | undefined;
  /** True when the human approved execution, false when denied. */
  readonly approved: boolean;
  /** Human-supplied reason for the decision, when given. */
  readonly reason?: string | undefined;
};

/**
 * Intermediate progress from an executing tool.
 *
 * @public
 */
export type ToolProgressEvent = CanonicalEventBase & {
  /** Discriminant: intermediate progress from an executing tool. */
  readonly type: "tool-progress";
  /** Absent when progress cannot be attributed to one call. */
  readonly toolCallId?: string | undefined;
  /** Progress payload from the executing tool. */
  readonly data: JsonValue;
};
