/**
 * Root compositions (SPEC §10.1, ADR-037): wiring only, no new logic.
 *
 * The root `agentCoreSource` is pre-wired with the Strands dialect
 * translator so the happy path works from a single root import; the
 * `./agentcore` subpath export remains unwrapped for consumers who
 * compose the seam explicitly.
 *
 * @packageDocumentation
 */

import type { InferUIMessageChunk, UIMessage } from "ai";

import { agentCoreSource as unwrappedAgentCoreSource } from "./agentcore/source.js";
import type { AgentCoreSourceOptions } from "./agentcore/source.js";
import { canonicalToUIMessageChunks, type CanonicalToChunkOptions } from "./ai-sdk/chunks.js";
import { uiMessagesToCanonical, type UiToCanonicalOptions } from "./ai-sdk/messages-in.js";
import type { CanonicalEventSource, RunOutcome } from "./core/ports.js";
import type { StreamObservers } from "./core/observers.js";
import type { AdapterWarning } from "./core/warnings.js";
import { strandsDialectTranslator } from "./strands/events.js";
import { strandsEventsToCanonical, type StrandsToCanonicalOptions } from "./strands/events.js";
import {
  canonicalToStrandsMessages,
  type CanonicalToStrandsOptions,
  type StrandsHistory,
} from "./strands/messages-in.js";

/** Observer failures never break the stream (SPEC §8). */
async function ignoreObserverFailure(observed: void | Promise<void>): Promise<void> {
  try {
    await observed;
  } catch {
    // Intentionally ignored: warning observers are non-fatal.
  }
}

/**
 * Creates an AgentCore canonical event source pre-wired with the
 * Strands dialect translator (ADR-037). Pass `strandsTranslator` in
 * `options` to override the default wiring.
 *
 * @param options - AgentCore source options (transport required).
 * @returns The canonical event source for one AgentCore-backed run.
 * @public
 */
export function agentCoreSource(options: AgentCoreSourceOptions): CanonicalEventSource {
  return unwrappedAgentCoreSource({
    ...options,
    strandsTranslator: options.strandsTranslator ?? strandsDialectTranslator,
  });
}

/**
 * Options for {@link translateStrandsStream}: chunk-emission options
 * plus Strands dialect options under `strands`, and stream observers
 * whose `onWarning` is mapped onto the chunk warning sink.
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §10.1 generic name
export type TranslateStrandsStreamOptions<UI_MESSAGE extends UIMessage = UIMessage> =
  CanonicalToChunkOptions<UI_MESSAGE> & {
    /** Strands dialect translation options. */
    readonly strands?: StrandsToCanonicalOptions | undefined;
    /** Stream observers; `onWarning` also receives chunk warnings. */
    readonly observers?: StreamObservers | undefined;
  };

/**
 * Translates a raw Strands event stream (in-process events or AgentCore
 * wire JSON) directly into a UI message chunk stream for `useChat`:
 * `canonicalToUIMessageChunks(strandsEventsToCanonical(events))`.
 *
 * @param events - Raw Strands stream events (unknown-shaped, guarded).
 * @param options - Chunk, dialect, and observer options.
 * @returns A chunk generator whose return value is the run outcome.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §10.1 generic name
export function translateStrandsStream<UI_MESSAGE extends UIMessage = UIMessage>(
  events: AsyncIterable<unknown>,
  options?: TranslateStrandsStreamOptions<UI_MESSAGE>,
): AsyncGenerator<InferUIMessageChunk<UI_MESSAGE>, RunOutcome> {
  const chunkWarning = options?.onWarning;
  const observerWarning = options?.observers?.onWarning;
  const onWarning =
    chunkWarning === undefined && observerWarning === undefined
      ? undefined
      : (warning: AdapterWarning): void => {
          chunkWarning?.(warning);
          const observed = observerWarning?.(warning);
          if (observed !== undefined) {
            void ignoreObserverFailure(observed);
          }
        };
  const { strands, observers: _observers, ...chunkOptions } = options ?? {};
  return canonicalToUIMessageChunks(strandsEventsToCanonical(events, strands), {
    ...chunkOptions,
    ...(onWarning !== undefined ? { onWarning } : {}),
  });
}

/**
 * Converts UI messages (as posted by `useChat`) into the Strands
 * history form an agent invocation consumes:
 * `canonicalToStrandsMessages(uiMessagesToCanonical(messages))`.
 *
 * @param messages - UI messages from the chat request.
 * @param options - UI→canonical and canonical→Strands options.
 * @returns The Strands history (messages plus extracted system prompt).
 * @public
 */
export function toStrandsInput(
  messages: readonly UIMessage[],
  options?: UiToCanonicalOptions & CanonicalToStrandsOptions,
): StrandsHistory {
  return canonicalToStrandsMessages(uiMessagesToCanonical(messages, options), options);
}
