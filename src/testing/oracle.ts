/**
 * AI SDK oracle assertion helpers for tests (SPEC §10.8).
 *
 * The oracle is the AI SDK's own `readUIMessageStream` — the exact
 * consumption path `useChat` uses — run with `terminateOnError: true`
 * (TEST-PLAN §4.1). A chunk stream that survives the oracle is a
 * stream `useChat` accepts; a stream the oracle rejects is a bug no
 * amount of hand-written chunk assertions can talk away.
 *
 * The `ai` peer is imported lazily so importing this subpath never
 * fails in environments without the peer installed; only calling the
 * oracle requires it.
 *
 * @packageDocumentation
 */

import type { UIMessage, UIMessageChunk } from "ai";

import { toReadableStream } from "../core/bridge.js";
import { AdapterConfigurationError } from "../core/errors.js";

/* eslint-disable @typescript-eslint/naming-convention -- SPEC §10 names the UI message generic UI_MESSAGE, mirroring the AI SDK's own convention. */

/**
 * The result of running a chunk stream through the oracle.
 *
 * @public
 */
export type UIMessageOracleResult<UI_MESSAGE extends UIMessage = UIMessage> = {
  /** The final accumulated message, when the stream produced one. */
  readonly message: UI_MESSAGE | undefined;
  /** Every error the oracle reported, in order. */
  readonly errors: readonly unknown[];
  /** How many intermediate message states the oracle emitted. */
  readonly states: number;
};

/**
 * Options for {@link readFinalUIMessage}.
 *
 * @public
 */
export type ReadFinalUIMessageOptions<UI_MESSAGE extends UIMessage = UIMessage> = {
  /** Resume from this message instead of a fresh one. */
  readonly message?: UI_MESSAGE | undefined;
  /** Terminate the oracle stream on the first error. Default `true`. */
  readonly terminateOnError?: boolean | undefined;
};

type AiSdkOracleModule = {
  readUIMessageStream<UI_MESSAGE extends UIMessage>(options: {
    message?: UI_MESSAGE;
    stream: ReadableStream<UIMessageChunk>;
    onError?: (error: unknown) => void;
    terminateOnError?: boolean;
  }): AsyncIterable<UI_MESSAGE>;
};

async function loadAiSdk(): Promise<AiSdkOracleModule> {
  try {
    const aiSdk: AiSdkOracleModule = await import("ai");
    return aiSdk;
  } catch (error) {
    throw new AdapterConfigurationError(
      'The testing oracle requires the "ai" peer dependency. Install it with: npm install ai',
      { cause: error },
    );
  }
}

function toChunkStream(
  stream: ReadableStream<unknown> | AsyncIterable<unknown>,
): ReadableStream<UIMessageChunk> {
  if (stream instanceof ReadableStream) {
    return stream as ReadableStream<UIMessageChunk>;
  }
  return toReadableStream(stream) as ReadableStream<UIMessageChunk>;
}

/**
 * Runs a UI message chunk stream through the AI SDK oracle and
 * returns the final accumulated message plus every reported error.
 *
 * @param stream - The chunk stream (readable stream or async iterable).
 * @param options - Resume message and error termination behavior.
 * @returns The oracle result.
 * @public
 */
export async function readFinalUIMessage<UI_MESSAGE extends UIMessage = UIMessage>(
  stream: ReadableStream<unknown> | AsyncIterable<unknown>,
  options?: ReadFinalUIMessageOptions<UI_MESSAGE>,
): Promise<UIMessageOracleResult<UI_MESSAGE>> {
  const ai = await loadAiSdk();
  const errors: unknown[] = [];
  let message: UI_MESSAGE | undefined;
  let states = 0;
  const statesStream = ai.readUIMessageStream<UI_MESSAGE>({
    stream: toChunkStream(stream),
    terminateOnError: options?.terminateOnError ?? true,
    onError: (error) => {
      errors.push(error);
    },
    ...(options?.message !== undefined ? { message: options.message } : {}),
  });
  try {
    for await (const state of statesStream) {
      message = state;
      states += 1;
    }
  } catch (error) {
    // The oracle surfaces stream failures both through onError and by
    // throwing out of the iteration (UIMessageStreamError for invalid
    // chunk sequences, an Error carrying errorText for error chunks).
    // Record the throw as an oracle error unless onError already did.
    if (!errors.includes(error)) {
      errors.push(error);
    }
  }
  return { message, errors, states };
}

/**
 * Runs a chunk stream through the oracle and throws when the oracle
 * reports any error or produces no message. The assertion form of
 * {@link readFinalUIMessage}, for tests that only need the message.
 *
 * @param stream - The chunk stream (readable stream or async iterable).
 * @param options - Resume message and error termination behavior.
 * @returns The final accumulated message.
 * @throws Error When the oracle rejects the stream.
 * @public
 */
export async function assertValidUIMessageStream<UI_MESSAGE extends UIMessage = UIMessage>(
  stream: ReadableStream<unknown> | AsyncIterable<unknown>,
  options?: ReadFinalUIMessageOptions<UI_MESSAGE>,
): Promise<UI_MESSAGE> {
  const result = await readFinalUIMessage(stream, options);
  if (result.errors.length > 0) {
    const descriptions = result.errors.map((error) =>
      error instanceof Error ? error.message : String(error),
    );
    throw new Error(`UI message stream rejected by the AI SDK oracle: ${descriptions.join("; ")}`);
  }
  if (result.message === undefined) {
    throw new Error("UI message stream produced no message in the AI SDK oracle.");
  }
  return result.message;
}
