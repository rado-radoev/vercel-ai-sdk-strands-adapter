/**
 * Strands translator pump for the envelope normalizer.
 *
 * Feeds classified Strands wire events into the injected dialect
 * translator and collects its canonical outputs, built on the shared
 * barrier pump so interleaved shorthand/canonical frames stay ordered.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";
import type { RunOutcome, StrandsDialectOptions, StrandsDialectPort } from "../core/ports.js";
import { createBarrierPump, type BarrierPump } from "./async-queue.js";

/**
 * A running translator pump.
 *
 * @internal
 */
export type TranslatorPump = BarrierPump<unknown, CanonicalEvent, RunOutcome>;

/**
 * Creates a translator pump around the injected dialect translator.
 *
 * @param translator - The dialect translator seam.
 * @param options - Dialect options forwarded to the translator.
 * @returns The pump.
 * @internal
 */
export function createTranslatorPump(
  translator: StrandsDialectPort,
  options?: StrandsDialectOptions,
): TranslatorPump {
  return createBarrierPump<unknown, CanonicalEvent, RunOutcome>((input) =>
    translator.translate(input, options),
  );
}
