/**
 * Step lifecycle for the Strands dialect (SPEC §5.2): steps open on
 * model calls, retries close the failed attempt with `error` and open
 * a new step with an incremented attempt, and run usage sums the
 * per-step usages.
 *
 * @packageDocumentation
 */

import type { CanonicalFinishReason, TokenUsage } from "../core/events.js";
import type { EmitDraft } from "./draft.js";
import { normalizeStopReason } from "./stop-reason.js";
import type { StrandsUsage } from "./types.js";
import { sumUsages, usageToCanonical } from "./usage.js";

type StepState = {
  stepId: string;
  attempt: number;
  emittedContent: boolean;
  /** Whether a model call ran in this step (tool-only steps report no usage). */
  modelCall: boolean;
  /** Whether `step-started` has been emitted (lazy steps defer it). */
  startedEmitted: boolean;
  usage: StrandsUsage | undefined;
  stopReason: string | undefined;
  finished: boolean;
};

type FinishedStepUsage = {
  readonly usage: TokenUsage | undefined;
  readonly modelCall: boolean;
};

/**
 * Tracks model-call steps for one run.
 *
 * @internal
 */
export class StepManager {
  readonly #emit: EmitDraft;
  #stepCounter = 0;
  #nextAttempt = 1;
  #step: StepState | undefined;
  /** One entry per finished step; usage undefined when none was reported. */
  readonly #finishedUsages: FinishedStepUsage[] = [];
  /** Usage reported with no step context (late metadata before any step). */
  #orphanUsage: TokenUsage | undefined;

  /**
   * @param emit - The canonical event sink.
   */
  constructor(emit: EmitDraft) {
    this.#emit = emit;
  }

  /**
   * How many steps have started.
   *
   * @returns The step count.
   */
  get stepCount(): number {
    return this.#stepCounter;
  }

  /**
   * Whether a step is currently open.
   *
   * @returns True when a step is open.
   */
  get hasOpenStep(): boolean {
    return this.#step !== undefined && !this.#step.finished;
  }

  /**
   * Opens a step when none is open. The step is lazy: `step-started`
   * is emitted only when the step first carries content (or a model
   * call), so tool handlers can frame tool output without inventing
   * empty steps for events that emit nothing (QA2-D36).
   *
   * @param openToolCount - Open tool calls (finish-reason fallback).
   */
  ensureStep(_openToolCount: number): void {
    if (!this.hasOpenStep) {
      this.#createStep();
    }
  }

  /**
   * Opens a new step, finishing any open step first. Explicit steps
   * (model calls) emit `step-started` immediately.
   *
   * @param openToolCount - Open tool calls (finish-reason fallback).
   */
  beginStep(openToolCount: number): void {
    if (this.hasOpenStep) {
      this.finishStep(this.stepFinishReason(openToolCount));
    }
    const step = this.#createStep();
    this.#emitStarted(step);
  }

  /**
   * Emits a pending lazy `step-started`, if any. Called before
   * content-bearing events so tool output never precedes its step.
   */
  flushPendingStart(): void {
    const step = this.#step;
    if (step !== undefined && !step.finished && !step.startedEmitted) {
      this.#emitStarted(step);
    }
  }

