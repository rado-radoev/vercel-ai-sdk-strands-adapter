/**
 * Translator test helpers: fold events through the pure transition core
 * with the identity emitter and inspect the intent stream.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";
import {
  createTranslatorState,
  type ChunkEmitterResult,
  type TranslatorIntent,
  type TranslatorOptions,
  type TranslatorState,
} from "../core/translator/state.js";
import { transition } from "../core/translator/transition.js";
import type { AdapterWarning } from "../core/warnings.js";

/** Identity emitter: intents pass through as outputs, no warnings. */
export function identityEmit(intent: TranslatorIntent): ChunkEmitterResult<TranslatorIntent> {
  return { outputs: [intent], warnings: [] };
}

/** Fold result: final state, all intents, all warnings. */
export type FoldResult = {
  readonly state: TranslatorState;
  readonly intents: readonly TranslatorIntent[];
  readonly warnings: readonly AdapterWarning[];
};

/** Folds events through `transition` with the identity emitter. */
export function foldEvents(
  events: readonly CanonicalEvent[],
  options?: TranslatorOptions,
): FoldResult {
  let state = createTranslatorState();
  const intents: TranslatorIntent[] = [];
  const warnings: AdapterWarning[] = [];
  for (const event of events) {
    const result = transition(state, event, identityEmit, options);
    state = result.state;
    intents.push(...result.intents);
    warnings.push(...result.warnings);
  }
  return { state, intents, warnings };
}

/** Extracts intent types in order. */
export function intentTypes(intents: readonly TranslatorIntent[]): string[] {
  return intents.map((intent) => intent.type);
}

/** Extracts warning codes in order. */
export function warningCodes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}
