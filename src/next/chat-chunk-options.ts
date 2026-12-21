/**
 * Chunk-option passthrough assembly for the chat stream (SPEC §7.2):
 * forwards the defined presentation/policy options to the chunk
 * translator. Split from `chat-stream.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";

import type { CanonicalToChunkOptions } from "../ai-sdk/chunks.js";
import type { ChatStreamOptions } from "./chat-types.js";

type MutableChunkOptions<M extends UIMessage> = {
  -readonly [K in keyof CanonicalToChunkOptions<M>]?: CanonicalToChunkOptions<M>[K];
};

function displayPassthroughs<M extends UIMessage>(
  options: ChatStreamOptions<M>,
  passthroughs: MutableChunkOptions<M>,
): void {
  if (options.sendReasoning !== undefined) {
    passthroughs.sendReasoning = options.sendReasoning;
  }
  if (options.sendSources !== undefined) {
    passthroughs.sendSources = options.sendSources;
  }
  if (options.sendUsage !== undefined) {
    passthroughs.sendUsage = options.sendUsage;
  }
  if (options.sendLifecycleData !== undefined) {
    passthroughs.sendLifecycleData = options.sendLifecycleData;
  }
  if (options.staticTools !== undefined) {
    passthroughs.staticTools = options.staticTools;
  }
  if (options.clientTools !== undefined) {
    passthroughs.clientTools = options.clientTools;
  }
  if (options.formatError !== undefined) {
    passthroughs.formatError = options.formatError;
  }
  if (options.messageMetadata !== undefined) {
    passthroughs.messageMetadata = options.messageMetadata;
  }
}

function policyPassthroughs<M extends UIMessage>(
  options: ChatStreamOptions<M>,
  passthroughs: MutableChunkOptions<M>,
): void {
  if (options.maxToolInputBytes !== undefined) {
    passthroughs.maxToolInputBytes = options.maxToolInputBytes;
  }
  if (options.redactToolErrors !== undefined) {
    passthroughs.redactToolErrors = options.redactToolErrors;
  }
  if (options.resolveFileUrl !== undefined) {
    passthroughs.resolveFileUrl = options.resolveFileUrl;
  }
  if (options.onProtocolViolation !== undefined) {
    passthroughs.onProtocolViolation = options.onProtocolViolation;
  }
  if (options.maxFileBytes !== undefined) {
    passthroughs.maxFileBytes = options.maxFileBytes;
  }
  if (options.interruptedFinishReason !== undefined) {
    passthroughs.interruptedFinishReason = options.interruptedFinishReason;
  }
}

/** @internal */
export function chunkPassthroughs<M extends UIMessage>(
  options: ChatStreamOptions<M>,
): CanonicalToChunkOptions<M> {
  const passthroughs: MutableChunkOptions<M> = {};
  displayPassthroughs(options, passthroughs);
  policyPassthroughs(options, passthroughs);
  return passthroughs;
}
