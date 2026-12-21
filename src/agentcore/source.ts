/**
 * AgentCore canonical event source (SPEC §6.6).
 *
 * Assembles payload building, transport invocation with opt-in
 * pre-first-event retries, status/content-type branching, and envelope
 * normalization behind the {@link CanonicalEventSource} port. Transport
 * failures surface as `run-error` events (the route handler has already
 * committed its `Response`, ADR-020 — there is no 502 path).
 *
 * @packageDocumentation
 */

import { cleanupGrace, onAbort } from "../core/abort.js";
import { DEFAULT_MAX_FRAME_BYTES } from "../core/limits.js";
import type { AdapterWarning } from "../core/warnings.js";
import {
  AdapterConfigurationError,
  serializeError,
  toAdapterError,
  type AdapterError,
} from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { JsonValue } from "../core/messages.js";
import type {
  CanonicalEventSource,
  CanonicalRunInput,
  RunContext,
  RunOutcome,
  StrandsDialectOptions,
  StrandsDialectPort,
} from "../core/ports.js";
import { assertValidSessionId, type BuildPayloadOptions } from "./payload.js";
import {
  createRunStamper,
  emitStarted,
  errorOutcome,
  prepareRun,
  transportErrorForStatus,
  type PreparedRun,
  type RunStamper,
} from "./source-prepare.js";
import { readBoundedText } from "./source-body.js";
import { streamInvokeResult } from "./source-stream.js";
import type { SseFrame } from "./sse.js";
import type { AgentCoreInvokeResult, AgentCoreTransport } from "./transport.js";

/**
 * Options for {@link agentCoreSource} (SPEC §6.6).
 *
 * @public
 */
export type AgentCoreSourceOptions = {
  /** Transport that invokes the AgentCore runtime. */
  readonly transport: AgentCoreTransport;
  /**
   * Fixed runtime session id, or a function deriving it per run; defaults to a server-derived id.
   */
  readonly sessionId?: string | ((input: CanonicalRunInput) => string) | undefined;
  /**
   * Server-derived end-user id (ADR-026, RC-14). A function receives the
   * run input + context (incl. `context.request` for session lookup).
   * Never derived from client-supplied body fields.
   */
  readonly runtimeUserId?:
    string | ((input: CanonicalRunInput, context: RunContext) => string | undefined) | undefined;
  /** Payload-building options for the default payload builder. */
  readonly payload?: BuildPayloadOptions | undefined;
  /** Custom payload builder replacing the default; receives the run input and context. */
  readonly buildPayload?:
    ((input: CanonicalRunInput, context: RunContext) => JsonValue) | undefined;
  /**
   * Parses one SSE frame into canonical events, replacing the default envelope normalization;
   * return `undefined` to skip a frame.
   */
  readonly parseEvent?:
    ((frame: SseFrame) => CanonicalEvent | readonly CanonicalEvent[] | undefined) | undefined;
  /**
   * Fail the run on envelope shape violations instead of handling them leniently. Default `false`.
   */
  readonly strictEnvelopes?: boolean;
  /**
   * Warning sink for this source. One sink per run: `context.warn`
   * wins, then this option, then `strands.onWarning` (QA2-D28).
   */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /**
   * Per-frame byte cap for SSE and NDJSON bodies. Defaults to
   * {@link DEFAULT_MAX_FRAME_BYTES}.
   */
  readonly maxFrameBytes?: number | undefined;
  /** Options forwarded to the Strands dialect translator. */
  readonly strands?: StrandsDialectOptions | undefined;
  /** Pre-first-event retry policy for transport failures. */
  readonly retry?:
    | {
        /** Maximum invocation attempts, including the first. Default `1` (no retries). */
        readonly maxAttempts?: number;
        /** Base delay in milliseconds before a retry. Default `250`. */
        readonly baseDelayMs?: number;
      }
    | undefined;
  /**
   * Strands dialect translator seam (FF-1: agentcore never imports the
   * dialect). Root composition injects E2's translator by default;
   * standalone `./agentcore` consumers pass it explicitly.
   */
  readonly strandsTranslator?: StrandsDialectPort | undefined;
};

const ERROR_BODY_CAP = 65_536;

