/**
 * Top-level Strands event routing table for the dialect translator.
 *
 * @packageDocumentation
 */

import type { BlockTracker } from "./events-blocks.js";
import type { ToolEventHandler } from "./events-tools.js";
import type { ModelEventHandler } from "./model-events.js";
import type { StepManager } from "./steps.js";

/**
 * A Strands event record with the fields the dialect reads.
 *
 * @internal
 */
export type StrandsEventRecord = {
  readonly type: string;
  readonly event?: unknown;
  readonly contentBlock?: unknown;
  readonly message?: unknown;
  readonly stopReason?: unknown;
  readonly result?: unknown;
  readonly toolUse?: unknown;
  readonly error?: unknown;
  readonly interrupt?: unknown;
};

/**
 * One top-level event handler.
 *
 * @internal
 */
export type StrandsEventHandler = (event: StrandsEventRecord, next: unknown) => void;

/**
 * Dependencies for {@link buildStrandsEventHandlers}.
 *
 * @internal
 */
export type StrandsEventHandlerDeps = {
  readonly blocks: BlockTracker;
  readonly steps: StepManager;
  readonly toolEvents: ToolEventHandler;
  readonly modelEvents: ModelEventHandler;
  readonly flushPendingStepFailure: () => void;
  readonly agentResult: (result: unknown) => void;
};

/**
 * Builds the top-level event routing table. Lifecycle-only events
 * (`messageAddedEvent` and friends) route to a no-op: the dialect's
 * duplication suppression relies on deltas and assembled blocks only.
 *
 * @param deps - The translator's collaborators.
 * @returns The handler table keyed by event type.
 * @internal
 */
export function buildStrandsEventHandlers(
  deps: StrandsEventHandlerDeps,
): Readonly<Record<string, StrandsEventHandler>> {
  const ignore: StrandsEventHandler = () => {
    return;
  };
  const openTools = (): number => deps.blocks.openTools().length;
  return {
    modelStreamUpdateEvent: (event) => {
      deps.modelEvents.modelEvent(event.event);
    },
    contentBlockEvent: (event) => {
      deps.steps.ensureStep(openTools());
      deps.blocks.contentBlock(event.contentBlock);
    },
    modelMessageEvent: (event) => {
      deps.modelEvents.modelMessage(event.message, event.stopReason);
    },
    toolStreamUpdateEvent: (event) => {
      deps.toolEvents.toolProgress(event.event);
    },
    toolResultEvent: (event, next) => {
      // No step creation in the tool phase: outputs and approval
      // requests belong to the model step that produced the call
      // (canonical step-finished(tool-calls) precedes them; the
      // translator's ADR-033 deferral frames them into that step).
      // Opening a lazy step here would frame them in a new UI step,
      // which breaks useChat's approval-continuation detection.
      deps.blocks.flushPending(false);
      deps.toolEvents.toolResult(event.result, next);
    },
    beforeModelCallEvent: () => {
      deps.flushPendingStepFailure();
      deps.steps.beginStep(openTools());
      deps.steps.markModelCall();
    },
    afterModelCallEvent: (event) => {
      deps.modelEvents.afterModelCall(event);
    },
    beforeToolsEvent: () => {
      deps.blocks.flushPending(false);
    },
    beforeToolCallEvent: (event) => {
      deps.toolEvents.beforeToolCall(event);
    },
    afterToolCallEvent: (event) => {
      deps.toolEvents.afterToolCall(event);
    },
    interruptEvent: (event) => {
      deps.toolEvents.interrupt(event.interrupt);
    },
    agentResultEvent: (event) => {
      deps.agentResult(event.result);
    },
    beforeInvocationEvent: ignore,
    afterInvocationEvent: ignore,
    afterToolsEvent: ignore,
    messageAddedEvent: ignore,
  };
}
