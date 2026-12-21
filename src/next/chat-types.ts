/**
 * Next.js integration option and finish-event types (SPEC §7.1–§7.2).
 *
 * @packageDocumentation
 */

import type { FinishReason, ToolSet, UIMessage } from "ai";

import { AdapterConfigurationError, type AdapterError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalFile } from "../core/messages.js";
import type { StreamObservers } from "../core/observers.js";
import type { CanonicalEventSource, RunOutcome } from "../core/ports.js";
import type {
  CanonicalEventTransform,
  CanonicalEventTransformFactory,
} from "../core/transforms.js";
import type { AdapterWarning } from "../core/warnings.js";
import type { DataPartSchemas, StandardSchemaV1 } from "../ai-sdk/request.js";
import type { InferUIMessageMetadata } from "../ai-sdk/chunk-emitter.js";

export type { InferUIMessageMetadata } from "../ai-sdk/chunk-emitter.js";

/**
 * Options for {@link createRouteHandler} (SPEC §7.1).
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.1 generic name
export type RouteHandlerOptions<UI_MESSAGE extends UIMessage = UIMessage> = {
  /** The canonical event source that runs the agent for each request. */
  readonly source: CanonicalEventSource;
  /**
   * Canonical transforms applied in array order. The factory form
   * (`{ create }`) is resolved once per run, so stateful transforms
   * never share state across runs.
   */
  readonly transforms?:
    readonly (CanonicalEventTransform | CanonicalEventTransformFactory)[] | undefined;
  /** Stream observers notified as the run progresses. */
  readonly observers?: StreamObservers | undefined;
  /** Id generator for run and message ids; defaults to a random UUID generator. */
  readonly generateId?: (() => string) | undefined;
  /** Formats the client-visible error text from a failure; defaults to a masked message. */
  readonly formatError?: ((error: AdapterError) => string) | undefined;
  /** Send reasoning chunks to the client. Default `true`. */
  readonly sendReasoning?: boolean | undefined;
  /** Send source (citation) chunks to the client. Default `true`. */
  readonly sendSources?: boolean | undefined;
  /** Send token usage as a data part at the end of the run. Default `false`. */
  readonly sendUsage?: boolean | undefined;
  /** Send transient `strands-lifecycle` data chunks for run/step lifecycle. Default `false`. */
  readonly sendLifecycleData?: boolean | undefined;
  /** Names of statically defined tools; calls to other tools stream as dynamic tools. */
  readonly staticTools?: readonly string[] | undefined;
  /** Names of tools the client executes; used to resolve `providerExecuted`. */
  readonly clientTools?: readonly string[] | undefined;
  /**
   * Server system prompt (ADR-044): wins over client system messages
   * (dropped with a `system-prompt-overridden` warning).
   */
  readonly systemPrompt?: string | undefined;
  /** Chunk-translation passthrough: redact tool error text on the wire. */
  readonly redactToolErrors?: boolean | undefined;
  /** Chunk-translation passthrough: resolve file locations to URLs. */
  readonly resolveFileUrl?: ((file: CanonicalFile) => string | undefined) | undefined;
  /** Chunk-translation passthrough: repair or fail on protocol violations. */
  readonly onProtocolViolation?: "repair" | "fail" | undefined;
  /** Chunk-translation passthrough: per-file byte cap for inline data. */
  readonly maxFileBytes?: number | undefined;
  /** Chunk-translation passthrough: finish reason for interrupted runs. */
  readonly interruptedFinishReason?: FinishReason | undefined;
  /** Tool set used to validate tool parts in the request messages. */
  readonly tools?: ToolSet | undefined;
  /** Data-part schemas used to validate `data-*` parts in the request. */
  readonly dataSchemas?: DataPartSchemas | undefined;
  /** Schema used to validate message metadata in the request. */
  readonly metadataSchema?: StandardSchemaV1 | undefined;
  /** Byte cap for the request body; over-cap bodies fail with HTTP 413. */
  readonly maxBodyBytes?: number | undefined;
  /** Byte cap for accumulated tool-input JSON; fragments beyond it fail the tool input. */
  readonly maxToolInputBytes?: number | undefined;
  /**
   * Computes UI message metadata from the `run-started` and terminal events; the value rides the
   * stream's start/finish chunks.
   */
  readonly messageMetadata?:
    ((event: CanonicalEvent) => InferUIMessageMetadata<UI_MESSAGE> | undefined) | undefined;
  /** Called once with the settled run payload after the stream finishes. */
  readonly onFinish?: ((event: RouteFinishEvent<UI_MESSAGE>) => void | Promise<void>) | undefined;
  /** Keep-alive interval in milliseconds for the response stream. */
  readonly keepAliveMs?: number | undefined;
  /** Extra headers merged into the streaming response. */
  readonly headers?: HeadersInit | undefined;
};

/**
 * Options for {@link createChatStream} (SPEC §7.2): the route-handler
 * options minus request-parsing and response concerns, plus run-scoped
 * signal, timeout, and request plumbing.
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.2 generic name
export type ChatStreamOptions<UI_MESSAGE extends UIMessage = UIMessage> = Omit<
  RouteHandlerOptions<UI_MESSAGE>,
  "tools" | "dataSchemas" | "metadataSchema" | "maxBodyBytes" | "headers" | "keepAliveMs"
> & {
  /** Caller abort signal; aborting settles the run as `run-aborted`. */
  readonly signal?: AbortSignal | undefined;
  /** Run timeout in milliseconds; expiry aborts the run. Must be a positive integer. */
  readonly timeoutMs?: number | undefined;
  /** Inbound request, placed on `RunContext.request` (ADR-026). */
  readonly request?: Request | undefined;
  /**
   * Additive: continuation message id. When set, `start.messageId` and
   * the finish message reuse it (SPEC §7.3 continuation semantics; the
   * route handler sets it from the classified turn).
   */
  readonly messageId?: string | undefined;
  /**
   * Additive: warnings collected before the stream starts (history
   * conversion in the route handler), replayed to observers first.
   */
  readonly initialWarnings?: readonly AdapterWarning[] | undefined;
};

/**
 * The settled-run payload delivered to `onFinish` (SPEC §7.1).
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.1 generic name
export type RouteFinishEvent<UI_MESSAGE extends UIMessage = UIMessage> = {
  /** The final assistant message produced by the run. */
  readonly message: UI_MESSAGE;
  /** The full message history including the final message. */
  readonly messages: readonly UI_MESSAGE[];
  /** The settled run outcome (status, finish reason, usage, error). */
  readonly outcome: RunOutcome;
  /** Chat id from the request, when the client sent one. */
  readonly chatId?: string | undefined;
};

/**
 * Validates the shared factory options synchronously (SPEC §8: bad
 * options throw from the factory).
 *
 * @param options - The factory options to validate.
 * @throws {@link AdapterConfigurationError} When the source is missing or unusable.
 */
export function assertValidSource(options: {
  /** The source to validate. */
  readonly source?: CanonicalEventSource | undefined;
}): void {
  const source = options.source;
  if (source === undefined || typeof source.run !== "function") {
    throw new AdapterConfigurationError("A CanonicalEventSource with a run() method is required.");
  }
}
