/**
 * Tool-event handling for the Strands dialect (SPEC §5.2): tool
 * results (with the synthetic interrupt-result suppression and
 * structured `afterToolCallEvent` error preference), tool progress
 * attribution, and interrupt → approval mapping.
 *
 * @packageDocumentation
 */

import { toolCallIdOfInterruptId } from "../core/frontier.js";
import { toJsonValue } from "../core/json.js";
import type { CanonicalToolResultContent, JsonValue } from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { classifyToolResult } from "./classify.js";
import type { EmitDraft } from "./draft.js";
import type { BlockTracker } from "./events-blocks.js";
import { isRecord, parseStrandsToolUse, readErrorMessage, readString } from "./guards.js";
import { parseStrandsInterrupt } from "./parse-blocks.js";
import { captureStructuredOutputValue } from "./events-tools-structured.js";
import { strandsToolResultToCanonical } from "./tool-result.js";
import type { StrandsInterruptData } from "./types-events.js";

const INTERRUPTED_RESULT_TEXT = "Tool execution interrupted";

function approvalBlocker(
  state: string,
  alreadyRequested: boolean,
): { code: "unknown-event" | "event-after-terminal"; message: (id: string) => string } | undefined {
  if (alreadyRequested) {
    return {
      code: "unknown-event",
      message: (id) => `Duplicate interrupt for tool call ${id}; forwarded as a generic interrupt.`,
    };
  }
  if (state === "output" || state === "input-error") {
    return {
      code: "event-after-terminal",
      message: (id) => `Interrupt for settled tool call ${id}; forwarded as a generic interrupt.`,
    };
  }
  return undefined;
}

/**
 * Options for {@link ToolEventHandler}.
 *
 * @internal
 */
export type ToolEventHandlerOptions = {
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly blocks: BlockTracker;
  readonly onStructuredOutput: (value: JsonValue) => void;
  readonly emitRaw: (payload: unknown, message: string) => void;
};

type ToolResultEmission = {
  readonly toolCallId: string;
  readonly status: "success" | "error" | "denied";
  readonly content: readonly CanonicalToolResultContent[];
  readonly errorText: string | undefined;
  readonly next: unknown;
};

/**
 * Handles tool results, progress, and interrupts for one run.
 *
 * @internal
 */
export class ToolEventHandler {
  readonly #emit: EmitDraft;
  readonly #onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly #blocks: BlockTracker;
  readonly #onStructuredOutput: (value: JsonValue) => void;
  readonly #emitRaw: (payload: unknown, message: string) => void;
  readonly #afterToolErrors = new Map<string, string>();
  readonly #approvalRequestedIds = new Set<string>();
  #pendingInterruptedResult: { toolCallId: string; errorText: string } | undefined;

  /**
   * @param options - Emit sink, warning sink, block tracker, and hooks.
   */
  constructor(options: ToolEventHandlerOptions) {
    this.#emit = options.emit;
    this.#onWarning = options.onWarning;
    this.#blocks = options.blocks;
    this.#onStructuredOutput = options.onStructuredOutput;
    this.#emitRaw = options.emitRaw;
  }

  /**
   * Resolves a held synthetic interrupt result against the next event,
   * correlated by `toolCallId` (ADR-038.6): only an interrupt naming
   * the same tool discards the held result; any other resolving event
   * flushes it as a real tool error.
   *
   * @param event - The incoming event.
   */
  resolvePendingInterruptedResult(event: unknown): void {
    const pending = this.#pendingInterruptedResult;
    if (pending === undefined) {
      return;
    }
    const type = isRecord(event) ? readString(event, "type") : undefined;
    if (type === "afterToolsEvent" || type === "afterToolCallEvent") {
      return;
    }
    if (type === "interruptEvent" && isRecord(event)) {
      const interrupt = parseStrandsInterrupt(event["interrupt"]);
      const correlatedId =
        interrupt === undefined ? undefined : toolCallIdOfInterruptId(interrupt.id);
      if (correlatedId === pending.toolCallId) {
        this.#pendingInterruptedResult = undefined;
        return;
      }
    }
    this.flushPendingInterruptedResult();
  }

