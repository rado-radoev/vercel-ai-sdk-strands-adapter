/**
 * AWS SDK transport for AgentCore Runtime (SPEC §6.2).
 *
 * Lazily imports `@aws-sdk/client-bedrock-agentcore` (optional peer) on
 * first invoke and caches the module. `accept: "text/event-stream"` is
 * mandatory — TypeScript agents answer 406 without it (R3 §3.2).
 *
 * @packageDocumentation
 */

import { returnIteratorBounded } from "../core/abort.js";
import { fromReadableStream, type ReadableStreamLike } from "../core/bridge.js";
import { AdapterConfigurationError, UpstreamTransportError } from "../core/errors.js";
import type {
  AgentCoreInvokeResult,
  AgentCoreSdkClientLike,
  AgentCoreSdkTransportOptions,
  AgentCoreTransport,
} from "./transport.js";

import type {
  BedrockAgentCoreClient,
  InvokeAgentRuntimeCommand,
} from "@aws-sdk/client-bedrock-agentcore";

type SdkModule = {
  readonly BedrockAgentCoreClient: typeof BedrockAgentCoreClient;
  readonly InvokeAgentRuntimeCommand: typeof InvokeAgentRuntimeCommand;
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function statusCodeOf(value: unknown): number | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const metadata = value["$metadata"];
  if (isRecord(metadata) && typeof metadata["httpStatusCode"] === "number") {
    return metadata["httpStatusCode"];
  }
  return undefined;
}

function toUint8Array(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  if (typeof chunk === "string") {
    return new TextEncoder().encode(chunk);
  }
  if (chunk instanceof ArrayBuffer) {
    return new Uint8Array(chunk);
  }
  return new Uint8Array(0);
}

async function* iterateAsyncBody(
  iterable: AsyncIterable<unknown>,
): AsyncGenerator<Uint8Array, boolean> {
  const iterator = iterable[Symbol.asyncIterator]();
  let completed = false;
  try {
    for (;;) {
      const next = await iterator.next();
      if (next.done) {
        completed = true;
        break;
      }
      yield toUint8Array(next.value);
    }
  } finally {
    if (!completed) {
      await returnIteratorBounded(iterator);
    }
  }
  return completed;
}

async function* iterateStreamBody(response: unknown): AsyncGenerator<Uint8Array, boolean> {
  if (isRecord(response) && typeof response["transformToWebStream"] === "function") {
    const webStream = (response["transformToWebStream"] as () => unknown)();
    yield* fromReadableStream<Uint8Array>(webStream as ReadableStreamLike<Uint8Array>);
    return true;
  }
  const iterable = response as AsyncIterable<unknown>;
  if (typeof iterable[Symbol.asyncIterator] === "function") {
    return yield* iterateAsyncBody(iterable);
  }
  return true;
}

async function* iterateBody(response: unknown): AsyncGenerator<Uint8Array> {
  if (response === undefined || response === null) {
    return;
  }
  if (
    response instanceof Uint8Array ||
    typeof response === "string" ||
    response instanceof ArrayBuffer
  ) {
    yield toUint8Array(response);
    return;
  }
  const destroy = destroyOf(response);
  let completed = false;
  try {
    completed = yield* iterateStreamBody(response);
  } finally {
    if (!completed) {
      destroy?.();
    }
  }
}

function destroyOf(response: unknown): (() => void) | undefined {
  if (isRecord(response) && typeof response["destroy"] === "function") {
    const destroy = response["destroy"] as () => void;
    return () => {
      destroy.call(response);
    };
  }
  return undefined;
}

/**
 * Adapts an `InvokeAgentRuntimeCommand` output (or a structurally
 * equivalent object) to an {@link AgentCoreInvokeResult}.
 *
 * @param output - The SDK command output.
 * @returns The transport result.
 * @public
 */
