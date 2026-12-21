/**
 * Topology-aware agent streaming for `strandsAgentSource` (SPEC
 * §5.7, ADR-038.3/.8). Stateless runs seed the full converted
 * history and send no interrupt responses. Sessionful runs resume
 * interrupt-linked frontier calls first, then stream the new user
 * turn (mixed turns complete both phases as one canonical
 * sequence); unlinked frontier executions arrive pre-seeded in the
 * new-turn slice.
 *
 * @packageDocumentation
 */

import {
  AdapterConfigurationError,
  serializeError,
  UpstreamTransportError,
} from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import { findFrontier } from "../core/frontier.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { CanonicalRunInput, RunContext } from "../core/ports.js";
import { strandsEventsToCanonical, type StrandsToCanonicalOptions } from "./events.js";
import { extractInterruptResponses } from "./interrupt-responses.js";
import { canonicalToStrandsMessages, type CanonicalToStrandsOptions } from "./messages-in.js";
import type { StrandsAgentLike, StrandsAgentRunOptions } from "./source.js";
import type { StrandsMessageData } from "./types.js";

/**
 * Per-run streaming controls shared by both topology phases.
 *
 * @internal
 */
export type TopologyStreamArgs = {
  readonly agent: StrandsAgentLike;
  readonly input: CanonicalRunInput;
  readonly convertedMessages: readonly StrandsMessageData[];
  readonly executionMessages: readonly CanonicalMessage[];
  readonly history: "stateless" | "sessionful";
  readonly sessionId: string;
  readonly systemPrompt: string | undefined;
  readonly conversionOptions: CanonicalToStrandsOptions;
  readonly dialectOptions: StrandsToCanonicalOptions | undefined;
  readonly context: RunContext;
  readonly startSequence: number;
};

function restamp(event: CanonicalEvent, sequence: number): CanonicalEvent {
  return { ...event, sequence };
}

function lastAssistantIndex(messages: readonly CanonicalMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") {
      return index;
    }
  }
  return -1;
}

/**
 * Builds the sessionful new-turn seed: canonical messages after the
 * last assistant message, converted with the frontier assistant
 * message prepended so frontier tool results pair during conversion
 * (the converted frontier prefix is then removed — the session
 * agent already holds it). Computing the boundary in canonical
 * space keeps the seed correct when the frontier assistant message
 * converts to nothing (all its calls dropped).
 */
function sessionfulSeed(
  messages: readonly CanonicalMessage[],
  conversionOptions: CanonicalToStrandsOptions,
): readonly StrandsMessageData[] {
  const slice = messages.slice(lastAssistantIndex(messages) + 1);
  if (slice.length === 0) {
    return [];
  }
  const frontier = findFrontier(messages);
  const synthetic = frontier === undefined ? slice : [frontier.message, ...slice];
  const converted = canonicalToStrandsMessages(synthetic, {
    ...conversionOptions,
    onWarning: undefined,
  });
  const seed = converted.messages;
  return seed[0]?.role === "assistant" ? seed.slice(1) : seed;
}

function startFailure(runId: string, sequence: number, error: unknown): CanonicalEvent {
  if (error instanceof AdapterConfigurationError) {
    return { type: "run-error", runId, sequence, error: serializeError(error) };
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

type RelayState = {
  sequence: number;
};

type PhaseArgs = {
  readonly topology: TopologyStreamArgs;
  readonly relay: RelayState;
  readonly messages: readonly StrandsMessageData[];
  readonly interruptResponses: StrandsAgentRunOptions["interruptResponses"];
  readonly holdFinished: boolean;
};

async function* relayPhase(args: PhaseArgs): AsyncGenerator<CanonicalEvent, boolean, undefined> {
  const { topology, relay } = args;
  const { agent, context } = topology;
  let stream: AsyncIterable<unknown>;
  try {
    stream = agent.stream(args.messages, {
      signal: context.signal,
      sessionId: topology.sessionId,
      systemPrompt: topology.systemPrompt,
      interruptResponses: args.interruptResponses,
    });
  } catch (error) {
    yield startFailure(context.runId, relay.sequence, error);
    return false;
  }
  const canonical = strandsEventsToCanonical(stream, {
    runId: context.runId,
    onWarning: topology.dialectOptions?.onWarning,
    documents: topology.dialectOptions?.documents,
    maxToolInputBytes: topology.dialectOptions?.maxToolInputBytes,
    showStructuredOutputTool: topology.dialectOptions?.showStructuredOutputTool,
    signal: context.signal,
  });
  for await (const event of canonical) {
    if (event.type === "run-started") {
      continue;
    }
    if (args.holdFinished && event.type === "run-finished") {
      // Mixed sessionful turn: the resume phase finished cleanly,
      // but the new user turn still has to stream; its terminal
      // closes the run (ADR-038.8).
      continue;
    }
    yield restamp(event, relay.sequence);
    relay.sequence += 1;
    if (event.type === "run-error" || event.type === "run-aborted") {
      return false;
    }
  }
  return true;
}

/**
 * Streams one run by topology: stateless seeds the full history;
 * sessionful resumes first when interrupt responses exist, then
 * streams the new-turn seed.
 *
 * @param args - Agent, histories, and per-run controls.
 * @internal
 */
export async function* streamByTopology(
  args: TopologyStreamArgs,
): AsyncGenerator<CanonicalEvent, void, undefined> {
  const relay: RelayState = { sequence: args.startSequence };
  if (args.history !== "sessionful") {
    yield* relayPhase({
      topology: args,
      relay,
      messages: args.convertedMessages,
      interruptResponses: [],
      holdFinished: false,
    });
    return;
  }
  const seed = sessionfulSeed(args.executionMessages, args.conversionOptions);
  const interruptResponses = extractInterruptResponses(args.input.messages);
  if (interruptResponses.length === 0) {
    yield* relayPhase({
      topology: args,
      relay,
      messages: seed,
      interruptResponses: [],
      holdFinished: false,
    });
    return;
  }
  const holdFinished = seed.length > 0;
  const resumedCleanly = yield* relayPhase({
    topology: args,
    relay,
    messages: [],
    interruptResponses,
    holdFinished,
  });
  if (!resumedCleanly || !holdFinished) {
    return;
  }
  yield* relayPhase({
    topology: args,
    relay,
    messages: seed,
    interruptResponses: [],
    holdFinished: false,
  });
}
