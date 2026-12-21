/**
 * Deterministic id generators for tests (SPEC §10.8).
 *
 * Adapter code mints ids through an injectable `generateId` function;
 * tests inject these counters so chunk sequences and canonical events
 * are byte-stable across runs.
 *
 * @packageDocumentation
 */

/**
 * Options for {@link deterministicGenerateId}.
 *
 * @public
 */
export type DeterministicIdOptions = {
  /** Id prefix; ids render as `${prefix}-1`, `${prefix}-2`, … Default `"id"`. */
  readonly prefix?: string | undefined;
  /** First counter value. Default `1`. */
  readonly start?: number | undefined;
};

/**
 * Creates a `generateId` function that returns `prefix-1`, `prefix-2`, …
 * in order. Each generator owns its counter; generators never share state.
 *
 * @param options - Prefix and starting counter value.
 * @returns A deterministic id generator.
 * @public
 */
export function deterministicGenerateId(options?: DeterministicIdOptions): () => string {
  const prefix = options?.prefix ?? "id";
  let counter = options?.start ?? 1;
  return (): string => {
    const id = `${prefix}-${String(counter)}`;
    counter += 1;
    return id;
  };
}

/**
 * Creates a `generateId` function that returns the given ids in order,
 * then falls back to `prefix-N` ids once the list is exhausted. Useful
 * when a test needs specific ids (for example the `msg-1` / `txt-1`
 * ids of the TEST-PLAN normative sequences) without giving up
 * determinism for later mints.
 *
 * @param ids - Ids to return first, in order.
 * @param options - Fallback prefix and counter start.
 * @returns A deterministic id generator.
 * @public
 */
export function scriptedGenerateId(
  ids: readonly string[],
  options?: DeterministicIdOptions,
): () => string {
  const fallback = deterministicGenerateId(options);
  let index = 0;
  return (): string => {
    const scripted = ids[index];
    index += 1;
    if (scripted !== undefined) {
      return scripted;
    }
    return fallback();
  };
}
