/**
 * Model-stream event handling for the Strands dialect (SPEC §5.2):
 * message/block lifecycle, usage capture, redaction, and the retry
 * transition on failed model calls.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { EmitDraft } from "./draft.js";
import type { BlockTracker } from "./events-blocks.js";
import { isRecord, parseStrandsUsage, readString } from "./guards.js";
import { parseStrandsMessage } from "./parse-blocks.js";
import type { StepManager } from "./steps.js";
import { normalizeStopReason } from "./stop-reason.js";

/**
 * A model-stream event record with the fields the dialect reads.
 *
 * @internal
 */
export type ModelEventRecord = {
  readonly type: string;
  readonly start?: unknown;
  readonly delta?: unknown;
  readonly usage?: unknown;
  readonly stopReason?: unknown;
  readonly inputRedaction?: unknown;
  readonly outputRedaction?: unknown;
};

/**
 * Options for {@link ModelEventHandler}.
 *
 * @internal
 */
export type ModelEventHandlerOptions = {
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly blocks: BlockTracker;
  readonly steps: StepManager;
  readonly emitRaw: (payload: unknown, message: string) => void;
  readonly onModelCallFailed: (closedStartedText: boolean, error: unknown) => void;
  /** Settles a pending step failure when a retry frames a new step. */
  readonly flushPendingStepFailure: () => void;
};

/**
 * Handles `modelStreamUpdateEvent` inners, `modelMessageEvent`, and
 * `afterModelCallEvent` for one run.
 *
 * @internal
 */
export class ModelEventHandler {
  readonly #emit: EmitDraft;
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #blocks: BlockTracker;
  readonly #steps: StepManager;
  readonly #emitRaw: (payload: unknown, message: string) => void;
  readonly #onModelCallFailed: (closedStartedText: boolean, error: unknown) => void;
  readonly #flushPendingStepFailure: () => void;
  readonly #handlers: Readonly<Record<string, (inner: ModelEventRecord) => void>>;

