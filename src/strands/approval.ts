/**
 * Frontier approval execution (SPEC §5.7, ADR-038).
 *
 * Topology decides execution. Stateless sources execute every
 * approved frontier call with the history-recorded input, regardless
 * of interrupt linkage; sessionful sources resume interrupt-linked
 * frontier calls natively (they are excluded here) and execute
 * unlinked approved calls statelessly. Denied calls seed their
 * denied result directly, except interrupt-linked denials in
 * sessionful mode, which resume natively. Results are inserted as
 * one `tool` message after the frontier assistant turn's existing
 * results. `approvalId` is never validated — integrity rests on the
 * history-recorded input; a decided approval on an already-resulted
 * call is inert.
 *
 * Executions run sequentially in history order. The run signal is
 * checked before each execution; an execution in flight when the
 * signal aborts completes, but its result is discarded and the run
 * settles aborted (ADR-039). `invokeTool` rejections become error
 * results with fixed error text; the foreign detail rides a warning
 * (ADR-045).
 *
 * @packageDocumentation
 */

import { AdapterConfigurationError } from "../core/errors.js";
import { findFrontier, insertFrontierToolResults, resultedToolCallIds } from "../core/frontier.js";
import type {
  CanonicalMessage,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
  JsonValue,
} from "../core/messages.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { classifyToolResult } from "./classify.js";
import type { EmitDraft } from "./draft.js";
import { strandsToolResultToCanonical } from "./tool-result.js";
import type { StrandsToolResultData } from "./types.js";

/**
 * Executes one tool by name with the given input, returning the
 * Strands tool result. Implementations must reject for unknown tools
 * rather than executing a normalized-name match. The optional
 * `signal` carries the run's abort signal; implementations that can
 * cancel in-flight work should honor it.
 *
 * @public
 */
export type InvokeToolFn = (
  toolName: string,
  input: JsonValue,
  signal?: AbortSignal,
) => Promise<StrandsToolResultData>;

/**
 * The outcome of frontier approval processing.
 *
 * @internal
 */
export type ApprovalExecutionResult = {
  readonly messages: readonly CanonicalMessage[];
  readonly configurationError?: AdapterConfigurationError | undefined;
  /** The run signal aborted before or during execution; results were discarded. */
  readonly aborted?: boolean | undefined;
};

/**
 * Executor, sinks, and run controls for frontier approval processing.
 *
 * @internal
 */
export type ApprovalExecutionOptions = {
  readonly invokeTool: InvokeToolFn | undefined;
  readonly emit: EmitDraft;
  readonly onWarning: ((warning: AdapterWarning) => void) | undefined;
  readonly topology: "stateless" | "sessionful";
  readonly signal: AbortSignal;
  readonly turnKind: string;
};

type FrontierAction = {
  readonly part: CanonicalToolCallPart;
  readonly kind: "execute" | "deny" | "resume";
};

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function classifyFrontierCall(
  part: CanonicalToolCallPart,
  topology: "stateless" | "sessionful",
): FrontierAction["kind"] | undefined {
  const approval = part.approval;
  if (approval === undefined || approval.status === "requested") {
    return undefined;
  }
  if (topology === "sessionful" && approval.interruptId !== undefined) {
    return "resume";
  }
  return approval.status === "approved" ? "execute" : "deny";
}

function warnInertApprovals(
  messages: readonly CanonicalMessage[],
  turnKind: string,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): void {
  if (turnKind !== "approval-continuation") {
    return;
  }
  const frontier = findFrontier(messages);
  if (frontier === undefined) {
    return;
  }
  const resultedIds = resultedToolCallIds(messages);
  for (const part of frontier.message.parts) {
    if (part.type !== "tool-call" || !resultedIds.has(part.toolCallId)) {
      continue;
    }
    const approval = part.approval;
    if (approval === undefined || approval.status === "requested") {
      continue;
    }
    onWarning?.(
      makeWarning(
        "history-repaired",
        `Approval for tool call ${part.toolCallId} is inert: the call already has a result.`,
        "tool-call",
      ),
    );
  }
}

