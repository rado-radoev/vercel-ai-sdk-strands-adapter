/**
 * Response-body helpers for the AgentCore source (SPEC §6.6): bounded
 * collection, NDJSON framing, and first-line sniffing.
 *
 * Every pull races the abort signal (ADR-039.1): a hanging body can
 * never hang settlement. NDJSON framing is byte-based with a
 * per-frame cap and linear scanning (QA2-D30/D50).
 *
 * @packageDocumentation
 */

import {
  createAbortRace,
  pullWithAbort,
  returnIteratorBounded,
  type AbortRace,
} from "../core/abort.js";
import { UpstreamProtocolError } from "../core/errors.js";
import { DEFAULT_MAX_FRAME_BYTES } from "../core/limits.js";
import type { SseFrame } from "./sse.js";

function raceFor(signal: AbortSignal | undefined): AbortRace | undefined {
  return signal === undefined ? undefined : createAbortRace(signal);
}

function abortReason(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new Error("Body read aborted.");
}

/**
 * Collects a byte stream up to a cap.
 *
 * @param body - The byte stream.
 * @param capBytes - Maximum bytes to accept.
 * @param signal - Abort signal raced against every pull.
 * @returns The collected bytes.
 * @throws {@link UpstreamProtocolError} When the cap is exceeded.
 * @internal
 */
