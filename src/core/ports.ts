/**
 * Canonical ports (SPEC §2.1).
 *
 * The core's two ports bound the whole system: a {@link CanonicalEventSource}
 * runs an agent and yields canonical events; a {@link CanonicalEventSink}
 * consumes canonical events and settles a {@link RunOutcome}. Dialects and
 * transports plug in behind these ports; run-level concerns (retry a whole
 * run, fan out, cache) wrap the source port.
 *
 * @packageDocumentation
 */

import type { DocumentRegistryEntry } from "./documents.js";
import type { SerializedAdapterError } from "./errors.js";
import type { CanonicalEvent, CanonicalFinishReason, TokenUsage } from "./events.js";
import type { CanonicalMessage, JsonValue } from "./messages.js";
import type { AdapterWarning } from "./warnings.js";

/**
 * A source of canonical events for one run (an agent dialect, a transport,
 * or a custom implementation).
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- SPEC §2.1 named interface exception (port contracts use interface)
export interface CanonicalEventSource {
  /**
   * Runs the source for one turn.
   *
   * @param input - Canonical run input (history, turn classification).
   * @param context - Per-run context (ids, abort signal, request).
   * @returns The canonical event stream for the run.
   */
  run(input: CanonicalRunInput, context: RunContext): AsyncIterable<CanonicalEvent>;
}

/**
 * A consumer of canonical events that settles a run outcome.
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- SPEC §2.1 named interface exception (port contracts use interface)
export interface CanonicalEventSink {
  /**
   * Consumes a canonical event stream to completion.
   *
   * @param events - The canonical event stream.
   * @param context - Per-run context.
   * @returns The settled run outcome.
   */
  consume(events: AsyncIterable<CanonicalEvent>, context: RunContext): Promise<RunOutcome>;
}

/**
 * Input to one canonical run.
 *
 * @public
 */
export type CanonicalRunInput = {
  /** Conversation history in canonical form, oldest first. */
  readonly messages: readonly CanonicalMessage[];
  /** Server system prompt for the run, when the host supplies one. */
  readonly systemPrompt?: string | undefined;
  /** Classification of this turn (submit, regenerate, or a continuation). */
  readonly turn: TurnClassification;
  /** Chat (thread) id, when the request carried one. */
  readonly chatId?: string | undefined;
  /** Run metadata forwarded from the request, as JSON values. */
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
};

/**
 * Per-run context threaded through sources, transforms, and sinks.
 *
 * @public
 */
export type RunContext = {
  /** Id of this run, stamped on every emitted event. */
  readonly runId: string;
  /** Run abort signal; aborting settles the run as `run-aborted`. */
  readonly signal: AbortSignal;
  /** Id generator for blocks, steps, and messages created during the run. */
  readonly generateId: () => string;
  /**
   * Run-scoped warning sink (ADR-045/D28): sources emit adapter
   * warnings here so they reach the run's observers exactly once.
   * When absent, sources fall back to their own warning options.
   */
  readonly warn?: ((warning: AdapterWarning) => void) | undefined;
  /**
   * The inbound HTTP request, when the run originates from one. Sources
   * derive server-side identity from it (ADR-026); it is never serialized
   * into payloads.
   */
  readonly request?: Request | undefined;
};

/**
 * The settled outcome of a run.
 *
 * @public
 */
export type RunOutcome = {
  /** How the run settled: `completed`, `error`, or `aborted`. */
  readonly status: "completed" | "error" | "aborted";
  /** Why the run finished, when it completed. */
  readonly finishReason?: CanonicalFinishReason | undefined;
  /** Token usage for the run, when reported. */
  readonly usage?: TokenUsage | undefined;
  /**
   * The run's accumulated messages in canonical history form (SPEC
   * §4.3), set by `accumulateMessage`. A sequence, not one assistant
   * message: tool results live in following `tool` messages (ADR-030).
   */
  readonly messages?: readonly CanonicalMessage[] | undefined;
  /** The serialized failure, when the run settled as `error`. */
  readonly error?: SerializedAdapterError | undefined;
};

/**
 * Options for the Strands dialect seam ({@link StrandsDialectPort}).
 * The dialect options mirror the Strands translator's own options;
 * `runId`/`messageId`/`signal` let a hosting normalizer forward its
 * run identity and abort signal through the seam (the host re-stamps
 * `runId`/`sequence` on emitted events regardless).
 *
 * @public
 */
export type StrandsDialectOptions = {
  /** Registry resolving document citation indexes to document sources. */
  readonly documents?: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
  /** Byte cap for streamed and assembled tool input. */
  readonly maxToolInputBytes?: number | undefined;
  /** Show the synthetic `strands_structured_output` tool. Default false. */
  readonly showStructuredOutputTool?: boolean | undefined;
  /** Warning sink for lossy conversions during translation. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Run id stamped on emitted events. Defaults to a generated id. */
  readonly runId?: string | undefined;
  /** Message id carried on `run-started`, when known. */
  readonly messageId?: string | undefined;
  /** Aborting settles the run as `run-aborted`. */
  readonly signal?: AbortSignal | undefined;
};

/**
 * The Strands dialect seam port (ADR-037): the core-owned contract
 * between the AgentCore envelope normalizer (consumer) and the Strands
 * dialect (implementer), so neither edge imports the other (FF-1).
 * The root composition wires the dialect's implementation as the
 * `agentCoreSource` default; `./agentcore` subpath consumers pass it
 * explicitly.
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- SPEC §2.1 named interface exception (port contracts use interface)
export interface StrandsDialectPort {
  /**
   * Guards raw Strands stream events.
   *
   * @param value - The value to check.
   * @returns True when the value is a recognized Strands stream event.
   */
  isEvent(value: unknown): boolean;
  /**
   * Translates Strands wire events to canonical events.
   *
   * @param events - The Strands event stream.
   * @param options - Dialect options plus run-identity forwarding.
   * @returns The canonical event stream; its return value is the outcome.
   */
  translate(
    events: AsyncIterable<unknown>,
    options?: StrandsDialectOptions,
  ): AsyncGenerator<CanonicalEvent, RunOutcome>;
}

/**
 * What kind of turn this run is (dialect-neutral; classified at the AI SDK
 * edge from the `useChat` request shape).
 *
 * @public
 */
export type TurnClassification =
  | {
      /** Discriminant: a new user submission. */
      readonly kind: "submit";
    }
  | {
      /** Discriminant: the last assistant message is being regenerated. */
      readonly kind: "regenerate";
      /** Id of the message being regenerated, when known. */
      readonly messageId?: string | undefined;
    }
  | {
      /** Discriminant: the client executed tools and the run continues with their results. */
      readonly kind: "tool-continuation";
      /** Ids of the tool calls the client executed. */
      readonly toolCallIds: readonly string[];
    }
  | {
      /** Discriminant: the run resumes after human approval decisions. */
      readonly kind: "approval-continuation";
      /** Ids of the approval requests the human answered. */
      readonly approvalIds: readonly string[];
    }
  | {
      /** Discriminant: the run resumes after interrupt responses. */
      readonly kind: "interrupt-resume";
      /** Ids of the interrupts the human answered. */
      readonly interruptIds: readonly string[];
    };
