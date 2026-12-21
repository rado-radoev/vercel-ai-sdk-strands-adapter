/**
 * Canonical intent → `UIMessageChunk` emitter (SPEC §5.6; ADR-031).
 *
 * Implements the ARCH-CONSULT-E1 `ChunkEmitterResult` contract: intents
 * from the core translator already satisfy the pairing invariants, and
 * this emitter is exhaustive, total, and non-throwing — consumer
 * callbacks (`formatError`, `messageMetadata`, `resolveFileUrl`,
 * `generateId`) are invoked defensively so nothing throws across the
 * stream boundary. `providerExecuted` is forwarded verbatim from
 * intents (ADR-041: repair starts omit it, the available intent
 * carries the resolved value); `raw` intents drop silently (the ingress
 * `unknown-event` warning is the recorded one).
 *
 * Integration seam (ADR-031): core's `ChunkEmitter` type in this worktree
 * is pre-ruling; `canonicalToUIMessageChunks` adapts this emitter's
 * result to the pre-ruling signature and forwards warnings in
 * tracker-then-emitter order. After E2's fix #2 lands, the adapter
 * lambda collapses to a direct pass-through.
 *
 * @packageDocumentation
 */

import type { FinishReason, UIMessage } from "ai";

import type { AdapterError } from "../core/errors.js";
import type { CanonicalEvent, CanonicalEventType } from "../core/events.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import { defaultGenerateId } from "../core/ids.js";
import { DEFAULT_MAX_FILE_BYTES } from "../core/limits.js";
import type { CanonicalFile } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { startChunk, type UiChunk } from "./chunk-builders.js";
import {
  emitContentIntent,
  emitFramingIntent,
  emitTextIntent,
  lifecycle,
  type EmitterContext,
  type EmitterSink,
} from "./chunk-emitter-handlers.js";
import { emitTerminalIntent } from "./chunk-emitter-terminal.js";
import { emitApprovalIntent } from "./chunk-emitter-approval.js";
import { emitToolInputIntent, emitToolOutputIntent } from "./chunk-emitter-tools.js";
import { deserializeAdapterError } from "./deserialize-error.js";

/**
 * Infers a UI message's metadata type. Declared locally because the
 * `ai@7` entry point does not re-export its internal
 * `InferUIMessageMetadata` helper.
 *
 * @public
 */
export type InferUIMessageMetadata<T extends UIMessage> =
  T extends UIMessage<infer M> ? M : unknown;

/**
 * Result of mapping one intent to chunks (ADR-031): the chunks to emit
 * plus any warnings raised while mapping. `undefined` from the emitter
 * means the intent has no chunk representation and raised no warning.
 *
 * @beta
 */
export type ChunkEmitterResult<Output> = {
  /** Chunks to emit, in order. */
  readonly outputs: readonly Output[];
  /** Warnings raised while mapping the intent. */
  readonly warnings: readonly AdapterWarning[];
};

/**
 * Options for {@link canonicalToUIMessageChunks} (SPEC §5.6).
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 names the generic UI_MESSAGE (AI SDK convention)
export type CanonicalToChunkOptions<UI_MESSAGE extends UIMessage = UIMessage> = {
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
  /** Id generator for block and message ids; defaults to a random UUID generator. */
  readonly generateId?: (() => string) | undefined;
  /** Formats the client-visible error text from a failure; defaults to a masked message. */
  readonly formatError?: ((error: AdapterError) => string) | undefined;
  /** Redact tool error text before it reaches the client. */
  readonly redactToolErrors?: boolean | undefined;
  /**
   * Resolves an out-of-band file location to a fetchable URL; return `undefined` when unresolvable.
   */
  readonly resolveFileUrl?: ((file: CanonicalFile) => string | undefined) | undefined;
  /**
   * Computes UI message metadata from the `run-started` and terminal events; the value rides the
   * stream's start/finish chunks.
   */
  readonly messageMetadata?:
    ((event: CanonicalEvent) => InferUIMessageMetadata<UI_MESSAGE> | undefined) | undefined;
  /** Warning sink for lossy chunk-mapping conversions. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Translator repair policy passthrough (SPEC §5.5). */
  readonly onProtocolViolation?: "repair" | "fail" | undefined;
  /** Partial tool-input byte cap passthrough (SPEC §9.4). */
  readonly maxToolInputBytes?: number | undefined;
  /** Run abort signal; checked before each upstream pull. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Continuation message id: when set, `start.messageId` uses it ahead of
   * `run-started.messageId` (route-handler continuation semantics, §7.3).
   */
  readonly messageId?: string | undefined;
  /** Outbound file byte cap; over-cap files degrade (SPEC §4.6). */
  readonly maxFileBytes?: number | undefined;
  /** Observes repaired intents (accumulation input, ADR-031). */
  readonly onIntent?: ((intent: TranslatorIntent) => void) | undefined;
  /**
   * Additive: finish reason emitted for interrupted terminals (aborts,
   * approval pauses). Defaults to a one-time probe of the installed
   * AI SDK chunk schema (`"interrupted"` on v7, `"other"` on v6,
   * whose schema rejects `"interrupted"`); set explicitly to pin it.
   */
  readonly interruptedFinishReason?: FinishReason | undefined;
};