export async function collectBodyBytes(
  body: AsyncIterable<Uint8Array>,
  capBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const race = raceFor(signal);
  const iterator = body[Symbol.asyncIterator]();
  try {
    for (;;) {
      const pulled = await pullWithAbort(iterator, race);
      if (pulled.kind === "aborted") {
        throw abortReason(signal);
      }
      if (pulled.kind === "threw") {
        throw pulled.error;
      }
      if (pulled.kind === "done") {
        break;
      }
      total += pulled.value.byteLength;
      if (total > capBytes) {
        throw new UpstreamProtocolError(
          `AgentCore response body exceeds the ${String(capBytes)}-byte cap.`,
        );
      }
      chunks.push(pulled.value);
    }
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Reads a bounded text excerpt of a body (error paths); never throws on
 * the cap — the excerpt is truncated instead. On abort or read
 * failure the excerpt collected so far is returned (best-effort
 * diagnostics).
 *
 * @param body - The byte stream.
 * @param capBytes - Maximum bytes to read.
 * @param signal - Abort signal raced against every pull.
 * @returns The decoded excerpt.
 * @internal
 */
export async function readBoundedText(
  body: AsyncIterable<Uint8Array>,
  capBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const race = raceFor(signal);
  const iterator = body[Symbol.asyncIterator]();
  try {
    for (;;) {
      if (total >= capBytes) {
        break;
      }
      const pulled = await pullWithAbort(iterator, race);
      if (pulled.kind !== "event") {
        break;
      }
      chunks.push(pulled.value);
      total += pulled.value.byteLength;
    }
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
  const merged = new Uint8Array(Math.min(total, capBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const slice = chunk.subarray(0, merged.length - offset);
    merged.set(slice, offset);
    offset += slice.byteLength;
    if (offset >= merged.length) {
      break;
    }
  }
  return new TextDecoder().decode(merged);
}

/**
 * Decodes bytes as UTF-8, rejecting invalid sequences.
 *
 * @param bytes - The bytes to decode.
 * @returns The decoded text.
 * @throws {@link UpstreamProtocolError} On invalid UTF-8.
 * @internal
 */
export function decodeTextFatal(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (thrown) {
    throw new UpstreamProtocolError("AgentCore response body is not valid UTF-8.", {
      cause: thrown,
    });
  }
}

async function* replayBody(
  prefix: readonly Uint8Array[],
  iterator: AsyncIterator<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const race = raceFor(signal);
  try {
    yield* prefix;
    for (;;) {
      const next = await iterator.next();
      if (next.done) {
        break;
      }
      yield next.value;
    }
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
}

/**
 * Peeks the first non-empty line of a body (bounded) for NDJSON
 * detection, returning a replay iterable that re-emits the peeked bytes.
 *
 * @param body - The byte stream.
 * @param signal - Abort signal raced against every pull.
 * @returns The first line text and the replayed body.
 * @internal
 */
export async function peekFirstLine(
  body: AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
): Promise<{
  readonly line: string;
  readonly replay: AsyncIterable<Uint8Array>;
}> {
  const iterator = body[Symbol.asyncIterator]();
  const prefix: Uint8Array[] = [];
  const decoder = new TextDecoder("utf-8");
  const race = raceFor(signal);
  let text = "";
  let total = 0;
  try {
    for (;;) {
      const newlineIndex = text.indexOf("\n");
      if (newlineIndex !== -1) {
        const line = text.slice(0, newlineIndex).trim();
        if (line.length > 0) {
          return { line, replay: replayBody(prefix, iterator, signal) };
        }
        text = text.slice(newlineIndex + 1);
        continue;
      }
      if (total > 65_536) {
        return { line: text.trim(), replay: replayBody(prefix, iterator, signal) };
      }
      const pulled = await pullWithAbort(iterator, race);
      if (pulled.kind === "aborted") {
        throw abortReason(signal);
      }
      if (pulled.kind === "threw") {
        throw pulled.error;
      }
      if (pulled.kind === "done") {
        text += decoder.decode();
        return { line: text.trim(), replay: replayBody(prefix, iterator, signal) };
      }
      prefix.push(pulled.value);
      total += pulled.value.byteLength;
      text += decoder.decode(pulled.value, { stream: true });
    }
  } catch (thrown) {
    await returnIteratorBounded(iterator, race);
    throw thrown;
  } finally {
    race?.dispose();
  }
}

/** Options for {@link ndjsonFrames}. */
export type NdjsonFrameOptions = {
  readonly maxFrameBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
};

function assembleLine(parts: readonly Uint8Array[], totalBytes: number): string {
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return new TextDecoder("utf-8").decode(merged);
}

/**
 * Frames an NDJSON body: each non-empty line becomes one frame.
 * Framing scans raw bytes for line feeds, so multi-byte UTF-8 split
 * across chunks is safe and scanning stays linear. A line exceeding
 * the per-frame cap throws {@link UpstreamProtocolError}.
 *
 * @param body - The byte stream.
 * @param options - Per-frame byte cap and abort signal.
 * @returns The frame stream.
 * @internal
 */
class NdjsonScanner {
  private parts: Uint8Array[] = [];
  private lineBytes = 0;
  private readonly maxFrameBytes: number;

  constructor(maxFrameBytes: number) {
    this.maxFrameBytes = maxFrameBytes;
  }

  private frameError(): UpstreamProtocolError {
    return new UpstreamProtocolError(
      `NDJSON frame exceeds the ${String(this.maxFrameBytes)}-byte cap.`,
    );
  }

  private takeLine(segment: Uint8Array): string {
    if (this.lineBytes + segment.byteLength > this.maxFrameBytes) {
      throw this.frameError();
    }
    this.parts.push(segment);
    const line = assembleLine(this.parts, this.lineBytes + segment.byteLength).trim();
    this.parts = [];
    this.lineBytes = 0;
    return line;
  }

  push(chunk: Uint8Array): SseFrame[] {
    const frames: SseFrame[] = [];
    let start = 0;
    for (let index = 0; index < chunk.byteLength; index += 1) {
      if (chunk[index] !== 0x0a) {
        continue;
      }
      const line = this.takeLine(chunk.subarray(start, index));
      start = index + 1;
      if (line.length > 0) {
        frames.push({ data: line });
      }
    }
    if (start < chunk.byteLength) {
      const rest = chunk.subarray(start);
      if (this.lineBytes + rest.byteLength > this.maxFrameBytes) {
        throw this.frameError();
      }
      this.parts.push(rest);
      this.lineBytes += rest.byteLength;
    }
    return frames;
  }

  finish(): SseFrame[] {
    const last = assembleLine(this.parts, this.lineBytes).trim();
    return last.length > 0 ? [{ data: last }] : [];
  }
}

export async function* ndjsonFrames(
  body: AsyncIterable<Uint8Array>,
  options?: NdjsonFrameOptions,
): AsyncGenerator<SseFrame> {
  const scanner = new NdjsonScanner(options?.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES);
  const signal = options?.signal;
  const race = raceFor(signal);
  const iterator = body[Symbol.asyncIterator]();
  try {
    for (;;) {
      const pulled = await pullWithAbort(iterator, race);
      if (pulled.kind === "aborted") {
        throw abortReason(signal);
      }
      if (pulled.kind === "threw") {
        throw pulled.error;
      }
      if (pulled.kind === "done") {
        break;
      }
      yield* scanner.push(pulled.value);
    }
    yield* scanner.finish();
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
}