async function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    let off: () => void = () => undefined;
    const timer = setTimeout(() => {
      off();
      resolve(true);
    }, ms);
    off = onAbort(signal, () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

type AttemptResult =
  { readonly kind: "done"; readonly outcome: RunOutcome } | { readonly kind: "retry" };

type AttemptContext = {
  readonly options: AgentCoreSourceOptions;
  readonly prepared: PreparedRun;
  readonly context: RunContext;
  readonly stamper: RunStamper;
  readonly warn: (warning: AdapterWarning) => void;
  readonly maxFrameBytes: number;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
};

type InvokeRace =
  | { readonly kind: "result"; readonly result: AgentCoreInvokeResult }
  | { readonly kind: "threw"; readonly thrown: unknown }
  | { readonly kind: "aborted" };

async function invokeRacingAbort(attempt: AttemptContext): Promise<InvokeRace> {
  const { options, prepared, context } = attempt;
  if (context.signal.aborted) {
    return { kind: "aborted" };
  }
  const invoked = (async (): Promise<InvokeRace> => {
    try {
      const result = await options.transport.invoke({
        payload: prepared.payload,
        sessionId: prepared.sessionId,
        signal: context.signal,
        ...(prepared.runtimeUserId !== undefined ? { runtimeUserId: prepared.runtimeUserId } : {}),
      });
      return { kind: "result", result };
    } catch (thrown) {
      return { kind: "threw", thrown };
    }
  })();
  let off: () => void = () => undefined;
  const aborted = new Promise<InvokeRace>((resolve) => {
    off = onAbort(context.signal, () => {
      resolve({ kind: "aborted" });
    });
  });
  try {
    return await Promise.race([invoked, aborted]);
  } finally {
    off();
  }
}

async function maybeRetry(
  attempt: AttemptContext,
  error: { retryable: boolean },
): Promise<boolean> {
  if (!error.retryable || attempt.attempt >= attempt.maxAttempts) {
    return false;
  }
  return sleepAbortable(attempt.baseDelayMs * 2 ** (attempt.attempt - 1), attempt.context.signal);
}

async function* settleTransportError(
  attempt: AttemptContext,
  error: AdapterError,
  thrown: unknown,
): AsyncGenerator<CanonicalEvent, AttemptResult> {
  const { context, stamper } = attempt;
  const isAborted = (): boolean => context.signal.aborted;
  if (isAborted()) {
    yield* emitStarted(stamper);
    yield stamper.stamp({ type: "run-aborted" });
    return { kind: "done", outcome: { status: "aborted" } };
  }
  if (await maybeRetry(attempt, error)) {
    return { kind: "retry" };
  }
  if (isAborted()) {
    yield* emitStarted(stamper);
    yield stamper.stamp({ type: "run-aborted" });
    return { kind: "done", outcome: { status: "aborted" } };
  }
  yield* emitStarted(stamper);
  yield stamper.stamp({ type: "run-error", error: serializeError(error) });
  return { kind: "done", outcome: errorOutcome(thrown) };
}

function* settleAbortedAttempt(attempt: AttemptContext): Generator<CanonicalEvent, AttemptResult> {
  yield* emitStarted(attempt.stamper);
  yield attempt.stamper.stamp({ type: "run-aborted" });
  return { kind: "done", outcome: { status: "aborted" } };
}

async function* streamAttemptResult(
  attempt: AttemptContext,
  result: AgentCoreInvokeResult,
): AsyncGenerator<CanonicalEvent, AttemptResult> {
  const { options, context, stamper } = attempt;
  if (result.status >= 400) {
    const bodyText = await readBoundedText(result.body, ERROR_BODY_CAP, context.signal);
    const error = transportErrorForStatus(result.status, bodyText);
    return yield* settleTransportError(attempt, error, error);
  }
  const stream = streamInvokeResult(result, {
    runId: context.runId,
    signal: context.signal,
    generateId: context.generateId,
    warn: attempt.warn,
    strictEnvelopes: options.strictEnvelopes ?? false,
    maxFrameBytes: attempt.maxFrameBytes,
    ...(options.strandsTranslator !== undefined
      ? { strandsTranslator: options.strandsTranslator }
      : {}),
    ...(options.strands !== undefined ? { strands: options.strands } : {}),
    ...(options.parseEvent !== undefined ? { parseEvent: options.parseEvent } : {}),
  });
  try {
    for (;;) {
      const next = await stream.next();
      if (next.done) {
        return { kind: "done", outcome: next.value };
      }
      if (next.value.type === "run-started") {
        stamper.markStarted();
      }
      yield next.value;
    }
  } catch (thrown) {
    // Pre-first-event retryable failures rethrow from the stream
    // layer (QA2-D46); the retry decision lives here.
    return yield* settleTransportError(attempt, toAdapterError(thrown), thrown);
  } finally {
    // This manual driver must return the inner stream on every
    // unwind (consumer return included) or the stream layer's
    // teardown — pump close, transport return — never runs. The
    // return is raced against the shared cleanup grace so a parked
    // teardown cannot block settlement (ADR-049).
    const returned = (async (): Promise<void> => {
      try {
        await stream.return(undefined as unknown as RunOutcome);
      } catch {
        // Cleanup failures never mask settlement.
      }
    })();
    await Promise.race([returned, cleanupGrace()]);
  }
}

async function* attemptInvoke(
  attempt: AttemptContext,
): AsyncGenerator<CanonicalEvent, AttemptResult> {
  if (attempt.context.signal.aborted) {
    return yield* settleAbortedAttempt(attempt);
  }
  const raced = await invokeRacingAbort(attempt);
  if (raced.kind === "aborted") {
    return yield* settleAbortedAttempt(attempt);
  }
  if (raced.kind === "threw") {
    return yield* settleTransportError(attempt, toAdapterError(raced.thrown), raced.thrown);
  }
  const result = raced.result;
  try {
    return yield* streamAttemptResult(attempt, result);
  } finally {
    result.destroy?.();
  }
}

type SourceConfig = {
  readonly options: AgentCoreSourceOptions;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxFrameBytes: number;
};

async function* runSource(
  config: SourceConfig,
  input: CanonicalRunInput,
  context: RunContext,
): AsyncGenerator<CanonicalEvent, RunOutcome> {
  const { options, maxAttempts, baseDelayMs, maxFrameBytes } = config;
  const stamper = createRunStamper(context.runId);
  const warn: (warning: AdapterWarning) => void =
    context.warn ?? options.onWarning ?? options.strands?.onWarning ?? (() => undefined);
  let prepared: PreparedRun;
  try {
    prepared = prepareRun(options, input, context, warn);
  } catch (thrown) {
    yield* emitStarted(stamper);
    yield stamper.stamp({ type: "run-error", error: serializeError(toAdapterError(thrown)) });
    return errorOutcome(thrown);
  }
  for (let attempt = 1; ; attempt += 1) {
    const result = yield* attemptInvoke({
      options,
      prepared,
      context,
      stamper,
      warn,
      maxFrameBytes,
      attempt,
      maxAttempts,
      baseDelayMs,
    });
    if (result.kind === "done") {
      return result.outcome;
    }
  }
}

function assertPositiveInteger(value: number, name: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new AdapterConfigurationError(`${name} must be a positive integer.`);
  }
  return value;
}

