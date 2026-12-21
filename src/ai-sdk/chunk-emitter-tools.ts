/**
 * Tool and approval intent handlers for the chunk emitter (SPEC §5.6).
 * Split from `chunk-emitter-handlers.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import { toJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import { makeWarning } from "../core/warnings.js";
import {
  dataChunk,
  toolInputAvailableChunk,
  toolInputDeltaChunk,
  toolInputErrorChunk,
  toolInputStartChunk,
  toolOutputAvailableChunk,
  toolOutputDeniedChunk,
  toolOutputErrorChunk,
} from "./chunk-builders.js";
import type { EmitterContext, EmitterSink, ToolChunkState } from "./chunk-emitter-handlers.js";
import { buildToolStashMetadata, parseInputText } from "./stash.js";
import { contentToUiOutput } from "./tool-output.js";

const MASKED_TOOL_ERROR_TEXT = "Tool execution failed.";

function toolState(context: EmitterContext, toolCallId: string, toolName?: string): ToolChunkState {
  let existing = context.state.tools.get(toolCallId);
  if (existing === undefined) {
    existing = {
      providerExecuted: undefined,
      dynamic: toolName === undefined ? true : !context.staticTools.has(toolName),
      inputAvailableEmitted: false,
      reasoningSignature: undefined,
      settled: false,
    };
    context.state.tools.set(toolCallId, existing);
  }
  return existing;
}

/**
 * Sanitizes a tool payload at the chunk edge (QA1-D11 emitter leg):
 * circular payloads become tool errors, never serialization throws.
 */
function sanitizeChunkPayload(
  sink: EmitterSink,
  value: unknown,
): { readonly ok: true; readonly value: JsonValue } | { readonly ok: false } {
  try {
    return {
      ok: true,
      value: toJsonValue(value, {
        circular: "throw",
        onWarning: (warning) => {
          sink.warnings.push(warning);
        },
      }),
    };
  } catch {
    return { ok: false };
  }
}

function settleTool(tool: ToolChunkState): void {
  tool.settled = true;
  // Settled calls keep only their marker fields; the signature stash
  // has already ridden the chunks that needed it (QA2-D23).
  tool.reasoningSignature = undefined;
}