const KNOWN_FINISH_REASONS: ReadonlySet<string> = new Set([
  "stop",
  "length",
  "content-filter",
  "tool-calls",
  "error",
  "other",
]);

/**
 * Normalizes a canonical finish reason to the subset-safe AI SDK
 * `FinishReason` union shared by AI SDK v6 and v7; unknown reasons —
 * and `"interrupted"`, which v6 rejects (ADR-032) — become `"other"`. The
 * chunk pipeline emits the capability-probed interrupted value through
 * `interruptedFinishReason`, not through this helper (SPEC §5.6).
 *
 * @param reason - The canonical finish reason string.
 * @returns The AI SDK finish reason.
 * @public
 */
export function normalizeFinishReason(reason: string): FinishReason {
  return KNOWN_FINISH_REASONS.has(reason) ? (reason as FinishReason) : "other";
}

const MASKED_ERROR_TEXT = "An error occurred.";

function makeSafeGenerateId(generateId: (() => string) | undefined): () => string {
  return () => {
    try {
      return generateId?.() ?? defaultGenerateId();
    } catch {
      return defaultGenerateId();
    }
  };
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function makeSafeMessageMetadata<UI_MESSAGE extends UIMessage>(
  messageMetadata: CanonicalToChunkOptions<UI_MESSAGE>["messageMetadata"],
): (intent: TranslatorIntent) => unknown {
  return (intent) => {
    try {
      return messageMetadata?.(intent);
    } catch {
      return undefined;
    }
  };
}

function makeSafeFormatError(
  formatError: ((error: AdapterError) => string) | undefined,
): (intent: Extract<TranslatorIntent, { type: "run-error" }>) => string {
  return (intent) => {
    if (formatError === undefined) {
      return MASKED_ERROR_TEXT;
    }
    try {
      return formatError(deserializeAdapterError(intent.error));
    } catch {
      return MASKED_ERROR_TEXT;
    }
  };
}

type EmitterFlags = Pick<
  EmitterContext,
  | "sendReasoning"
  | "sendSources"
  | "sendUsage"
  | "sendLifecycleData"
  | "redactToolErrors"
  | "staticTools"
  | "maxFileBytes"
>;

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function resolveSendFlags<UI_MESSAGE extends UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): Pick<EmitterFlags, "sendReasoning" | "sendSources" | "sendUsage" | "sendLifecycleData"> {
  return {
    sendReasoning: options?.sendReasoning ?? true,
    sendSources: options?.sendSources ?? true,
    sendUsage: options?.sendUsage ?? false,
    sendLifecycleData: options?.sendLifecycleData ?? false,
  };
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function resolveToolFlags<UI_MESSAGE extends UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): Pick<EmitterFlags, "redactToolErrors" | "staticTools" | "maxFileBytes"> {
  return {
    redactToolErrors: options?.redactToolErrors ?? false,
    staticTools: new Set(options?.staticTools ?? []),
    maxFileBytes: options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
  };
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function resolveEmitterFlags<UI_MESSAGE extends UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): EmitterFlags {
  return { ...resolveSendFlags(options), ...resolveToolFlags(options) };
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function createContext<UI_MESSAGE extends UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): EmitterContext {
  return {
    state: {
      started: false,
      pendingStart: [],
      stepsEmitted: 0,
      stepOpen: false,
      reasoningStarts: new Set(),
      sourceIds: new Set(),
      tools: new Map(),
    },
    ...resolveEmitterFlags(options),
    // Subset-safe default; canonicalToUIMessageChunks resolves the
    // installed-schema probe before creating the emitter.
    interruptedFinishReason: options?.interruptedFinishReason ?? "other",
    messageId: options?.messageId,
    safeGenerateId: makeSafeGenerateId(options?.generateId),
    safeMessageMetadata: makeSafeMessageMetadata(options?.messageMetadata),
    safeFormatError: makeSafeFormatError(options?.formatError),
    resolveFileUrl: options?.resolveFileUrl,
    signal: options?.signal,
  };
}

type IntentHandler<K extends CanonicalEventType> = (
  intent: Extract<TranslatorIntent, { type: K }>,
  context: EmitterContext,
  sink: EmitterSink,
) => void;

