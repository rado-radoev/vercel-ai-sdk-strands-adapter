// #region contract-agentcore-route
import { agentCoreSource, createRouteHandler } from "strands-ai-sdk-adapter";
import type { AgentCoreTransport } from "strands-ai-sdk-adapter";

import { citationTransform } from "./citations";
import { redactionTransform } from "./redact";
import { createUsageLogger } from "./usage-logger";
import type { UsageLogEntry } from "./usage-logger";

/**
 * The same contract layer on the AgentCore path: transforms and
 * observers attach to `createRouteHandler` regardless of which
 * source feeds it. The canonical events your code sees are
 * identical whether the agent runs in-process or on AgentCore
 * Runtime — swapping the source never touches the middle layer.
 *
 * Pass a transport from the quickstart (`lib/transport.ts` in the
 * Next.js example), then drop this handler into a Next.js
 * `app/api/agent/route.ts` with `runtime = "nodejs"` and
 * `dynamic = "force-dynamic"`.
 */
export function createContractAgentCoreRouteHandler(transport: AgentCoreTransport) {
  const usageLog: UsageLogEntry[] = [];
  return createRouteHandler({
    source: agentCoreSource({ transport }),
    transforms: [redactionTransform(), citationTransform()],
    observers: createUsageLogger(usageLog),
  });
}
// #endregion contract-agentcore-route