function emitToolInputAvailable(
  intent: Extract<TranslatorIntent, { type: "tool-input-available" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  const tool = toolState(context, intent.toolCallId, intent.toolName);
  tool.providerExecuted = intent.providerExecuted ?? tool.providerExecuted;
  tool.dynamic = !context.staticTools.has(intent.toolName);
  const sanitized = sanitizeChunkPayload(sink, intent.input);
  if (!sanitized.ok) {
    sink.warnings.push(
      makeWarning(
        "json-lossy-conversion",
        `Tool input for call "${intent.toolCallId}" could not be serialized as JSON; tool-input-error emitted.`,
      ),
    );
    sink.outputs.push(
      toolInputErrorChunk({
        toolCallId: intent.toolCallId,
        toolName: intent.toolName,
        input: {},
        errorText: "Tool input could not be serialized as JSON.",
        providerExecuted: tool.providerExecuted,
        dynamic: tool.dynamic,
        providerMetadata: buildToolStashMetadata(
          intent.reasoningSignature ?? tool.reasoningSignature,
        ),
      }),
    );
    settleTool(tool);
    return;
  }
  tool.inputAvailableEmitted = true;
  sink.outputs.push(
    toolInputAvailableChunk({
      toolCallId: intent.toolCallId,
      toolName: intent.toolName,
      input: sanitized.value,
      providerExecuted: tool.providerExecuted,
      dynamic: tool.dynamic,
      providerMetadata: buildToolStashMetadata(
        intent.reasoningSignature ?? tool.reasoningSignature,
      ),
    }),
  );
}

function emitToolInputError(
  intent: Extract<TranslatorIntent, { type: "tool-input-error" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  const tool = toolState(context, intent.toolCallId, intent.toolName);
  sink.outputs.push(
    toolInputErrorChunk({
      toolCallId: intent.toolCallId,
      toolName: intent.toolName,
      input: parseInputText(intent.inputText),
      errorText: context.redactToolErrors ? MASKED_TOOL_ERROR_TEXT : intent.error.message,
      providerExecuted: tool.providerExecuted,
      dynamic: tool.dynamic,
      providerMetadata: buildToolStashMetadata(tool.reasoningSignature),
    }),
  );
  settleTool(tool);
}

/**
 * Handles tool-input intents (start, deltas, available, input error).
 *
 * @internal
 */
export function emitToolInputIntent(
  intent: Extract<
    TranslatorIntent,
    {
      type: "tool-input-start" | "tool-input-delta" | "tool-input-available" | "tool-input-error";
    }
  >,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  switch (intent.type) {
    case "tool-input-start": {
      const tool = toolState(context, intent.toolCallId, intent.toolName);
      tool.providerExecuted = intent.providerExecuted ?? tool.providerExecuted;
      tool.dynamic = !context.staticTools.has(intent.toolName);
      if (intent.reasoningSignature !== undefined) {
        tool.reasoningSignature = intent.reasoningSignature;
      }
      sink.outputs.push(
        toolInputStartChunk({
          toolCallId: intent.toolCallId,
          toolName: intent.toolName,
          providerExecuted: tool.providerExecuted,
          dynamic: tool.dynamic,
          providerMetadata: buildToolStashMetadata(tool.reasoningSignature),
        }),
      );
      return;
    }
    case "tool-input-delta":
      sink.outputs.push(toolInputDeltaChunk(intent.toolCallId, intent.inputTextDelta));
      return;
    case "tool-input-available":
      emitToolInputAvailable(intent, context, sink);
      return;
    case "tool-input-error":
      emitToolInputError(intent, context, sink);
      return;
  }
}

/**
 * Emits a tool-output-available chunk; unserializable output settles
 * as a tool error with fixed text (QA1-D11), never a stripped success
 * or a throw across the stream boundary.
 */
function emitToolOutputAvailable(
  intent: Extract<TranslatorIntent, { type: "tool-output-available" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  const tool = toolState(context, intent.toolCallId, intent.toolName);
  const sanitized = sanitizeChunkPayload(
    sink,
    contentToUiOutput(intent.content, {
      onWarning: (warning) => {
        sink.warnings.push(warning);
      },
    }),
  );
  if (!sanitized.ok) {
    sink.warnings.push(
      makeWarning(
        "json-lossy-conversion",
        `Tool output for call "${intent.toolCallId}" could not be serialized as JSON; tool-output-error emitted.`,
      ),
    );
    sink.outputs.push(
      toolOutputErrorChunk({
        toolCallId: intent.toolCallId,
        errorText: "Tool output could not be serialized as JSON.",
        providerExecuted: tool.providerExecuted,
        dynamic: tool.dynamic,
      }),
    );
    settleTool(tool);
    return;
  }
  sink.outputs.push(
    toolOutputAvailableChunk({
      toolCallId: intent.toolCallId,
      output: sanitized.value,
      providerExecuted: tool.providerExecuted,
      dynamic: tool.dynamic,
      preliminary: intent.preliminary === true,
    }),
  );
  if (intent.preliminary !== true) {
    settleTool(tool);
  }
}

/**
 * Handles tool-output intents (available, error, denied, progress).
 *
 * @internal
 */
export function emitToolOutputIntent(
  intent: Extract<
    TranslatorIntent,
    {
      type: "tool-output-available" | "tool-output-error" | "tool-output-denied" | "tool-progress";
    }
  >,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  switch (intent.type) {
    case "tool-output-available":
      emitToolOutputAvailable(intent, context, sink);
      return;
    case "tool-output-error": {
      const tool = toolState(context, intent.toolCallId);
      sink.outputs.push(
        toolOutputErrorChunk({
          toolCallId: intent.toolCallId,
          errorText: context.redactToolErrors ? MASKED_TOOL_ERROR_TEXT : intent.errorText,
          providerExecuted: tool.providerExecuted,
          dynamic: tool.dynamic,
        }),
      );
      settleTool(tool);
      return;
    }
    case "tool-output-denied": {
      const tool = toolState(context, intent.toolCallId);
      sink.outputs.push(toolOutputDeniedChunk(intent.toolCallId));
      settleTool(tool);
      return;
    }
    case "tool-progress":
      sink.outputs.push(
        dataChunk({
          name: "strands-tool-progress",
          data: intent.data,
          id: intent.toolCallId,
          transient: true,
        }),
      );
      return;
  }
}