export function fromSdkOutput(output: unknown): AgentCoreInvokeResult {
  const record = isRecord(output) ? output : {};
  const status =
    typeof record["statusCode"] === "number" ? record["statusCode"] : (statusCodeOf(output) ?? 200);
  const contentType = typeof record["contentType"] === "string" ? record["contentType"] : null;
  const sessionId =
    typeof record["runtimeSessionId"] === "string" ? record["runtimeSessionId"] : undefined;
  const destroy = destroyOf(record["response"]);
  return {
    status,
    contentType,
    body: iterateBody(record["response"]),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(destroy !== undefined ? { destroy } : {}),
  };
}

function validateRuntimeArn(options: AgentCoreSdkTransportOptions): void {
  const opts = options as AgentCoreSdkTransportOptions | undefined;
  const arn = opts?.agentRuntimeArn;
  if (
    typeof arn !== "string" ||
    !arn.startsWith("arn:") ||
    !arn.includes(":bedrock-agentcore:") ||
    !arn.includes(":runtime/")
  ) {
    throw new AdapterConfigurationError(
      "AgentCore SDK transport requires a Bedrock AgentCore runtime ARN.",
    );
  }
}

/**
 * Creates the AWS SDK transport (SPEC §6.2).
 *
 * @param options - Runtime ARN, region, optional pre-built client.
 * @returns The transport.
 * @public
 */
export function createAgentCoreSdkTransport(
  options: AgentCoreSdkTransportOptions,
): AgentCoreTransport {
  validateRuntimeArn(options);
  let modulePromise: Promise<SdkModule> | undefined;
  let clientPromise: Promise<AgentCoreSdkClientLike> | undefined =
    options.client === undefined ? undefined : Promise.resolve(options.client);

  const loadModule = async (): Promise<SdkModule> => {
    modulePromise ??= (async (): Promise<SdkModule> => {
      try {
        return await import("@aws-sdk/client-bedrock-agentcore");
      } catch (thrown) {
        throw new AdapterConfigurationError(
          "The optional peer @aws-sdk/client-bedrock-agentcore is not installed. Install it with: npm install @aws-sdk/client-bedrock-agentcore",
          { cause: thrown },
        );
      }
    })();
    try {
      return await modulePromise;
    } catch (thrown) {
      // Reset so a later invoke retries the import instead of
      // replaying the cached rejection forever (QA2-D46).
      modulePromise = undefined;
      throw thrown;
    }
  };

  const createClient = async (): Promise<AgentCoreSdkClientLike> => {
    const sdk = await loadModule();
    const created = new sdk.BedrockAgentCoreClient(
      options.region === undefined ? {} : { region: options.region },
    );
    return created;
  };

  const resolveClient = async (): Promise<AgentCoreSdkClientLike> => {
    clientPromise ??= createClient();
    try {
      return await clientPromise;
    } catch (thrown) {
      clientPromise = undefined;
      throw thrown;
    }
  };

  return {
    async invoke(request) {
      const sdk = await loadModule();
      const resolvedClient = await resolveClient();
      const runtimeUserId = request.runtimeUserId ?? options.runtimeUserId;
      const command = new sdk.InvokeAgentRuntimeCommand({
        agentRuntimeArn: options.agentRuntimeArn,
        contentType: "application/json",
        accept: "text/event-stream",
        payload: new TextEncoder().encode(JSON.stringify(request.payload)),
        runtimeSessionId: request.sessionId,
        ...(options.qualifier !== undefined ? { qualifier: options.qualifier } : {}),
        ...(options.accountId !== undefined ? { accountId: options.accountId } : {}),
        ...(runtimeUserId !== undefined ? { runtimeUserId } : {}),
      });
      let output: unknown;
      try {
        output = await resolvedClient.send(command, { abortSignal: request.signal });
      } catch (thrown) {
        // ADR-045.2: fixed serialized text; the AWS error name/message
        // travel in `cause` for server-side observers only.
        const statusCode = statusCodeOf(thrown);
        throw new UpstreamTransportError("AgentCore invocation failed.", {
          ...(statusCode !== undefined ? { statusCode } : {}),
          cause: thrown,
        });
      }
      return fromSdkOutput(output);
    },
  };
}
