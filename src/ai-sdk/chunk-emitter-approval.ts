/**
 * Approval and interrupt intent handlers for the chunk emitter
 * (SPEC §5.6): approval requests emit the wire request chunk plus the
 * ADR-038.1 interrupt-linkage data chunk so UI history can record the
 * interrupt id; requests that cannot ride a tool part degrade to the
 * linkage data chunk alone. Split from `chunk-emitter-tools.ts` for
 * the module-size cap.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import { dataChunk, toolApprovalRequestChunk, type UiChunk } from "./chunk-builders.js";
import type { EmitterContext, EmitterSink } from "./chunk-emitter-handlers.js";

/**
 * Handles approval and interrupt intents.
 *
 * @param intent - An approval or interrupt intent.
 * @param context - Emitter context.
 * @param sink - Output sink.
 * @internal
 */
export function emitApprovalIntent(
  intent: Extract<
    TranslatorIntent,
    { type: "tool-approval-requested" | "tool-approval-responded" | "interrupt-requested" }
  >,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  if (intent.type === "tool-approval-responded") {
    // Approved: agent output follows. Denied: core synthesizes the
    // tool-output-denied intent. No chunk either way (SPEC §5.6).
    return;
  }
  if (intent.type === "interrupt-requested") {
    sink.outputs.push(interruptDataChunk(intent));
    return;
  }
  const tool =
    intent.toolCallId === undefined ? undefined : context.state.tools.get(intent.toolCallId);
  if (intent.toolCallId !== undefined && tool?.inputAvailableEmitted === true) {
    sink.outputs.push(toolApprovalRequestChunk(intent.approvalId, intent.toolCallId));
    // ADR-038.1: persist the approval→interrupt linkage in UI history
    // in BOTH branches, so a later approval-responded turn can record
    // the interrupt id from history instead of synthesizing one.
    if (intent.interruptId !== undefined) {
      sink.outputs.push(linkageDataChunk(intent));
    }
    return;
  }
  sink.outputs.push(approvalDegradeChunk(intent));
}

function interruptDataChunk(
  intent: Extract<TranslatorIntent, { type: "interrupt-requested" }>,
): UiChunk {
  const data: Record<string, JsonValue> = {
    interruptId: intent.interruptId,
    name: intent.name,
  };
  if (intent.reason !== undefined) {
    data["reason"] = intent.reason;
  }
  if (intent.source !== undefined) {
    data["source"] = intent.source;
  }
  return dataChunk({ name: "strands-interrupt", data, id: intent.interruptId, transient: false });
}

function linkageDataChunk(
  intent: Extract<TranslatorIntent, { type: "tool-approval-requested" }>,
): UiChunk {
  const data: Record<string, JsonValue> = { approvalId: intent.approvalId };
  if (intent.interruptId !== undefined) {
    data["interruptId"] = intent.interruptId;
  }
  if (intent.toolCallId !== undefined) {
    data["toolCallId"] = intent.toolCallId;
  }
  return dataChunk({ name: "strands-interrupt", data, id: intent.approvalId, transient: false });
}

function approvalDegradeChunk(
  intent: Extract<TranslatorIntent, { type: "tool-approval-requested" }>,
): UiChunk {
  const data: Record<string, JsonValue> = { approvalId: intent.approvalId };
  if (intent.interruptId !== undefined) {
    data["interruptId"] = intent.interruptId;
  }
  if (intent.toolCallId !== undefined) {
    data["toolCallId"] = intent.toolCallId;
  }
  if (intent.name !== undefined) {
    data["name"] = intent.name;
  }
  if (intent.reason !== undefined) {
    data["reason"] = intent.reason;
  }
  return dataChunk({ name: "strands-interrupt", data, id: intent.approvalId, transient: false });
}
