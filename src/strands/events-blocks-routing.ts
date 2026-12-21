/**
 * Assembled-block routing for the Strands dialect (SPEC §5.2,
 * ADR-040.2): a non-matching assembled block finalizes the pending
 * target first — no open block is ever dropped unfinalized
 * (QA2-D36).
 *
 * @packageDocumentation
 */

import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { ClassifiedContentBlock } from "./classify.js";
import type { EmitDraft } from "./draft.js";
import type { OpenBlock } from "./events-blocks-counting.js";
import { emitMediaBlock, mediaBlockOf } from "./media-events.js";
import type { ReasoningBlockState, TextBlockState, TextReasoningFinalizer } from "./text-blocks.js";
import type { ToolBlockTracker } from "./tool-blocks.js";

const TEXT_LIKE_KINDS: ReadonlySet<string> = new Set(["text", "injected", "summary", "citations"]);

function assembledMatchesTarget(block: ClassifiedContentBlock, target: OpenBlock): boolean {
  if (TEXT_LIKE_KINDS.has(block.kind)) {
    return target.kind === "text" || target.kind === "anonymous";
  }
  if (block.kind === "reasoning") {
    return target.kind === "reasoning" || target.kind === "anonymous";
  }
  if (block.kind === "toolUse" || block.kind === "toolUseLossyInput") {
    return target.kind === "tool";
  }
  return false;
}

/**
 * Collaborators the assembled router drives.
 *
 * @internal
 */
export type AssembledRouterDeps = {
  readonly text: TextReasoningFinalizer;
  readonly tools: ToolBlockTracker;
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly finalizeWithoutAssembled: (
    target: OpenBlock,
    abnormal: boolean,
    lengthStop: boolean,
  ) => void;
  readonly textTarget: (target: OpenBlock | undefined) => TextBlockState;
  readonly reasoningTarget: (target: OpenBlock | undefined) => ReasoningBlockState;
  readonly setPending: (target: OpenBlock) => void;
};

/**
 * Routes assembled content blocks to their finalizers.
 *
 * @internal
 */
export class AssembledRouter {
  readonly #deps: AssembledRouterDeps;

  /**
   * @param deps - The block tracker's collaborators.
   */
  constructor(deps: AssembledRouterDeps) {
    this.#deps = deps;
  }

  /**
   * Defers a text block whose assembled form extends the streamed
   * text: the suffix streams at message stop instead of being
   * treated as a mismatch.
   *
   * @param block - The assembled block.
   * @param target - The pending/open block it would finalize.
   * @returns True when the suffix was deferred.
   */
  deferTextSuffix(block: ClassifiedContentBlock, target: OpenBlock | undefined): boolean {
    if (block.kind !== "text" || target?.kind !== "text" || !target.sawDelta) {
      return false;
    }
    if (block.text.length <= target.text.length || !block.text.startsWith(target.text)) {
      return false;
    }
    target.assembledText = block.text;
    this.#deps.setPending(target);
    return true;
  }

  /**
   * Routes one assembled block to its finalizer, finalizing a
   * non-matching pending target first.
   *
   * @param block - The assembled block.
   * @param target - The pending/open block, when one exists.
   * @param lengthStop - True when the message stopped for length.
   */
  routeAssembled(
    block: ClassifiedContentBlock,
    target: OpenBlock | undefined,
    lengthStop: boolean,
  ): void {
    let current = target;
    if (current !== undefined && !assembledMatchesTarget(block, current)) {
      this.#deps.finalizeWithoutAssembled(current, false, lengthStop);
      current = undefined;
    }
    const media = mediaBlockOf(block);
    if (media !== undefined) {
      emitMediaBlock(media, this.#deps.emit, this.#deps.onWarning);
      return;
    }
    if (block.kind === "text" || block.kind === "injected" || block.kind === "summary") {
      this.#deps.text.finalizeText(this.#deps.textTarget(current), block.text, lengthStop);
      return;
    }
    if (block.kind === "reasoning") {
      this.#deps.text.finalizeReasoning(this.#deps.reasoningTarget(current), block, lengthStop);
      return;
    }
    if (block.kind === "citations") {
      this.#deps.text.finalizeCitationsBlock(this.#deps.textTarget(current), block, lengthStop);
      return;
    }
    this.#routeOtherAssembled(block, current);
  }

  #routeOtherAssembled(block: ClassifiedContentBlock, target: OpenBlock | undefined): void {
    if (block.kind === "toolUse") {
      this.#deps.tools.finalizeTool(
        target?.kind === "tool" ? target.tool : undefined,
        block.toolUse,
      );
      return;
    }
    if (block.kind === "toolUseLossyInput") {
      this.#deps.tools.finalizeLossyInput(block.name, block.toolCallId, block.rawInput);
      return;
    }
    if (block.kind === "json") {
      this.#deps.emit({ type: "data", name: "strands-json", data: block.value, transient: false });
      return;
    }
    if (block.kind === "unknown") {
      this.#deps.onWarning?.(
        makeWarning(
          "unknown-event",
          "Unrecognized assembled content block ignored.",
          "contentBlockEvent",
        ),
      );
    }
    // cachePoint / guard / toolResult / interruptResponse assembled
    // blocks carry no stream output; the pending target was already
    // finalized above.
  }
}
