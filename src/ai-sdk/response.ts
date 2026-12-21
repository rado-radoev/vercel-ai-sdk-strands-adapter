/**
 * UI message stream response builder (SPEC §7.3).
 *
 * Wraps the AI SDK's `createUIMessageStreamResponse` so the route handler
 * (and direct consumers) turn a chunk `ReadableStream` into the SSE
 * `Response` `useChat` expects, with the five
 * `UI_MESSAGE_STREAM_HEADERS` applied by the AI SDK and consumer headers
 * merged over them.
 *
 * @packageDocumentation
 */

import type { InferUIMessageChunk, UIMessage } from "ai";
import { createUIMessageStreamResponse } from "ai";

/**
 * Options for {@link createUiMessageStreamResponse}.
 *
 * @public
 */
export type UiMessageStreamResponseOptions = {
  /** Extra headers merged over the UI message stream headers. */
  readonly headers?: HeadersInit | undefined;
  /** Keep-alive interval in milliseconds for the response stream. */
  readonly keepAliveMs?: number | undefined;
  /** HTTP status for the response; defaults to `200`. */
  readonly status?: number | undefined;
};

/**
 * Builds the SSE `Response` for a UI message chunk stream.
 *
 * @param stream - The chunk stream (e.g. from `createChatStream`).
 * @param options - Extra headers, keep-alive interval, status.
 * @returns The streaming response.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- AI SDK generic convention
export function createUiMessageStreamResponse<UI_MESSAGE extends UIMessage = UIMessage>(
  stream: ReadableStream<InferUIMessageChunk<UI_MESSAGE>>,
  options?: UiMessageStreamResponseOptions,
): Response {
  return createUIMessageStreamResponse({
    stream,
    ...(options?.headers !== undefined ? { headers: options.headers } : {}),
    ...(options?.keepAliveMs !== undefined ? { keepAliveMs: options.keepAliveMs } : {}),
    ...(options?.status !== undefined ? { status: options.status } : {}),
  });
}
