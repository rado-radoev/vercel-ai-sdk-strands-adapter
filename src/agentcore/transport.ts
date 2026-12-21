/**
 * AgentCore transport port (SPEC §6.1).
 *
 * The port returns status/contentType/body rather than a bare frame
 * iterable, because content-type branching (SSE vs JSON) and pre-stream
 * error mapping are transport-level facts the source pipeline needs.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";

/**
 * One AgentCore invocation request.
 *
 * @public
 */
export type AgentCoreInvokeRequest = {
  /** JSON payload to invoke the runtime with. */
  readonly payload: JsonValue;
  /** Runtime session id for this invocation. */
  readonly sessionId: string;
  /** Abort signal for the invocation. */
  readonly signal: AbortSignal;
  /** Extra headers for this invocation, when the source supplies them. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /**
   * Server-derived end-user id for AgentCore identity scoping (ADR-026).
   * Set by the source from `AgentCoreSourceOptions`; never taken from
   * client input.
   */
  readonly runtimeUserId?: string | undefined;
};

/**
 * The raw result of one AgentCore invocation.
 *
 * @public
 */
export type AgentCoreInvokeResult = {
  /** HTTP status of the invocation response. */
  readonly status: number;
  /** Content type of the response body, or `null` when absent. */
  readonly contentType: string | null;
  /** Response body bytes as an async stream. */
  readonly body: AsyncIterable<Uint8Array>;
  /** Session id echoed by the runtime, when present. */
  readonly sessionId?: string | undefined;
  /** Tears down the response stream early, when the transport supports it. */
  readonly destroy?: (() => void) | undefined;
};

/**
 * Transport port for AgentCore Runtime invocations.
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- SPEC §6.1 named interface exception (port contracts use interface)
export interface AgentCoreTransport {
  /**
   * Invokes the runtime once.
   *
   * @param request - Payload, session id, abort signal, identity.
   * @returns Status, content type, and the response byte stream.
   */
  invoke(request: AgentCoreInvokeRequest): Promise<AgentCoreInvokeResult>;
}

/**
 * Structural view of an AWS SDK v3 client: anything with
 * `send(command, opts)`.
 *
 * @public
 */
export type AgentCoreSdkClientLike = {
  /**
   * Sends one SDK command.
   *
   * @param command - The SDK command to send.
   * @param options - Per-call options (abort signal).
   * @returns The command output.
   */
  send(
    command: unknown,
    options?: {
      /** Abort signal cancelling the SDK call. */
      readonly abortSignal?: AbortSignal;
    },
  ): Promise<unknown>;
};

/**
 * Options for {@link createAgentCoreSdkTransport} (SPEC §6.2).
 *
 * @public
 */
export type AgentCoreSdkTransportOptions = {
  /** ARN of the AgentCore runtime to invoke. */
  readonly agentRuntimeArn: string;
  /** AWS region for the SDK client; defaults to the SDK's own resolution. */
  readonly region?: string | undefined;
  /** AgentCore endpoint qualifier for the invocation, when targeting a named endpoint. */
  readonly qualifier?: string | undefined;
  /** AWS account id override passed to the invocation, when needed. */
  readonly accountId?: string | undefined;
  /** End-user id sent with invocations when the request does not carry one. */
  readonly runtimeUserId?: string | undefined;
  /** Pre-built client; structural — anything with send(command, opts). */
  readonly client?: AgentCoreSdkClientLike | undefined;
};

/**
 * Options for {@link createAgentCoreHttpTransport} (SPEC §6.3).
 *
 * @public
 */
export type AgentCoreHttpTransportOptions = {
  /** AgentCore runtime invocation URL. */
  readonly url: string;
  /** Static headers sent with every invocation. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /**
   * Computes per-invocation headers (for example fresh auth tokens).
   *
   * @param context - Invocation context carrying the session id.
   * @returns Headers to merge into the invocation.
   */
  readonly getHeaders?: (context: {
    /** Session id of the invocation needing headers. */
    readonly sessionId: string;
  }) => Promise<Readonly<Record<string, string>>>;
  /** Fetch implementation; defaults to the global `fetch`. */
  readonly fetch?: typeof fetch | undefined;
};

/** Session-id header used by the HTTP transport (AgentCore Runtime contract). */
export const AGENTCORE_SESSION_HEADER = "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id";

/** User-id header used by the HTTP transport (AgentCore identity scoping). */
export const AGENTCORE_USER_HEADER = "X-Amzn-Bedrock-AgentCore-Runtime-User-Id";
