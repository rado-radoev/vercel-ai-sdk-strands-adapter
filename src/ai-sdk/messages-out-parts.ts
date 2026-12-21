/**
 * Canonical part → UI part builders for `canonicalToUIMessages`
 * (SPEC §4.2). Split from `messages-out.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type {
  CanonicalFile,
  JsonValue,
  CanonicalSource,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
} from "../core/messages.js";
import { AdapterInputError } from "../core/errors.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { buildToolStashMetadata } from "./stash.js";
import { contentToUiOutput } from "./tool-output.js";

/** Structural record view of a UI part under construction. */
export type UiPartRecord = Record<string, unknown>;

export function fileUrl(file: CanonicalFile): string | undefined {
  if (file.url !== undefined) {
    return file.url;
  }
  if (file.data !== undefined) {
    return `data:${file.mediaType};base64,${file.data}`;
  }
  return undefined;
}

/**
 * Builds the `strands-file-location` degradation payload for a canonical
 * file that cannot be emitted as a UI file part/chunk (ADR-034): the S3
 * identity (uri, bucket, key, region) survives in UI history.
 */
export function fileLocationData(file: CanonicalFile): Record<string, JsonValue> {
  const data: Record<string, JsonValue> = { mediaType: file.mediaType };
  if (file.location !== undefined) {
    data["uri"] = `s3://${file.location.bucket}/${file.location.key}`;
    data["bucket"] = file.location.bucket;
    data["key"] = file.location.key;
    if (file.location.region !== undefined) {
      data["region"] = file.location.region;
    }
  } else if (file.url !== undefined) {
    data["uri"] = file.url;
  }
  if (file.filename !== undefined) {
    data["filename"] = file.filename;
  }
  return data;
}

export function sourcePart(sourceId: string, source: CanonicalSource): UiPartRecord {
  if (source.kind === "url") {
    return {
      type: "source-url",
      sourceId,
      url: source.url,
      ...(source.title !== undefined ? { title: source.title } : {}),
    };
  }
  return {
    type: "source-document",
    sourceId,
    mediaType: source.mediaType,
    title: source.title,
    ...(source.filename !== undefined ? { filename: source.filename } : {}),
  };
}

export function toolPartSkeleton(
  call: CanonicalToolCallPart,
  staticTools: ReadonlySet<string>,
): UiPartRecord {
  const isStatic = staticTools.has(call.toolName);
  const stash = buildToolStashMetadata(call.reasoningSignature);
  return {
    ...(isStatic
      ? { type: `tool-${call.toolName}` }
      : { type: "dynamic-tool", toolName: call.toolName }),
    toolCallId: call.toolCallId,
    input: call.input,
    ...(call.providerExecuted !== undefined ? { providerExecuted: call.providerExecuted } : {}),
    ...(stash !== undefined ? { callProviderMetadata: stash } : {}),
  };
}

/**
 * Builds the persistent `data-strands-interrupt` linkage part for a
 * tool call whose approval records an interrupt id (ADR-038.1), so UI
 * history carries the linkage a later approval turn reads back.
 * Returns `undefined` when no interrupt linkage is recorded.
 */
export function interruptLinkagePart(call: CanonicalToolCallPart): UiPartRecord | undefined {
  const approval = call.approval;
  if (approval?.interruptId === undefined) {
    return undefined;
  }
  return {
    type: "data-strands-interrupt",
    id: approval.approvalId,
    data: {
      approvalId: approval.approvalId,
      interruptId: approval.interruptId,
      toolCallId: call.toolCallId,
    },
  };
}

export function applyApprovalState(part: UiPartRecord, call: CanonicalToolCallPart): void {
  const approval = call.approval;
  if (approval === undefined) {
    part["state"] = "input-available";
    return;
  }
  if (approval.status === "requested") {
    part["state"] = "approval-requested";
    part["approval"] = { id: approval.approvalId };
    return;
  }
  part["state"] = "approval-responded";
  part["approval"] = {
    id: approval.approvalId,
    approved: approval.status === "approved",
    ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
  };
}

/** Denial text shared with the Strands dialect's denied-result mapping. */
const DENIED_TOOL_RESULT_TEXT = "Tool execution denied by user";

export function applyResult(
  part: UiPartRecord,
  call: CanonicalToolCallPart,
  result: CanonicalToolResultPart,
  warn: (warning: AdapterWarning) => void,
): void {
  if (result.status === "success") {
    let output: JsonValue;
    try {
      output = contentToUiOutput(result.content, { onWarning: warn });
    } catch (thrown) {
      // Corrupt canonical input: circular content can never reach UI
      // history as a stripped success (QA1-D11).
      throw new AdapterInputError("Tool result content is not JSON-serializable.", {
        issues: [`circular tool result content: ${result.toolCallId}`],
        cause: thrown,
      });
    }
    part["state"] = "output-available";
    part["output"] = output;
    return;
  }
  if (result.status === "error") {
    let firstText: string | undefined;
    for (const item of result.content) {
      if (item.type === "text") {
        firstText = item.text;
        break;
      }
    }
    part["state"] = "output-error";
    part["errorText"] = result.errorText ?? firstText ?? "Tool execution failed.";
    return;
  }
  if (call.approval === undefined) {
    // QA2-D20: never fabricate an approval id from the toolCallId. A
    // denied result with no recorded approval state renders as an
    // error carrying the denial text (the UI output-denied shape
    // requires a real approval id), with a loud warning.
    warn(
      makeWarning(
        "history-repaired",
        `Denied tool result for ${call.toolCallId} has no approval state; rendered as output-error without a fabricated approval id.`,
      ),
    );
    part["state"] = "output-error";
    part["errorText"] = DENIED_TOOL_RESULT_TEXT;
    return;
  }
  part["state"] = "output-denied";
  part["approval"] = {
    id: call.approval.approvalId,
    approved: false,
    ...(call.approval.reason !== undefined ? { reason: call.approval.reason } : {}),
  };
}
