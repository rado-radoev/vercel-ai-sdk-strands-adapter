/**
 * Terminal settlement for the Strands dialect translator (SPEC §5.2,
 * ADR-042): EOF without terminal evidence is truncation, a pending
 * model-step failure settles as a classified run error, and thrown
 * failures settle by shape. Exactly one terminal event is emitted.
 *
 * @packageDocumentation
 */

import { isCausedByAbort } from "../core/abort.js";
import { UpstreamProtocolError } from "../core/errors.js";
import type { CanonicalEvent, CanonicalFinishReason } from "../core/events.js";
import type { JsonValue } from "../core/messages.js";
import type { AdapterWarning } from "../core/warnings.js";
import type { EmitDraft } from "./draft.js";
import type { BlockTracker } from "./events-blocks.js";
import type { ToolEventHandler } from "./events-tools.js";
import { checkpointDraftOf, parseStrandsAgentResult, parseStrandsMessage } from "./parse-blocks.js";
import type { StepManager } from "./steps.js";
import { normalizeStopReason } from "./stop-reason.js";
import {
  classifyThrown,
  isInterruptShaped,
  isMaxTokensShaped,
  maxTokensPartialMessage,
} from "./throw-classify.js";

/**
 * Collaborators the terminal settler drives.
 *
 * @internal
 */
export type TranslatorTerminalDeps = {
  readonly blocks: BlockTracker;
  readonly steps: StepManager;
  readonly toolEvents: ToolEventHandler;
  readonly emit: EmitDraft;
  readonly warn: (code: AdapterWarning["code"], message: string, eventType?: string) => void;
  readonly emitRunError: (error: Error) => void;
  readonly emitAborted: () => void;
  readonly emitFinished: (finishReason: CanonicalFinishReason) => void;
  readonly drain: () => CanonicalEvent[];
};

type PendingStepFailure = {
  emittedContent: boolean;
  closedStartedText: boolean;
  error: unknown;
};

/**
 * Owns run-terminal state: pending step failures, structured
 * output, and whether a well-formed `agentResultEvent` arrived.
 *
 * @internal
 */
export class TranslatorTerminal {
  readonly #deps: TranslatorTerminalDeps;
  #sawAgentResult = false;
  #structuredOutput: JsonValue | undefined;
  #pendingStepFailure: PendingStepFailure | undefined;

  /**
   * @param deps - The translator's collaborators.
   */
  constructor(deps: TranslatorTerminalDeps) {
    this.#deps = deps;
  }

