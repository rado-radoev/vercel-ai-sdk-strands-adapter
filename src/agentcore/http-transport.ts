/**
 * HTTP/fetch transport for AgentCore Runtime (SPEC §6.3).
 *
 * Production-supported for JWT runtimes and local development
 * (`http://localhost:8080/invocations`). POSTs JSON with
 * `Accept: text/event-stream`, the runtime session header, and merged
 * headers (`getHeaders` runs per request for JWT refresh).
 *
 * @packageDocumentation
 */

import { onAbort } from "../core/abort.js";
import { AdapterConfigurationError, UpstreamTransportError } from "../core/errors.js";
import type {
  AgentCoreHttpTransportOptions,
  AgentCoreInvokeResult,
  AgentCoreTransport,
} from "./transport.js";
import { AGENTCORE_SESSION_HEADER, AGENTCORE_USER_HEADER } from "./transport.js";

async function raceHeaders(
  getHeaders: NonNullable<AgentCoreHttpTransportOptions["getHeaders"]>,
  request: { readonly sessionId: string; readonly signal: AbortSignal },
): Promise<Readonly<Record<string, string>>> {
  if (request.signal.aborted) {
    throw request.signal.reason;
  }
  const fetched = (async () => {
    try {
      const value = await getHeaders({ sessionId: request.sessionId });
      return { kind: "headers" as const, value };
    } catch (thrown) {
      return { kind: "threw" as const, thrown };
    }
  })();
  let off: () => void = () => undefined;
  const aborted = new Promise<{ kind: "aborted" }>((resolve) => {
    off = onAbort(request.signal, () => {
      resolve({ kind: "aborted" });
    });
  });
  try {
    const raced = await Promise.race([fetched, aborted]);
    if (raced.kind === "aborted") {
      throw request.signal.reason;
    }
    if (raced.kind === "threw") {
      throw raced.thrown;
    }
    return raced.value;
  } finally {
    off();
  }
}

const EMPTY_BODY: AsyncIterable<Uint8Array> = {
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    return {
      next(): Promise<IteratorResult<Uint8Array>> {
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  },
};

/**
 * Adapts a fetch `Response` to an {@link AgentCoreInvokeResult}.
 *
 * @param response - The fetch response.
 * @returns The transport result.
 * @public
 */
export function fromFetchResponse(response: Response): AgentCoreInvokeResult {
  const contentType = response.headers.get("content-type");
  const sessionId = response.headers.get(AGENTCORE_SESSION_HEADER) ?? undefined;
  if (response.body === null) {
    return {
      status: response.status,
      contentType,
      body: EMPTY_BODY,
      ...(sessionId !== undefined ? { sessionId } : {}),
    };
  }
  const body = response.body;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  async function* iterate(): AsyncGenerator<Uint8Array> {
    reader = body.getReader();
    let completed = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          completed = true;
          return;
        }
        yield value;
      }
    } finally {
      if (!completed) {
        try {
          await reader.cancel();
        } catch {
          // Cancellation is best-effort cleanup.
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // The lock may already be released by cancellation.
      }
    }
  }
  return {
    status: response.status,
    contentType,
    body: iterate(),
    ...(sessionId !== undefined ? { sessionId } : {}),
    destroy: () => {
      const active = reader;
      if (active !== undefined) {
        void (async (): Promise<void> => {
          try {
            await active.cancel();
          } catch {
            // Destroy is best-effort.
          }
        })();
      }
    },
  };
}

/**
 * Creates the HTTP/fetch transport (SPEC §6.3).
 *
 * @param options - Endpoint URL, headers, per-request header hook.
 * @returns The transport.
 * @public
 */
export function createAgentCoreHttpTransport(
  options: AgentCoreHttpTransportOptions,
): AgentCoreTransport {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.url);
  } catch {
    throw new AdapterConfigurationError("AgentCore HTTP transport URL is invalid.");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new AdapterConfigurationError("AgentCore HTTP transport URL must use http or https.");
  }
  const fetchImpl = options.fetch ?? fetch;
  return {
    async invoke(request) {
      // Header merge is case-insensitive (Headers), and the AgentCore
      // contract headers are set last so no consumer source can
      // override them (QA2-D46).
      const headers = new Headers();
      const merge = (source: Readonly<Record<string, string>> | undefined): void => {
        if (source === undefined) {
          return;
        }
        for (const [name, value] of Object.entries(source)) {
          headers.set(name, value);
        }
      };
      merge(options.headers);
      if (options.getHeaders !== undefined) {
        const getHeaders = options.getHeaders;
        let dynamicHeaders: Readonly<Record<string, string>>;
        try {
          dynamicHeaders = await raceHeaders(getHeaders, request);
        } catch (thrown) {
          if (request.signal.aborted) {
            throw thrown;
          }
          throw new UpstreamTransportError("AgentCore getHeaders hook failed.", {
            cause: thrown,
            retryable: false,
          });
        }
        merge(dynamicHeaders);
      }
      merge(request.headers);
      headers.set("content-type", "application/json");
      headers.set("accept", "text/event-stream");
      headers.set(AGENTCORE_SESSION_HEADER, request.sessionId);
      if (request.runtimeUserId !== undefined) {
        headers.set(AGENTCORE_USER_HEADER, request.runtimeUserId);
      }
      let response: Response;
      try {
        response = await fetchImpl(options.url, {
          method: "POST",
          headers,
          body: JSON.stringify(request.payload),
          signal: request.signal,
        });
      } catch (thrown) {
        if (request.signal.aborted) {
          throw thrown;
        }
        throw new UpstreamTransportError("AgentCore HTTP invocation failed.", {
          cause: thrown,
          retryable: true,
        });
      }
      return fromFetchResponse(response);
    },
  };
}
