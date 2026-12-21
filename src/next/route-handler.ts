/**
 * `createRouteHandler` (SPEC §7.1, §7.3): the Next.js route-handler
 * factory. `POST` runs the chat flow; `GET` answers `204` (no
 * resumable stream in v1, RC-14); any other method answers `405`.
 * Pre-stream failures map to JSON errors per SPEC §8; once the
 * response is committed, failures travel inside the stream.
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";

import { AdapterConfigurationError, toAdapterError, type AdapterError } from "../core/errors.js";
import { DEFAULT_MAX_BODY_BYTES } from "../core/limits.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { AdapterWarning } from "../core/warnings.js";
import { parseChatRequest, type ParsedChatRequest } from "../ai-sdk/request.js";
import { createUiMessageStreamResponse } from "../ai-sdk/response.js";
import { createChatStream } from "./chat-stream.js";
import { buildRunInput, continuationMessageId } from "./route-input.js";
import {
  assertValidSource,
  type ChatStreamOptions,
  type RouteFinishEvent,
  type RouteHandlerOptions,
} from "./chat-types.js";

function statusForError(error: AdapterError): number {
  if (error.statusCode !== undefined) {
    return error.statusCode;
  }
  if (error.code === "invalid-input") {
    return 400;
  }
  return 500;
}

function errorResponse(error: AdapterError): Response {
  const status = statusForError(error);
  const issues =
    "issues" in error && Array.isArray(error.issues)
      ? (error.issues as readonly string[])
      : undefined;
  const body = {
    error: {
      code: error.code,
      message: status >= 500 ? "An error occurred." : error.message,
      ...(issues !== undefined ? { issues } : {}),
    },
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function methodNotAllowed(): Response {
  return new Response(
    JSON.stringify({ error: { code: "invalid-input", message: "Method not allowed." } }),
    { status: 405, headers: { "content-type": "application/json", allow: "GET, POST" } },
  );
}

function mergeHandlerMessages<M extends UIMessage>(
  originals: readonly M[],
  finishMessage: M,
): readonly M[] {
  const last = originals.at(-1);
  if (last?.role === "assistant" && last.id === finishMessage.id) {
    return [...originals.slice(0, -1), finishMessage];
  }
  // ADR-043: an empty finish message with no matching original is a
  // failed run's placeholder — history stays unchanged.
  if (
    finishMessage.parts.length === 0 &&
    !originals.some((message) => message.id === finishMessage.id)
  ) {
    return originals;
  }
  return [...originals, finishMessage];
}

function pipelineOptions<M extends UIMessage>(
  options: RouteHandlerOptions<M>,
): Partial<ChatStreamOptions<M>> {
  return {
    ...(options.transforms !== undefined ? { transforms: options.transforms } : {}),
    ...(options.observers !== undefined ? { observers: options.observers } : {}),
  };
}

type MutablePartial<T> = { -readonly [K in keyof T]?: T[K] };

function displayPresentation<M extends UIMessage>(
  options: RouteHandlerOptions<M>,
  presentation: MutablePartial<ChatStreamOptions<M>>,
): void {
  if (options.generateId !== undefined) {
    presentation.generateId = options.generateId;
  }
  if (options.formatError !== undefined) {
    presentation.formatError = options.formatError;
  }
  if (options.sendReasoning !== undefined) {
    presentation.sendReasoning = options.sendReasoning;
  }
  if (options.sendSources !== undefined) {
    presentation.sendSources = options.sendSources;
  }
  if (options.sendUsage !== undefined) {
    presentation.sendUsage = options.sendUsage;
  }
  if (options.sendLifecycleData !== undefined) {
    presentation.sendLifecycleData = options.sendLifecycleData;
  }
  if (options.staticTools !== undefined) {
    presentation.staticTools = options.staticTools;
  }
  if (options.clientTools !== undefined) {
    presentation.clientTools = options.clientTools;
  }
  if (options.messageMetadata !== undefined) {
    presentation.messageMetadata = options.messageMetadata;
  }
}

function policyPresentation<M extends UIMessage>(
  options: RouteHandlerOptions<M>,
  presentation: MutablePartial<ChatStreamOptions<M>>,
): void {
  if (options.maxToolInputBytes !== undefined) {
    presentation.maxToolInputBytes = options.maxToolInputBytes;
  }
  if (options.systemPrompt !== undefined) {
    presentation.systemPrompt = options.systemPrompt;
  }
  if (options.redactToolErrors !== undefined) {
    presentation.redactToolErrors = options.redactToolErrors;
  }
  if (options.resolveFileUrl !== undefined) {
    presentation.resolveFileUrl = options.resolveFileUrl;
  }
  if (options.onProtocolViolation !== undefined) {
    presentation.onProtocolViolation = options.onProtocolViolation;
  }
  if (options.maxFileBytes !== undefined) {
    presentation.maxFileBytes = options.maxFileBytes;
  }
  if (options.interruptedFinishReason !== undefined) {
    presentation.interruptedFinishReason = options.interruptedFinishReason;
  }
}

function presentationOptions<M extends UIMessage>(
  options: RouteHandlerOptions<M>,
): Partial<ChatStreamOptions<M>> {
  const presentation: MutablePartial<ChatStreamOptions<M>> = { ...pipelineOptions(options) };
  displayPresentation(options, presentation);
  policyPresentation(options, presentation);
  return presentation;
}

type ChatStreamOptionsArgs<M extends UIMessage> = {
  readonly options: RouteHandlerOptions<M>;
  readonly request: Request;
  readonly parsed: ParsedChatRequest<M>;
  readonly warnings: AdapterWarning[];
  readonly canonical: readonly CanonicalMessage[];
};

function toChatStreamOptions<M extends UIMessage>(
  args: ChatStreamOptionsArgs<M>,
): ChatStreamOptions<M> {
  const { options, request, parsed, warnings, canonical } = args;
  const messageId = continuationMessageId(parsed, canonical);
  const consumerOnFinish = options.onFinish;
  return {
    source: options.source,
    ...presentationOptions(options),
    request,
    ...(messageId !== undefined ? { messageId } : {}),
    initialWarnings: warnings,
    ...(consumerOnFinish !== undefined
      ? {
          onFinish: (event: RouteFinishEvent<M>) =>
            consumerOnFinish({
              ...event,
              messages: mergeHandlerMessages(parsed.messages, event.message),
            }),
        }
      : {}),
  };
}

async function handlePost<M extends UIMessage>(
  options: RouteHandlerOptions<M>,
  request: Request,
): Promise<Response> {
  const parsed = await parseChatRequest<M>(request, {
    maxBodyBytes: options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES,
    ...(options.tools !== undefined ? { tools: options.tools } : {}),
    ...(options.dataSchemas !== undefined ? { dataSchemas: options.dataSchemas } : {}),
    ...(options.metadataSchema !== undefined ? { metadataSchema: options.metadataSchema } : {}),
  });
  const warnings: AdapterWarning[] = [];
  const { input, canonical } = buildRunInput(parsed, warnings, options.systemPrompt);
  const stream = createChatStream(
    input,
    toChatStreamOptions({ options, request, parsed, warnings, canonical }),
  );
  return createUiMessageStreamResponse(stream, {
    ...(options.headers !== undefined ? { headers: options.headers } : {}),
    ...(options.keepAliveMs !== undefined ? { keepAliveMs: options.keepAliveMs } : {}),
  });
}

/**
 * Creates a Next.js route handler for `useChat` (SPEC §7.1).
 *
 * The returned handler is method-aware: `POST` parses and validates
 * the chat request (pre-stream failures answer JSON errors with
 * mapped status), builds the canonical run input (history conversion,
 * system lift, chat id, metadata), and streams the run as a UI
 * message stream response. `GET` answers `204` with an empty body
 * (no resumable stream in v1). Other methods answer `405`.
 *
 * @param options - Source, pipeline, validation, and presentation options.
 * @returns The route handler.
 * @throws {@link AdapterConfigurationError} Synchronously for invalid options.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.1 generic name
export function createRouteHandler<UI_MESSAGE extends UIMessage = UIMessage>(
  options: RouteHandlerOptions<UI_MESSAGE>,
): (request: Request) => Promise<Response> {
  assertValidSource(options);
  if (
    options.maxBodyBytes !== undefined &&
    (!Number.isFinite(options.maxBodyBytes) || options.maxBodyBytes <= 0)
  ) {
    throw new AdapterConfigurationError("maxBodyBytes must be a positive number of bytes.");
  }
  return async (request: Request): Promise<Response> => {
    if (request.method === "GET") {
      return new Response(null, { status: 204 });
    }
    if (request.method !== "POST") {
      return methodNotAllowed();
    }
    try {
      return await handlePost(options, request);
    } catch (thrown) {
      return errorResponse(toAdapterError(thrown));
    }
  };
}
