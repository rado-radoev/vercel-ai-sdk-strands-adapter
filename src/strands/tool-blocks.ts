/**
 * Tool-block tracking for the Strands dialect (SPEC §5.4): streamed
 * input fragments are forwarded verbatim under a byte cap, the
 * assembled `ToolUseBlock` input is authoritative, and unparseable or
 * oversized input settles on the tool-level error channel.
 *
 * @packageDocumentation
 */

import { ToolInputParseError } from "../core/errors.js";
import { isJsonDeepEqual, toJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { EmitDraft } from "./draft.js";
import {
  emitToolAvailable,
  emitToolInputError,
  finalizeToolWithoutAssembled,
  type ToolFinalizeContext,
} from "./tool-finalize.js";
import type { StrandsToolUseData } from "./types.js";

/** One tracked tool call. @internal */
export type TrackedTool = {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly hidden: boolean;
  state: "streaming" | "available" | "input-error" | "output" | "approval-requested";
  input: JsonValue | undefined;
};

/** The streaming state of one open tool block. @internal */
export type ToolBlockState = {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly hidden: boolean;
  /** True when the call reuses a settled id and must emit nothing. */
  readonly dropped: boolean;
  fragments: string;
  fragmentBytes: number;
  capTripped: boolean;
  readonly reasoningSignature: string | undefined;
  assembled: StrandsToolUseData | undefined;
};

/** Options for {@link ToolBlockTracker}. @internal */
export type ToolBlockTrackerOptions = {
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly maxToolInputBytes: number;
  readonly showStructuredOutputTool: boolean;
};

const STRUCTURED_OUTPUT_TOOL = "strands_structured_output";
const textEncoder = new TextEncoder();

/** Tracks tool calls and their streamed inputs for one run. @internal */
export class ToolBlockTracker {
  readonly #emit: EmitDraft;
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #maxToolInputBytes: number;
  readonly #showStructuredOutputTool: boolean;
  readonly #tools = new Map<string, TrackedTool>();
  readonly #toolOrder: string[] = [];
  readonly #openBlocks = new Map<string, ToolBlockState>();
  /** Ids whose call reached a terminal state (output or input-error). */
  readonly #settledIds = new Set<string>();

  /** @param options - Emit sink, warning sink, and caps. */
  constructor(options: ToolBlockTrackerOptions) {
    this.#emit = options.emit;
    this.#onWarning = options.onWarning;
    this.#maxToolInputBytes = options.maxToolInputBytes;
    this.#showStructuredOutputTool = options.showStructuredOutputTool;
  }

  /** The tracked tool calls, in start order. */
  get tools(): ReadonlyMap<string, TrackedTool> {
    return this.#tools;
  }

  /** Tool calls still awaiting output, in start order. */
  openTools(): TrackedTool[] {
    const open: TrackedTool[] = [];
    for (const toolCallId of this.#toolOrder) {
      const tool = this.#tools.get(toolCallId);
      if (tool !== undefined && tool.state !== "output" && tool.state !== "approval-requested") {
        open.push(tool);
      }
    }
    return open;
  }

  /**
   * Opens a tool block from a `toolUseStart` payload.
   *
   * @param toolUse - The parsed tool-use start.
   * @returns The open block state.
   */
  startTool(toolUse: StrandsToolUseData): ToolBlockState {
    const hidden = this.#isHidden(toolUse.name);
    if (this.#settledIds.has(toolUse.toolUseId)) {
      // Re-start of a settled id drops the whole call (ADR-040.3).
      this.#onWarning?.(
        makeWarning(
          "event-after-terminal",
          `Tool call ${toolUse.toolUseId} restarted after reaching a terminal state; dropped.`,
          "tool-input-start",
        ),
      );
      return {
        toolCallId: toolUse.toolUseId,
        toolName: toolUse.name,
        hidden: true,
        dropped: true,
        fragments: "",
        fragmentBytes: 0,
        capTripped: false,
        reasoningSignature: toolUse.reasoningSignature,
        assembled: undefined,
      };
    }
    const open = this.#openBlocks.get(toolUse.toolUseId);
    if (open !== undefined) {
      this.#onWarning?.(
        makeWarning(
          "duplicate-block-start",
          `Tool call ${toolUse.toolUseId} started twice while open; second start ignored.`,
          "tool-input-start",
        ),
      );
      return open;
    }
    this.#register(toolUse.toolUseId, toolUse.name, hidden);
    if (!hidden) {
      this.#emit({
        type: "tool-input-start",
        toolCallId: toolUse.toolUseId,
        toolName: toolUse.name,
        providerExecuted: true,
        ...(toolUse.reasoningSignature === undefined
          ? {}
          : { reasoningSignature: toolUse.reasoningSignature }),
      });
    }
    const block: ToolBlockState = {
      toolCallId: toolUse.toolUseId,
      toolName: toolUse.name,
      hidden,
      dropped: false,
      fragments: "",
      fragmentBytes: 0,
      capTripped: false,
      reasoningSignature: toolUse.reasoningSignature,
      assembled: undefined,
    };
    this.#openBlocks.set(toolUse.toolUseId, block);
    return block;
  }

  /** Appends one streamed input fragment, forwarding it verbatim under the cap. */
  appendFragment(block: ToolBlockState, fragment: string): void {
    if (block.dropped || block.capTripped) {
      return;
    }
    const bytes = textEncoder.encode(fragment).length;
    if (block.fragmentBytes + bytes > this.#maxToolInputBytes) {
      block.capTripped = true;
      this.#onWarning?.(
        makeWarning(
          "tool-input-truncated",
          `Tool input for ${block.toolCallId} exceeded the ${String(this.#maxToolInputBytes)}-byte cap; further fragments dropped.`,
          "tool-input-delta",
        ),
      );
      return;
    }
    block.fragmentBytes += bytes;
    block.fragments += fragment;
    if (!block.hidden && fragment.length > 0) {
      this.#emit({
        type: "tool-input-delta",
        toolCallId: block.toolCallId,
        inputTextDelta: fragment,
      });
    }
  }

  /**
   * Finalizes a tool block against its assembled `ToolUseBlock`
   * (authoritative input), synthesizing the block when no start was
   * seen (block-only models).
   *
   * @param block - The open block, when one was tracked.
   * @param assembled - The assembled tool use.
   */
  finalizeTool(block: ToolBlockState | undefined, assembled: StrandsToolUseData): void {
    const target = block ?? this.startTool(assembled);
    if (target.dropped) {
      return;
    }
    target.assembled = assembled;
    emitToolAvailable(this.#finalizeContext(), target, assembled.input, true);
  }

  /**
   * Finalizes a tool block from its fragments alone.
   *
   * @param block - The open tool block.
   */
  finalizeWithoutAssembled(block: ToolBlockState): void {
    if (block.dropped) {
      return;
    }
    finalizeToolWithoutAssembled(this.#finalizeContext(), block);
  }

  /**
   * Finalizes a tool call whose input arrived in a non-JSON in-process
   * form: lossy values coerce with warnings, circular structures
   * settle on the tool-input-error channel (QA1-D11).
   *
   * @param name - The tool name.
   * @param toolCallId - The tool call id.
   * @param rawInput - The raw input value.
   */
  finalizeLossyInput(name: string, toolCallId: string, rawInput: unknown): void {
    const block = this.startTool({ name, toolUseId: toolCallId, input: null });
    if (block.dropped) {
      return;
    }
    let input: JsonValue;
    try {
      input = toJsonValue(rawInput, { circular: "throw", onWarning: this.#onWarning });
    } catch {
      this.#onWarning?.(
        makeWarning(
          "json-lossy-conversion",
          `Tool input for ${toolCallId} contained a circular structure; rejected.`,
          "tool-input-error",
        ),
      );
      emitToolInputError(
        this.#finalizeContext(),
        block,
        new ToolInputParseError(`Tool input for ${toolCallId} contained a circular structure.`),
      );
      return;
    }
    emitToolAvailable(this.#finalizeContext(), block, input, true);
  }

  /**
   * Records a tool input from a `beforeToolCallEvent`, emitting a
   * corrective `tool-input-available` when it diverges from what was
   * streamed (or opening the call when no block was seen).
   *
   * @param toolUse - The parsed tool use from the hook event.
   */
  beforeToolCall(toolUse: StrandsToolUseData): void {
    if (this.#settledIds.has(toolUse.toolUseId)) {
      // A settled call (input-error or output) is never resurrected
      // by a hook-supplied input (QA2-D33).
      this.#onWarning?.(
        makeWarning(
          "event-after-terminal",
          `beforeToolCall for settled tool call ${toolUse.toolUseId}; dropped.`,
          "tool-input-available",
        ),
      );
      return;
    }
    const existing = this.#tools.get(toolUse.toolUseId);
    if (existing === undefined) {
      const block = this.startTool(toolUse);
      if (!block.dropped) {
        emitToolAvailable(this.#finalizeContext(), block, toolUse.input, true);
      }
      return;
    }
    if (this.#inputMatches(existing, toolUse.input)) {
      return;
    }
    const block = this.#openBlocks.get(toolUse.toolUseId) ?? {
      toolCallId: toolUse.toolUseId,
      toolName: existing.toolName,
      hidden: existing.hidden,
      dropped: false,
      fragments: "",
      fragmentBytes: 0,
      capTripped: false,
      reasoningSignature: toolUse.reasoningSignature,
      assembled: undefined,
    };
    emitToolAvailable(this.#finalizeContext(), block, toolUse.input, true);
  }

  /** Marks a tool call as having produced output. */
  markToolOutput(toolCallId: string): void {
    const tool = this.#tools.get(toolCallId);
    if (tool !== undefined) {
      tool.state = "output";
      this.#settledIds.add(toolCallId);
      this.#openBlocks.delete(toolCallId);
    }
  }

  /** Marks a tool call as awaiting approval. */
  markToolApprovalRequested(toolCallId: string): void {
    const tool = this.#tools.get(toolCallId);
    if (tool !== undefined) {
      tool.state = "approval-requested";
    }
  }

  #isHidden(toolName: string): boolean {
    return toolName === STRUCTURED_OUTPUT_TOOL && !this.#showStructuredOutputTool;
  }

  #register(toolCallId: string, toolName: string, hidden: boolean): void {
    if (this.#tools.has(toolCallId)) {
      return;
    }
    this.#tools.set(toolCallId, {
      toolCallId,
      toolName,
      hidden,
      state: "streaming",
      input: undefined,
    });
    this.#toolOrder.push(toolCallId);
  }

  #inputMatches(tool: TrackedTool, input: JsonValue): boolean {
    return tool.input !== undefined && isJsonDeepEqual(tool.input, input);
  }

  #finalizeContext(): ToolFinalizeContext {
    return {
      emit: this.#emit,
      onWarning: this.#onWarning,
      maxToolInputBytes: this.#maxToolInputBytes,
      setToolState: (toolCallId, state, input) => {
        const tool = this.#tools.get(toolCallId);
        if (tool === undefined) {
          return;
        }
        tool.state = state;
        if (input !== undefined) {
          tool.input = input;
        }
        if (state === "input-error" || state === "output") {
          this.#settledIds.add(toolCallId);
          this.#openBlocks.delete(toolCallId);
        }
      },
    };
  }
}
