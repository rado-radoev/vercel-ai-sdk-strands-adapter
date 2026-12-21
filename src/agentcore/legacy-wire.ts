/**
 * Legacy WireEvent dialect (SPEC §6.5.2).
 *
 * The user's existing agent yields `{data: WireEvent}` frames. The guard
 * is field-based (RC-12): `type` in the legacy set **and** the legacy
 * field shape present **and** the canonical base fields absent — a frame
 * with `runId`/`sequence` is canonical, never legacy. The mapper
 * translates WireEvents to canonical event drafts (the normalizer stamps
 * `runId`/`sequence` and owns run/step framing). This is the sole
 * legacy implementation (ADR-036); citation mapping follows SPEC §5.3,
 * resolving document citations through the caller's document registry.
 *
 * @packageDocumentation
 */

import type { DocumentRegistryEntry } from "../core/documents.js";
import { UpstreamProtocolError, serializeError } from "../core/errors.js";
import type {
  CanonicalEventOf,
  CanonicalEventType,
  CanonicalFinishReason,
  TokenUsage,
} from "../core/events.js";
import { toJsonValue } from "../core/json.js";
import type { SerializedAdapterError } from "../core/errors.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { pushLegacyCitation, type LegacyCitationState } from "./legacy-citation.js";
import { isRecord, type LegacyWireEvent } from "./legacy-guard.js";
import { legacyOutputToContent, mapStopReason, mapUsage } from "./legacy-output.js";

/** A canonical event without its base fields (stamped by the normalizer). */
export type CanonicalDraft<T extends CanonicalEventType = CanonicalEventType> =
  T extends CanonicalEventType ? Omit<CanonicalEventOf<T>, "runId" | "sequence"> : never;

/** Terminal outcome signalled by a legacy `done`/`error` event. */
export type LegacyTerminal =
  | {
      readonly kind: "finished";
      readonly finishReason: CanonicalFinishReason;
      readonly usage?: TokenUsage | undefined;
    }
  | {
      readonly kind: "error";
      readonly error: SerializedAdapterError;
      readonly usage?: TokenUsage | undefined;
    }
  | { readonly kind: "aborted"; readonly usage?: TokenUsage | undefined };

/** Result of pushing one WireEvent through the mapper. */
export type LegacyPushResult = {
  readonly drafts: readonly CanonicalDraft[];
  readonly warnings: readonly AdapterWarning[];
  readonly terminal?: LegacyTerminal | undefined;
  /** Held usage surfaced by `close()` when no terminal carried it. */
  readonly usage?: TokenUsage | undefined;
};

/** Stateful legacy WireEvent mapper. */
export type LegacyWireMapper = {
  push(event: LegacyWireEvent): LegacyPushResult;
  close(): LegacyPushResult;
};

/**
 * Options for {@link createLegacyWireMapper}.
 *
 * @internal
 */
export type LegacyWireMapperOptions = {
  /** Registry resolving document citation indexes to document sources. */
  readonly documents?: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
};

type MapperState = {
  openBlock: "text" | "reasoning" | undefined;
  heldUsage: TokenUsage | undefined;
  readonly citations: LegacyCitationState;
};

function closeBlocks(state: MapperState, drafts: CanonicalDraft[]): void {
  if (state.openBlock === "text") {
    drafts.push({
      type: "text-end",
      blockId: "text-0",
      ...(state.citations.textCitations.length === 0
        ? {}
        : { citations: state.citations.textCitations }),
    });
    state.citations.textCitations = [];
  } else if (state.openBlock === "reasoning") {
    drafts.push({ type: "reasoning-end", blockId: "reasoning-0" });
  }
  state.openBlock = undefined;
}

function pushTextDelta(
  state: MapperState,
  event: LegacyWireEvent,
  kind: "text" | "reasoning",
  drafts: CanonicalDraft[],
): void {
  if (state.openBlock !== kind) {
    closeBlocks(state, drafts);
    if (kind === "text") {
      drafts.push({ type: "text-start", blockId: "text-0" });
      // Citations held while no text block was open attach to this
      // block's text-end.
      state.citations.textCitations.push(...state.citations.pendingCitations);
      state.citations.pendingCitations = [];
    } else {
      drafts.push({ type: "reasoning-start", blockId: "reasoning-0" });
    }
    state.openBlock = kind;
  }
  const text = event["text"] as string;
  if (kind === "text") {
    drafts.push({ type: "text-delta", blockId: "text-0", delta: text });
  } else {
    drafts.push({ type: "reasoning-delta", blockId: "reasoning-0", delta: text });
  }
}

