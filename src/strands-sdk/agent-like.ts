/**
 * Adapts a real `@strands-agents/sdk` `Agent` to the structural
 * {@link StrandsAgentLike} surface (SPEC §10.5).
 *
 * This subpath has **zero runtime imports** from the SDK (ADR-047):
 * SDK types appear only in type positions, and messages cross the
 * boundary as plain `MessageData[]` wire data, which the SDK accepts
 * everywhere the adapter passes messages. Importing the subpath
 * therefore succeeds with no SDK installed; a value that is not a
 * real agent fails shape validation with
 * {@link core.AdapterConfigurationError} instead of a module error.
 *
 * The SDK appends invocation input to the agent's internal history,
 * so stateless usage needs a fresh `Agent` per run — {@link agentSource}
 * takes a factory for exactly that reason. Sessionful consumers
 * return the session's instance from the factory; interrupt resume
 * passes responses alone, as the SDK requires.
 *
 * @packageDocumentation
 */

import type {
  Agent,
  InterruptResponseContentData,
  JSONValue,
  MessageData,
} from "@strands-agents/sdk";

import { AdapterConfigurationError } from "../core/errors.js";
import type { CanonicalEventSource } from "../core/ports.js";
import type { StrandsToCanonicalOptions } from "../strands/events.js";
import type { CanonicalToStrandsOptions } from "../strands/messages-in.js";
import {
  strandsAgentSource,
  type StrandsAgentCreateContext,
  type StrandsAgentLike,
  type StrandsAgentRunOptions,
} from "../strands/source.js";
import type { StrandsMessageData, StrandsToolResultData } from "../strands/types.js";

/**
 * The structural surface of a `@strands-agents/sdk` `Agent` that this
 * adapter drives. Declared structurally (not as the SDK's nominal
 * `Agent` class) so an agent created from any installed copy of the
 * SDK satisfies it — nominal class types would reject cross-copy
 * agents when a consumer's dependency tree holds two SDK copies.
 *
 * @beta
 */
export type StrandsSdkAgent = {
  /**
   * Streams one agent run.
   *
   * @param args - Invocation arguments (messages or prompt), forwarded to the SDK.
   * @param options - Per-call options (cancellation signal).
   * @returns The SDK stream events.
   */
  stream(
    args: unknown,
    options?: {
      /** Signal that cancels the agent run. */
      readonly cancelSignal?: AbortSignal | undefined;
    },
  ): AsyncIterable<unknown>;
  /** The agent's tool registry, used to resolve tools by name. */
  readonly toolRegistry: {
    /**
     * Looks up a tool by name.
     *
     * @param toolName - Name of the tool to resolve.
     * @returns The registered tool, or `undefined` when absent.
     */
    get(toolName: string): unknown;
  };
  /** Tool lookup record: direct tool handles by name for approval resume. */
  readonly tool: Readonly<
    Record<
      string,
      | {
          /**
           * Invokes the tool directly.
           *
           * @param input - Tool input.
           * @param options - Direct-call options.
           * @returns The tool result, serializable via `toJSON`.
           */
          invoke(
            input: unknown,
            options?: {
              /**
               * Record the direct call in the agent's history. The adapter passes `false` for
               * approval resume.
               */
              readonly recordDirectToolCall?: boolean | undefined;
            },
          ): Promise<{
            /**
             * Serializes the tool result to its wire form.
             *
             * @returns The wire-form tool result.
             */
            toJSON(): unknown;
          }>;
        }
      | undefined
    >
  >;
  /**
   * The agent's system prompt. The adapter assigns the per-run
   * prompt here before streaming (ADR-044); a real `Agent` exposes
   * it as a writable field.
   */
  systemPrompt?: string | readonly unknown[] | undefined;
};

/**
 * Options for {@link agentSource}, mirroring `strandsAgentSource`
 * minus the factory (which is the first argument).
 *
 * @beta
 */
export type StrandsSdkAgentSourceOptions = {
  /**
   * History strategy. `"stateless"` (default) seeds the full
   * converted history into a fresh agent per run; `"sessionful"`
   * expects the factory to return the session's agent and resumes
   * interrupt-linked frontier calls natively.
   */
  readonly history?: "stateless" | "sessionful" | undefined;
  /** Dialect options plus history-conversion passthroughs. */
  readonly strands?: (StrandsToCanonicalOptions & CanonicalToStrandsOptions) | undefined;
};

function describeValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "an array";
  }
  return `a ${typeof value}`;
}

