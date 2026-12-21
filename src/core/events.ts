/**
 * Canonical stream events (SPEC §3.3).
 *
 * The canonical event union is the pluggable contract surface between the
 * Strands/AgentCore dialects and the AI SDK dialect. Events are facts:
 * readonly, JSON-serializable (except `raw.payload`), correlated by
 * intrinsic ids, and sequenced monotonically per run. A well-formed stream
 * is `run-started`, then one or more step cycles, then exactly one terminal
 * event (`run-finished`, `run-error`, or `run-aborted`); the first terminal
 * wins.
 *
 * @packageDocumentation
 */

import type { CanonicalEventBase } from "./event-base.js";
import { AdapterInvariantError } from "./errors.js";
import type { SerializedAdapterError } from "./errors.js";
import type {
  CanonicalCitation,
  CanonicalFile,
  CanonicalSource,
  JsonValue,
  ReasoningProviderData,
} from "./messages.js";
import type {
  ToolApprovalRequestedEvent,
  ToolApprovalRespondedEvent,
  ToolInputAvailableEvent,
  ToolInputDeltaEvent,
  ToolInputErrorEvent,
  ToolInputStartEvent,
  ToolOutputAvailableEvent,
  ToolOutputDeniedEvent,
  ToolOutputErrorEvent,
  ToolProgressEvent,
} from "./tool-events.js";

export type { CanonicalEventBase } from "./event-base.js";
export type {
  ToolApprovalRequestedEvent,
  ToolApprovalRespondedEvent,
  ToolInputAvailableEvent,
  ToolInputDeltaEvent,
  ToolInputErrorEvent,
  ToolInputStartEvent,
  ToolOutputAvailableEvent,
  ToolOutputDeniedEvent,
  ToolOutputErrorEvent,
  ToolProgressEvent,
} from "./tool-events.js";

/**
 * Canonical protocol version, carried on `run-started` events. Minor
 * releases may add variants and optional fields; removing or renaming
 * variants or fields, or changing field meaning, is a major change.
 *
 * @public
 */
export const CANONICAL_PROTOCOL_VERSION = "1" as const;

/**
 * The canonical stream event union (27 variants).
 *
 * @public
 */
export type CanonicalEvent =
  | RunStartedEvent
  | RunFinishedEvent
  | RunErrorEvent
  | RunAbortedEvent
  | StepStartedEvent
  | StepFinishedEvent
  | TextStartEvent
  | TextDeltaEvent
  | TextEndEvent
  | ReasoningStartEvent
  | ReasoningDeltaEvent
  | ReasoningEndEvent
  | ToolInputStartEvent
  | ToolInputDeltaEvent
  | ToolInputAvailableEvent
  | ToolInputErrorEvent
  | ToolOutputAvailableEvent
  | ToolOutputErrorEvent
  | ToolOutputDeniedEvent
  | ToolApprovalRequestedEvent
  | ToolApprovalRespondedEvent
  | ToolProgressEvent
  | SourceEvent
  | FileEvent
  | InterruptRequestedEvent
  | DataEvent
  | RawEvent;

/**
 * Discriminator values of {@link CanonicalEvent}.
 *
 * @public
 */
export type CanonicalEventType = CanonicalEvent["type"];

/**
 * The canonical event variant for a given discriminator.
 *
 * @public
 */
export type CanonicalEventOf<T extends CanonicalEventType> = Extract<
  CanonicalEvent,
  {
    /** The discriminator selecting the variant. */
    type: T;
  }
>;

/**
 * Map from discriminator to variant, for handler-map consumers.
 *
 * @public
 */
export type CanonicalEventByType = {
  readonly [K in CanonicalEventType]: CanonicalEventOf<K>;
};

/**
 * Normalized finish reasons. The `(string & {})` tail keeps the union open
 * for forward compatibility; the AI SDK edge normalizes unknown values to
 * `"other"`.
 *
 * @public
 */
export type CanonicalFinishReason =
  | "stop"
  | "length"
  | "content-filter"
  | "tool-calls"
  | "error"
  | "interrupted"
  | "other"
  | (string & {});

/**
 * Token usage for a step or run. Absent counts stay absent, never
 * zero-filled; provider numbers are forwarded verbatim (SPEC L-10).
 *
 * @public
 */
