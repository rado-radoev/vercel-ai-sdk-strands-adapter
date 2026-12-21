/**
 * Document registry (SPEC §5.3): adapter-owned configuration resolving
 * a citation `documentIndex` to the document source fields the
 * canonical layer requires. The adapter never invents a media type;
 * unresolved document citations degrade loudly instead.
 *
 * @packageDocumentation
 */

/**
 * One document-registry entry resolving a citation `documentIndex` to
 * the document source fields the canonical layer requires.
 *
 * @public
 */
export type DocumentRegistryEntry = {
  /** Display title of the registered document. */
  readonly title: string;
  /** Media type of the registered document. */
  readonly mediaType: string;
  /** Filename of the registered document, when known. */
  readonly filename?: string | undefined;
  /** URL of the registered document, when hosted. */
  readonly url?: string | undefined;
};
