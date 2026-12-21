/**
 * Shared size-limit defaults (QA2-D51).
 *
 * Every byte cap in the adapter resolves its default from this module so
 * the translator, the Strands dialect, the AI SDK edge, and the AgentCore
 * transports can never drift apart on a default. Consumers override the
 * caps through the existing per-surface options; these constants are the
 * single source for the values those options fall back to.
 *
 * @packageDocumentation
 */

/**
 * Default partial tool-input cap (1 MiB, SPEC §9.4).
 *
 * @beta
 */
export const DEFAULT_MAX_TOOL_INPUT_BYTES = 1_048_576;

/**
 * Default cap for one file's bytes in message conversion and chunk
 * emission (10 MB).
 *
 * @internal
 */
export const DEFAULT_MAX_FILE_BYTES = 10_000_000;

/**
 * Default cap for a request or response body collected in full (10 MB).
 *
 * @internal
 */
export const DEFAULT_MAX_BODY_BYTES = 10_000_000;

/**
 * Default cap for one SSE/NDJSON frame (10 MB, the AgentCore per-chunk
 * limit; ADR-039.9).
 *
 * @beta
 */
export const DEFAULT_MAX_FRAME_BYTES = 10_000_000;
