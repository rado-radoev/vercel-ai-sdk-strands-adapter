/**
 * Canonical event sources backed by Strands agents (SPEC §5.7, §10.4).
 *
 * `strandsAgentSource` adapts a structural agent-like object created
 * per run via `createAgent`: it validates and converts canonical
 * history, executes approved frontier tool calls statelessly, streams
 * the agent, and translates its events to canonical form. In
 * `history: "sessionful"` mode the factory returns the session's
 * agent and only the new turn (converted messages after the last
 * assistant message) is seeded. `strandsEventSource` adapts a raw
 * Strands event stream for transports that already produce one.
 *
 * @packageDocumentation
 */

import {
  AdapterConfigurationError,
  serializeError,
  UpstreamTransportError,
} from "../core/errors.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { CANONICAL_PROTOCOL_VERSION, type CanonicalEvent } from "../core/events.js";
import type { CanonicalRunInput, CanonicalEventSource, RunContext } from "../core/ports.js";
import { executeFrontierApprovals, type InvokeToolFn } from "./approval.js";
import { stampDraft, type CanonicalEventDraft } from "./draft.js";
import { strandsEventsToCanonical, type StrandsToCanonicalOptions } from "./events.js";
import { canonicalToStrandsMessages, type CanonicalToStrandsOptions } from "./messages-in.js";
import { streamByTopology } from "./source-stream.js";
import type { StrandsInterruptResponseData, StrandsMessageData } from "./types.js";

export type { InvokeToolFn } from "./approval.js";

/**
 * Per-run options handed to a {@link StrandsAgentLike}.
 *
 * @public
 */
export type StrandsAgentRunOptions = {
  /** Abort signal for the run; aborting stops the agent. */
  readonly signal: AbortSignal;
  /** Runtime session id for the run, when the host assigns one. */
  readonly sessionId?: string | undefined;
  /** System prompt for the run, when the host supplies one. */
  readonly systemPrompt?: string | undefined;
  /** Interrupt responses resuming paused interrupts (empty on a fresh turn). */
  readonly interruptResponses: readonly StrandsInterruptResponseData[];
};

/**
 * The structural agent surface the adapter drives. The real SDK
 * `Agent` satisfies this through `toStrandsAgentLike` in the
 * `strands-sdk` subpath; custom agents can implement it directly.
 *
 * @public
 */
export type StrandsAgentLike = {
  /**
   * Streams one agent run over the given history.
   *
   * @param messages - Conversation history in Strands wire form.
   * @param options - Per-run options (signal, session, interrupt responses).
   * @returns The Strands stream events.
   */
  stream(
    messages: readonly StrandsMessageData[],
    options: StrandsAgentRunOptions,
  ): AsyncIterable<unknown>;
  /** Directly invokes one tool, when the agent supports stateless approval resume. */
  readonly invokeTool?: InvokeToolFn | undefined;
};

/**
 * Context handed to `createAgent` for one run.
 *
 * @public
 */
export type StrandsAgentCreateContext = {
  /** Session identity for the run: `input.chatId ?? context.generateId()`. */
  readonly sessionId: string;
  /** Canonical run input for the run being created. */
  readonly input: CanonicalRunInput;
};

/**
 * Options for {@link strandsAgentSource} (SPEC §10.4).
 *
 * @public
 */
export type StrandsAgentSourceOptions = {
  /**
   * Creates the agent for one run. Stateless mode expects a fresh
   * agent per run; sessionful mode expects the session's agent.
   */
  readonly createAgent: (
    context: StrandsAgentCreateContext,
  ) => StrandsAgentLike | Promise<StrandsAgentLike>;
  /**
   * History strategy. `"stateless"` (default) seeds the full converted
   * history; `"sessionful"` seeds only the new turn (converted
   * messages after the last assistant message) and resumes pending
   * execution through interrupt responses.
   */
  readonly history?: "stateless" | "sessionful" | undefined;
  /**
   * Dialect options plus history-conversion passthroughs
   * (`onUnsupportedMedia`, `maxFileBytes`). Per-run `runId` and
   * `signal` are always overridden by the run context.
   */
  readonly strands?: (StrandsToCanonicalOptions & CanonicalToStrandsOptions) | undefined;
};

type PreparedAgent = {
  readonly agent: StrandsAgentLike;
  readonly execution: Awaited<ReturnType<typeof executeFrontierApprovals>>;
  readonly approvalDrafts: CanonicalEventDraft[];
};

function validateAgentLike(agent: StrandsAgentLike): void {
  const candidate: unknown = agent;
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    typeof (candidate as StrandsAgentLike).stream !== "function"
  ) {
    throw new AdapterConfigurationError(
      'createAgent must return an agent with a stream() method; the returned value is missing the "stream" member.',
    );
  }
}

async function prepareAgent(
  options: StrandsAgentSourceOptions,
  input: CanonicalRunInput,
  sessionId: string,
  signal: AbortSignal,
): Promise<PreparedAgent> {
  const agent = await options.createAgent({ sessionId, input });
  validateAgentLike(agent);
  const approvalDrafts: CanonicalEventDraft[] = [];
  const execution = await executeFrontierApprovals(input.messages, {
    invokeTool: agent.invokeTool,
    emit: (draft) => {
      approvalDrafts.push(draft);
    },
    onWarning: options.strands?.onWarning,
    topology: options.history === "sessionful" ? "sessionful" : "stateless",
    signal,
    turnKind: input.turn.kind,
  });
  return { agent, execution, approvalDrafts };
}

