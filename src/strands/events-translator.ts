/**
 * The Strands dialect translator state machine (SPEC §5.2): routes
 * Strands stream events to the block tracker, tool-event handler, and
 * step manager, and settles exactly one terminal event.
 *
 * @packageDocumentation
 */

import { serializeError } from "../core/errors.js";
import {
  CANONICAL_PROTOCOL_VERSION,
  type CanonicalEvent,
  type CanonicalFinishReason,
} from "../core/events.js";
import { defaultGenerateId } from "../core/ids.js";
import { DEFAULT_MAX_TOOL_INPUT_BYTES } from "../core/limits.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { DocumentRegistryEntry } from "../core/documents.js";
import { stampDraft, type CanonicalEventDraft } from "./draft.js";
import { BlockTracker } from "./events-blocks.js";
import { ToolEventHandler } from "./events-tools.js";
import { isRecord, isStrandsStreamEvent } from "./guards.js";
import { ModelEventHandler } from "./model-events.js";
import { StepManager } from "./steps.js";
import {
  buildStrandsEventHandlers,
  type StrandsEventHandler,
  type StrandsEventRecord,
} from "./translator-handlers.js";
import { TranslatorTerminal } from "./events-translator-terminal.js";

/**
 * Options for the dialect translator (shared with
 * `strandsEventsToCanonical`).
 *
 * @public
 */
export type StrandsToCanonicalOptions = {
  /** Run id stamped on every event. Defaults to a generated id. */
  readonly runId?: string | undefined;
  /** Message id carried on `run-started`, when known. */
  readonly messageId?: string | undefined;
  /** Warning sink for lossy translation conversions. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Registry resolving document citation indexes to document sources. */
  readonly documents?: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
  /** Byte cap for streamed and assembled tool input. Default 1,048,576. */
  readonly maxToolInputBytes?: number | undefined;
  /** Show the synthetic `strands_structured_output` tool. Default false. */
  readonly showStructuredOutputTool?: boolean | undefined;
  /** Aborting settles the run as `run-aborted`. */
  readonly signal?: AbortSignal | undefined;
};

const CONTENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "text-delta",
  "reasoning-delta",
  "tool-input-start",
  "tool-input-available",
  "tool-output-available",
  "source",
  "file",
  "data",
]);

/** The Strands → canonical translator for one run. @internal */
export class StrandsDialectTranslator {
  readonly #runId: string;
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #blocks: BlockTracker;
  readonly #toolEvents: ToolEventHandler;
  readonly #steps: StepManager;
  readonly #handlers: Readonly<Record<string, StrandsEventHandler>>;
  readonly #modelEvents: ModelEventHandler;
  #sequence = 0;
  #outbox: CanonicalEvent[] = [];
  #terminal = false;
  #handlerError: unknown;
  readonly #settler: TranslatorTerminal;

