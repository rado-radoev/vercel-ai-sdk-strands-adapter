/**
 * Usage conversion and run-level summing (SPEC §5.3): a run field is
 * present only when every contributing step reported it.
 *
 * @packageDocumentation
 */

import type { TokenUsage } from "../core/events.js";
import type { StrandsUsage } from "./types.js";

/**
 * Converts Strands usage to canonical token usage.
 *
 * @param usage - The Strands usage.
 * @returns The canonical usage.
 * @internal
 */
export function usageToCanonical(usage: StrandsUsage): TokenUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    ...(usage.cacheReadInputTokens === undefined
      ? {}
      : { cacheReadInputTokens: usage.cacheReadInputTokens }),
    ...(usage.cacheWriteInputTokens === undefined
      ? {}
      : { cacheWriteInputTokens: usage.cacheWriteInputTokens }),
  };
}

/**
 * Sums step usages into a run usage. A field is omitted unless every
 * contributing step reported it; no steps means no usage.
 *
 * @param usages - The per-step canonical usages.
 * @returns The summed usage, or undefined when empty.
 * @internal
 */
export function sumUsages(usages: readonly TokenUsage[]): TokenUsage | undefined {
  if (usages.length === 0) {
    return undefined;
  }
  const fields = [
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "cacheReadInputTokens",
    "cacheWriteInputTokens",
    "reasoningTokens",
  ] as const;
  const summed: { -readonly [K in keyof TokenUsage]: TokenUsage[K] } = {};
  for (const field of fields) {
    let total = 0;
    let presentInAll = true;
    for (const usage of usages) {
      const value = usage[field];
      if (value === undefined) {
        presentInAll = false;
        break;
      }
      total += value;
    }
    if (presentInAll) {
      summed[field] = total;
    }
  }
  return summed;
}