  /**
   * Records a model-call failure whose step finish is deferred
   * until a retry or terminal settles it.
   *
   * @param closedStartedText - Whether the failure closed started text.
   * @param error - The model-call failure.
   */
  recordStepFailure(closedStartedText: boolean, error: unknown): void {
    this.#pendingStepFailure = {
      emittedContent: this.#deps.steps.stepEmittedContent,
      closedStartedText,
      error,
    };
  }

  /**
   * Records captured structured output for terminal emission.
   *
   * @param value - The structured-output value.
   */
  setStructuredOutput(value: JsonValue): void {
    this.#structuredOutput = value;
  }

  /**
   * Closes a pending failed step when a retry restarts it; the
   * restream warning fires only on an actual restart (QA2-D37).
   *
   * @param restarting - True when a new attempt is starting.
   */
  flushPendingStepFailure(restarting: boolean): void {
    const pending = this.#pendingStepFailure;
    if (pending === undefined) {
      return;
    }
    this.#pendingStepFailure = undefined;
    this.#deps.steps.failCurrentStep();
    if (restarting && pending.emittedContent) {
      this.#deps.warn(
        "model-retry-restream",
        "A model attempt failed after emitting content; the retry restreams in a new step and prior content is not retracted.",
        "step-finished",
      );
    }
  }

  /**
   * Handles an `agentResultEvent`: malformed terminals are protocol
   * failures, never clean finishes (QA2-D49).
   *
   * @param rawResult - The raw result payload.
   */
  agentResult(rawResult: unknown): void {
    const result = parseStrandsAgentResult(rawResult);
    if (result === undefined) {
      this.#deps.blocks.flushPending(true);
      this.#deps.emitRunError(new UpstreamProtocolError("Malformed agent result event."));
      return;
    }
    this.#sawAgentResult = true;
    if (result.structuredOutput !== undefined) {
      this.#structuredOutput = result.structuredOutput;
    }
    const normalized = normalizeStopReason(result.stopReason);
    if (normalized.kind === "aborted") {
      this.#deps.blocks.flushPending(true);
      this.#deps.emitAborted();
      return;
    }
    const lengthStop = normalized.kind === "finished" && normalized.finishReason === "length";
    this.#deps.blocks.flushPending(false, lengthStop);
    this.#deps.toolEvents.flushPendingInterruptedResult();
    this.#discardPendingStepFailure(false);
    const finishReason = normalized.kind === "finished" ? normalized.finishReason : "interrupted";
    this.#deps.steps.setStopReason(result.stopReason);
    this.#deps.steps.finishOpenStep(this.#deps.blocks.openTools().length);
    if (this.#deps.steps.stepCount === 0) {
      this.#deps.steps.beginStep(0);
      this.#deps.steps.finishStep(finishReason);
    }
    this.#emitStructuredOutput();
    const checkpoint = checkpointDraftOf(result.stopReason, rawResult);
    if (checkpoint === "malformed") {
      this.#deps.warn("unknown-event", "Checkpoint payload is not a JSON object; dropped.", "data");
    } else if (checkpoint !== undefined) {
      this.#deps.emit(checkpoint);
    }
    this.#deps.emitFinished(finishReason);
  }

  /**
   * Settles the run after the input stream ends or throws.
   *
   * @param thrown - The upstream throw, when the stream threw.
   * @param aborted - True when the run signal aborted.
   * @returns The terminal canonical events.
   */
  finish(thrown: unknown, aborted: boolean): CanonicalEvent[] {
    if (aborted || (thrown !== undefined && isCausedByAbort(thrown))) {
      this.#discardPendingStepFailure(true);
      this.#deps.blocks.flushPending(true);
      this.#deps.emitAborted();
      return this.#deps.drain();
    }
    if (thrown !== undefined) {
      return this.#finishThrown(thrown);
    }
    if (this.#pendingStepFailure !== undefined) {
      return this.#finishPendingStepFailure();
    }
    if (!this.#sawAgentResult) {
      // EOF without terminal evidence is truncation, never a clean
      // finish (ADR-042.1): flush partial content, then run-error.
      this.#deps.blocks.flushPending(true);
      this.#deps.toolEvents.flushPendingInterruptedResult();
      this.#deps.emitRunError(
        new UpstreamProtocolError("Strands stream ended without a terminal event."),
      );
      return this.#deps.drain();
    }
    this.#deps.blocks.flushPending(false);
    this.#deps.toolEvents.flushPendingInterruptedResult();
    this.#deps.steps.finishOpenStep(this.#deps.blocks.openTools().length);
    if (this.#deps.steps.stepCount === 0) {
      this.#deps.steps.beginStep(0);
      this.#deps.steps.finishStep("stop");
    }
    this.#emitStructuredOutput();
    this.#deps.emitFinished(
      this.#deps.steps.stepFinishReason(this.#deps.blocks.openTools().length),
    );
    return this.#deps.drain();
  }

  #finishPendingStepFailure(): CanonicalEvent[] {
    // A model-step failure with no retry settles as a run error
    // classified from that failure (ADR-042.1, QA2-D37).
    const pending = this.#pendingStepFailure;
    this.#pendingStepFailure = undefined;
    this.#deps.blocks.flushPending(true);
    this.#deps.toolEvents.flushPendingInterruptedResult();
    this.#deps.steps.failCurrentStep();
    this.#deps.emitRunError(
      pending?.error === undefined
        ? new UpstreamProtocolError("The model call failed.")
        : classifyThrown(pending.error),
    );
    return this.#deps.drain();
  }

  #discardPendingStepFailure(abnormal: boolean): void {
    const pending = this.#pendingStepFailure;
    if (pending === undefined) {
      return;
    }
    this.#pendingStepFailure = undefined;
    if (abnormal && pending.closedStartedText) {
      this.#deps.warn(
        "text-truncated",
        "Open text block closed by an abnormal terminal.",
        "text-end",
      );
    }
  }

  #finishThrown(thrown: unknown): CanonicalEvent[] {
    this.#discardPendingStepFailure(true);
    if (isMaxTokensShaped(thrown)) {
      this.#reconcileMaxTokensPartial(thrown);
      this.#deps.steps.finishStep("length");
      this.#deps.emitFinished("length");
      return this.#deps.drain();
    }
    if (isInterruptShaped(thrown)) {
      this.#deps.blocks.flushPending(false);
      this.#deps.emitFinished("interrupted");
      return this.#deps.drain();
    }
    this.#deps.blocks.flushPending(true);
    this.#deps.emitRunError(classifyThrown(thrown));
    return this.#deps.drain();
  }

  #reconcileMaxTokensPartial(thrown: unknown): void {
    const partial = maxTokensPartialMessage(thrown);
    const parsed = partial === undefined ? undefined : parseStrandsMessage(partial);
    if (parsed === undefined) {
      this.#deps.blocks.flushPending(false, true);
      return;
    }
    this.#deps.blocks.messageBlocks(parsed.content, true);
    this.#deps.blocks.flushPending(false, true);
  }

  #emitStructuredOutput(): void {
    if (this.#structuredOutput !== undefined) {
      this.#deps.emit({
        type: "data",
        name: "strands-structured-output",
        data: this.#structuredOutput,
      });
      this.#structuredOutput = undefined;
    }
  }
}