  #createStep(): StepState {
    this.#stepCounter += 1;
    const step: StepState = {
      stepId: `step-${String(this.#stepCounter)}`,
      attempt: this.#nextAttempt,
      emittedContent: false,
      modelCall: false,
      startedEmitted: false,
      usage: undefined,
      stopReason: undefined,
      finished: false,
    };
    this.#step = step;
    return step;
  }

  #emitStarted(step: StepState): void {
    step.startedEmitted = true;
    this.#emit({
      type: "step-started",
      stepId: step.stepId,
      ...(step.attempt > 1 ? { attempt: step.attempt } : {}),
    });
  }

  /**
   * Finishes the open step with the given reason.
   *
   * @param finishReason - The step finish reason.
   */
  finishStep(finishReason: CanonicalFinishReason): void {
    const step = this.#step;
    if (step === undefined || step.finished) {
      return;
    }
    step.finished = true;
    const usage = step.usage === undefined ? undefined : usageToCanonical(step.usage);
    this.#finishedUsages.push({ usage, modelCall: step.modelCall });
    if (!step.startedEmitted) {
      // A lazy step that never carried content or a model call is
      // suppressed entirely; one that did starts before it finishes.
      if (!step.modelCall && !step.emittedContent && step.usage === undefined) {
        if (finishReason !== "error") {
          this.#nextAttempt = 1;
        }
        return;
      }
      this.#emitStarted(step);
    }
    this.#emit({
      type: "step-finished",
      stepId: step.stepId,
      finishReason,
      ...(usage === undefined ? {} : { usage }),
    });
    if (finishReason !== "error") {
      this.#nextAttempt = 1;
    }
  }

  /**
   * Finishes the open step with its derived finish reason.
   *
   * @param openToolCount - Open tool calls (finish-reason fallback).
   */
  finishOpenStep(openToolCount: number): void {
    if (this.hasOpenStep) {
      this.finishStep(this.stepFinishReason(openToolCount));
    }
  }

  /**
   * Fails the open step (model retry): closes it with `error` and
   * arms the next attempt number.
   *
   * @returns Whether the failed attempt emitted content, and its
   * attempt number.
   */
  failCurrentStep(): { emittedContent: boolean; attempt: number } {
    const step = this.#step;
    const emittedContent = step?.emittedContent ?? false;
    const attempt = step?.attempt ?? this.#nextAttempt;
    this.finishStep("error");
    this.#nextAttempt = attempt + 1;
    return { emittedContent, attempt };
  }

  /**
   * Derives the open step's finish reason from its stop reason.
   *
   * @param openToolCount - Open tool calls (fallback when no stop
   * reason was reported).
   * @returns The finish reason.
   */
  stepFinishReason(openToolCount: number): CanonicalFinishReason {
    const stopReason = this.#step?.stopReason;
    if (stopReason === undefined) {
      return openToolCount > 0 ? "tool-calls" : "stop";
    }
    const normalized = normalizeStopReason(stopReason);
    if (normalized.kind === "finished") {
      return normalized.finishReason;
    }
    return normalized.kind === "interrupted" ? "interrupted" : "error";
  }

  /**
   * Records usage on the open step (last report wins). Usage arriving
   * after the step finished (late metadata) replaces that finished
   * step's entry in the run accumulator instead of being lost
   * (QA2-D37); with no step at all it is held as orphan usage.
   *
   * @param usage - The step usage.
   */
  recordUsage(usage: StrandsUsage): void {
    const step = this.#step;
    if (step === undefined) {
      this.#orphanUsage = usageToCanonical(usage);
      return;
    }
    if (step.finished) {
      // Late metadata belongs to the most recent model-call step,
      // even when a tool-only step finished after it.
      for (let index = this.#finishedUsages.length - 1; index >= 0; index -= 1) {
        const entry = this.#finishedUsages[index];
        if (entry?.modelCall === true) {
          this.#finishedUsages[index] = { usage: usageToCanonical(usage), modelCall: true };
          return;
        }
      }
      this.#orphanUsage = usageToCanonical(usage);
      return;
    }
    step.modelCall = true;
    step.usage = usage;
  }

  /**
   * Marks the open step as hosting a model call. Tool-only steps
   * (opened by tool handlers to frame tool output) never report
   * usage and must not force run-usage omission (QA2-D36/D37).
   */
  markModelCall(): void {
    if (this.#step !== undefined && !this.#step.finished) {
      this.#step.modelCall = true;
    }
  }

  /**
   * Whether the open step already has usage.
   *
   * @returns True when usage was recorded.
   */
  get hasUsage(): boolean {
    return this.#step?.usage !== undefined;
  }

  /**
   * Records the open step's stop reason.
   *
   * @param stopReason - The raw stop reason.
   */
  setStopReason(stopReason: string): void {
    if (this.#step !== undefined) {
      this.#step.stopReason = stopReason;
    }
  }

  /**
   * Whether the open step emitted canonical content.
   *
   * @returns True when content was emitted.
   */
  get stepEmittedContent(): boolean {
    return this.#step?.emittedContent ?? false;
  }

  /**
   * Marks the open step as having emitted canonical content.
   */
  markContentEmitted(): void {
    if (this.#step !== undefined) {
      this.#step.emittedContent = true;
    }
  }

  /**
   * The summed run usage across contributing steps. A step
   * contributes when a model call ran in it and it finished, or when
   * the open model-call step emitted content or reported usage.
   * Tool-only steps never contribute. When any contributing step
   * reported no usage the run usage is omitted entirely —
   * under-reporting one step's numbers as the run total is worse
   * than none (SPEC §5.3, L-10, QA2-D37).
   *
   * @returns The run usage, or undefined when it cannot be stated
   * completely.
   */
  runUsage(): TokenUsage | undefined {
    const contributing: (TokenUsage | undefined)[] = this.#finishedUsages
      .filter((entry) => entry.modelCall)
      .map((entry) => entry.usage);
    const step = this.#step;
    if (
      step !== undefined &&
      !step.finished &&
      step.modelCall &&
      (step.usage !== undefined || step.emittedContent)
    ) {
      contributing.push(step.usage === undefined ? undefined : usageToCanonical(step.usage));
    }
    if (contributing.length === 0) {
      return this.#orphanUsage;
    }
    const complete: TokenUsage[] = [];
    for (const usage of contributing) {
      if (usage === undefined) {
        return undefined;
      }
      complete.push(usage);
    }
    return sumUsages(complete);
  }
}
