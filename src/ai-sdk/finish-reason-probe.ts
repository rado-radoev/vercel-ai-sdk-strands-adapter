/**
 * Interrupted finish-reason resolution.
 *
 * `finishReason: "interrupted"` exists in the AI SDK v7 chunk schema
 * but not in v6's (`ai@6.0.351` rejects it in `uiMessageChunkSchema`,
 * and the v6 chat transport throws on it — verified 2026-12-21).
 * Emitting it unconditionally would break v6 consumers on every abort
 * and approval pause, violating ADR-001's subset discipline; never
 * emitting it would lose ADR-021's honest terminal state on v7. The
 * installed schema is therefore probed once per process: emit
 * `"interrupted"` only when the installed major accepts it, else the
 * subset-safe `"other"`. The canonical outcome always keeps
 * `"interrupted"` server-side either way.
 *
 * @packageDocumentation
 */

import { asSchema, uiMessageChunkSchema, type FinishReason } from "ai";

let cachedProbe: Promise<FinishReason> | undefined;

async function probeInstalledSchema(): Promise<FinishReason> {
  try {
    const schema = asSchema(uiMessageChunkSchema);
    const result = await schema.validate?.({ type: "finish", finishReason: "interrupted" });
    return result?.success === true ? "interrupted" : "other";
  } catch {
    return "other";
  }
}

/**
 * Resolves the finish reason to emit for interrupted terminals
 * (aborts and approval pauses).
 *
 * @param override - Explicit consumer override; wins over the probe.
 * @returns `"interrupted"` when the installed AI SDK accepts it, else `"other"`.
 * @internal
 */
export async function resolveInterruptedFinishReason(
  override?: FinishReason,
): Promise<FinishReason> {
  if (override !== undefined) {
    return override;
  }
  cachedProbe ??= probeInstalledSchema();
  return cachedProbe;
}
