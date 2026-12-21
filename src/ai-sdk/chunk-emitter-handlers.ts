/**
 * Intent handlers for the chunk emitter (SPEC §5.6).
 *
 * Each handler maps one repaired canonical intent to zero or more
 * `UIMessageChunk`s appended to the sink, plus any warnings. Handlers are
 * total and non-throwing: consumer callbacks are invoked through the
 * defensive wrappers on {@link EmitterContext}.
 *
 * @packageDocumentation
 */

import type { FinishReason } from "ai";

import type { CanonicalFile, JsonValue } from "../core/messages.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { validateDataName } from "../core/data-names.js";
import {
  dataChunk,
  fileChunk,
  finishStepChunk,
  reasoningDeltaChunk,
  reasoningEndChunk,
  reasoningStartChunk,
  sourceDocumentChunk,
  sourceUrlChunk,
  startChunk,
  startStepChunk,
  textDeltaChunk,
  textEndChunk,
  textStartChunk,
  type UiChunk,
} from "./chunk-builders.js";
import { fileLocationData } from "./messages-out-parts.js";
import { buildReasoningStashMetadata } from "./stash.js";

/** Per-tool-call chunk state tracked by the emitter. */
export type ToolChunkState = {
  providerExecuted: boolean | undefined;
  dynamic: boolean;
  inputAvailableEmitted: boolean;
  reasoningSignature: string | undefined;
  settled: boolean;
};

/** Per-run emitter state. */
export type EmitterState = {
  started: boolean;
  /**
   * Start framing held until the next intent: `start` is always
   * emitted ahead of the run's first other chunk — including a
   * pre-content `run-error` (ADR-041, QA2-D16) — so the pending start
   * flushes before whatever intent follows `run-started`.
   */
  pendingStart: UiChunk[];
  stepsEmitted: number;
  stepOpen: boolean;
  readonly reasoningStarts: Set<string>;
  readonly sourceIds: Set<string>;
  readonly tools: Map<string, ToolChunkState>;
};

/** Resolved emitter configuration plus defensive callback wrappers. */
export type EmitterContext = {
  readonly state: EmitterState;
  readonly interruptedFinishReason: FinishReason;
  readonly sendReasoning: boolean;
  readonly sendSources: boolean;
  readonly sendUsage: boolean;
  readonly sendLifecycleData: boolean;
  readonly redactToolErrors: boolean;
  readonly staticTools: ReadonlySet<string>;
  readonly maxFileBytes: number;
  readonly messageId: string | undefined;
  readonly safeGenerateId: () => string;
  readonly safeMessageMetadata: (intent: TranslatorIntent) => unknown;
  readonly safeFormatError: (intent: Extract<TranslatorIntent, { type: "run-error" }>) => string;
  readonly resolveFileUrl: ((file: CanonicalFile) => string | undefined) | undefined;
  /** Run abort signal; decides abort-chunk provenance (QA2-D17). */
  readonly signal: AbortSignal | undefined;
};

/** Output sink for one intent: chunks plus warnings. */
export type EmitterSink = {
  readonly outputs: UiChunk[];
  readonly warnings: AdapterWarning[];
};

export function lifecycle(data: Record<string, JsonValue>): UiChunk {
  return dataChunk({ name: "strands-lifecycle", data, id: undefined, transient: true });
}

/**
 * Handles run/step framing intents.
 *
 * @param intent - A framing intent.
 * @param context - Emitter context.
 * @param sink - Output sink.
 * @internal
 */