  /**
   * Flushes a held synthetic interrupt result as a tool error.
   */
  flushPendingInterruptedResult(): void {
    const pending = this.#pendingInterruptedResult;
    if (pending === undefined) {
      return;
    }
    this.#pendingInterruptedResult = undefined;
    this.#blocks.markToolOutput(pending.toolCallId);
    this.#emit({
      type: "tool-output-error",
      toolCallId: pending.toolCallId,
      errorText: pending.errorText,
    });
  }

  /**
   * Handles a `toolResultEvent`.
   *
   * @param rawResult - The raw result payload.
   * @param next - The following event (error-text lookahead).
   */
  toolResult(rawResult: unknown, next: unknown): void {
    const result = classifyToolResult(rawResult);
    if (result === undefined) {
      this.#emitRaw(rawResult, "Malformed tool result event.");
      return;
    }
    const tool = this.#blocks.tools.get(result.toolUseId);
    if (tool?.state === "output" || tool?.state === "input-error") {
      this.#onWarning?.(
        makeWarning(
          "event-after-terminal",
          `Duplicate tool result for settled tool call ${result.toolUseId}; dropped.`,
          "tool-output-available",
        ),
      );
      return;
    }
    const converted = strandsToolResultToCanonical(result, this.#onWarning);
    if (tool?.hidden === true) {
      const value = captureStructuredOutputValue(converted.content, this.#onWarning);
      if (value !== undefined) {
        this.#onStructuredOutput(value);
      }
      this.#blocks.markToolOutput(result.toolUseId);
      return;
    }
    if (converted.status === "error" && converted.errorText === INTERRUPTED_RESULT_TEXT) {
      this.#pendingInterruptedResult = {
        toolCallId: result.toolUseId,
        errorText: converted.errorText,
      };
      return;
    }
    this.#emitToolResult({
      toolCallId: result.toolUseId,
      status: converted.status,
      content: converted.content,
      errorText: converted.errorText,
      next,
    });
  }

  /**
   * Handles a `toolStreamUpdateEvent`: one unwrap level, attributed
   * only to a single input-available tool call (SPEC §5.4).
   *
   * @param rawEvent - The raw progress payload.
   */
  toolProgress(rawEvent: unknown): void {
    let payload: unknown = rawEvent;
    if (
      isRecord(payload) &&
      readString(payload, "type") === "toolStreamEvent" &&
      "data" in payload
    ) {
      payload = payload["data"];
    }
    const data = toJsonValue(payload, { onWarning: this.#onWarning });
    const available = this.#blocks
      .openTools()
      .filter((tool) => !tool.hidden && tool.state === "available");
    const only = available.length === 1 ? available[0] : undefined;
    if (only !== undefined) {
      this.#emit({ type: "tool-progress", toolCallId: only.toolCallId, data });
      return;
    }
    if (available.length === 0 && this.#blocks.openTools().some((tool) => tool.hidden)) {
      return;
    }
    this.#onWarning?.(
      makeWarning(
        "unattributed-tool-progress",
        "Tool progress could not be attributed to a single input-available tool call.",
        "tool-progress",
      ),
    );
    this.#emit({ type: "tool-progress", data });
  }

  /**
   * Handles a `beforeToolCallEvent` (corrective input reconciliation).
   *
   * @param event - The raw event record.
   */
  beforeToolCall(event: { readonly toolUse?: unknown }): void {
    const toolUse = parseStrandsToolUse(event.toolUse);
    if (toolUse !== undefined) {
      this.#blocks.beforeToolCall(toolUse);
      return;
    }
    // A named tool use whose input is not JSON-safe (circular or
    // lossy in-process input) settles on the tool-error channel
    // instead of vanishing (QA1-D11).
    if (isRecord(event.toolUse)) {
      const name = readString(event.toolUse, "name");
      const toolUseId = readString(event.toolUse, "toolUseId");
      if (name !== undefined && toolUseId !== undefined) {
        this.#blocks.finalizeLossyToolInput(name, toolUseId, event.toolUse["input"]);
      }
    }
  }

  /**
   * Handles an `afterToolCallEvent` (caches structured error text).
   *
   * @param event - The raw event record.
   */
  afterToolCall(event: { readonly toolUse?: unknown; readonly error?: unknown }): void {
    const toolUse = parseStrandsToolUse(event.toolUse);
    const message = readErrorMessage(event.error);
    if (toolUse !== undefined && message !== undefined) {
      this.#afterToolErrors.set(toolUse.toolUseId, message);
    }
  }

  /**
   * Handles an `interruptEvent`: tool-linked interrupts with an
   * available input become approval requests; everything else becomes
   * a generic interrupt request. Input is never fabricated.
   *
   * @param rawInterrupt - The raw interrupt payload.
   */
  interrupt(rawInterrupt: unknown): void {
    const interrupt = parseStrandsInterrupt(rawInterrupt);
    if (interrupt === undefined) {
      this.#emitRaw(rawInterrupt, "Malformed interrupt event.");
      return;
    }
    if (this.#emitApprovalRequest(interrupt)) {
      return;
    }
    this.#emit({
      type: "interrupt-requested",
      interruptId: interrupt.id,
      name: interrupt.name,
      ...(interrupt.reason === undefined ? {} : { reason: interrupt.reason }),
      source: interrupt.source,
    });
  }

  /**
   * Maps a tool-linked interrupt to an approval request (ADR-038.5):
   * correlation is by `toolCallId` only, `reason` never supplies
   * input, and approval requires the tracked tool's finalized input
   * (a still-streaming tool finalizes from its fragments first).
   */
  #emitApprovalRequest(interrupt: StrandsInterruptData): boolean {
    const toolCallId = toolCallIdOfInterruptId(interrupt.id);
    if (toolCallId === undefined) {
      return false;
    }
    const tool = this.#blocks.tools.get(toolCallId);
    if (tool === undefined || tool.hidden) {
      return false;
    }
    const blocker = approvalBlocker(tool.state, this.#approvalRequestedIds.has(toolCallId));
    if (blocker !== undefined) {
      this.#onWarning?.(
        makeWarning(blocker.code, blocker.message(toolCallId), "interrupt-requested"),
      );
      return false;
    }
    const finalized = tool.state === "streaming" ? this.#blocks.finalizeToolById(toolCallId) : tool;
    if (finalized?.state !== "available") {
      return false;
    }
    this.#approvalRequestedIds.add(toolCallId);
    this.#blocks.markToolApprovalRequested(toolCallId);
    this.#emit({
      type: "tool-approval-requested",
      approvalId: interrupt.id,
      toolCallId,
      interruptId: interrupt.id,
      name: interrupt.name,
      ...(interrupt.reason === undefined ? {} : { reason: interrupt.reason }),
    });
    return true;
  }

  #emitToolResult(emission: ToolResultEmission): void {
    const toolName = this.#blocks.tools.get(emission.toolCallId)?.toolName;
    this.#blocks.markToolOutput(emission.toolCallId);
    if (emission.status === "success") {
      this.#emit({
        type: "tool-output-available",
        toolCallId: emission.toolCallId,
        content: emission.content,
        ...(toolName === undefined ? {} : { toolName }),
      });
      return;
    }
    if (emission.status === "denied") {
      this.#emit({
        type: "tool-output-denied",
        toolCallId: emission.toolCallId,
        ...(emission.errorText === undefined ? {} : { reason: emission.errorText }),
      });
      return;
    }
    if (emission.content.some((item) => item.type !== "text")) {
      // The canonical error event carries text only; structured
      // error content is dropped loudly, never silently (QA2-D49).
      this.#onWarning?.(
        makeWarning(
          "json-lossy-conversion",
          `Structured content on error tool result ${emission.toolCallId} cannot ride the error event; dropped.`,
          "tool-output-error",
        ),
      );
    }
    this.#emit({
      type: "tool-output-error",
      toolCallId: emission.toolCallId,
      errorText: this.#resolveErrorText(emission),
    });
  }

  #resolveErrorText(emission: ToolResultEmission): string {
    const cached = this.#afterToolErrors.get(emission.toolCallId);
    if (cached !== undefined) {
      return cached;
    }
    const next = emission.next;
    if (isRecord(next) && readString(next, "type") === "afterToolCallEvent") {
      const nextToolUse = parseStrandsToolUse(next["toolUse"]);
      const nextMessage = readErrorMessage(next["error"]);
      if (nextToolUse?.toolUseId === emission.toolCallId && nextMessage !== undefined) {
        return nextMessage;
      }
    }
    return emission.errorText ?? "Tool execution failed";
  }
}