function resolveSystemPrompt(
  inputPrompt: string | undefined,
  convertedPrompt: string | undefined,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): string | undefined {
  // Server-authored system prompt wins (ADR-044.2); differing client
  // system messages are dropped with a warning, never concatenated.
  if (inputPrompt !== undefined) {
    if (convertedPrompt !== undefined && convertedPrompt !== inputPrompt) {
      onWarning?.(
        makeWarning(
          "system-prompt-overridden",
          "Server system prompt overrides client system messages.",
        ),
      );
    }
    return inputPrompt;
  }
  return convertedPrompt;
}

function startFailure(runId: string, sequence: number, error: unknown): CanonicalEvent {
  if (error instanceof AdapterConfigurationError) {
    return {
      type: "run-error",
      runId,
      sequence,
      error: serializeError(error),
    };
  }
  return {
    type: "run-error",
    runId,
    sequence,
    error: serializeError(
      new UpstreamTransportError("The Strands agent failed to start.", { cause: error }),
    ),
  };
}

async function* runAgentSource(
  options: StrandsAgentSourceOptions,
  input: CanonicalRunInput,
  context: RunContext,
): AsyncGenerator<CanonicalEvent, void, undefined> {
  const strands = options.strands;
  const conversionOptions: CanonicalToStrandsOptions = {
    onWarning: strands?.onWarning,
    onUnsupportedMedia: strands?.onUnsupportedMedia,
    maxFileBytes: strands?.maxFileBytes,
  };
  const sessionId = input.chatId ?? context.generateId();
  let sequence = 0;
  const runStarted: CanonicalEvent = {
    type: "run-started",
    runId: context.runId,
    sequence,
    protocolVersion: CANONICAL_PROTOCOL_VERSION,
    messageId: context.generateId(),
  };
  let prepared: PreparedAgent;
  try {
    prepared = await prepareAgent(options, input, sessionId, context.signal);
  } catch (error) {
    sequence += 1;
    yield runStarted;
    yield startFailure(context.runId, sequence, error);
    return;
  }
  const { agent, execution, approvalDrafts } = prepared;
  if (execution.configurationError !== undefined) {
    sequence += 1;
    yield runStarted;
    yield {
      type: "run-error",
      runId: context.runId,
      sequence,
      error: serializeError(execution.configurationError),
    };
    return;
  }
  if (execution.aborted === true) {
    sequence += 1;
    yield runStarted;
    yield { type: "run-aborted", runId: context.runId, sequence };
    return;
  }
  // Single history conversion (QA2-D47): converting the executed
  // messages once, before the first yield on the streaming path,
  // keeps conversion warnings single-fired and corrupt history
  // failing pre-stream with AdapterInputError.
  const converted = canonicalToStrandsMessages(execution.messages, conversionOptions);
  sequence += 1;
  yield runStarted;
  for (const draft of approvalDrafts) {
    yield stampDraft(draft, context.runId, sequence);
    sequence += 1;
  }
  const systemPrompt = resolveSystemPrompt(
    input.systemPrompt,
    converted.systemPrompt,
    strands?.onWarning,
  );
  yield* streamByTopology({
    agent,
    input,
    convertedMessages: converted.messages,
    executionMessages: execution.messages,
    history: options.history === "sessionful" ? "sessionful" : "stateless",
    sessionId,
    systemPrompt,
    conversionOptions,
    dialectOptions: strands,
    context,
    startSequence: sequence,
  });
}

/**
 * Creates a canonical event source from a per-run Strands agent
 * factory. History conversion failures throw {@link AdapterInputError}
 * on first iteration, before any event is emitted, so handlers can
 * answer pre-stream with a client error.
 *
 * @param options - Agent factory, history strategy, and dialect options.
 * @returns The canonical event source.
 * @public
 */
export function strandsAgentSource(options: StrandsAgentSourceOptions): CanonicalEventSource {
  return {
    run(input: CanonicalRunInput, context: RunContext): AsyncIterable<CanonicalEvent> {
      return runAgentSource(options, input, context);
    },
  };
}

function failingIterable(error: Error): AsyncIterable<CanonicalEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<CanonicalEvent> {
      return {
        next: (): Promise<IteratorResult<CanonicalEvent>> => Promise.reject(error),
      };
    },
  };
}

/**
 * Creates a canonical event source from a raw Strands event stream
 * (or a factory producing one per run). The run input is not sent
 * anywhere; this source suits transports that already invoked the
 * agent.
 *
 * @param events - The event stream or a per-run factory.
 * @param options - Dialect options (run identity is overridden per run).
 * @returns The canonical event source.
 * @public
 */
export function strandsEventSource(
  events: AsyncIterable<unknown> | (() => AsyncIterable<unknown>),
  options?: StrandsToCanonicalOptions,
): CanonicalEventSource {
  let bareConsumed = false;
  return {
    run(_input: CanonicalRunInput, context: RunContext): AsyncIterable<CanonicalEvent> {
      if (typeof events !== "function") {
        if (bareConsumed) {
          return failingIterable(
            new AdapterConfigurationError(
              "strandsEventSource was given a bare iterable that was already consumed; pass a factory () => AsyncIterable for reuse.",
            ),
          );
        }
        bareConsumed = true;
      }
      const stream = typeof events === "function" ? events() : events;
      return strandsEventsToCanonical(stream, {
        ...options,
        runId: context.runId,
        messageId: options?.messageId ?? context.generateId(),
        signal: context.signal,
      });
    },
  };
}