export function emitFramingIntent(
  intent: Extract<TranslatorIntent, { type: "run-started" | "step-started" | "step-finished" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  const { state } = context;
  if (intent.type === "run-started") {
    if (!state.started) {
      state.started = true;
      const messageId = context.messageId ?? intent.messageId ?? context.safeGenerateId();
      state.pendingStart.push(startChunk(messageId, context.safeMessageMetadata(intent)));
      if (context.sendLifecycleData) {
        state.pendingStart.push(lifecycle({ event: "run-started", runId: intent.runId }));
      }
    }
    return;
  }
  if (intent.type === "step-started") {
    state.stepOpen = true;
    state.stepsEmitted += 1;
    sink.outputs.push(startStepChunk());
    if (context.sendLifecycleData) {
      const data: Record<string, JsonValue> = { event: "step-started", stepId: intent.stepId };
      if (intent.attempt !== undefined) {
        data["attempt"] = intent.attempt;
      }
      sink.outputs.push(lifecycle(data));
    }
    return;
  }
  state.stepOpen = false;
  sink.outputs.push(finishStepChunk());
  if (context.sendLifecycleData) {
    const data: Record<string, JsonValue> = { event: "step-finished", stepId: intent.stepId };
    if (intent.finishReason !== undefined) {
      data["finishReason"] = intent.finishReason;
    }
    sink.outputs.push(lifecycle(data));
  }
}

/**
 * Handles text and reasoning intents.
 *
 * @param intent - A text or reasoning intent.
 * @param context - Emitter context.
 * @param sink - Output sink.
 * @internal
 */
export function emitTextIntent(
  intent: Extract<
    TranslatorIntent,
    {
      type:
        | "text-start"
        | "text-delta"
        | "text-end"
        | "reasoning-start"
        | "reasoning-delta"
        | "reasoning-end";
    }
  >,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  switch (intent.type) {
    case "text-start":
      sink.outputs.push(textStartChunk(intent.blockId));
      return;
    case "text-delta":
      sink.outputs.push(textDeltaChunk(intent.blockId, intent.delta));
      return;
    case "text-end":
      sink.outputs.push(textEndChunk(intent.blockId));
      return;
    case "reasoning-start":
      if (context.sendReasoning) {
        context.state.reasoningStarts.add(intent.blockId);
        sink.outputs.push(reasoningStartChunk(intent.blockId));
      }
      return;
    case "reasoning-delta":
      if (context.sendReasoning) {
        sink.outputs.push(reasoningDeltaChunk(intent.blockId, intent.delta));
      }
      return;
    case "reasoning-end":
      if (context.sendReasoning) {
        if (!context.state.reasoningStarts.has(intent.blockId)) {
          context.state.reasoningStarts.add(intent.blockId);
          sink.warnings.push(
            makeWarning(
              "repair-synthesized-start",
              `Reasoning block ${intent.blockId} ended without a start; start synthesized.`,
            ),
          );
          sink.outputs.push(reasoningStartChunk(intent.blockId));
        }
        sink.outputs.push(reasoningEndChunk(intent.blockId, buildReasoningStashMetadata(intent)));
      }
      return;
  }
}

function emitFileIntent(file: CanonicalFile, context: EmitterContext, sink: EmitterSink): void {
  // Location-bearing files (ADR-034) reach `resolveFileUrl` below with
  // their S3 location attached; unresolved locations degrade to a
  // persistent data chunk carrying the full location identity.
  const degrade = (): void => {
    sink.warnings.push(
      makeWarning(
        "unsupported-media-dropped",
        "File could not be emitted as a file chunk; degraded to strands-file-location data.",
      ),
    );
    const data = fileLocationData(file);
    sink.outputs.push(
      dataChunk({ name: "strands-file-location", data, id: undefined, transient: false }),
    );
  };
  const estimatedBytes = file.data === undefined ? 0 : Math.floor((file.data.length * 3) / 4);
  if (estimatedBytes > context.maxFileBytes) {
    degrade();
    return;
  }
  if (file.url !== undefined && !file.url.startsWith("s3://")) {
    sink.outputs.push(fileChunk(file.url, file.mediaType));
    return;
  }
  let resolved: string | undefined;
  try {
    resolved = context.resolveFileUrl?.(file);
  } catch {
    resolved = undefined;
  }
  if (resolved !== undefined) {
    sink.outputs.push(fileChunk(resolved, file.mediaType));
    return;
  }
  if (file.data !== undefined) {
    sink.outputs.push(fileChunk(`data:${file.mediaType};base64,${file.data}`, file.mediaType));
    return;
  }
  degrade();
}

/**
 * Handles source, file, and data intents.
 *
 * @param intent - A source, file, or data intent.
 * @param context - Emitter context.
 * @param sink - Output sink.
 * @internal
 */
export function emitContentIntent(
  intent: Extract<TranslatorIntent, { type: "source" | "file" | "data" }>,
  context: EmitterContext,
  sink: EmitterSink,
): void {
  if (intent.type === "file") {
    emitFileIntent(intent.file, context, sink);
    return;
  }
  if (intent.type === "data") {
    const validation = validateDataName(intent.name);
    sink.warnings.push(...validation.warnings);
    if (validation.name !== undefined) {
      sink.outputs.push(
        dataChunk({
          name: validation.name,
          data: intent.data,
          id: intent.id,
          transient: intent.transient === true,
        }),
      );
    }
    return;
  }
  if (!context.sendSources) {
    return;
  }
  if (context.state.sourceIds.has(intent.sourceId)) {
    sink.warnings.push(
      makeWarning("source-deduped", `Duplicate source ${intent.sourceId} dropped.`, "source"),
    );
    return;
  }
  context.state.sourceIds.add(intent.sourceId);
  if (intent.source.kind === "url") {
    sink.outputs.push(sourceUrlChunk(intent.sourceId, intent.source.url, intent.source.title));
    return;
  }
  sink.outputs.push(
    sourceDocumentChunk({
      sourceId: intent.sourceId,
      mediaType: intent.source.mediaType,
      title: intent.source.title,
      filename: intent.source.filename,
    }),
  );
}