function pushToolEvent(state: MapperState, event: LegacyWireEvent, drafts: CanonicalDraft[]): void {
  switch (event.type) {
    case "tool-input-start":
      closeBlocks(state, drafts);
      drafts.push({
        type: "tool-input-start",
        toolCallId: event["toolCallId"] as string,
        toolName: event["toolName"] as string,
        providerExecuted: true,
      });
      return;
    case "tool-input-delta":
      drafts.push({
        type: "tool-input-delta",
        toolCallId: event["toolCallId"] as string,
        inputTextDelta: event["inputTextDelta"] as string,
      });
      return;
    case "tool-call":
      closeBlocks(state, drafts);
      drafts.push({
        type: "tool-input-available",
        toolCallId: event["toolCallId"] as string,
        toolName: event["toolName"] as string,
        input: toJsonValue(event["input"]),
        providerExecuted: true,
      });
      return;
    case "tool-output":
      closeBlocks(state, drafts);
      drafts.push({
        type: "tool-output-available",
        toolCallId: event["toolCallId"] as string,
        content: legacyOutputToContent(event["output"]),
      });
      return;
    case "tool-output-error":
      closeBlocks(state, drafts);
      drafts.push({
        type: "tool-output-error",
        toolCallId: event["toolCallId"] as string,
        errorText: event["errorText"] as string,
      });
      return;
    case "tool-progress":
      drafts.push({
        type: "tool-progress",
        toolCallId: event["toolCallId"] as string,
        data: toJsonValue(event["data"]),
      });
      return;
    default:
      return;
  }
}

function legacyErrorDetail(rawError: unknown): string {
  if (typeof rawError === "string") {
    return rawError;
  }
  if (isRecord(rawError)) {
    const message = rawError["message"];
    return typeof message === "string" ? message : "unknown legacy error";
  }
  return String(rawError);
}

/** Maximum legacy error detail kept in `cause` (ADR-045.2). */
const LEGACY_ERROR_DETAIL_CAP = 500;

function pushTerminalEvent(
  state: MapperState,
  event: LegacyWireEvent,
  drafts: CanonicalDraft[],
  warnings: AdapterWarning[],
): LegacyTerminal {
  if (event.type === "error" && state.openBlock === "text") {
    warnings.push(
      makeWarning("text-truncated", "Open text block closed by an abnormal terminal.", "text-end"),
    );
  }
  closeBlocks(state, drafts);
  const usage = state.heldUsage;
  if (event.type === "error") {
    // ADR-045.2: the serialized message is fixed adapter text; the
    // legacy detail (truncated) travels in `cause` only.
    const detail = legacyErrorDetail(event["error"]).slice(0, LEGACY_ERROR_DETAIL_CAP);
    return {
      kind: "error",
      error: serializeError(
        new UpstreamProtocolError("Legacy agent reported an error.", {
          cause: new Error(detail),
        }),
      ),
      ...(usage !== undefined ? { usage } : {}),
    };
  }
  const terminal = mapStopReason(event["stopReason"]);
  if (usage !== undefined) {
    return { ...terminal, usage };
  }
  return terminal;
}

/**
 * Creates a stateful legacy WireEvent mapper (SPEC §6.5.2).
 *
 * Text and reasoning blocks use the fixed ids `text-0`/`reasoning-0`,
 * mirroring the existing route's behavior; switching kinds closes the
 * other block. Tool events close open blocks first. Citations map per
 * SPEC §5.3: web citations dedupe by url+title into `source` (url)
 * events, document citations resolve through the documents registry
 * into `source` (document) events, and unresolved citations travel as
 * `strands-citation` data with a `citation-document-unresolved`
 * warning. Resolved citations attach to the open text block at
 * `text-end`.
 *
 * @param options - Documents registry for citation resolution.
 * @returns The mapper.
 * @internal
 */
export function createLegacyWireMapper(options?: LegacyWireMapperOptions): LegacyWireMapper {
  const state: MapperState = {
    openBlock: undefined,
    heldUsage: undefined,
    citations: {
      sourceCounter: 0,
      seenCitations: new Set(),
      textCitations: [],
      pendingCitations: [],
      documents: options?.documents,
      textOpen: () => state.openBlock === "text",
    },
  };
  const push = (event: LegacyWireEvent): LegacyPushResult => {
    const drafts: CanonicalDraft[] = [];
    const warnings: AdapterWarning[] = [];
    switch (event.type) {
      case "text-delta":
        pushTextDelta(state, event, "text", drafts);
        return { drafts, warnings };
      case "reasoning-delta":
        pushTextDelta(state, event, "reasoning", drafts);
        return { drafts, warnings };
      case "citation":
        pushLegacyCitation(state.citations, event, drafts, warnings);
        return { drafts, warnings };
      case "usage":
        state.heldUsage = mapUsage(event["usage"] as Readonly<Record<string, unknown>>);
        return { drafts, warnings };
      case "error":
      case "done":
        return { drafts, warnings, terminal: pushTerminalEvent(state, event, drafts, warnings) };
      default:
        pushToolEvent(state, event, drafts);
        return { drafts, warnings };
    }
  };
  const close = (): LegacyPushResult => {
    const drafts: CanonicalDraft[] = [];
    const warnings: AdapterWarning[] = [];
    if (state.openBlock === "text") {
      warnings.push(
        makeWarning(
          "text-truncated",
          "Open text block closed at end of stream without a terminal.",
          "text-end",
        ),
      );
    }
    closeBlocks(state, drafts);
    return {
      drafts,
      warnings,
      ...(state.heldUsage !== undefined ? { usage: state.heldUsage } : {}),
    };
  };
  return { push, close };
}