function validateSdkAgent(agent: unknown): asserts agent is StrandsSdkAgent {
  if (typeof agent !== "object" || agent === null) {
    throw new AdapterConfigurationError(
      `toStrandsAgentLike requires a @strands-agents/sdk Agent instance; received ${describeValue(agent)}.`,
    );
  }
  const candidate = agent as Record<string, unknown>;
  if (typeof candidate["stream"] !== "function") {
    throw new AdapterConfigurationError(
      'toStrandsAgentLike requires an agent with a stream() method; the provided value has no callable "stream" member.',
    );
  }
  const registry = candidate["toolRegistry"];
  if (
    typeof registry !== "object" ||
    registry === null ||
    typeof (registry as Record<string, unknown>)["get"] !== "function"
  ) {
    throw new AdapterConfigurationError(
      'toStrandsAgentLike requires an agent with toolRegistry.get(); the provided value is missing the "toolRegistry.get" member.',
    );
  }
  if (typeof candidate["tool"] !== "object" || candidate["tool"] === null) {
    throw new AdapterConfigurationError(
      'toStrandsAgentLike requires an agent with a tool record; the provided value is missing the "tool" member.',
    );
  }
}

function unwrapToolResult(raw: unknown): StrandsToolResultData {
  const record = raw as { toolResult?: unknown };
  const data = (record.toolResult ?? raw) as StrandsToolResultData;
  return data;
}

/**
 * Wraps an SDK `Agent` as a {@link StrandsAgentLike}. The wrapped
 * `invokeTool` guards on exact registry membership before invoking —
 * the SDK's normalized name resolution (underscore/hyphen,
 * case-insensitive) is never allowed to substitute a different tool —
 * and executes with `recordDirectToolCall: false` so direct executions
 * never pollute the agent's history. The SDK's direct invocation
 * accepts no cancellation signal, so the run signal is honored by
 * the caller between executions, not during one.
 *
 * Messages are passed to the agent as plain `MessageData[]` wire
 * data; the per-run system prompt, when present, is assigned to the
 * agent before streaming and is authoritative for that run.
 *
 * @param agentLike - The SDK agent to wrap.
 * @returns The structural agent-like adapter.
 * @throws {@link core.AdapterConfigurationError} When the value does not
 * carry the agent surface (`stream`, `toolRegistry.get`, `tool`).
 * @beta
 */
export function toStrandsAgentLike(agentLike: StrandsSdkAgent): StrandsAgentLike {
  validateSdkAgent(agentLike);
  // Boundary cast: the structural parameter admits any SDK copy; the
  // runtime surface driven below is the SDK Agent's public API. The
  // cast is type-only — no SDK code is imported at runtime.
  const agent = agentLike as unknown as Agent;
  return {
    stream(messages: readonly StrandsMessageData[], options: StrandsAgentRunOptions) {
      if (options.systemPrompt !== undefined) {
        agent.systemPrompt = options.systemPrompt;
      }
      if (options.interruptResponses.length > 0) {
        return agent.stream(
          options.interruptResponses.map(
            (response) => response as unknown as InterruptResponseContentData,
          ),
          { cancelSignal: options.signal },
        );
      }
      return agent.stream(messages as unknown as MessageData[], {
        cancelSignal: options.signal,
      });
    },
    async invokeTool(toolName, input) {
      const tool = agent.toolRegistry.get(toolName);
      if (tool === undefined) {
        throw new Error(`Unknown tool: ${toolName}`);
      }
      const handle = agent.tool[toolName];
      if (handle === undefined) {
        throw new Error(`Unknown tool: ${toolName}`);
      }
      const result = await handle.invoke(input as unknown as JSONValue, {
        recordDirectToolCall: false,
      });
      return unwrapToolResult(result.toJSON());
    },
  };
}

/**
 * Creates a canonical event source from a per-run SDK `Agent`
 * factory. The factory is called once per run with the run context
 * (its `sessionId` identifies the chat session): stateless mode
 * expects a fresh `Agent` per run, because the SDK appends
 * invocation input to the agent's internal history; sessionful mode
 * expects the factory to return the session's agent.
 *
 * @param createAgent - Creates the agent for one run.
 * @param options - History strategy and dialect options.
 * @returns The canonical event source.
 * @throws {@link core.AdapterConfigurationError} When `createAgent` is
 * not a function. A factory returning a non-agent value settles the
 * run as a configuration `run-error` before any content.
 * @beta
 */
export function agentSource(
  createAgent: (context: StrandsAgentCreateContext) => StrandsSdkAgent | Promise<StrandsSdkAgent>,
  options?: StrandsSdkAgentSourceOptions,
): CanonicalEventSource {
  if (typeof createAgent !== "function") {
    throw new AdapterConfigurationError(
      `agentSource requires an agent factory function; received ${describeValue(createAgent)}. Pass () => new Agent(...) (a fresh Agent per run), not a bare Agent instance.`,
    );
  }
  return strandsAgentSource({
    createAgent: async (context) => toStrandsAgentLike(await createAgent(context)),
    history: options?.history,
    strands: options?.strands,
  });
}
