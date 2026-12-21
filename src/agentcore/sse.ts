/**
 * Incremental Server-Sent Events parser (SPEC §6.4).
 *
 * Pure and spec-faithful: incremental UTF-8 decoding, `\n`/`\r\n`/`\r`
 * line endings, multi-line `data:` joining, `event:`/`id:`/`retry:`
 * fields, `:` comment heartbeats, EOF flush of a trailing frame, and a
 * frame byte cap. Byte-split invariance is property-tested (AC-22);
 * NDJSON tolerance lives in the source layer, never here.
 *
 * @packageDocumentation
 */

import { createAbortRace, pullWithAbort, returnIteratorBounded } from "../core/abort.js";
import { UpstreamProtocolError } from "../core/errors.js";
import { DEFAULT_MAX_FRAME_BYTES } from "../core/limits.js";
import type { AdapterWarning } from "../core/warnings.js";

/**
 * One parsed SSE frame.
 *
 * @public
 */
export type SseFrame = {
  /** SSE `event:` field, when the frame carried one. */
  readonly event?: string | undefined;
  /** SSE `data:` payload (multi-line data joined with newlines). */
  readonly data: string;
  /** SSE `id:` field, when the frame carried one. */
  readonly id?: string | undefined;
  /** Reconnection delay hint from a `retry:` field, when present. */
  readonly retry?: number | undefined;
};

/**
 * Options for {@link parseSseStream} (SPEC §6.4).
 *
 * @public
 */
export type SseParserOptions = {
  /** Per-frame byte cap; oversized frames fail the parse. */
  readonly maxFrameBytes?: number;
  /** Warning sink for recoverable frame problems. */
  readonly onWarning?: (warning: AdapterWarning) => void;
  /** Abort signal: byte pulls race it; abort throws `signal.reason`. */
  readonly signal?: AbortSignal | undefined;
};

const LINE_ENDING = /\r\n|\n|\r/g;
const COMPACT_THRESHOLD = 1_048_576;
const encoder = new TextEncoder();

type ParserState = {
  buffer: string;
  scanStart: number;
  unprocessedBytes: number;
  dataLines: string[];
  eventType: string | undefined;
  lastId: string | undefined;
  retry: number | undefined;
  frameBytes: number;
  readonly pending: SseFrame[];
};

function dispatchFrame(state: ParserState): void {
  if (state.dataLines.length === 0) {
    state.eventType = undefined;
    state.retry = undefined;
    state.frameBytes = 0;
    return;
  }
  state.pending.push({
    data: state.dataLines.join("\n"),
    ...(state.eventType !== undefined ? { event: state.eventType } : {}),
    ...(state.lastId !== undefined ? { id: state.lastId } : {}),
    ...(state.retry !== undefined ? { retry: state.retry } : {}),
  });
  state.dataLines = [];
  state.eventType = undefined;
  state.retry = undefined;
  state.frameBytes = 0;
}

function processField(state: ParserState, field: string, value: string): void {
  switch (field) {
    case "data":
      state.dataLines.push(value);
      return;
    case "event":
      state.eventType = value;
      return;
    case "id":
      if (!value.includes("\0")) {
        state.lastId = value;
      }
      return;
    case "retry":
      if (/^\d+$/.test(value)) {
        state.retry = Number.parseInt(value, 10);
      }
      return;
    default:
      return;
  }
}

function processLine(
  state: ParserState,
  line: string,
  terminatorBytes: number,
  maxFrameBytes: number,
): void {
  state.frameBytes += encoder.encode(line).byteLength + terminatorBytes;
  if (state.frameBytes > maxFrameBytes) {
    throw new UpstreamProtocolError(`SSE frame exceeds the ${String(maxFrameBytes)}-byte cap.`);
  }
  if (line === "") {
    dispatchFrame(state);
    return;
  }
  if (line.startsWith(":")) {
    return;
  }
  const colon = line.indexOf(":");
  const field = colon === -1 ? line : line.slice(0, colon);
  let value = colon === -1 ? "" : line.slice(colon + 1);
  if (value.startsWith(" ")) {
    value = value.slice(1);
  }
  processField(state, field, value);
}

function compactBuffer(state: ParserState): void {
  if (state.scanStart > COMPACT_THRESHOLD || state.scanStart > state.buffer.length / 2) {
    state.buffer = state.buffer.slice(state.scanStart);
    state.scanStart = 0;
  }
}

function drainLines(state: ParserState, maxFrameBytes: number, final: boolean): void {
  for (;;) {
    LINE_ENDING.lastIndex = state.scanStart;
    const match = LINE_ENDING.exec(state.buffer);
    if (match === null) {
      break;
    }
    const terminator = match[0];
    if (terminator === "\r" && match.index === state.buffer.length - 1 && !final) {
      break;
    }
    const line = state.buffer.slice(state.scanStart, match.index);
    state.scanStart = match.index + terminator.length;
    state.unprocessedBytes -= encoder.encode(line).byteLength + terminator.length;
    processLine(state, line, terminator.length, maxFrameBytes);
  }
  compactBuffer(state);
  if (final) {
    const rest = state.buffer.slice(state.scanStart);
    state.buffer = "";
    state.scanStart = 0;
    state.unprocessedBytes = 0;
    if (rest.length > 0) {
      processLine(state, rest, 0, maxFrameBytes);
    }
    return;
  }
  if (state.frameBytes + state.unprocessedBytes > maxFrameBytes) {
    throw new UpstreamProtocolError(`SSE frame exceeds the ${String(maxFrameBytes)}-byte cap.`);
  }
}

/**
 * Parses an SSE byte stream into frames, incrementally and with
 * backpressure: upstream bytes are pulled only as frames are consumed.
 *
 * @param bytes - The response byte stream.
 * @param options - Frame byte cap.
 * @returns An async generator of SSE frames.
 * @throws {@link core.UpstreamProtocolError} When a frame exceeds the byte cap.
 * @public
 */
export async function* parseSseStream(
  bytes: AsyncIterable<Uint8Array>,
  options?: SseParserOptions,
): AsyncGenerator<SseFrame> {
  const maxFrameBytes = options?.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  const decoder = new TextDecoder("utf-8");
  const state: ParserState = {
    buffer: "",
    scanStart: 0,
    unprocessedBytes: 0,
    dataLines: [],
    eventType: undefined,
    lastId: undefined,
    retry: undefined,
    frameBytes: 0,
    pending: [],
  };
  // TextDecoder strips one leading BOM itself (ignoreBOM defaults to
  // false), including a BOM split across chunks in stream mode.
  const appendText = (text: string): void => {
    state.buffer += text;
    state.unprocessedBytes += encoder.encode(text).byteLength;
  };
  const signal = options?.signal;
  const race = signal === undefined ? undefined : createAbortRace(signal);
  const iterator = bytes[Symbol.asyncIterator]();
  try {
    for (;;) {
      yield* state.pending.splice(0, state.pending.length);
      const pulled = await pullWithAbort(iterator, race);
      if (pulled.kind === "aborted") {
        throw signal?.reason ?? new Error("SSE parsing aborted.");
      }
      if (pulled.kind === "threw") {
        throw pulled.error;
      }
      if (pulled.kind === "done") {
        break;
      }
      appendText(decoder.decode(pulled.value, { stream: true }));
      drainLines(state, maxFrameBytes, false);
    }
    appendText(decoder.decode());
    drainLines(state, maxFrameBytes, true);
    dispatchFrame(state);
    yield* state.pending.splice(0, state.pending.length);
  } finally {
    await returnIteratorBounded(iterator, race);
    race?.dispose();
  }
}