  /**
   * @param options - Emit sink, warning sink, trackers, and raw hook.
   */
  constructor(options: ModelEventHandlerOptions) {
    this.#emit = options.emit;
    this.#onWarning = options.onWarning;
    this.#blocks = options.blocks;
    this.#steps = options.steps;
    this.#emitRaw = options.emitRaw;
    this.#onModelCallFailed = options.onModelCallFailed;
    this.#flushPendingStepFailure = options.flushPendingStepFailure;
    this.#handlers = {
      modelMessageStartEvent: () => {
        // A retry that frames its step with message-start instead of
        // beforeModelCallEvent still closes the failed attempt first
        // (QA2-D49).
        this.#flushPendingStepFailure();
        this.#steps.ensureStep(this.#blocks.openTools().length);
        this.#steps.markModelCall();
        this.#blocks.beginMessage();
      },
      modelContentBlockStartEvent: (inner) => {
        this.#steps.ensureStep(this.#blocks.openTools().length);
        this.#steps.markModelCall();
        this.#blocks.blockStart(inner.start);
      },
      modelContentBlockDeltaEvent: (inner) => {
        this.#steps.ensureStep(this.#blocks.openTools().length);
        this.#steps.markModelCall();
        this.#blocks.blockDelta(inner.delta);
      },
      modelContentBlockStopEvent: () => {
        this.#blocks.blockStop();
      },
      modelMessageStopEvent: (inner) => {
        this.#messageStop(inner);
      },
      modelMetadataEvent: (inner) => {
        const usage = parseStrandsUsage(inner.usage);
        if (usage !== undefined) {
          this.#steps.recordUsage(usage);
        }
      },
      modelRedactionEvent: (inner) => {
        this.#redaction(inner);
      },
    };
  }

  /**
   * Handles one inner model stream event.
   *
   * @param inner - The raw inner event.
   */
  modelEvent(inner: unknown): void {
    if (!isRecord(inner)) {
      this.#emitRaw(inner, "Malformed model stream event.");
      return;
    }
    const type = readString(inner, "type");
    const handler =
      type !== undefined && Object.hasOwn(this.#handlers, type) ? this.#handlers[type] : undefined;
    if (handler === undefined) {
      this.#emitRaw(inner, `Unrecognized model stream event ${type ?? "unknown"}.`);
      return;
    }
    handler(inner as ModelEventRecord);
  }

  /**
   * Handles a `modelMessageEvent`: usage fallback plus step finish.
   * The event's `stopReason` (SDK 1.29 `ModelMessageEvent`) threads
   * into step finishing and length reconciliation (QA2-D35).
   *
   * @param rawMessage - The raw message payload.
   * @param rawStopReason - The event's stop reason, when present.
   */
  modelMessage(rawMessage: unknown, rawStopReason?: unknown): void {
    const parsed = parseStrandsMessage(rawMessage, this.#onWarning);
    if (parsed === undefined) {
      this.#emitRaw(rawMessage, "Malformed model message event.");
      return;
    }
    this.#steps.ensureStep(this.#blocks.openTools().length);
    this.#steps.markModelCall();
    const stopReason = typeof rawStopReason === "string" ? rawStopReason : undefined;
    if (stopReason !== undefined) {
      this.#steps.setStopReason(stopReason);
    }
    if (isRecord(rawMessage) && !this.#steps.hasUsage) {
      const metadata: unknown = rawMessage["metadata"];
      if (isRecord(metadata)) {
        const usage = parseStrandsUsage(metadata["usage"]);
        if (usage !== undefined) {
          this.#steps.recordUsage(usage);
        }
      }
    }
    const normalized = stopReason === undefined ? undefined : normalizeStopReason(stopReason);
    const lengthStop = normalized?.kind === "finished" && normalized.finishReason === "length";
    this.#blocks.messageBlocks(parsed.content, lengthStop);
    this.#steps.finishStep(this.#steps.stepFinishReason(this.#blocks.openTools().length));
  }

  /**
   * Handles an `afterModelCallEvent`: success finishes the step;
   * failure flushes open blocks and reports the failure, whose step
   * finish is deferred until a retry or terminal settles it.
   *
   * @param event - The raw event record.
   */
  afterModelCall(event: { readonly error?: unknown }): void {
    const hasError = event.error !== undefined && event.error !== null;
    if (!hasError) {
      if (this.#steps.hasOpenStep) {
        this.#blocks.flushPending(false);
        this.#steps.finishOpenStep(this.#blocks.openTools().length);
      }
      return;
    }
    const closedStartedText = this.#blocks.flushPending(false);
    this.#onModelCallFailed(closedStartedText, event.error);
  }

  #messageStop(inner: ModelEventRecord): void {
    const stopReason = typeof inner.stopReason === "string" ? inner.stopReason : undefined;
    if (stopReason !== undefined) {
      this.#steps.setStopReason(stopReason);
    }
    let lengthStop = false;
    if (stopReason !== undefined) {
      const normalized = normalizeStopReason(stopReason);
      lengthStop = normalized.kind === "finished" && normalized.finishReason === "length";
    }
    this.#blocks.messageStop(lengthStop);
  }

  #redaction(inner: ModelEventRecord): void {
    if (isRecord(inner.inputRedaction)) {
      this.#onWarning?.(
        makeWarning(
          "input-redacted",
          "The provider redacted input content.",
          "modelRedactionEvent",
        ),
      );
    }
    const outputRedaction: unknown = inner.outputRedaction;
    if (isRecord(outputRedaction)) {
      const replaceContent = readString(outputRedaction, "replaceContent");
      const redactedContent = readString(outputRedaction, "redactedContent");
      const data: Record<string, JsonValue> = {};
      if (replaceContent !== undefined) {
        data["replaceContent"] = replaceContent;
      }
      if (redactedContent !== undefined) {
        data["redactedContent"] = redactedContent;
      }
      this.#emit({ type: "data", name: "strands-redaction", data, transient: true });
      this.#onWarning?.(
        makeWarning("output-redacted", "The provider redacted output content.", "data"),
      );
    }
  }
}
