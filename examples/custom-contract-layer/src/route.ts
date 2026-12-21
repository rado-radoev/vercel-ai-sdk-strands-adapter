// #region contract-route
import { createRouteHandler } from "strands-ai-sdk-adapter/next";
import { agentSource } from "strands-ai-sdk-adapter/strands-sdk";
import type { StrandsSdkAgent } from "strands-ai-sdk-adapter/strands-sdk";

import { citationTransform } from "./citations";
import { redactionTransform } from "./redact";
import { createUsageLogger } from "./usage-logger";
import type { UsageLogEntry } from "./usage-logger";

/**
 * The contract layer in action: your transforms and observers sit
 * between the Strands dialect and the AI SDK dialect. Neither SDK
 * knows they exist — they only ever see canonical events.
 *
 * `agentSource` takes a per-run agent factory (a fresh `Agent` per
 * run for stateless history). Replace `createAgent` with your own
 * factory (see the in-process example), then drop this handler
 * into a Next.js `app/api/agent/route.ts` with
 * `runtime = "nodejs"` and `dynamic = "force-dynamic"`.
 */
export function createContractRouteHandler(createAgent: () => StrandsSdkAgent) {
  const usageLog: UsageLogEntry[] = [];
  return createRouteHandler({
    source: agentSource(createAgent),
    transforms: [redactionTransform(), citationTransform()],
    observers: createUsageLogger(usageLog),
  });
}
// #endregion contract-route
