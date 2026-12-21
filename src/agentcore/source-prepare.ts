/**
 * AgentCore source run preparation (SPEC §6.6): session/identity
 * resolution, payload building, status error mapping, and the
 * source-level run stamper. Split from `source.ts` for the
 * module-size cap.
 *
 * @packageDocumentation
 */

import { serializeError, toAdapterError, UpstreamTransportError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { JsonValue } from "../core/messages.js";
import type { CanonicalRunInput, RunContext, RunOutcome } from "../core/ports.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { CanonicalDraft } from "./legacy-wire.js";
import { assertValidSessionId, buildAgentCorePayload, deriveRunSessionId } from "./payload.js";
import type { AgentCoreSourceOptions } from "./source.js";

/** Source-level stamper for pre-stream settlement events. */
export type RunStamper = {
  stamp(draft: CanonicalDraft): CanonicalEvent;
  /** Stamps run-started once; canonical streams always open with it. */
  ensureStarted(): CanonicalEvent | undefined;
  /** Records that the stream layer already emitted run-started. */
  markStarted(): void;
};

/**
 * Yields `run-started` when the stamper has not emitted it yet.
 *
 * @param stamper - The run stamper.
 * @returns The started event, when one was due.
 */
export function* emitStarted(stamper: RunStamper): Generator<CanonicalEvent> {
  const started = stamper.ensureStarted();
  if (started !== undefined) {
    yield started;
  }
}

/**
 * Creates the source-level run stamper.
 *
 * @param runId - The run identity.
 * @returns The stamper.
 */
export function createRunStamper(runId: string): RunStamper {
  let sequence = 0;
  let started = false;
  return {
    stamp(draft: CanonicalDraft): CanonicalEvent {
      const event: CanonicalEvent = { ...draft, runId, sequence };
      sequence += 1;
      return event;
    },
    ensureStarted(): CanonicalEvent | undefined {
      if (started) {
        return undefined;
      }
      started = true;
      const event: CanonicalEvent = {
        type: "run-started",
        protocolVersion: "1",
        runId,
        sequence,
      };
      sequence += 1;
      return event;
    },
    markStarted(): void {
      started = true;
    },
  };
}

/**
 * Builds an error outcome from a thrown value.
 *
 * @param thrown - The thrown value.
 * @returns The error outcome.
 */
export function errorOutcome(thrown: unknown): RunOutcome {
  return { status: "error", error: serializeError(toAdapterError(thrown)) };
}

function statusHint(status: number): string {
  if (status === 424) {
    return " AgentCore returned 424 (agent error); check agent container logs.";
  }
  if (status === 406) {
    return " AgentCore returned 406; the runtime requires an Accept: text/event-stream request header.";
  }
  return "";
}

/**
 * Maps an HTTP status + body excerpt to a transport error.
 *
 * @param status - The HTTP status.
 * @param bodyText - The bounded response body text.
 * @returns The transport error (fixed text; excerpt in `cause`).
 */
export function transportErrorForStatus(status: number, bodyText: string): UpstreamTransportError {
  // ADR-045.2: the serialized message is fixed adapter text plus the
  // status code; the upstream body excerpt travels in `cause` for
  // server-side observers only.
  const excerpt = bodyText.trim().slice(0, 500);
  return new UpstreamTransportError(
    `AgentCore invocation failed with status ${String(status)}.${statusHint(status)}`,
    {
      statusCode: status,
      ...(excerpt.length > 0 ? { cause: new Error(excerpt) } : {}),
    },
  );
}

function resolveSessionId(
  options: AgentCoreSourceOptions,
  input: CanonicalRunInput,
  context: RunContext,
): string {
  const option = options.sessionId;
  if (typeof option === "string") {
    return option;
  }
  if (typeof option === "function") {
    const resolved = option(input);
    assertValidSessionId(resolved);
    return resolved;
  }
  return deriveRunSessionId(input, context, options.payload?.history);
}

function resolveRuntimeUserId(
  options: AgentCoreSourceOptions,
  input: CanonicalRunInput,
  context: RunContext,
): string | undefined {
  const option = options.runtimeUserId;
  if (typeof option === "function") {
    return option(input, context);
  }
  return option;
}

/** A prepared invocation: session, payload, and identity resolved. */
export type PreparedRun = {
  readonly sessionId: string;
  readonly payload: JsonValue;
  readonly runtimeUserId: string | undefined;
};

/**
 * Prepares one run: warns on system-prompt override, resolves the
 * session id and runtime user id, and builds the payload.
 *
 * @param options - Source options.
 * @param input - Canonical run input.
 * @param context - Per-run context.
 * @param warn - The run warning sink.
 * @returns The prepared run.
 */
export function prepareRun(
  options: AgentCoreSourceOptions,
  input: CanonicalRunInput,
  context: RunContext,
  warn: (warning: AdapterWarning) => void,
): PreparedRun {
  if (
    input.systemPrompt !== undefined &&
    input.messages.some((message) => message.role === "system")
  ) {
    warn(
      makeWarning(
        "system-prompt-overridden",
        "Server system prompt overrides client system messages.",
      ),
    );
  }
  const sessionId = resolveSessionId(options, input, context);
  const runtimeUserId = resolveRuntimeUserId(options, input, context);
  const payload =
    options.buildPayload === undefined
      ? buildAgentCorePayload(input, context, { ...options.payload, sessionId })
      : options.buildPayload(input, context);
  return { sessionId, payload, runtimeUserId };
}