function deniedResult(part: CanonicalToolCallPart, emit: EmitDraft): CanonicalToolResultPart {
  emit({
    type: "tool-output-denied",
    toolCallId: part.toolCallId,
    ...(part.approval?.reason === undefined ? {} : { reason: part.approval.reason }),
  });
  return {
    type: "tool-result",
    toolCallId: part.toolCallId,
    toolName: part.toolName,
    status: "denied",
    content: [],
    ...(part.approval?.reason === undefined ? {} : { errorText: part.approval.reason }),
  };
}

/**
 * Processes decided frontier approvals for one run: executes the
 * calls the topology assigns to stateless execution, seeds denied
 * results, and leaves interrupt-linked sessionful calls to native
 * resume. Pending (undecided) calls are left for the message
 * converter to drop at the frontier.
 *
 * @param messages - The canonical history.
 * @param options - Executor, sinks, topology, run signal, turn kind.
 * @returns The history with results inserted, a configuration error
 * when execution is required but no executor is available, or an
 * aborted marker when the run signal aborted mid-processing.
 * @internal
 */
export async function executeFrontierApprovals(
  messages: readonly CanonicalMessage[],
  options: ApprovalExecutionOptions,
): Promise<ApprovalExecutionResult> {
  const { invokeTool, emit, onWarning } = options;
  warnInertApprovals(messages, options.turnKind, onWarning);
  const frontier = findFrontier(messages);
  if (frontier === undefined) {
    return { messages };
  }
  const actions: FrontierAction[] = [];
  for (const part of frontier.calls) {
    const kind = classifyFrontierCall(part, options.topology);
    if (kind !== undefined && kind !== "resume") {
      actions.push({ part, kind });
    }
  }
  if (actions.length === 0) {
    return { messages };
  }
  const hasExecution = actions.some((action) => action.kind === "execute");
  if (hasExecution && invokeTool === undefined) {
    return {
      messages,
      configurationError: new AdapterConfigurationError(
        'History contains approved tool calls but the agent source provides no invokeTool executor; stateless approval execution is unavailable. Provide invokeTool, or use history: "sessionful" with an agent that resumes interrupts natively.',
      ),
    };
  }
  const results: CanonicalToolResultPart[] = [];
  for (const action of actions) {
    if (isAborted(options.signal)) {
      return { messages, aborted: true };
    }
    if (action.kind === "deny") {
      results.push(deniedResult(action.part, emit));
      continue;
    }
    const result = await executeOne(action.part, options);
    if (isAborted(options.signal)) {
      return { messages, aborted: true };
    }
    results.push(result);
  }
  return { messages: insertFrontierToolResults(messages, results) };
}

async function executeOne(
  part: CanonicalToolCallPart,
  options: ApprovalExecutionOptions,
): Promise<CanonicalToolResultPart> {
  const { invokeTool, emit, onWarning, signal } = options;
  if (invokeTool === undefined) {
    throw new AdapterConfigurationError("invokeTool is required to execute approved tool calls.");
  }
  try {
    const raw = await invokeTool(part.toolName, part.input, signal);
    const classified = classifyToolResult({ ...raw, toolUseId: part.toolCallId });
    if (classified === undefined) {
      throw new Error(`invokeTool returned a malformed tool result for ${part.toolName}.`);
    }
    const converted = strandsToolResultToCanonical(classified, onWarning);
    if (converted.status === "success") {
      emit({
        type: "tool-output-available",
        toolCallId: part.toolCallId,
        content: converted.content,
      });
      return {
        type: "tool-result",
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        status: "success",
        content: converted.content,
      };
    }
    const errorText = converted.errorText ?? "Tool execution failed";
    emit({ type: "tool-output-error", toolCallId: part.toolCallId, errorText });
    return {
      type: "tool-result",
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      status: "error",
      content: converted.content,
      errorText,
    };
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "Error";
    onWarning?.(
      makeWarning(
        "history-repaired",
        `Direct execution of tool ${part.toolName} failed (${errorName}); an error result was seeded to preserve pairing.`,
        "tool-call",
      ),
    );
    const errorText = "Tool execution failed";
    emit({ type: "tool-output-error", toolCallId: part.toolCallId, errorText });
    return {
      type: "tool-result",
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      status: "error",
      content: [],
      errorText,
    };
  }
}
