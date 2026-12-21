/**
 * Structural wire types for Strands stream events (SPEC §5.1).
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";
import type {
  StrandsCitation,
  StrandsContentBlockData,
  StrandsMessageData,
  StrandsRole,
  StrandsToolResultData,
  StrandsToolUseData,
  StrandsUsage,
} from "./types.js";

/**
 * The `start` payload of a model content-block start event. Only tool
 * blocks announce themselves; text and reasoning blocks start
 * anonymously and are resolved by their first delta.
 *
 * @public
 */
export type StrandsToolUseStart = {
  /** Discriminant: a tool-use block start announcement. */
  readonly type: "toolUseStart";
  /** Name of the tool whose input block opened. */
  readonly name: string;
  /** Id of the tool invocation whose input is streaming. */
  readonly toolUseId: string;
  /** Reasoning signature attached to this tool call, when present. */
  readonly reasoningSignature?: string | undefined;
};

/**
 * One content-block delta inside a model stream update.
 *
 * @public
 */
export type StrandsContentBlockDelta =
  | {
      /** Discriminant: a text fragment for the open block. */
      readonly type: "textDelta";
      /** Text fragment appended to the open text block. */
      readonly text: string;
    }
  | {
      /** Discriminant: a raw JSON fragment of tool input. */
      readonly type: "toolUseInputDelta";
      /** Raw JSON fragment of the streaming tool input. */
      readonly input: string;
    }
  | {
      /** Discriminant: a reasoning fragment for the open block. */
      readonly type: "reasoningContentDelta";
      /** Reasoning text fragment, when this delta carries text. */
      readonly text?: string | undefined;
      /** Reasoning signature carried by this delta, when present. */
      readonly signature?: string | undefined;
      /** Base64 redacted reasoning content, when this delta carries it. */
      readonly redactedContent?: string | undefined;
      /** Opaque provider reasoning payload, when this delta carries it. */
      readonly providerData?:
        | {
            /** Provider that produced the reasoning payload. */
            readonly provider: string;
            /** Model that produced the reasoning payload. */
            readonly modelId: string;
            /** Opaque provider payload record, forwarded verbatim. */
            readonly data: Readonly<Record<string, JsonValue>>;
          }
        | undefined;
    }
  | {
      /** Discriminant: citations became available. */
      readonly type: "citationsDelta";
      /** Citations that became available with this delta. */
      readonly citations: readonly StrandsCitation[];
      /** Generated content items the citations annotate. */
      readonly content: readonly {
        /** One generated text item the citations annotate. */
        readonly text: string;
      }[];
    };

/**
 * One model stream event (the inner payload of `modelStreamUpdateEvent`).
 *
 * @public
 */
export type StrandsModelStreamEvent =
  | {
      /** Discriminant: a model message began. */
      readonly type: "modelMessageStartEvent";
      /** Role of the model message that began. */
      readonly role: StrandsRole;
    }
  | {
      /** Discriminant: a content block opened. */
      readonly type: "modelContentBlockStartEvent";
      /** Tool-block announcement; absent for text and reasoning blocks, which start anonymously. */
      readonly start?: StrandsToolUseStart | undefined;
    }
  | {
      /** Discriminant: a delta for the current content block. */
      readonly type: "modelContentBlockDeltaEvent";
      /** The content-block delta. */
      readonly delta: StrandsContentBlockDelta;
      /** Index of the content block this delta belongs to, when the provider reports it. */
      readonly contentBlockIndex?: number | undefined;
    }
  | {
      /** Discriminant: the current content block closed. */
      readonly type: "modelContentBlockStopEvent";
    }
  | {
      /** Discriminant: the model message ended. */
      readonly type: "modelMessageStopEvent";
      /** Why the model stopped generating (provider stop reason string). */
      readonly stopReason: string;
    }
  | {
      /** Discriminant: model-call metadata (usage and metrics). */
      readonly type: "modelMetadataEvent";
      /** Token usage for the model call, when reported. */
      readonly usage?: StrandsUsage | undefined;
      /** Provider metrics payload, forwarded opaquely. */
      readonly metrics?: unknown;
    }
  | {
      /** Discriminant: input or output content was redacted. */
      readonly type: "modelRedactionEvent";
      /** Input redaction applied before the model call, when present. */
      readonly inputRedaction?:
        | {
            /** Replacement content substituted for the redacted input. */
            readonly replaceContent: string;
          }
        | undefined;
      /** Output redaction applied to the model output, when present. */
      readonly outputRedaction?:
        | {
            /** The redacted output content, when reported. */
            readonly redactedContent?: string | undefined;
            /** Replacement content substituted for the redacted output. */
            readonly replaceContent?: string | undefined;
          }
        | undefined;
    };

/**
 * An interrupt raised by a tool or hook, in wire form.
 *
 * @public
 */
export type StrandsInterruptData = {
  /** Id of this interrupt, answered by the matching interrupt response. */
  readonly id: string;
  /** Name of the interrupt (the tool or hook that raised it). */
  readonly name: string;
  /** Interrupt reason payload, when the raiser supplied one. */
  readonly reason?: JsonValue | undefined;
  /** Where the interrupt came from (tool or hook identifier). */
  readonly source: string;
};

