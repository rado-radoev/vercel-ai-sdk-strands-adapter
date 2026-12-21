/**
 * Positional content-block tracking for the Strands dialect (SPEC §5.2).
 *
 * Model blocks are tracked positionally (`contentBlockIndex` is always
 * undefined in SDK 1.29.0 and ignored when present). Text and reasoning
 * blocks start anonymously and resolve on their first delta. Deltas
 * are streaming truth; assembled `contentBlockEvent`s finalize blocks
 * through the text/reasoning and tool trackers.
 *
 * @packageDocumentation
 */

import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { DocumentRegistryEntry } from "../core/documents.js";
import { CitationMapper } from "./citations.js";
import { classifyContentBlockData, type ClassifiedContentBlock } from "./classify.js";
import type { EmitDraft } from "./draft.js";
import { isRecord, readString } from "./guards.js";
import { FinalizationCounter, type OpenBlock } from "./events-blocks-counting.js";
import { AssembledRouter } from "./events-blocks-routing.js";
import {
  TextReasoningFinalizer,
  freshReasoningBlock,
  freshTextBlock,
  type ReasoningBlockState,
  type TextBlockState,
} from "./text-blocks.js";
import { ToolBlockTracker, type TrackedTool } from "./tool-blocks.js";
import type { StrandsToolUseData } from "./types.js";

export type { TrackedTool } from "./tool-blocks.js";

/**
 * Options for {@link BlockTracker}.
 *
 * @internal
 */
export type BlockTrackerOptions = {
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly documents: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
  readonly maxToolInputBytes: number;
  readonly showStructuredOutputTool: boolean;
};

function parseToolUseStart(start: Record<string, unknown>): StrandsToolUseData | undefined {
  const type = readString(start, "type");
  if (type !== undefined && type !== "toolUseStart") {
    return undefined;
  }
  const name = readString(start, "name");
  const toolUseId = readString(start, "toolUseId");
  if (name === undefined || toolUseId === undefined) {
    return undefined;
  }
  const reasoningSignature = readString(start, "reasoningSignature");
  return reasoningSignature === undefined
    ? { name, toolUseId, input: null }
    : { name, toolUseId, input: null, reasoningSignature };
}

/**
 * Tracks the model content blocks of one run. One instance per run;
 * streams are sequential, so no synchronization is needed.
 *
 * @internal
 */
export class BlockTracker {
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #text: TextReasoningFinalizer;
  readonly #tools: ToolBlockTracker;
  #open: OpenBlock | undefined;
  #pending: OpenBlock | undefined;
  #textCounter = 0;
  #reasoningCounter = 0;
  readonly #counter: FinalizationCounter;
  readonly #router: AssembledRouter;

