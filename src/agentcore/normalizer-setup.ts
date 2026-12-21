/**
 * Normalizer construction helpers (SPEC §6.5): the single warning
 * sink (QA2-D28) and the dialect translator pump. Split from
 * `normalizer.ts` for the module-size cap.
 *
 * @packageDocumentation
 */

import type { AdapterWarning } from "../core/warnings.js";
import type { NormalizeAgentCoreFramesOptions } from "./normalize.js";
import { createTranslatorPump, type TranslatorPump } from "./normalize-pump.js";

/**
 * Resolves the single warning sink: the normalizer's own onWarning
 * wins; the dialect options' onWarning is the fallback. Fanning out
 * to both delivered every warning twice when one handler was passed
 * in both places (QA2-D28).
 *
 * @param options - Normalizer options.
 * @returns The warning sink.
 */
export function resolveWarningSink(
  options?: NormalizeAgentCoreFramesOptions,
): (warning: AdapterWarning) => void {
  const sink = options?.onWarning ?? options?.strands?.onWarning;
  return (warning) => {
    sink?.(warning);
  };
}

/**
 * Creates the dialect translator pump when a translator is present.
 *
 * @param options - Normalizer options.
 * @param runId - The run identity.
 * @param warn - The single warning sink.
 * @returns The pump, or undefined without a translator.
 */
export function createPump(
  options: NormalizeAgentCoreFramesOptions | undefined,
  runId: string,
  warn: (warning: AdapterWarning) => void,
): TranslatorPump | undefined {
  if (options?.strandsTranslator === undefined) {
    return undefined;
  }
  return createTranslatorPump(options.strandsTranslator, {
    ...options.strands,
    runId,
    signal: options.signal ?? options.strands?.signal,
    onWarning: warn,
  });
}