/**
 * The terminal agent result carried by `agentResultEvent` and returned
 * by `agent.stream()`.
 *
 * @public
 */
export type StrandsAgentResultData = {
  /** Why the agent stopped (provider stop reason string). */
  readonly stopReason: string;
  /** The agent's final message, when one was produced. */
  readonly lastMessage?: StrandsMessageData | undefined;
  /** Structured output value, when the agent was configured to produce one. */
  readonly structuredOutput?: JsonValue | undefined;
  /**
   * Opaque durable-execution resume token, populated only on
   * `checkpoint` stops (ADR-035). Present only when the raw payload
   * was a JSON object; the dialect preserves it as a persistent
   * `strands-checkpoint` data event for manual `checkpointResume` use.
   */
  readonly checkpoint?: JsonValue | undefined;
};

/**
 * One top-level Strands agent stream event, wire form. In-process events
 * additionally carry `agent` and `invocationState` fields, which the
 * dialect strips. The final open variant absorbs future event types.
 *
 * @public
 */
export type StrandsStreamEvent =
  | {
      /** Discriminant: a streaming model update (see `event`). */
      readonly type: "modelStreamUpdateEvent";
      /** The inner model stream event. */
      readonly event: StrandsModelStreamEvent;
    }
  | {
      /** Discriminant: a complete content block was produced. */
      readonly type: "contentBlockEvent";
      /** The completed content block. */
      readonly contentBlock: StrandsContentBlockData;
    }
  | {
      /** Discriminant: a complete model message was produced. */
      readonly type: "modelMessageEvent";
      /** The completed model message. */
      readonly message: StrandsMessageData;
      /** Why the model stopped, when reported with the message. */
      readonly stopReason?: string | undefined;
    }
  | {
      /** Discriminant: a streaming update from an executing tool. */
      readonly type: "toolStreamUpdateEvent";
      /** The tool's streaming update payload, forwarded opaquely. */
      readonly event: unknown;
    }
  | {
      /** Discriminant: one tool execution produced its result. */
      readonly type: "toolResultEvent";
      /** The tool execution result. */
      readonly result: StrandsToolResultData;
    }
  | {
      /** Discriminant: fired before the agent invocation begins. */
      readonly type: "beforeInvocationEvent";
    }
  | {
      /** Discriminant: fired after the agent invocation completes. */
      readonly type: "afterInvocationEvent";
    }
  | {
      /** Discriminant: fired before a model call begins. */
      readonly type: "beforeModelCallEvent";
    }
  | {
      /** Discriminant: fired after a model call completes. */
      readonly type: "afterModelCallEvent";
      /** Number of model-call attempts made, including retries. */
      readonly attemptCount?: number | undefined;
      /** Stop payload from the completed model call, forwarded opaquely. */
      readonly stopData?: unknown;
      /** The model-call error, when the call failed. */
      readonly error?:
        | {
            /** Name of the error that failed the model call. */
            readonly name?: string | undefined;
            /** Message of the error that failed the model call. */
            readonly message?: string | undefined;
          }
        | undefined;
    }
  | {
      /** Discriminant: fired before the step's tool calls execute. */
      readonly type: "beforeToolsEvent";
      /** The assistant message carrying the tool calls about to execute. */
      readonly message?: StrandsMessageData | undefined;
      /** The tool invocations about to execute. */
      readonly toolUses?: readonly StrandsToolUseData[] | undefined;
    }
  | {
      /** Discriminant: fired after the step's tool calls execute. */
      readonly type: "afterToolsEvent";
    }
  | {
      /** Discriminant: fired before one tool call executes. */
      readonly type: "beforeToolCallEvent";
      /** The tool invocation about to execute. */
      readonly toolUse: StrandsToolUseData;
    }
  | {
      /** Discriminant: fired after one tool call executes. */
      readonly type: "afterToolCallEvent";
      /** The tool invocation that executed, when reported. */
      readonly toolUse?: StrandsToolUseData | undefined;
      /** The tool execution error, when the call failed. */
      readonly error?:
        | {
            /** Message of the error that failed the tool call. */
            readonly message?: string | undefined;
          }
        | undefined;
    }
  | {
      /** Discriminant: a message was added to the conversation. */
      readonly type: "messageAddedEvent";
      /** The message added to the conversation. */
      readonly message: StrandsMessageData;
    }
  | {
      /** Discriminant: a tool or hook raised an interrupt. */
      readonly type: "interruptEvent";
      /** The interrupt that paused the agent. */
      readonly interrupt: StrandsInterruptData;
    }
  | {
      /** Discriminant: the terminal agent result. */
      readonly type: "agentResultEvent";
      /** The terminal agent result. */
      readonly result: StrandsAgentResultData;
    }
  | {
      /** Discriminant: an unrecognized future event type (open tail variant). */
      readonly type: string;
      /** Open tail: unrecognized event fields pass through opaquely. */
      readonly [key: string]: unknown;
    };
