/**
 * `createChatStream` (SPEC §7.2): the mid-tier pipeline composing a
 * canonical event source, transforms, observers, and the UI chunk
 * translator into a pull-based `ReadableStream` of UI message chunks.
 *
 * @packageDocumentation
 */

import type { InferUIMessageChunk, UIMessage } from "ai";

import { composeSignals } from "../core/abort.js";
import { toReadableStream } from "../core/bridge.js";
import { AdapterConfigurationError, toAdapterError } from "../core/errors.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import type { CanonicalEvent } from "../core/events.js";
import { defaultGenerateId } from "../core/ids.js";
import { chunkPassthroughs } from "./chat-chunk-options.js";
import { createObserverRunner } from "../core/observers.js";
import type { CanonicalRunInput, RunContext, RunOutcome } from "../core/ports.js";
import { composeTransforms, restampSequences, type TransformContext } from "../core/transforms.js";
import type { TranslatorIntent } from "../core/translator/state.js";
import { canonicalToUIMessageChunks, type CanonicalToChunkOptions } from "../ai-sdk/chunks.js";
import { processFinish } from "./chat-finish.js";
import { frameRunEvents, observeEvents, type PipelineState } from "./chat-pipeline.js";
import { seedContinuationEvents, seededToolCallIds } from "./chat-seeds.js";
import { assertValidSource, type ChatStreamOptions } from "./chat-types.js";

type RunSetup<M extends UIMessage> = {
  readonly input: CanonicalRunInput;
  readonly options: ChatStreamOptions<M>;
  readonly signal: AbortSignal;
  readonly runId: string;
  readonly messageId: string;
  readonly generateId: () => string;
  readonly runner: ReturnType<typeof createObserverRunner>;
  readonly intents: TranslatorIntent[];
  readonly state: PipelineState;
};

function safeGenerateId(
  candidate: (() => string) | undefined,
  warn: (warning: AdapterWarning) => void,
): () => string {
  const seen = new Set<string>();
  const dedupe = (id: string): string => {
    if (!seen.has(id)) {
      seen.add(id);
      return id;
    }
    warn(makeWarning("id-collision", "generateId produced a duplicate id; a suffix was added."));
    let suffix = 2;
    let candidateId = `${id}-${String(suffix)}`;
    while (seen.has(candidateId)) {
      suffix += 1;
      candidateId = `${id}-${String(suffix)}`;
    }
    seen.add(candidateId);
    return candidateId;
  };
  return () => {
    if (candidate === undefined) {
      return dedupe(defaultGenerateId());
    }
    let produced: string;
    try {
      produced = candidate();
    } catch {
      return dedupe(defaultGenerateId());
    }
    if (typeof produced !== "string" || produced.length === 0) {
      warn(
        makeWarning(
          "id-collision",
          "generateId returned an empty or non-string id; a default id was used.",
        ),
      );
      return dedupe(defaultGenerateId());
    }
    return dedupe(produced);
  };
}

async function* freezeEvents(
  events: AsyncIterable<CanonicalEvent>,
): AsyncGenerator<CanonicalEvent> {
  for await (const event of events) {
    yield Object.freeze(event);
  }
}

function buildObservedEvents<M extends UIMessage>(
  setup: RunSetup<M>,
): AsyncIterable<CanonicalEvent> {
  const { input, options, signal, runId, runner, state } = setup;
  const context: RunContext = {
    runId,
    signal,
    generateId: setup.generateId,
    warn: (warning) => {
      runner.warning(warning);
    },
    ...(options.request !== undefined ? { request: options.request } : {}),
  };
  const transformContext: TransformContext = {
    runId,
    signal,
    input,
    warn: (warning) => {
      runner.warning(warning);
    },
  };
  const transformed = composeTransforms(options.transforms ?? [])(
    freezeEvents(deferSource(options, input, context)),
    transformContext,
  );
  const framed = frameRunEvents(() => transformed, { runId, signal });
  const seeded = seedContinuationEvents(framed, input, runId);
  return observeEvents(restampSequences(seeded), runner, state);
}

/**
 * Defers `source.run()` until the first pull so a pre-aborted run never
 * invokes the source (TC-H13) and a synchronous throw surfaces as an
 * upstream failure for the framing stage to convert.
 */
function deferSource<M extends UIMessage>(
  options: ChatStreamOptions<M>,
  input: CanonicalRunInput,
  context: RunContext,
): AsyncIterable<CanonicalEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<CanonicalEvent> {
      return options.source.run(input, context)[Symbol.asyncIterator]();
    },
  };
}

function buildChunkOptions<M extends UIMessage>(setup: RunSetup<M>): CanonicalToChunkOptions<M> {
  const { options, runner, intents } = setup;
  return {
    ...chunkPassthroughs(options),
    generateId: setup.generateId,
    signal: setup.signal,
    messageId: setup.messageId,
    onWarning: (warning) => {
      runner.warning(warning);
    },
    onIntent: (intent) => {
      intents.push(intent);
    },
  };
}

const SEEDED_INPUT_CHUNK_TYPES: ReadonlySet<string> = new Set([
  "tool-input-start",
  "tool-input-delta",
  "tool-input-available",
]);