  /** @param options - Run id, warning sink, and dialect options. */
  constructor(options: StrandsToCanonicalOptions) {
    this.#runId = options.runId ?? defaultGenerateId();
    this.#onWarning = options.onWarning;
    this.#blocks = new BlockTracker({
      emit: (draft) => {
        this.#emit(draft);
      },
      onWarning: options.onWarning,
      documents: options.documents,
      maxToolInputBytes: options.maxToolInputBytes ?? DEFAULT_MAX_TOOL_INPUT_BYTES,
      showStructuredOutputTool: options.showStructuredOutputTool ?? false,
    });
    this.#steps = new StepManager((draft) => {
      this.#emit(draft);
    });
    this.#toolEvents = new ToolEventHandler({
      emit: (draft) => {
        this.#emit(draft);
      },
      onWarning: options.onWarning,
      blocks: this.#blocks,
      onStructuredOutput: (value) => {
        this.#settler.setStructuredOutput(value);
      },
      emitRaw: (payload, message) => {
        this.#emitRaw(payload, message);
      },
    });
    this.#settler = new TranslatorTerminal({
      blocks: this.#blocks,
      steps: this.#steps,
      toolEvents: this.#toolEvents,
      emit: (draft) => {
        this.#emit(draft);
      },
      warn: (code, message, eventType) => {
        this.#warn(code, message, eventType);
      },
      emitRunError: (error) => {
        this.#emitRunError(error);
      },
      emitAborted: () => {
        this.#emitAborted();
      },
      emitFinished: (finishReason) => {
        this.#emitFinished(finishReason);
      },
      drain: () => this.#drain(),
    });
    this.#modelEvents = new ModelEventHandler({
      emit: (draft) => {
        this.#emit(draft);
      },
      onWarning: options.onWarning,
      blocks: this.#blocks,
      steps: this.#steps,
      emitRaw: (payload, message) => {
        this.#emitRaw(payload, message);
      },
      onModelCallFailed: (closedStartedText, error) => {
        this.#settler.recordStepFailure(closedStartedText, error);
      },
      flushPendingStepFailure: () => {
        this.#settler.flushPendingStepFailure(true);
      },
    });
    this.#handlers = buildStrandsEventHandlers({
      blocks: this.#blocks,
      steps: this.#steps,
      toolEvents: this.#toolEvents,
      modelEvents: this.#modelEvents,
      flushPendingStepFailure: () => {
        this.#settler.flushPendingStepFailure(true);
      },
      agentResult: (result) => {
        this.#settler.agentResult(result);
      },
    });
  }

  /** Whether the terminal event has been emitted. */
  get terminal(): boolean {
    return this.#terminal;
  }

  /**
   * Takes a handler error recorded during {@link push}, if any. The
   * drafted events from the failing push were already returned, so no
   * drafted output is lost (QA2-D49).
   *
   * @returns The recorded handler error, or undefined.
   */
  takeHandlerError(): unknown {
    const error = this.#handlerError;
    this.#handlerError = undefined;
    return error;
  }

  /** Emits `run-started`. */
  start(messageId: string | undefined): CanonicalEvent[] {
    this.#emit({
      type: "run-started",
      protocolVersion: CANONICAL_PROTOCOL_VERSION,
      ...(messageId === undefined ? {} : { messageId }),
    });
    return this.#drain();
  }

  /** Pushes one Strands event (with one-event lookahead). */
  push(event: unknown, next: unknown): CanonicalEvent[] {
    if (this.#terminal) {
      this.#warn(
        "event-after-terminal",
        "Strands event arrived after the run terminal; dropped.",
        isRecord(event) && typeof event["type"] === "string" ? event["type"] : "unknown",
      );
      return [];
    }
    try {
      this.#toolEvents.resolvePendingInterruptedResult(event);
      if (!isStrandsStreamEvent(event) || !isRecord(event)) {
        this.#emitRaw(event, "Unrecognized Strands stream event.");
        return this.#drain();
      }
      const record = event as StrandsEventRecord;
      const handler = Object.hasOwn(this.#handlers, record.type)
        ? this.#handlers[record.type]
        : undefined;
      if (handler === undefined) {
        this.#emitRaw(event, "Unrecognized Strands stream event.");
        return this.#drain();
      }
      handler(record, next);
    } catch (error) {
      this.#handlerError = error;
    }
    return this.#drain();
  }

  /** Settles the run after the input stream ends or throws. */
  finish(thrown: unknown, aborted: boolean): CanonicalEvent[] {
    if (this.#terminal) {
      return [];
    }
    return this.#settler.finish(thrown, aborted);
  }

  #emitRunError(error: Error): void {
    this.#terminal = true;
    const usage = this.#steps.runUsage();
    this.#emit({
      type: "run-error",
      error: serializeError(error),
      ...(usage === undefined ? {} : { usage }),
    });
  }

  #emit(draft: CanonicalEventDraft): void {
    if (
      draft.type !== "step-started" &&
      draft.type !== "step-finished" &&
      !draft.type.startsWith("run-")
    ) {
      this.#steps.flushPendingStart();
    }
    if (CONTENT_EVENT_TYPES.has(draft.type)) {
      this.#steps.markContentEmitted();
    }
    this.#outbox.push(stampDraft(draft, this.#runId, this.#sequence));
    this.#sequence += 1;
  }

  #drain(): CanonicalEvent[] {
    const events = this.#outbox;
    this.#outbox = [];
    return events;
  }

  #warn(code: AdapterWarning["code"], message: string, eventType?: string): void {
    this.#onWarning?.(makeWarning(code, message, eventType));
  }

  #emitRaw(payload: unknown, message: string): void {
    this.#warn("unknown-event", message, "raw");
    this.#emit({ type: "raw", dialect: "strands", payload });
  }

  #emitFinished(finishReason: CanonicalFinishReason): void {
    this.#terminal = true;
    const usage = this.#steps.runUsage();
    this.#emit({
      type: "run-finished",
      finishReason,
      ...(usage === undefined ? {} : { usage }),
    });
  }

  #emitAborted(): void {
    this.#terminal = true;
    const usage = this.#steps.runUsage();
    this.#emit({ type: "run-aborted", ...(usage === undefined ? {} : { usage }) });
  }
}
