/**
 * Step and run framing (SPEC §5.2).
 *
 * Content always lives inside a step: the first content event of a step
 * synthesizes `step-started` when the dialect did not send one. Step
 * boundaries close open blocks and incomplete tool inputs. Terminal events
 * close everything exactly once.
 *
 * ADR-033 UI step deferral: canonical steps are model calls, so
 * `step-finished(tool-calls)` canonically precedes tool execution, but a
 * UI step is a message-part grouping whose `finish-step` follows the
 * step's tool outputs. When a tool-calls finish arrives with unsettled
 * input-available calls, the finish intent is deferred (blocks and
 * incomplete inputs still close immediately) and the step stays
 * logically open; outputs emit inside it, and the stored finish flushes
 * when the last pending call settles, before the next step start, at
 * `run-finished` (as tool-calls), or at `run-error` (as error) — never
 * at `run-aborted` (F14 framing).
 *
 * @packageDocumentation
 */

import type {
  CanonicalEvent,
  CanonicalFinishReason,
  RunAbortedEvent,
  RunErrorEvent,
  RunFinishedEvent,
  RunStartedEvent,
  StepFinishedEvent,
  StepStartedEvent,
} from "../events.js";
import { makeWarning, type AdapterWarning } from "../warnings.js";
import type { TranslatorIntent, TranslatorState } from "./state.js";
import { closeAndFlushDeferred, closeStepContents, deferredFinishIntent } from "./step-deferral.js";
import type { TrackerResult } from "./text-tracker.js";

/**
 * Ensures a step is open, synthesizing `step-started` when needed.
 *
 * @param state - Current state.
 * @param event - The content event prompting the step.
 * @returns Tracker result (state has an open step).
 * @internal
 */
