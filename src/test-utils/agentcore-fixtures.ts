/**
 * Replay helpers for AgentCore SSE fixtures: parse raw bytes with the
 * production SSE parser and normalize through the production envelope
 * normalizer wired with the real Strands dialect translator (the root
 * composition default), collecting canonical events and warnings.
 */

import type { CanonicalEvent } from "../core/events.js";
import type { AdapterWarning } from "../core/warnings.js";
import { normalizeAgentCoreFrames } from "../agentcore/normalize.js";
import { parseSseStream, type SseFrame } from "../agentcore/sse.js";
import { strandsDialectTranslator } from "../strands/events.js";

/**
 * Parses SSE bytes (optionally pre-split into chunks) into frames.
 *
 * @param chunks - The byte chunks to feed the parser.
 * @returns The parsed frames.
 */
export async function parseSseChunks(chunks: readonly Uint8Array[]): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  async function* source(): AsyncGenerator<Uint8Array> {
    yield* chunks;
  }
  for await (const frame of parseSseStream(source())) {
    frames.push(frame);
  }
  return frames;
}

/**
 * Replays SSE fixture bytes through the AgentCore source path
 * (parser → normalizer → Strands dialect) with the fixture run ids.
 *
 * @param bytes - The raw SSE bytes.
 * @returns The canonical events and warnings.
 */
export async function replaySseFixture(bytes: Uint8Array): Promise<{
  canonical: CanonicalEvent[];
  warnings: AdapterWarning[];
}> {
  const warnings: AdapterWarning[] = [];
  const canonical: CanonicalEvent[] = [];
  const frames = await parseSseChunks([bytes]);
  async function* frameSource(): AsyncGenerator<SseFrame> {
    yield* frames;
  }
  for await (const event of normalizeAgentCoreFrames(frameSource(), {
    runId: "run-1",
    generateId: () => "msg-1",
    strandsTranslator: strandsDialectTranslator,
    onWarning: (warning) => {
      warnings.push(warning);
    },
  })) {
    canonical.push(event);
  }
  return { canonical, warnings };
}