export type TokenUsage = {
  /** Input (prompt) tokens consumed; absent when unreported, never zero-filled. */
  readonly inputTokens?: number | undefined;
  /** Output (completion) tokens produced; absent when unreported. */
  readonly outputTokens?: number | undefined;
  /** Total tokens; absent when unreported. */
  readonly totalTokens?: number | undefined;
  /** Input tokens served from the provider prompt cache, when reported. */
  readonly cacheReadInputTokens?: number | undefined;
  /** Input tokens written to the provider prompt cache, when reported. */
  readonly cacheWriteInputTokens?: number | undefined;
  /** Tokens spent on reasoning, when the provider reports them separately. */
  readonly reasoningTokens?: number | undefined;
};

/**
 * The run began; carries the protocol version and optional thread/message ids.
 *
 * @public
 */
export type RunStartedEvent = CanonicalEventBase & {
  /** Discriminant: the run began. */
  readonly type: "run-started";
  /** Canonical protocol version of this stream (`CANONICAL_PROTOCOL_VERSION`). */
  readonly protocolVersion: typeof CANONICAL_PROTOCOL_VERSION;
  /** Thread (conversation) id, when the source knows it. */
  readonly threadId?: string | undefined;
  /** Id of the assistant message this run produces, when known at start. */
  readonly messageId?: string | undefined;
};

/**
 * Terminal event: the run finished normally.
 *
 * @public
 */
export type RunFinishedEvent = CanonicalEventBase & {
  /** Discriminant: the run finished normally (terminal). */
  readonly type: "run-finished";
  /** Why the run finished. */
  readonly finishReason: CanonicalFinishReason;
  /** Token usage for the whole run, when reported. */
  readonly usage?: TokenUsage | undefined;
};

/**
 * Terminal event: the run failed; open blocks are closed before it.
 *
 * @public
 */
export type RunErrorEvent = CanonicalEventBase & {
  /** Discriminant: the run failed (terminal). */
  readonly type: "run-error";
  /** The serialized failure that ended the run. */
  readonly error: SerializedAdapterError;
  /** Token usage accumulated before the failure, when reported. */
  readonly usage?: TokenUsage | undefined;
};

/**
 * Terminal event: the run was cancelled. Abort is an outcome, never an error.
 *
 * @public
 */
export type RunAbortedEvent = CanonicalEventBase & {
  /** Discriminant: the run was cancelled (terminal). */
  readonly type: "run-aborted";
  /** Why the run was cancelled, when the canceller supplied a reason. */
  readonly reason?: string | undefined;
  /** Token usage accumulated before the abort, when reported. */
  readonly usage?: TokenUsage | undefined;
};

/**
 * A model-call step began.
 *
 * @public
 */
export type StepStartedEvent = CanonicalEventBase & {
  /** Discriminant: a model-call step began. */
  readonly type: "step-started";
  /** Id of the step that began; the matching `step-finished` reuses it. */
  readonly stepId: string;
  /** 1-based model-call attempt within the step cycle; above 1 means retry. */
  readonly attempt?: number | undefined;
};

/**
 * A model-call step ended, with its finish reason and usage when known.
 *
 * @public
 */
export type StepFinishedEvent = CanonicalEventBase & {
  /** Discriminant: a model-call step ended. */
  readonly type: "step-finished";
  /** Id of the step that ended. */
  readonly stepId: string;
  /** Why the step's model call stopped, when known. */
  readonly finishReason?: CanonicalFinishReason | undefined;
  /** Token usage for this step, when reported. */
  readonly usage?: TokenUsage | undefined;
};

/**
 * A text block opened. Deltas and the end event reuse its `blockId`.
 *
 * @public
 */
export type TextStartEvent = CanonicalEventBase & {
  /** Discriminant: a text block opened. */
  readonly type: "text-start";
  /** Id of the text block that opened; its deltas and end event reuse it. */
  readonly blockId: string;
};

/**
 * A text fragment for an open text block.
 *
 * @public
 */
export type TextDeltaEvent = CanonicalEventBase & {
  /** Discriminant: a text fragment for an open text block. */
  readonly type: "text-delta";
  /** Id of the open text block this delta belongs to. */
  readonly blockId: string;
  /** Text fragment appended to the block. */
  readonly delta: string;
};

/**
 * A text block closed, optionally carrying its citations.
 *
 * @public
 */
export type TextEndEvent = CanonicalEventBase & {
  /** Discriminant: a text block closed. */
  readonly type: "text-end";
  /** Id of the text block that closed. */
  readonly blockId: string;
  /** Citations anchored to the block's text, when present. */
  readonly citations?: readonly CanonicalCitation[] | undefined;
};

/**
 * A reasoning block opened.
 *
 * @public
 */