export function ensureStepOpen(state: TranslatorState, event: CanonicalEvent): TrackerResult {
  if (state.stepOpen) {
    return { state, intents: [], warnings: [], violation: false };
  }
  const stepCounter = state.stepCounter + 1;
  const stepId = `step-${String(stepCounter)}`;
  const intent: TranslatorIntent = {
    type: "step-started",
    runId: event.runId,
    sequence: event.sequence,
    stepId,
  };
  return {
    state: {
      ...state,
      stepOpen: true,
      stepCounter,
      currentStepId: stepId,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents: [intent],
    warnings: [],
    violation: false,
  };
}

/**
 * Handles a step-started event. With an ADR-033 deferral pending, the
 * stored tool-calls finish flushes first and the start proceeds (no
 * error close, no double finish). Otherwise a start while a step is
 * open closes the previous step (with an error finish) and raises a
 * violation.
 *
 * @param state - Current state.
 * @param event - The step start event.
 * @returns Tracker result.
 * @internal
 */
export function trackStepStarted(state: TranslatorState, event: StepStartedEvent): TrackerResult {
  const deferred = state.deferredStepFinish;
  if (deferred !== undefined) {
    const flushed = closeAndFlushDeferred(state, event, deferred, deferred.finishReason);
    const stepCounter = flushed.state.stepCounter + 1;
    return {
      state: { ...flushed.state, stepOpen: true, stepCounter, currentStepId: event.stepId },
      intents: [...flushed.intents, event],
      warnings: flushed.warnings,
      violation: false,
    };
  }
  const intents: TranslatorIntent[] = [];
  const warnings: AdapterWarning[] = [];
  let workingState = state;
  let violation = false;
  if (state.stepOpen) {
    const closed = closeStepContents(state, event, false);
    workingState = closed.state;
    intents.push(...closed.intents);
    warnings.push(...closed.warnings);
    const previousStepId = state.currentStepId ?? `step-${String(state.stepCounter)}`;
    intents.push({
      type: "step-finished",
      runId: event.runId,
      sequence: event.sequence,
      stepId: previousStepId,
      finishReason: "error",
    });
    warnings.push(
      makeWarning(
        "duplicate-block-start",
        `Step "${event.stepId}" started while step "${previousStepId}" was still open; previous step closed.`,
      ),
    );
    violation = true;
  }
  const stepCounter = workingState.stepCounter + 1;
  intents.push(event);
  return {
    state: {
      ...workingState,
      stepOpen: true,
      stepCounter,
      currentStepId: event.stepId,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents,
    warnings,
    violation,
  };
}

/**
 * Handles a step-finished event: open blocks and incomplete tool inputs
 * close first, then the finish intent forwards — except under ADR-033:
 * a tool-calls finish with unsettled input-available calls from this
 * step stores the finish and keeps the step logically open until the
 * calls settle. A second finish while a deferral is pending flushes
 * the stored finish and drops the new one (one finish per step).
 *
 * @param state - Current state.
 * @param event - The step finish event.
 * @returns Tracker result.
 * @internal
 */
export function trackStepFinished(state: TranslatorState, event: StepFinishedEvent): TrackerResult {
  if (!state.stepOpen) {
    return {
      state,
      intents: [],
      warnings: [
        makeWarning("block-not-open", `Step finish for "${event.stepId}" with no open step.`),
      ],
      violation: true,
    };
  }
  // A finish naming a different step still closes the open step
  // (repair), but the mismatch is reported (QA2-D47).
  const currentStepId = state.currentStepId;
  const mismatchWarnings: AdapterWarning[] =
    currentStepId !== undefined && event.stepId !== currentStepId
      ? [
          makeWarning(
            "step-id-mismatch",
            `Step finish named "${event.stepId}" while step "${currentStepId}" was open; open step closed.`,
          ),
        ]
      : [];
  // stepOpen implies currentStepId is set (every opener assigns it);
  // the fallback is a defensive invariant, unreachable by construction.
  /* istanbul ignore next */
  const effectiveStepId = currentStepId ?? event.stepId;
  const deferred = state.deferredStepFinish;
  if (deferred !== undefined) {
    const flushed = closeAndFlushDeferred(state, event, deferred, deferred.finishReason);
    return {
      state: flushed.state,
      intents: flushed.intents,
      warnings: [
        ...flushed.warnings,
        ...mismatchWarnings,
        makeWarning(
          "block-not-open",
          `Step finish for "${event.stepId}" arrived while step "${deferred.stepId}" was awaiting tool outputs; deferred finish flushed, duplicate dropped.`,
        ),
      ],
      violation: true,
    };
  }
  const closed = closeStepContents(state, event, false);
  if (event.finishReason === "tool-calls" && closed.state.pendingToolCallIds.size > 0) {
    return {
      state: {
        ...closed.state,
        deferredStepFinish: {
          stepId: effectiveStepId,
          finishReason: "tool-calls",
          usage: event.usage,
        },
      },
      intents: closed.intents,
      warnings: [...closed.warnings, ...mismatchWarnings],
      violation: mismatchWarnings.length > 0,
    };
  }
  return {
    state: {
      ...closed.state,
      stepOpen: false,
      currentStepId: undefined,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents: [...closed.intents, { ...event, stepId: effectiveStepId }],
    warnings: [...closed.warnings, ...mismatchWarnings],
    violation: mismatchWarnings.length > 0,
  };
}

/**
 * Handles a run-started event.
 *
 * @param state - Current state.
 * @param event - The run start event.
 * @returns Tracker result.
 * @internal
 */
export function trackRunStarted(state: TranslatorState, event: RunStartedEvent): TrackerResult {
  if (state.phase === "running") {
    return {
      state,
      intents: [],
      warnings: [makeWarning("duplicate-block-start", "Run started twice; duplicate dropped.")],
      violation: true,
    };
  }
  return {
    state: {
      ...state,
      phase: "running",
      runId: event.runId,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents: [event],
    warnings: [],
    violation: false,
  };
}

function finishStepIntent(
  state: TranslatorState,
  base: { readonly runId: string; readonly sequence: number },
  finishReason: CanonicalFinishReason,
): TranslatorIntent | undefined {
  if (!state.stepOpen) {
    return undefined;
  }
  return {
    type: "step-finished",
    runId: base.runId,
    sequence: base.sequence,
    stepId: state.currentStepId ?? `step-${String(state.stepCounter)}`,
    finishReason,
  };
}

/**
 * Handles a run-finished event: blocks and incomplete tool inputs close,
 * the open step finishes with the run's finish reason, then the terminal
 * intent forwards. Input-available tool calls stay open (client tools).
 * An ADR-033 deferral flushes as its stored tool-calls finish before
 * the terminal intent (approval pauses finish `interrupted` with the
 * tool part still pending).
 *
 * @param state - Current state.
 * @param event - The run finish event.
 * @returns Tracker result.
 * @internal
 */
export function trackRunFinished(state: TranslatorState, event: RunFinishedEvent): TrackerResult {
  const closed = closeStepContents(state, event, false);
  const intents = [...closed.intents];
  const deferred = state.deferredStepFinish;
  if (deferred !== undefined) {
    intents.push(deferredFinishIntent(deferred, event, deferred.finishReason));
  } else {
    const stepFinish = finishStepIntent(closed.state, event, event.finishReason);
    if (stepFinish !== undefined) {
      intents.push(stepFinish);
    }
  }
  intents.push(event);
  return {
    state: {
      ...closed.state,
      phase: "finished",
      stepOpen: false,
      currentStepId: undefined,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents,
    warnings: closed.warnings,
    violation: false,
  };
}

/**
 * Handles a run-error event: emitted blocks force-close with truncation
 * warnings; no step-finish intent is emitted — except an ADR-033
 * deferral, which flushes as `step-finished{finishReason:"error"}`
 * before the error terminal (F12 error-during-tool-execution framing).
 *
 * @param state - Current state.
 * @param event - The run error event.
 * @returns Tracker result.
 * @internal
 */
export function trackRunError(state: TranslatorState, event: RunErrorEvent): TrackerResult {
  const closed = closeStepContents(state, event, true);
  const intents = [...closed.intents];
  const deferred = state.deferredStepFinish;
  if (deferred !== undefined) {
    intents.push(deferredFinishIntent(deferred, event, "error"));
  }
  intents.push(event);
  return {
    state: {
      ...closed.state,
      phase: "error",
      stepOpen: false,
      currentStepId: undefined,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents,
    warnings: closed.warnings,
    violation: false,
  };
}

/**
 * Handles a run-aborted event: emitted blocks force-close with truncation
 * warnings; no step-finish intent is emitted. An ADR-033 deferral is
 * discarded without flushing (F14 framing is `abort` → `finish` with
 * no `finish-step`).
 *
 * @param state - Current state.
 * @param event - The run abort event.
 * @returns Tracker result.
 * @internal
 */
export function trackRunAborted(state: TranslatorState, event: RunAbortedEvent): TrackerResult {
  const closed = closeStepContents(state, event, true);
  return {
    state: {
      ...closed.state,
      phase: "aborted",
      stepOpen: false,
      currentStepId: undefined,
      pendingToolCallIds: new Set(),
      deferredStepFinish: undefined,
    },
    intents: [...closed.intents, event],
    warnings: closed.warnings,
    violation: false,
  };
}