/**
 * Creates the AgentCore canonical event source (SPEC §6.6).
 *
 * @param options - Transport, session/identity resolution, payload and retry options.
 * @returns The canonical event source.
 * @throws {@link core.AdapterConfigurationError} Synchronously for a missing transport or invalid string sessionId.
 * @public
 */
export function agentCoreSource(options: AgentCoreSourceOptions): CanonicalEventSource {
  const transport = options.transport as AgentCoreTransport | undefined;
  if (transport === undefined || typeof transport.invoke !== "function") {
    throw new AdapterConfigurationError("agentCoreSource requires a transport.");
  }
  if (typeof options.sessionId === "string") {
    assertValidSessionId(options.sessionId);
  }
  const maxAttempts = assertPositiveInteger(options.retry?.maxAttempts ?? 1, "retry.maxAttempts");
  const baseDelayMs = assertPositiveInteger(options.retry?.baseDelayMs ?? 250, "retry.baseDelayMs");
  const maxFrameBytes = assertPositiveInteger(
    options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES,
    "maxFrameBytes",
  );
  return {
    run(input: CanonicalRunInput, context: RunContext): AsyncIterable<CanonicalEvent> {
      return runSource({ options, maxAttempts, baseDelayMs, maxFrameBytes }, input, context);
    },
  };
}
