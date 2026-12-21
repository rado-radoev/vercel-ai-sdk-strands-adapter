/**
 * SSE fixture parsing and encoding for tests (SPEC §10.8).
 *
 * This is a small, fixture-oriented SSE reader: it splits recorded
 * `.sse.txt` text into frames so tests can assert on frame sequences.
 * The production streaming parser lives in the AgentCore layer
 * (SPEC §6.4); this helper never touches the network.
 *
 * @packageDocumentation
 */

/**
 * One parsed Server-Sent Events frame.
 *
 * @public
 */
export type SseFixtureFrame = {
  /** SSE `event:` field, when the frame carried one. */
  readonly event?: string | undefined;
  /** SSE `data:` payload (multi-line data joined with newlines). */
  readonly data: string;
  /** SSE `id:` field, when the frame carried one. */
  readonly id?: string | undefined;
};

/**
 * Parses SSE text into frames. Handles `\n` and `\r\n` line endings,
 * multi-line `data:` fields (joined with `\n`), `event:`/`id:` fields,
 * and `:` comment lines (heartbeats, ignored). A trailing frame
 * without a final blank line is still returned.
 *
 * @param text - The raw SSE text.
 * @returns The parsed frames, in order.
 * @public
 */
export function parseSseFixture(text: string): SseFixtureFrame[] {
  const frames: SseFixtureFrame[] = [];
  const blocks = text.split(/\r\n\r\n|\n\n|\r\r/);
  for (const block of blocks) {
    const frame = parseFrameBlock(block);
    if (frame !== undefined) {
      frames.push(frame);
    }
  }
  return frames;
}

type FrameFields = {
  readonly dataLines: string[];
  event?: string | undefined;
  id?: string | undefined;
  sawField: boolean;
};

function applyFrameLine(fields: FrameFields, line: string): void {
  if (line === "" || line.startsWith(":")) {
    return;
  }
  fields.sawField = true;
  const colonIndex = line.indexOf(":");
  const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
  const rawValue = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
  const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
  if (field === "data") {
    fields.dataLines.push(value);
  } else if (field === "event") {
    fields.event = value;
  } else if (field === "id") {
    fields.id = value;
  }
}

function parseFrameBlock(block: string): SseFixtureFrame | undefined {
  const fields: FrameFields = { dataLines: [], sawField: false };
  for (const line of block.split(/\r\n|\n|\r/)) {
    applyFrameLine(fields, line);
  }
  if (!fields.sawField) {
    return undefined;
  }
  return {
    data: fields.dataLines.join("\n"),
    ...(fields.event !== undefined ? { event: fields.event } : {}),
    ...(fields.id !== undefined ? { id: fields.id } : {}),
  };
}

/**
 * Encodes frames as SSE text (`data: …\n\n` per frame, with an
 * `event:` line when the frame carries one).
 *
 * @param frames - The frames to encode.
 * @returns The SSE text.
 * @public
 */
export function sseFixtureToText(frames: readonly SseFixtureFrame[]): string {
  let text = "";
  for (const frame of frames) {
    if (frame.event !== undefined) {
      text += `event: ${frame.event}\n`;
    }
    for (const line of frame.data.split("\n")) {
      text += `data: ${line}\n`;
    }
    text += "\n";
  }
  return text;
}

/**
 * Encodes frames as UTF-8 SSE bytes, one chunk per frame, for feeding
 * byte-stream consumers in tests.
 *
 * @param frames - The frames to encode.
 * @returns One byte chunk per frame.
 * @public
 */
export function sseFixtureToBytes(frames: readonly SseFixtureFrame[]): Uint8Array[] {
  const encoder = new TextEncoder();
  return frames.map((frame) => encoder.encode(sseFixtureToText([frame])));
}

/**
 * Builds one SSE frame carrying a JSON value.
 *
 * @param value - The value to serialize as the frame data.
 * @param event - Optional SSE event name.
 * @returns The frame.
 * @public
 */
export function jsonSseFrame(value: unknown, event?: string): SseFixtureFrame {
  return {
    data: JSON.stringify(value),
    ...(event !== undefined ? { event } : {}),
  };
}
