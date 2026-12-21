/**
 * TypeScript mock of the Amazon Bedrock AgentCore Runtime HTTP
 * contract (SPEC §11.2, R3 §1–§3):
 *
 * - `GET /ping` → `{"status":"Healthy"}`
 * - `POST /invocations` → SSE stream of Strands TypeScript wire
 *   events. Requires `Accept: text/event-stream` (else `406`,
 *   mirroring TypeScript agents) and a session header
 *   `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id` of 33–256 chars
 *   (else `400`).
 * - Scenario selection: payload `metadata.scenario` first, keyword
 *   fallback on the latest user text.
 * - `GET /__log` returns the recorded request/disconnect log the E2E
 *   suite asserts against; `POST /__reset` clears it. The log
 *   contains full request payloads (chat history included) — it is
 *   a local development aid; do not expose this server beyond
 *   localhost.
 *
 * Request bodies are capped (default 10 MB, `maxBodyBytes` option);
 * oversized bodies get `413`.
 *
 * Run with `npm start` (port from `MOCK_AGENTCORE_PORT`, default
 * 8080). No dependencies beyond the adapter's testing helpers.
 */

import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { parseMockPayload } from "./payload.js";
import { buildScenarioScript, resolveScenario } from "./scenarios.js";
import type { MockFrame } from "./scenarios.js";

export type MockLogEntry =
  | {
      readonly kind: "request";
      readonly at: string;
      readonly sessionId: string;
      readonly scenario: string;
      readonly payload: unknown;
    }
  | {
      readonly kind: "disconnect";
      readonly at: string;
      readonly scenario: string;
      readonly afterMs: number;
    }
  | { readonly kind: "complete"; readonly at: string; readonly scenario: string };

export type MockAgentCoreServer = {
  readonly server: Server;
  readonly log: readonly MockLogEntry[];
  listen(): Promise<{ readonly port: number; readonly url: string }>;
  close(): Promise<void>;
  reset(): void;
};

export type MockAgentCoreServerOptions = {
  readonly port?: number;
  readonly host?: string;
  readonly logFile?: string | undefined;
  readonly frameDelayMs?: number | undefined;
  /** Request body byte cap. Default 10 MB; oversized bodies get 413. */
  readonly maxBodyBytes?: number | undefined;
};

const SESSION_HEADER = "x-amzn-bedrock-agentcore-runtime-session-id";
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buffer.length;
    if (total > maxBodyBytes) {
      throw new RangeError(`request body exceeds ${String(maxBodyBytes)} bytes`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function frameToSse(frame: MockFrame): string {
  const eventLine = frame.event !== undefined ? `event: ${frame.event}\n` : "";
  return `${eventLine}data: ${frame.data}\n\n`;
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(() => {
      resolve(undefined);
    }, milliseconds);
  });
}

/** Creates the mock AgentCore server (not yet listening). */
export function createMockAgentCoreServer(
  options?: MockAgentCoreServerOptions,
): MockAgentCoreServer {
  const log: MockLogEntry[] = [];
  const record = (entry: MockLogEntry): void => {
    log.push(entry);
    if (options?.logFile !== undefined) {
      appendFileSync(options.logFile, `${JSON.stringify(entry)}\n`, "utf8");
    }
  };

  async function handleInvocation(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const sessionId = request.headers[SESSION_HEADER];
    if (typeof sessionId !== "string" || sessionId.length < 33 || sessionId.length > 256) {
      sendJson(response, 400, {
        error: "X-Amzn-Bedrock-AgentCore-Runtime-Session-Id header must be 33-256 characters",
      });
      return;
    }
    const accept = request.headers["accept"] ?? "";
    if (!accept.includes("text/event-stream")) {
      sendJson(response, 406, { error: "Accept: text/event-stream is required" });
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(
        await readBody(request, options?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
      ) as unknown;
    } catch (error) {
      if (error instanceof RangeError) {
        sendJson(response, 413, { error: "Request body too large" });
        return;
      }
      sendJson(response, 400, { error: "Request body must be valid JSON" });
      return;
    }
    const payload = parseMockPayload(body);
    const scenario = resolveScenario(payload);
    record({
      kind: "request",
      at: new Date().toISOString(),
      sessionId,
      scenario,
      payload: body,
    });
    if (scenario === "pre-stream-error") {
      sendJson(response, 424, { error: "mock pre-stream failure" });
      return;
    }
    const script = buildScenarioScript(scenario, payload);
    const delayMs = options?.frameDelayMs ?? script.delayMs;
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const startedAt = Date.now();
    let disconnected = false;
    response.on("close", () => {
      disconnected = true;
    });
    for (const frame of script.frames) {
      if (disconnected || response.writableEnded) {
        break;
      }
      response.write(frameToSse(frame));
      await sleep(delayMs);
    }
    if (disconnected && !response.writableEnded) {
      record({
        kind: "disconnect",
        at: new Date().toISOString(),
        scenario,
        afterMs: Date.now() - startedAt,
      });
      return;
    }
    if (!response.writableEnded) {
      response.end();
      record({ kind: "complete", at: new Date().toISOString(), scenario });
    }
  }

  const server = createServer((request, response) => {
    void (async (): Promise<void> => {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/ping") {
        sendJson(response, 200, { status: "Healthy" });
        return;
      }
      if (request.method === "GET" && url.pathname === "/__log") {
        sendJson(response, 200, { entries: log });
        return;
      }
      if (request.method === "POST" && url.pathname === "/__reset") {
        log.length = 0;
        sendJson(response, 200, { reset: true });
        return;
      }
      if (request.method === "POST" && url.pathname === "/invocations") {
        await handleInvocation(request, response);
        return;
      }
      sendJson(response, 404, { error: "not found" });
    })();
  });

  return {
    server,
    log,
    listen: async () => {
      const port = options?.port ?? 8080;
      const host = options?.host ?? "127.0.0.1";
      await new Promise<void>((resolve) => {
        server.listen(port, host, resolve);
      });
      const address = server.address();
      const boundPort = typeof address === "object" && address !== null ? address.port : port;
      return { port: boundPort, url: `http://${host}:${String(boundPort)}` };
    },
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
    reset: () => {
      log.length = 0;
    },
  };
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (isMainModule) {
  const port = Number(process.env["MOCK_AGENTCORE_PORT"] ?? "8080");
  const host = process.env["MOCK_AGENTCORE_HOST"] ?? "127.0.0.1";
  const logFile = process.env["MOCK_LOG_FILE"];
  const mock = createMockAgentCoreServer({
    port,
    host,
    ...(logFile !== undefined ? { logFile } : {}),
  });
  const { url } = await mock.listen();
  console.log(`mock-agentcore listening at ${url} (POST /invocations, GET /ping)`);
}
