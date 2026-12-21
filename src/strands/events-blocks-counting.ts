/**
 * Finalization counting for assembled-block reconciliation
 * (ADR-040.2): every finalization path — assembled, flush, message
 * stop — counts exactly once per block, so assembled duplicates at
 * lower indices reconcile instead of re-routing.
 *
 * @packageDocumentation
 */

import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { ClassifiedContentBlock } from "./classify.js";
import type { ReasoningBlockState, TextBlockState } from "./text-blocks.js";
import type { ToolBlockState } from "./tool-blocks.js";

/**
 * One open or pending model block tracked positionally.
 *
 * @internal
 */
export type OpenBlock =
  | { kind: "anonymous" }
  | TextBlockState
  | ReasoningBlockState
  | { kind: "tool"; tool: ToolBlockState };

type FinalizedSummary =
  | { kind: "text"; text: string; reconciled: boolean }
  | { kind: "reasoning"; text: string; reconciled: boolean }
  | { kind: "other" };

function summaryOf(target: OpenBlock | undefined): FinalizedSummary {
  if (target?.kind === "text") {
    return { kind: "text", text: target.text, reconciled: false };
  }
  if (target?.kind === "reasoning") {
    return { kind: "reasoning", text: target.text, reconciled: false };
  }
  return { kind: "other" };
}

function mismatchEventType(
  block: ClassifiedContentBlock,
  summary: FinalizedSummary,
): string | undefined {
  if (block.kind === "text" && summary.kind === "text" && block.text !== summary.text) {
    return "text-end";
  }
  if (block.kind === "reasoning" && summary.kind === "reasoning") {
    const assembledText = block.reasoning.text ?? "";
    if (assembledText !== summary.text) {
      return "reasoning-end";
    }
  }
  return undefined;
}

/**
 * Counts block finalizations within one model message and
 * reconciles assembled duplicates against streamed summaries.
 *
 * @internal
 */
export class FinalizationCounter {
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  #finalized = 0;
  #counted = new WeakSet();
  #summaries: FinalizedSummary[] = [];

  /**
   * @param onWarning - The run's warning sink.
   */
  constructor(onWarning: ((warning: AdapterWarning) => void) | undefined) {
    this.#onWarning = onWarning;
  }

  /** How many blocks have finalized in the current message. */
  get finalizedCount(): number {
    return this.#finalized;
  }

  /** Resets counting for a new model message. */
  reset(): void {
    this.#finalized = 0;
    this.#counted = new WeakSet();
    this.#summaries = [];
  }

  /**
   * Counts one block finalization, exactly once per block.
   *
   * @param target - The finalized block, when one was open.
   */
  count(target: OpenBlock | undefined): void {
    if (target !== undefined) {
      if (this.#counted.has(target)) {
        return;
      }
      this.#counted.add(target);
    }
    this.#finalized += 1;
    this.#summaries.push(summaryOf(target));
  }

  /**
   * Marks the most recent text/reasoning summary as reconciled
   * against its assembled form (no duplicate warning later).
   *
   * @param target - The block reconciled via its assembled form.
   */
  markReconciled(target: OpenBlock | undefined): void {
    if (target?.kind !== "text" && target?.kind !== "reasoning") {
      return;
    }
    const summary = this.#summaries[this.#summaries.length - 1];
    if (summary !== undefined && summary.kind !== "other") {
      summary.reconciled = true;
    }
  }

  /**
   * Reconciles assembled blocks at already-finalized indices:
   * mismatch warnings only, never re-routing (ADR-040.2).
   *
   * @param blocks - The assembled message's classified blocks.
   */
  reconcileDuplicates(blocks: readonly ClassifiedContentBlock[]): void {
    const limit = Math.min(this.#finalized, blocks.length);
    for (let index = 0; index < limit; index += 1) {
      const block = blocks[index];
      if (block !== undefined) {
        this.#reconcileDuplicate(block, index);
      }
    }
  }

  #reconcileDuplicate(block: ClassifiedContentBlock, index: number): void {
    const summary = this.#summaries[index];
    if (summary === undefined || summary.kind === "other" || summary.reconciled) {
      return;
    }
    const eventType = mismatchEventType(block, summary);
    if (eventType === undefined) {
      return;
    }
    this.#onWarning?.(
      makeWarning(
        "assembled-text-mismatch",
        "Assembled content differs from streamed deltas; streamed deltas win.",
        eventType,
      ),
    );
  }
}