  /**
   * @param options - Emit sink, warning sink, and dialect options.
   */
  constructor(options: BlockTrackerOptions) {
    this.#onWarning = options.onWarning;
    const citations = new CitationMapper(options.documents, options.onWarning);
    this.#text = new TextReasoningFinalizer({
      emit: options.emit,
      onWarning: options.onWarning,
      citations,
    });
    this.#counter = new FinalizationCounter(options.onWarning);
    this.#tools = new ToolBlockTracker({
      emit: options.emit,
      onWarning: options.onWarning,
      maxToolInputBytes: options.maxToolInputBytes,
      showStructuredOutputTool: options.showStructuredOutputTool,
    });
    this.#router = new AssembledRouter({
      text: this.#text,
      tools: this.#tools,
      emit: options.emit,
      onWarning: options.onWarning,
      finalizeWithoutAssembled: (target, abnormal, lengthStop) => {
        this.#finalizeWithoutAssembled(target, abnormal, lengthStop);
      },
      textTarget: (target) => this.#textTarget(target),
      reasoningTarget: (target) => this.#reasoningTarget(target),
      setPending: (target) => {
        this.#pending = target;
      },
    });
  }

  /**
   * The tracked tool calls, in start order.
   *
   * @returns The tool registry.
   */
  get tools(): ReadonlyMap<string, TrackedTool> {
    return this.#tools.tools;
  }

  /**
   * Tool calls still awaiting output, in start order.
   *
   * @returns The open tool calls.
   */
  openTools(): TrackedTool[] {
    return this.#tools.openTools();
  }

  /**
   * Resets per-message block accounting at a model message start.
   */
  beginMessage(): void {
    this.#counter.reset();
  }

  /**
   * Handles a model content-block start. Tool blocks announce
   * themselves; other blocks stay anonymous until their first delta.
   *
   * @param start - The raw `start` payload, when present.
   */
  blockStart(start: unknown): void {
    this.flushPending(false);
    const toolUse = isRecord(start) ? parseToolUseStart(start) : undefined;
    if (toolUse === undefined) {
      this.#open = { kind: "anonymous" };
      return;
    }
    this.#open = { kind: "tool", tool: this.#tools.startTool(toolUse) };
  }

  /**
   * Handles one content-block delta, resolving anonymous blocks by
   * delta kind.
   *
   * @param delta - The raw delta payload.
   */
  blockDelta(delta: unknown): void {
    if (!isRecord(delta)) {
      this.#warnUnknown("Malformed content-block delta ignored.");
      return;
    }
    const type = readString(delta, "type");
    switch (type) {
      case "textDelta":
        this.#text.appendText(this.#ensureTextBlock(), readString(delta, "text") ?? "");
        return;
      case "toolUseInputDelta":
        this.#appendToolFragment(readString(delta, "input") ?? "");
        return;
      case "reasoningContentDelta":
        this.#text.appendReasoning(this.#ensureReasoningBlock(), delta);
        return;
      case "citationsDelta":
        this.#text.appendCitations(this.#ensureTextBlock(), delta);
        return;
      case undefined:
        this.#warnUnknown("Content-block delta without a type ignored.");
        return;
      default:
        this.#warnUnknown(`Unrecognized content-block delta ${type} ignored.`);
    }
  }

  /**
   * Handles a content-block stop: the block becomes pending until its
   * assembled form arrives or a flush point forces finalization.
   */
  blockStop(): void {
    if (this.#open !== undefined) {
      this.#pending = this.#open;
      this.#open = undefined;
    }
  }

  /**
   * Handles an assembled `contentBlockEvent`, finalizing the pending
   * (or open) block with authoritative content.
   *
   * @param rawBlock - The raw assembled block.
   * @param lengthStop - True when the message stopped for length.
   */
  contentBlock(rawBlock: unknown, lengthStop = false): void {
    const block = classifyContentBlockData(rawBlock);
    const target = this.#pending ?? this.#open;
    this.#pending = undefined;
    this.#open = undefined;
    this.#counter.count(target);
    if (this.#router.deferTextSuffix(block, target)) {
      return;
    }
    this.#counter.markReconciled(target);
    this.#router.routeAssembled(block, target, lengthStop);
  }

  /**
   * Reconciles blocks from an assembled model message: blocks at
   * indices below the finalized count are duplicates (reconcile-only:
   * mismatch warnings, never re-routed — ADR-040.2), blocks beyond
   * it are synthesized (block-only models), and any pending block
   * finalizes against its assembled counterpart.
   *
   * @param rawBlocks - The message's raw content blocks.
   * @param lengthStop - True when the message stopped for length.
   */
  messageBlocks(rawBlocks: readonly unknown[], lengthStop = false): void {
    const blocks = rawBlocks.map((item) => classifyContentBlockData(item));
    if (this.#pending?.kind === "text" && this.#pending.assembledText !== undefined) {
      this.flushPending(false, lengthStop);
    }
    this.#finalizePendingAgainstAssembled(rawBlocks, blocks, lengthStop);
    this.#counter.reconcileDuplicates(blocks);
    this.#synthesizeBeyondCount(blocks, lengthStop);
  }

  #finalizePendingAgainstAssembled(
    rawBlocks: readonly unknown[],
    blocks: readonly ClassifiedContentBlock[],
    lengthStop: boolean,
  ): void {
    if (this.#pending === undefined && this.#open === undefined) {
      return;
    }
    const assembled = blocks[this.#counter.finalizedCount];
    if (assembled !== undefined) {
      this.contentBlock(rawBlocks[this.#counter.finalizedCount], lengthStop);
    } else {
      this.flushPending(false, lengthStop);
    }
  }

  #synthesizeBeyondCount(blocks: readonly ClassifiedContentBlock[], lengthStop: boolean): void {
    for (let index = this.#counter.finalizedCount; index < blocks.length; index += 1) {
      const block = blocks[index];
      if (block === undefined) {
        continue;
      }
      this.#counter.count(undefined);
      this.#router.routeAssembled(block, undefined, lengthStop);
    }
  }

  /**
   * Finalizes any open or pending block without assembled content.
   *
   * @param abnormal - True when closing for an abnormal terminal.
   * @param lengthStop - True when the message stopped for length.
   * @returns True when a started text block was closed.
   */
  flushPending(abnormal: boolean, lengthStop = false): boolean {
    const target = this.#pending ?? this.#open;
    this.#pending = undefined;
    this.#open = undefined;
    if (target === undefined) {
      return false;
    }
    this.#counter.count(target);
    const closedStartedText = target.kind === "text" && target.started;
    this.#finalizeWithoutAssembled(target, abnormal, lengthStop);
    return closedStartedText;
  }

  /**
   * Finalizes the pending block at a model message stop, where the
   * stop reason is known.
   *
   * @param lengthStop - True when the stop reason maps to `length`.
   */
  messageStop(lengthStop: boolean): void {
    const target = this.#pending ?? this.#open;
    this.#pending = undefined;
    this.#open = undefined;
    if (target === undefined) {
      return;
    }
    this.#counter.count(target);
    if (target.kind === "text" && target.assembledText !== undefined) {
      this.#counter.markReconciled(target);
      this.#text.finalizeText(target, target.assembledText, lengthStop);
      return;
    }
    this.#finalizeWithoutAssembled(target, false, lengthStop);
  }

  /**
   * Finalizes the open or pending tool block for one tool call from
   * its accumulated fragments (interrupt-time finalization,
   * ADR-038.5).
   *
   * @param toolCallId - The tool call id.
   * @returns The tracked tool after finalization, when known.
   */
  finalizeToolById(toolCallId: string): TrackedTool | undefined {
    const slots: (OpenBlock | undefined)[] = [this.#pending, this.#open];
    for (const [index, slot] of slots.entries()) {
      if (slot?.kind === "tool" && slot.tool.toolCallId === toolCallId) {
        if (index === 0) {
          this.#pending = undefined;
        } else {
          this.#open = undefined;
        }
        this.#counter.count(slot);
        this.#tools.finalizeWithoutAssembled(slot.tool);
        break;
      }
    }
    return this.#tools.tools.get(toolCallId);
  }

  /**
   * Finalizes a tool call whose assembled input was not JSON-safe
   * (circular or lossy in-process input, QA1-D11).
   *
   * @param name - The tool name.
   * @param toolCallId - The tool call id.
   * @param rawInput - The raw non-JSON input value.
   */
  finalizeLossyToolInput(name: string, toolCallId: string, rawInput: unknown): void {
    this.#tools.finalizeLossyInput(name, toolCallId, rawInput);
  }

  /**
   * Records a tool input from a `beforeToolCallEvent`.
   *
   * @param toolUse - The parsed tool use from the hook event.
   */
  beforeToolCall(toolUse: StrandsToolUseData): void {
    this.#tools.beforeToolCall(toolUse);
  }

  /**
   * Marks a tool call as having produced output.
   *
   * @param toolCallId - The tool call id.
   */
  markToolOutput(toolCallId: string): void {
    this.#tools.markToolOutput(toolCallId);
  }

  /**
   * Marks a tool call as awaiting approval.
   *
   * @param toolCallId - The tool call id.
   */
  markToolApprovalRequested(toolCallId: string): void {
    this.#tools.markToolApprovalRequested(toolCallId);
  }

  #warnUnknown(message: string): void {
    this.#onWarning?.(makeWarning("unknown-event", message, "contentBlockEvent"));
  }

  #textTarget(target: OpenBlock | undefined): TextBlockState {
    if (target?.kind === "text") {
      return target;
    }
    const block = freshTextBlock(`text-${String(this.#textCounter)}`);
    this.#textCounter += 1;
    return block;
  }

  #reasoningTarget(target: OpenBlock | undefined): ReasoningBlockState {
    if (target?.kind === "reasoning") {
      return target;
    }
    const block = freshReasoningBlock(`reasoning-${String(this.#reasoningCounter)}`);
    this.#reasoningCounter += 1;
    return block;
  }

  #ensureTextBlock(): TextBlockState {
    if (this.#open?.kind === "text") {
      return this.#open;
    }
    const block = this.#textTarget(undefined);
    this.#open = block;
    return block;
  }

  #ensureReasoningBlock(): ReasoningBlockState {
    if (this.#open?.kind === "reasoning") {
      return this.#open;
    }
    const block = this.#reasoningTarget(undefined);
    this.#open = block;
    return block;
  }

  #appendToolFragment(fragment: string): void {
    if (this.#open?.kind !== "tool") {
      this.#warnUnknown("Tool input delta arrived without an open tool block; ignored.");
      return;
    }
    this.#tools.appendFragment(this.#open.tool, fragment);
  }

  #finalizeWithoutAssembled(target: OpenBlock, abnormal: boolean, lengthStop = false): void {
    switch (target.kind) {
      case "anonymous":
        return;
      case "text":
        this.#text.finalizeTextWithoutAssembled(target, abnormal, lengthStop);
        return;
      case "reasoning":
        this.#text.emitReasoningEnd(target, abnormal);
        return;
      case "tool":
        this.#tools.finalizeWithoutAssembled(target.tool);
        return;
    }
  }
}