export type ReasoningStartEvent = CanonicalEventBase & {
  /** Discriminant: a reasoning block opened. */
  readonly type: "reasoning-start";
  /** Id of the reasoning block that opened; its deltas and end event reuse it. */
  readonly blockId: string;
};

/**
 * A reasoning fragment for an open reasoning block.
 *
 * @public
 */
export type ReasoningDeltaEvent = CanonicalEventBase & {
  /** Discriminant: a reasoning fragment for an open reasoning block. */
  readonly type: "reasoning-delta";
  /** Id of the open reasoning block this delta belongs to. */
  readonly blockId: string;
  /** Reasoning fragment appended to the block. */
  readonly delta: string;
};

/**
 * A reasoning block closed, carrying provider fidelity fields when present.
 *
 * @public
 */
export type ReasoningEndEvent = CanonicalEventBase & {
  /** Discriminant: a reasoning block closed. */
  readonly type: "reasoning-end";
  /** Id of the reasoning block that closed. */
  readonly blockId: string;
  /** Provider signature over the reasoning content, when present. */
  readonly signature?: string | undefined;
  /** Base64-encoded redacted reasoning content, when present. */
  readonly redactedContent?: string | undefined;
  /** Opaque provider reasoning payload, when present. */
  readonly providerData?: ReasoningProviderData | undefined;
};

/**
 * A citation source became available.
 *
 * @public
 */
export type SourceEvent = CanonicalEventBase & {
  /** Discriminant: a citation source became available. */
  readonly type: "source";
  /** Id of the source that became available. */
  readonly sourceId: string;
  /** The citation source that became available. */
  readonly source: CanonicalSource;
};

/**
 * A standalone file produced by the agent.
 *
 * @public
 */
export type FileEvent = CanonicalEventBase & {
  /** Discriminant: a standalone file was produced. */
  readonly type: "file";
  /** The file the agent produced. */
  readonly file: CanonicalFile;
};

/**
 * The agent paused on a non-tool interrupt awaiting a response.
 *
 * @public
 */
export type InterruptRequestedEvent = CanonicalEventBase & {
  /** Discriminant: the agent paused on a non-tool interrupt. */
  readonly type: "interrupt-requested";
  /** Id of this interrupt, answered by the matching response. */
  readonly interruptId: string;
  /** Name of the interrupt (the tool or hook that raised it). */
  readonly name: string;
  /** Interrupt reason payload, when the raiser supplied one. */
  readonly reason?: JsonValue | undefined;
  /** Where the interrupt came from, when reported. */
  readonly source?: string | undefined;
};

/**
 * Custom data in the canonical layer (dash-form `name`; maps to AI SDK `data-*` parts).
 *
 * @public
 */
export type DataEvent = CanonicalEventBase & {
  /** Discriminant: custom data in the canonical layer. */
  readonly type: "data";
  /** Data name in dash form; maps to the AI SDK `data-*` part suffix. */
  readonly name: string;
  /** The custom data payload. */
  readonly data: JsonValue;
  /** Stable id for this data event, when the producer assigns one. */
  readonly id?: string | undefined;
  /** True when the data is ephemeral and must not persist into history. */
  readonly transient?: boolean | undefined;
};

/**
 * Escape hatch for unrecognized upstream payloads. `payload` is the single
 * non-JSON-guaranteed canonical field; the AI SDK outbound dialect drops
 * raw events by default.
 *
 * @public
 */
export type RawEvent = CanonicalEventBase & {
  /** Discriminant: an unrecognized upstream payload (escape hatch). */
  readonly type: "raw";
  /** Name of the dialect that produced the unrecognized payload. */
  readonly dialect: string;
  /** The unrecognized upstream payload, forwarded opaquely (the one non-JSON-guaranteed field). */
  readonly payload: unknown;
};

/**
 * Exhaustiveness guard for discriminated-union switches. Reaching this
 * function means a union variant was not handled — an adapter bug.
 *
 * @param value - The value the type system proved unreachable.
 * @param context - Where the exhaustive switch lives (for the error message).
 * @returns Never returns.
 * @throws {@link AdapterInvariantError} Always.
 * @public
 */
export function assertNever(value: never, context: string): never {
  const described: unknown = value;
  const shape =
    typeof described === "object" && described !== null
      ? `object with type ${String(Reflect.get(described, "type"))}`
      : typeof described;
  throw new AdapterInvariantError(`Unhandled canonical value in ${context}: ${shape}.`);
}