const HANDLER_RECORD: { readonly [K in CanonicalEventType]: IntentHandler<K> } = {
  "run-started": emitFramingIntent,
  "step-started": emitFramingIntent,
  "step-finished": emitFramingIntent,
  "text-start": emitTextIntent,
  "text-delta": emitTextIntent,
  "text-end": emitTextIntent,
  "reasoning-start": emitTextIntent,
  "reasoning-delta": emitTextIntent,
  "reasoning-end": emitTextIntent,
  "tool-input-start": emitToolInputIntent,
  "tool-input-delta": emitToolInputIntent,
  "tool-input-available": emitToolInputIntent,
  "tool-input-error": emitToolInputIntent,
  "tool-output-available": emitToolOutputIntent,
  "tool-output-error": emitToolOutputIntent,
  "tool-output-denied": emitToolOutputIntent,
  "tool-progress": emitToolOutputIntent,
  "tool-approval-requested": emitApprovalIntent,
  "tool-approval-responded": emitApprovalIntent,
  "interrupt-requested": emitApprovalIntent,
  source: emitContentIntent,
  file: emitContentIntent,
  data: emitContentIntent,
  "run-finished": (intent, context, sink) => {
    emitTerminalIntent(intent, context, sink, normalizeFinishReason);
  },
  "run-error": (intent, context, sink) => {
    emitTerminalIntent(intent, context, sink, normalizeFinishReason);
  },
  "run-aborted": (intent, context, sink) => {
    emitTerminalIntent(intent, context, sink, normalizeFinishReason);
  },
  raw: () => undefined,
};

// Map dispatch (QA2-D52): an intent type outside the known union — a
// newer dialect variant reaching the emitter directly — resolves to no
// handler instead of a prototype-shaped record lookup.
const HANDLERS: ReadonlyMap<string, IntentHandler<CanonicalEventType>> = new Map(
  Object.entries(HANDLER_RECORD) as [string, IntentHandler<CanonicalEventType>][],
);

/**
 * Flushes the held `start` framing before the first non-`run-started`
 * intent (ADR-041.4): `start` is always emitted, including before
 * pre-content terminals, and terminal data chunks follow it. When a
 * stream reaches content or a terminal without `run-started`, the
 * start framing is synthesized so the chunk stream is always framed.
 */
function ensureStarted(intent: TranslatorIntent, context: EmitterContext, sink: EmitterSink): void {
  const { state } = context;
  if (state.pendingStart.length > 0) {
    sink.outputs.push(...state.pendingStart);
    state.pendingStart = [];
    return;
  }
  if (state.started) {
    return;
  }
  state.started = true;
  // Loud repair (QA2-D47): a synthesized start is a protocol repair,
  // never a silent framing invention.
  sink.warnings.push(
    makeWarning(
      "repair-synthesized-start",
      "Chunk stream reached content without run-started; start framing synthesized.",
    ),
  );
  const messageId = context.messageId ?? context.safeGenerateId();
  sink.outputs.push(startChunk(messageId, context.safeMessageMetadata(intent)));
  if (context.sendLifecycleData) {
    sink.outputs.push(lifecycle({ event: "run-started", runId: intent.runId }));
  }
}

function dispatch(intent: TranslatorIntent, context: EmitterContext, sink: EmitterSink): void {
  // Map dispatch (QA2-D52): an intent type outside the known union — a
  // newer dialect variant reaching the emitter directly — resolves to
  // no handler instead of a prototype-shaped record lookup. Unknown
  // intents warn and drop without triggering framing synthesis
  // (QA2-D11).
  const handler = HANDLERS.get(intent.type);
  if (handler === undefined) {
    sink.warnings.push(
      makeWarning(
        "unknown-event",
        `Unknown canonical intent type "${intent.type}" dropped at the chunk edge.`,
      ),
    );
    return;
  }
  if (intent.type !== "run-started") {
    ensureStarted(intent, context, sink);
  }
  handler(intent, context, sink);
}

/**
 * Creates a per-run chunk emitter implementing the ADR-031 contract.
 *
 * @param options - Chunk emission options.
 * @returns The emitter function.
 * @beta
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
export function createChunkEmitter<UI_MESSAGE extends UIMessage = UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): (intent: TranslatorIntent) => ChunkEmitterResult<UiChunk> | undefined {
  const context = createContext(options);
  return (intent) => {
    const sink: EmitterSink = { outputs: [], warnings: [] };
    dispatch(intent, context, sink);
    if (sink.outputs.length === 0 && sink.warnings.length === 0) {
      return undefined;
    }
    return { outputs: sink.outputs, warnings: sink.warnings };
  };
}