/**
 * Drops re-stated input chunks for approval-continuation seeds: the
 * client already renders those tool parts from history, and the AI
 * SDK attaches the resumed output (or denial) to the existing part.
 * Re-emitting the input would create a duplicate part in the new
 * step. Translator state still sees the seeds (canonical level), so
 * output attachment and denial settlement are unaffected.
 */
async function* suppressSeededInputChunks<M extends UIMessage>(
  chunks: AsyncGenerator<InferUIMessageChunk<M>, RunOutcome>,
  input: CanonicalRunInput,
): AsyncGenerator<InferUIMessageChunk<M>, RunOutcome> {
  const seededIds = seededToolCallIds(input);
  let next = await chunks.next();
  try {
    while (!next.done) {
      const chunk: InferUIMessageChunk<M> = next.value;
      const toolCallId = "toolCallId" in chunk ? chunk.toolCallId : undefined;
      const suppressed =
        seededIds.size > 0 &&
        SEEDED_INPUT_CHUNK_TYPES.has(chunk.type) &&
        toolCallId !== undefined &&
        seededIds.has(toolCallId);
      if (!suppressed) {
        yield chunk;
      }
      next = await chunks.next();
    }
    return next.value;
  } finally {
    if (!next.done) {
      // Consumer teardown: propagate cancellation upstream so the
      // source run is destroyed (TC-H13 family).
      await chunks.return(undefined as unknown as RunOutcome);
    }
  }
}

async function* runPipeline<M extends UIMessage>(
  setup: RunSetup<M>,
): AsyncGenerator<InferUIMessageChunk<M>> {
  const { options, signal, runner, intents } = setup;
  let generatorOutcome: RunOutcome | undefined;
  try {
    for (const warning of options.initialWarnings ?? []) {
      runner.warning(warning);
    }
    if (!signal.aborted) {
      const chunks = canonicalToUIMessageChunks<M>(
        buildObservedEvents(setup),
        buildChunkOptions(setup),
      );
      generatorOutcome = yield* suppressSeededInputChunks(chunks, setup.input);
    }
  } catch (thrown) {
    // The chunk translator settles upstream failures itself; reaching
    // here means a pipeline invariant broke. Report, never rethrow
    // across the stream boundary (SPEC §8).
    runner.error(toAdapterError(thrown));
  } finally {
    await processFinish<M>({
      input: setup.input,
      intents,
      generatorOutcome,
      runId: setup.runId,
      messageId: setup.messageId,
      staticTools: options.staticTools,
      generateId: setup.generateId,
      runner,
      terminalObserved: setup.state.terminalObserved,
      onFinish: options.onFinish,
    });
  }
}

/**
 * Creates a UI message chunk stream for one chat run (SPEC §7.2).
 *
 * Pipeline: source → transforms (array order) → run framing →
 * sequence re-stamping → observer tap → canonical→chunk translation →
 * pull-based readable-stream bridge. A pre-aborted signal returns an
 * immediately closed stream without invoking the source. `onFinish`
 * fires after the stream settles and outstanding observer promises
 * complete; observer/`onFinish` failures route to `observers.onError`
 * and never break the stream.
 *
 * @param input - Canonical run input (history, turn classification).
 * @param options - Source, pipeline, and presentation options.
 * @returns The chunk stream.
 * @throws {@link AdapterConfigurationError} Synchronously for a missing source.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.2 generic name
export function createChatStream<UI_MESSAGE extends UIMessage = UIMessage>(
  input: CanonicalRunInput,
  options: ChatStreamOptions<UI_MESSAGE>,
): ReadableStream<InferUIMessageChunk<UI_MESSAGE>> {
  assertValidSource(options);
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) ||
      !Number.isInteger(options.timeoutMs) ||
      options.timeoutMs <= 0)
  ) {
    throw new AdapterConfigurationError("timeoutMs must be a positive integer.");
  }
  const runner = createObserverRunner(options.observers);
  const generateId = safeGenerateId(options.generateId, (warning) => {
    runner.warning(warning);
  });
  let effectiveInput = input;
  if (options.systemPrompt !== undefined && options.systemPrompt !== input.systemPrompt) {
    if (input.systemPrompt !== undefined) {
      runner.warning(
        makeWarning(
          "system-prompt-overridden",
          "Server system prompt overrides the client system prompt.",
        ),
      );
    }
    effectiveInput = { ...input, systemPrompt: options.systemPrompt };
  }
  const signal = composeSignals([options.signal, options.request?.signal, options.timeoutMs]);
  const setup: RunSetup<UI_MESSAGE> = {
    input: effectiveInput,
    options,
    signal,
    runId: generateId(),
    messageId: options.messageId ?? generateId(),
    generateId,
    runner,
    intents: [],
    state: { terminalObserved: false },
  };
  // No bridge signal: the run signal settles the pipeline as
  // run-aborted so server-detected aborts still deliver abort+finish
  // chunks (ADR-021); consumer cancel tears down via stream cancel.
  return toReadableStream(runPipeline(setup));
}
