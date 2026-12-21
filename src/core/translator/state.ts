/**
 * Translator state (SPEC §5.5).
 *
 * The translator is a pure transition core: `transition(state, event, emit)`
 * returns the next state plus ordered outputs. State is explicit data —
 * open-block registries, per-call tool lifecycle, step/run phase — so
 * pairing invariants are enforced by construction and tested without I/O.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent, TokenUsage } from "../events.js";
import { DEFAULT_MAX_TOOL_INPUT_BYTES } from "../limits.js";
import type { JsonValue } from "../messages.js";
import type { AdapterWarning } from "../warnings.js";

/**
 * Options controlling translator repair behavior (SPEC §5.2, §9.4).
 *
 * @public
 */
export type TranslatorOptions = {
  /**
   * `repair` (default) synthesizes missing framing and warns; `fail`
   * converts pairing violations into a run error.
   */
  readonly onProtocolViolation?: "repair" | "fail" | undefined;
  /**
   * Byte cap for accumulated partial tool-input JSON (default 1 MiB).
   * Fragments beyond the cap produce a tool-input error.
   */
  readonly maxToolInputBytes?: number | undefined;
  /**
   * Names of tools the client executes. Used to resolve `providerExecuted`
   * when the dialect did not state it: a call whose name is not a client
   * tool is provider-executed.
   */
  readonly clientTools?: readonly string[] | undefined;
};

/**
 * A repaired canonical event ready for output mapping. Intents are canonical
 * events whose block/tool ids have been resolved to output ids (collision
 * suffixes applied) and whose framing has been repaired, so every intent
 * stream satisfies the pairing invariants by construction.
 *
 * @public
 */
export type TranslatorIntent = CanonicalEvent;

/**
 * One emitter call's result: the outputs to forward (in order) and the
 * warnings raised while mapping (ADR-031). Warnings are values on the
 * transition result — there is no side-channel warning callback.
 *
 * @beta
 */
export type ChunkEmitterResult<Output> = {
  /** Outputs to forward, in order. */
  readonly outputs: readonly Output[];
  /** Warnings raised while mapping the intent. */
  readonly warnings: readonly AdapterWarning[];
};

/**
 * Maps one repaired intent to zero or more outputs (chunks, in the AI SDK
 * edge) plus any warnings the mapping raises (source dedup, data-name
 * validation, descriptor mapping — SPEC §5.6). Returning `undefined`
 * means "no outputs, no warnings" (e.g. `raw` intents drop silently).
 *
 * Contract (SPEC §5.5): intents satisfy the §3.4 pairing invariants, so
 * the emitter may assume start-before-delta and first-terminal-wins.
 * The emitter is exhaustive over the union, total, and non-throwing for
 * well-formed intents; if it does throw, the driver settles the run as
 * `run-error` rather than letting the throw escape. Emitter instances
 * are per-run (factory-created) and may hold closure state such as a
 * source-dedup set; they are never shared across runs. Core owns
 * `providerExecuted` resolution (ADR-041): genuine starts lock it,
 * repair-synthesized starts omit it (unresolved), and the
 * `tool-input-available` intent carries the resolved value — the
 * emitter forwards intent values verbatim, never re-resolving them.
 *
 * @beta
 */
export type ChunkEmitter<Output> = (
  intent: TranslatorIntent,
) => ChunkEmitterResult<Output> | undefined;

/**
 * Lifecycle of one text block in the translator.
 *
 * @beta
 */
export type TextBlockState = {
  /** `open` while the block accepts deltas, `closed` after its end. */
  readonly status: "open" | "closed";
  /** Resolved output id (collision-suffixed when needed). */
  readonly chunkId: string;
  /** True once a start intent has been emitted (first non-empty delta). */
  readonly emitted: boolean;
};

/**
 * Lifecycle of one reasoning block in the translator.
 *
 * @beta
 */
export type ReasoningBlockState = {
  /** `open` while the block accepts deltas, `closed` after its end. */
  readonly status: "open" | "closed";
  /** Resolved output id (collision-suffixed when needed). */
  readonly chunkId: string;
  /** True once a start intent has been emitted for this block. */
  readonly emitted: boolean;
};

/**
 * Tool-call lifecycle phases.
 *
 * @beta
 */
export type ToolCallStatus =
  | "input-streaming"
  | "input-available"
  | "approval-requested"
  | "output-available"
  | "output-error"
  | "output-denied"
  | "input-error";

/**
 * Lifecycle of one tool call in the translator.
 *
 * @beta
 */
export type ToolCallState = {
  /** Current lifecycle phase of the tool call. */
  readonly status: ToolCallStatus;
  /** Resolved output id (collision-suffixed when needed). */
  readonly chunkId: string;
  /** Name of the invoked tool. */
  readonly toolName: string;
  /** Accumulated partial input JSON text (input-streaming phase). */
  readonly inputText: string;
  /** Accumulated input byte length, for the input cap. */
  readonly inputBytes: number;
  /** Authoritative input once available (for reconciliation checks). */
  readonly input: JsonValue | undefined;
  /**
   * Provider-executed flag (ADR-041): locked at a genuine input start;
   * `undefined` while unresolved on a repair-synthesized start, resolved
   * at `tool-input-available` from the event's real tool name/value.
   */
  readonly providerExecuted: boolean | undefined;
  /** True once `providerExecuted` is locked and immutable. */
  readonly providerExecutedLocked: boolean;
};

