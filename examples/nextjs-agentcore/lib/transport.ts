// #region transport-file
import {
  agentCoreSource,
  createAgentCoreHttpTransport,
  createAgentCoreSdkTransport,
} from "strands-ai-sdk-adapter";
import type { AgentCoreTransport, CanonicalEventSource } from "strands-ai-sdk-adapter";

/**
 * Transport selection for the example (SPEC §11.1):
 *
 * - `AGENTCORE_MODE=mock` (default): plain HTTP to the local mock
 *   (`MOCK_AGENTCORE_URL`, default `http://localhost:8080`).
 * - `AGENTCORE_MODE=http`: plain HTTP to `AGENTCORE_URL` (a deployed
 *   runtime data-plane URL or a tunnel to a local agent).
 * - `AGENTCORE_MODE=sdk`: AWS SDK transport against
 *   `AGENTCORE_RUNTIME_ARN` (region from `AWS_REGION`, credentials
 *   from the standard AWS chain). Requires
 *   `@aws-sdk/client-bedrock-agentcore` to be installed.
 *
 * Any other `AGENTCORE_MODE` value throws — a typo must fail loud
 * at startup, not silently fall back to HTTP against localhost.
 */

function invocationsUrl(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return trimmed.endsWith("/invocations") ? trimmed : `${trimmed}/invocations`;
}

function httpTransport(): AgentCoreTransport {
  const configured = process.env["AGENTCORE_URL"] ?? process.env["MOCK_AGENTCORE_URL"];
  return createAgentCoreHttpTransport({
    url: invocationsUrl(configured ?? "http://localhost:8080"),
  });
}

function sdkTransport(): AgentCoreTransport {
  const runtimeArn = process.env["AGENTCORE_RUNTIME_ARN"];
  if (runtimeArn === undefined || runtimeArn === "") {
    throw new Error("AGENTCORE_MODE=sdk requires AGENTCORE_RUNTIME_ARN to be set.");
  }
  const region = process.env["AWS_REGION"] ?? "us-east-1";
  return createAgentCoreSdkTransport({ agentRuntimeArn: runtimeArn, region });
}

/** Builds the AgentCore source for the configured mode. */
export function createAgentSource(): CanonicalEventSource {
  const mode = process.env["AGENTCORE_MODE"] ?? "mock";
  if (mode === "sdk") {
    return agentCoreSource({ transport: sdkTransport() });
  }
  if (mode === "mock" || mode === "http") {
    return agentCoreSource({ transport: httpTransport() });
  }
  throw new Error(`Unknown AGENTCORE_MODE "${mode}"; expected "mock", "http", or "sdk".`);
}
// #endregion transport-file
