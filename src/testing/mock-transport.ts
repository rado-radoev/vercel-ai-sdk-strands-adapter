/**
 * In-process mock AgentCore transport for tests (SPEC §10.8).
 *
 * The mock implements the AgentCore transport port structurally
 * (SPEC §6.1): `invoke` returns status, content type, and a byte
 * stream of SSE frames carrying the scenario's Strands wire events.
 * Because the port is structural, the returned object is assignable
 * to the AgentCore layer's `AgentCoreTransport` without this layer
 * importing it.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";
import { strandsScenarioEvents } from "./scenarios.js";
import type { MockScenario } from "./scenarios.js";
import { jsonSseFrame, sseFixtureToBytes } from "./sse-fixture.js";
import type { SseFixtureFrame } from "./sse-fixture.js";

/**
 * The invoke request shape of the AgentCore transport port
 * (SPEC §6.1), restated structurally for this layer.
 *
 * @public
 */
export type MockAgentCoreInvokeRequest = {
  /** The invoke payload the source sent. */
  readonly payload: JsonValue;
  /** Session id the source sent. */
  readonly sessionId: string;
  /** Abort signal for the invocation. */
  readonly signal: AbortSignal;
  /** Extra headers the source sent, when any. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Runtime user id the source sent, when any. */
  readonly runtimeUserId?: string | undefined;
};

/**
 * The invoke result shape of the AgentCore transport port
 * (SPEC §6.1), restated structurally for this layer.
 *
 * @public
 */
export type MockAgentCoreInvokeResult = {
  /** HTTP status the mock responds with. */
  readonly status: number;
  /** Content type of the mock response body. */
  readonly contentType: string | null;
  /** Response body bytes as an async stream. */
  readonly body: AsyncIterable<Uint8Array>;
  /** Session id echoed on the response, when set. */
  readonly sessionId?: string | undefined;
  /** Tears down the mock response stream, when the script provides one. */
  readonly destroy?: (() => void) | undefined;
};

/**
 * A mock AgentCore transport that records every invocation.
 *
 * @public
 */
export type MockAgentCoreTransport = {
  /**
   * Records the invocation and returns the scripted response.
   *
   * @param request - The invoke request from the source.
   * @returns The scripted invoke result.
   */
  invoke(request: MockAgentCoreInvokeRequest): Promise<MockAgentCoreInvokeResult>;
  /** Every request passed to `invoke`, in order. */
  readonly requests: readonly MockAgentCoreInvokeRequest[];
  /** Whether `destroy()` was called on any invoke result. */
  readonly destroyed: boolean;
};

/**
 * Options for {@link mockAgentCoreTransport}.
 *
 * @public
 */
export type MockAgentCoreTransportOptions = {
  /** Delay between SSE frames, in milliseconds. Default `0`. */
  readonly delayMs?: number | undefined;
  /** HTTP status to return. Default `200`. */
  readonly status?: number | undefined;
  /** Content type to return. Default `"text/event-stream"`. */
  readonly contentType?: string | null | undefined;
  /** Explicit frames to stream instead of the scenario's events. */
  readonly frames?: readonly SseFixtureFrame[] | undefined;
  /** Body text for non-2xx statuses. Default `"mock failure"`. */
  readonly errorBody?: string | undefined;
};

function scenarioFrames(scenario: MockScenario): SseFixtureFrame[] {
  const frames = strandsScenarioEvents(scenario).map((event) => jsonSseFrame(event));
  if (scenario === "error") {
    frames.push({ event: "error", data: JSON.stringify({ error: "boom" }) });
  }
  return frames;
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(() => {
      resolve(undefined);
    }, milliseconds);
  });
}

async function* streamBytes(
  chunks: readonly Uint8Array[],
  delayMs: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    if (isAborted(signal)) {
      return;
    }
    if (delayMs > 0) {
      await sleep(delayMs);
    }
    if (isAborted(signal)) {
      return;
    }
    yield chunk;
  }
}

/**
 * Creates a mock AgentCore transport that streams a scenario's
 * Strands wire events as SSE bytes.
 *
 * The `"error"` scenario appends an `event: error` frame after its
 * partial text (the AgentCore wire form of a mid-stream failure,
 * TEST-PLAN F25). Non-2xx statuses return a plain-text error body so
 * pre-stream failure mapping can be tested.
 *
 * @param scenario - The scenario to stream.
 * @param options - Pacing, status, and frame overrides.
 * @returns The recording mock transport.
 * @public
 */
export function mockAgentCoreTransport(
  scenario: MockScenario,
  options?: MockAgentCoreTransportOptions,
): MockAgentCoreTransport {
  const requests: MockAgentCoreInvokeRequest[] = [];
  const delayMs = options?.delayMs ?? 0;
  const status = options?.status ?? 200;
  const contentType =
    options?.contentType === undefined ? "text/event-stream" : options.contentType;
  let destroyed = false;
  return {
    requests,
    get destroyed(): boolean {
      return destroyed;
    },
    invoke: (request) => {
      requests.push(request);
      const destroy = (): void => {
        destroyed = true;
      };
      if (status >= 400) {
        const encoder = new TextEncoder();
        const errorBytes = encoder.encode(options?.errorBody ?? "mock failure");
        return Promise.resolve({
          status,
          contentType: "text/plain",
          body: streamBytes([errorBytes], 0, request.signal),
          sessionId: request.sessionId,
          destroy,
        });
      }
      const frames = options?.frames ?? scenarioFrames(scenario);
      const chunks = sseFixtureToBytes(frames);
      return Promise.resolve({
        status,
        contentType,
        body: streamBytes(chunks, delayMs, request.signal),
        sessionId: request.sessionId,
        destroy,
      });
    },
  };
}