/**
 * Run phase of the translator.
 *
 * @beta
 */
export type TranslatorPhase = "idle" | "running" | "finished" | "error" | "aborted";

/**
 * A `step-finished(tool-calls)` intent held back under ADR-033 UI step
 * deferral: canonical steps are model calls, so the canonical finish
 * precedes tool execution, but the UI `finish-step` must follow the
 * step's tool outputs. The stored finish (step id, reason, usage) is
 * emitted once the step's pending tool calls settle, or flushed by the
 * next step start / terminal event.
 *
 * @beta
 */
export type DeferredStepFinish = {
  /** Id of the step whose finish is held back. */
  readonly stepId: string;
  /** Finish reason of the held-back step finish; always `tool-calls`. */
  readonly finishReason: "tool-calls";
  /** Token usage of the held-back step, when reported. */
  readonly usage?: TokenUsage | undefined;
};

/**
 * Complete translator state. Immutable by convention: transitions return a
 * new state (maps are cloned on write).
 *
 * @beta
 */
export type TranslatorState = {
  /** Run phase: `idle` before `run-started`, then `running`, then a terminal phase. */
  readonly phase: TranslatorPhase;
  /** Id of the current run; `undefined` before `run-started`. */
  readonly runId: string | undefined;
  /** Sequence of the last event seen (`-1` before any event). */
  readonly lastSequence: number;
  /** True while a step is open (started, not yet finished). */
  readonly stepOpen: boolean;
  /** Number of steps started so far. */
  readonly stepCounter: number;
  /** Id of the open step; `undefined` when no step is open. */
  readonly currentStepId: string | undefined;
  /**
   * Resolved ids of tool calls that reached `tool-input-available` in
   * the current step and have not settled (output/error/denied/input
   * error). Drives ADR-033 deferral of `step-finished(tool-calls)`.
   */
  readonly pendingToolCallIds: ReadonlySet<string>;
  /** Stored step finish awaiting its pending tool calls (ADR-033). */
  readonly deferredStepFinish: DeferredStepFinish | undefined;
  /** Lifecycle state of text blocks by canonical block id. */
  readonly textBlocks: ReadonlyMap<string, TextBlockState>;
  /** Lifecycle state of reasoning blocks by canonical block id. */
  readonly reasoningBlocks: ReadonlyMap<string, ReasoningBlockState>;
  /** Lifecycle state of tool calls by canonical tool call id. */
  readonly toolCalls: ReadonlyMap<string, ToolCallState>;
  /** Canonical text block id → resolved output id (latest generation). */
  readonly textIdAliases: ReadonlyMap<string, string>;
  /** Canonical reasoning block id → resolved output id (latest generation). */
  readonly reasoningIdAliases: ReadonlyMap<string, string>;
  /** Canonical tool call id → resolved output id (latest generation). */
  readonly toolIdAliases: ReadonlyMap<string, string>;
  /** Output ids already used by text/reasoning blocks (shared namespace). */
  readonly usedChunkIds: ReadonlySet<string>;
};

/**
 * Creates the initial translator state.
 *
 * @returns Fresh state in the `idle` phase.
 * @beta
 */
export function createTranslatorState(): TranslatorState {
  return {
    phase: "idle",
    runId: undefined,
    // -1: no event seen yet, so the first synthetic sequence is 0.
    lastSequence: -1,
    stepOpen: false,
    stepCounter: 0,
    currentStepId: undefined,
    pendingToolCallIds: new Set(),
    deferredStepFinish: undefined,
    textBlocks: new Map(),
    reasoningBlocks: new Map(),
    toolCalls: new Map(),
    textIdAliases: new Map(),
    reasoningIdAliases: new Map(),
    toolIdAliases: new Map(),
    usedChunkIds: new Set(),
  };
}

export { DEFAULT_MAX_TOOL_INPUT_BYTES } from "../limits.js";

/**
 * Resolves effective translator options with defaults applied.
 *
 * @param options - Caller options.
 * @returns Options with every field resolved.
 * @internal
 */
export type ResolvedTranslatorOptions = {
  readonly onProtocolViolation: "repair" | "fail";
  readonly maxToolInputBytes: number;
  readonly clientTools: ReadonlySet<string>;
};

/**
 * Resolves translator options with defaults.
 *
 * @param options - Caller options.
 * @returns Resolved options.
 * @internal
 */
export function resolveTranslatorOptions(options?: TranslatorOptions): ResolvedTranslatorOptions {
  return {
    onProtocolViolation: options?.onProtocolViolation ?? "repair",
    maxToolInputBytes: options?.maxToolInputBytes ?? DEFAULT_MAX_TOOL_INPUT_BYTES,
    clientTools: new Set(options?.clientTools ?? []),
  };
}
