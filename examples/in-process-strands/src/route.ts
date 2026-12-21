// #region in-process-route
import { createRouteHandler } from "strands-ai-sdk-adapter/next";
import { agentSource } from "strands-ai-sdk-adapter/strands-sdk";

import { createAgent } from "./agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The same handler shape as the AgentCore example, but the source
 * runs a Strands agent in this process. `agentSource` takes a
 * per-run factory: it calls `createAgent` once per run and seeds
 * the fresh agent with the converted history. Drop this file into
 * a Next.js `app/api/agent/route.ts` (imports are extensionless,
 * as Next.js bundler resolution expects) and point `useChat` at
 * it.
 */
export const POST = createRouteHandler({
  source: agentSource(createAgent),
});
// #endregion in-process-route
