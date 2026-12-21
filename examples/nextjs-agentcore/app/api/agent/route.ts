// #region route-handler
import { createRouteHandler } from "strands-ai-sdk-adapter";
import type { AdapterError } from "strands-ai-sdk-adapter";

import { createAgentSource } from "../../../lib/transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Agent runs can stream for minutes; raise the route's duration
// cap so the platform does not cut the stream early.
export const maxDuration = 300;

/**
 * Server-side error visibility: the browser only ever sees the
 * masked "An error occurred.", so log the typed error here. The
 * `cause` chain carries the upstream detail (dead URL, HTTP
 * status, AWS exception) that distinguishes failure modes.
 */
function logAdapterError(error: AdapterError): void {
  const causes: string[] = [];
  const queue: unknown[] = [error.cause];
  while (queue.length > 0) {
    const cause = queue.shift();
    if (!(cause instanceof Error)) {
      continue;
    }
    causes.push(`${cause.name}: ${cause.message}`);
    if (cause instanceof AggregateError) {
      // Node's fetch wraps connection failures (ECONNREFUSED etc.)
      // in an AggregateError with an empty message.
      queue.push(...cause.errors);
    }
    if (cause.cause !== undefined) {
      queue.push(cause.cause);
    }
  }
  const suffix = causes.length > 0 ? ` (cause: ${causes.join(" <- ")})` : "";
  console.error(`[agent] ${error.code}: ${error.message}${suffix}`);
}

let handler: ReturnType<typeof createRouteHandler> | undefined;

function getHandler(): ReturnType<typeof createRouteHandler> {
  if (handler === undefined) {
    handler = createRouteHandler({
      source: createAgentSource(),
      observers: { onError: logAdapterError },
    });
  }
  return handler;
}

/**
 * The source is built lazily inside the request so a configuration
 * failure (missing ARN, unknown mode) returns a JSON 500 the UI
 * can display, instead of a bare module-scope 500 with an empty
 * body.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    return await getHandler()(request);
  } catch (error) {
    console.error("[agent] configuration error:", error);
    const detail = error instanceof Error ? error.message : "unknown error";
    return Response.json({ error: `Agent source is not configured: ${detail}` }, { status: 500 });
  }
}

export const GET = POST;
// #endregion route-handler
