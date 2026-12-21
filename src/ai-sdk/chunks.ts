/**
 * `CanonicalEvent[] → UIMessageChunk` stream (SPEC §5.6).
 *
 * Drives the core translator (`driveTranslator`) over a canonical event
 * stream and maps repaired intents to UI message chunks through the
 * ADR-031 chunk emitter. Settling is the core driver's: aborts and
 * upstream throws become terminal intents, EOF without a terminal
 * becomes a protocol-violation `run-error`, and the upstream iterator's
 * `return()` is always called. The generator's return value is the
 * settled {@link RunOutcome}.
 *
 * @packageDocumentation
 */

import type { InferUIMessageChunk, UIMessage } from "ai";

import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome } from "../core/ports.js";
import { driveTranslator } from "../core/translator/driver.js";
import type { UiChunk } from "./chunk-builders.js";
import { createChunkEmitter, type CanonicalToChunkOptions } from "./chunk-emitter.js";
import { resolveInterruptedFinishReason } from "./finish-reason-probe.js";

export type { CanonicalToChunkOptions } from "./chunk-emitter.js";
export { normalizeFinishReason } from "./chunk-emitter.js";

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function translatorOptionsFor<UI_MESSAGE extends UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): Parameters<typeof driveTranslator<UiChunk>>[2] {
  return {
    ...(options?.clientTools !== undefined ? { clientTools: options.clientTools } : {}),
    ...(options?.maxToolInputBytes !== undefined
      ? { maxToolInputBytes: options.maxToolInputBytes }
      : {}),
    ...(options?.onProtocolViolation !== undefined
      ? { onProtocolViolation: options.onProtocolViolation }
      : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    hooks: hooksFor(options),
  };
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
function hooksFor<UI_MESSAGE extends UIMessage>(
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): NonNullable<NonNullable<Parameters<typeof driveTranslator<UiChunk>>[2]>["hooks"]> {
  return {
    ...(options?.onWarning !== undefined ? { onWarning: options.onWarning } : {}),
    ...(options?.onIntent !== undefined ? { onIntent: options.onIntent } : {}),
  };
}

/**
 * Converts a canonical event stream to a UI message chunk stream
 * (SPEC §5.6).
 *
 * @param events - The canonical event stream.
 * @param options - Chunk emission options.
 * @returns An async generator of chunks; its return value is the outcome.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §5.6 generic name
export async function* canonicalToUIMessageChunks<UI_MESSAGE extends UIMessage = UIMessage>(
  events: AsyncIterable<CanonicalEvent>,
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): AsyncGenerator<InferUIMessageChunk<UI_MESSAGE>, RunOutcome> {
  const resolvedOptions: CanonicalToChunkOptions<UI_MESSAGE> = {
    ...options,
    interruptedFinishReason: await resolveInterruptedFinishReason(options?.interruptedFinishReason),
  };
  const emitter = createChunkEmitter(resolvedOptions);
  const driven = driveTranslator<UiChunk>(events, emitter, translatorOptionsFor(options));
  // Boundary cast (SPEC §13 Q1 fallback): chunks are built against the
  // v6∩v7 subset; the generic InferUIMessageChunk cannot be constructed
  // per-UI_MESSAGE without casts. Oracle tests prove both majors accept
  // every emitted shape.
  const outcome = yield* driven as AsyncGenerator<InferUIMessageChunk<UI_MESSAGE>, RunOutcome>;
  return outcome;
}
