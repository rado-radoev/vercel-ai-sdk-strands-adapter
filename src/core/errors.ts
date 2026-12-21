/**
 * Typed error taxonomy (SPEC §8, ES-25).
 *
 * Every adapter failure is an {@link AdapterError} with a literal `code`,
 * a `retryable` classification, and `cause` chaining. The load-bearing
 * channel rule: once the first chunk is committed to the wire, nothing
 * throws across the stream boundary — mid-stream failures become terminal
 * `run-error` events carrying a {@link SerializedAdapterError}.
 *
 * @packageDocumentation
 */

/**
 * Literal error-code union. Codes are serialized on the wire and follow the
 * canonical versioning policy: renaming a code is a major change.
 *
 * @public
 */
export type AdapterErrorCode =
  | "configuration"
  | "invalid-input"
  | "upstream-transport"
  | "upstream-protocol"
  | "protocol-violation"
  | "tool-input-parse"
  | "tool-input-too-large"
  | "observer"
  | "invariant"
  | "unknown";

/**
 * Runtime list of every error code, in registry order.
 *
 * @public
 */
export const ADAPTER_ERROR_CODES: readonly AdapterErrorCode[] = [
  "configuration",
  "invalid-input",
  "upstream-transport",
  "upstream-protocol",
  "protocol-violation",
  "tool-input-parse",
  "tool-input-too-large",
  "observer",
  "invariant",
  "unknown",
];

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ADAPTER_ERROR_CODES);

/**
 * Checks whether an unknown value is a registered error code.
 *
 * @param value - The value to check.
 * @returns True when `value` is a registered {@link AdapterErrorCode}.
 * @public
 */
export function isAdapterErrorCode(value: unknown): value is AdapterErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

/**
 * Allowlisted serialized error shape (SPEC §8). Never carries `stack`,
 * `cause` chains, URLs, payloads, or ARNs. This shape is server-side data;
 * client-visible text is masked separately by the chunk layer.
 *
 * @public
 */
export type SerializedAdapterError = {
  /** Error class name (for example `AdapterInputError`). */
  readonly name: string;
  /** Literal error code classifying the failure. */
  readonly code: AdapterErrorCode;
  /** Failure description from the allowlisted taxonomy; foreign text is never interpolated. */
  readonly message: string;
  /** True when a retry could plausibly succeed. */
  readonly retryable: boolean;
  /** HTTP status code, when the failure came from an HTTP-shaped upstream. */
  readonly statusCode?: number | undefined;
};

/**
 * Options accepted by every {@link AdapterError} subclass constructor.
 *
 * @public
 */
export type AdapterErrorOptions = {
  /** Underlying cause, chained as `Error.cause`. */
  readonly cause?: unknown;
  /** HTTP status code, when the failure is HTTP-shaped. */
  readonly statusCode?: number | undefined;
  /** Retryable classification override; when absent, derived by the error class. */
  readonly retryable?: boolean | undefined;
};

const BRAND: unique symbol = Symbol.for("strands-ai-sdk-adapter.AdapterError");

const RETRYABLE_STATUS_CODES: ReadonlySet<number> = new Set([
  408, 409, 425, 429, 500, 502, 503, 504,
]);

function isRetryableStatus(statusCode: number | undefined): boolean {
  if (statusCode === undefined) {
    return false;
  }
  return RETRYABLE_STATUS_CODES.has(statusCode);
}

/**
 * Live-error detail registry (ADR-045.3).
 *
 * Serializing an {@link AdapterError} registers the live instance against
 * the exact serialized object it produced. Server-side deserialization
 * returns the live error — full `cause` chain intact — while the wire
 * shape stays allowlisted. The registry is a `WeakMap`: detail survives
 * pipeline spreads of the event carrying the serialized object, is lost
 * when a transform clones the error object (documented), and can never
 * cross a JSON boundary.
 */
const DETAIL_REGISTRY = new WeakMap<SerializedAdapterError, AdapterError>();

/**
 * Fixed serialized message for foreign (non-adapter) thrown values.
 * Foreign text — exception messages, response bodies, ARNs, URLs — is
 * never interpolated into serialized messages (ADR-045.2); it travels
 * only in `cause`.
 */
const FOREIGN_ERROR_MESSAGE = "An upstream error occurred.";

/**
 * Base class of the adapter error hierarchy.
 *
 * Classification survives duplicated package copies: {@link AdapterError.isInstance}
 * checks a `Symbol.for` brand in addition to `instanceof`.
 *
 * @public
 */
export abstract class AdapterError extends Error {
  /** Literal error code. */
  readonly code: AdapterErrorCode;
  /** Whether a retry could plausibly succeed (classification is data; the adapter does not silently retry mid-stream). */
  readonly retryable: boolean;
  /** HTTP status code when the failure came from an HTTP-shaped upstream. */
  readonly statusCode?: number | undefined;

  protected constructor(code: AdapterErrorCode, message: string, options?: AdapterErrorOptions) {
    super(message, { cause: options?.cause });
    this.name = new.target.name;
    this.code = code;
    const statusCode = options?.statusCode;
    if (statusCode !== undefined) {
      this.statusCode = statusCode;
    }
    const explicitRetryable = options?.retryable;
    if (explicitRetryable !== undefined) {
      this.retryable = explicitRetryable;
    } else if (code === "upstream-transport") {
      this.retryable = isRetryableStatus(statusCode);
    } else {
      this.retryable = false;
    }
    Object.defineProperty(this, BRAND, { value: true, enumerable: false });
  }

  /**
   * Brand-based instance check that works across duplicated module copies.
   *
   * @param value - The value to check.
   * @returns True when `value` is an {@link AdapterError} from any copy of this package.
   */
  static isInstance(value: unknown): value is AdapterError {
    if (value instanceof AdapterError) {
      return true;
    }
    if (value instanceof Error) {
      const branded: unknown = Reflect.get(value, BRAND);
      return branded === true;
    }
    return false;
  }

  /**
   * Serializes to the allowlisted wire shape.
   *
   * @returns The serialized error (name, code, message, retryable, statusCode).
   */
  toJSON(): SerializedAdapterError {
    const base: SerializedAdapterError = {
      name: this.name,
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
    const serialized: SerializedAdapterError =
      this.statusCode === undefined ? base : { ...base, statusCode: this.statusCode };
    DETAIL_REGISTRY.set(serialized, this);
    return serialized;
  }
}

/**
 * Checks whether a value is an {@link AdapterError} from any copy of this
 * package (brand-based, cross-realm safe).
 *
 * @param value - The value to check.
 * @returns True when the value is an adapter error.
 * @public
 */
export function isAdapterError(value: unknown): value is AdapterError {
  return AdapterError.isInstance(value);
}

/**
 * The adapter or its consumer is misconfigured (missing source, missing
 * optional peer, invalid option combination). Thrown synchronously by
 * factories; source-detected configuration failures after the response is
 * committed surface as `run-error` instead (SPEC §8).
 *
 * @public
 */
export class AdapterConfigurationError extends AdapterError {
  /**
   * @param message - What is misconfigured and how to fix it.
   * @param options - Cause and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("configuration", message, options);
  }
}

/**
 * Options for {@link AdapterInputError}.
 *
 * @public
 */
export type AdapterInputErrorOptions = AdapterErrorOptions & {
  /** Individual validation issues, when the failure has several. */
  readonly issues?: readonly string[] | undefined;
};

/**
 * The request or history input is invalid (pre-stream failure, HTTP 400 by
 * default; 413/415 are carried on `statusCode`).
 *
 * @public
 */
export class AdapterInputError extends AdapterError {
  /** Individual validation issues, when the failure has several. */
  readonly issues?: readonly string[] | undefined;

  /**
   * @param message - Why the input is invalid.
   * @param options - Validation issues, status code, and cause.
   */
  constructor(message: string, options?: AdapterInputErrorOptions) {
    const statusCode = options?.statusCode ?? 400;
    super("invalid-input", message, { ...options, statusCode });
    const issues = options?.issues;
    if (issues !== undefined) {
      this.issues = issues;
    }
  }
}

/**
 * The upstream transport failed (HTTP error, connection failure, SDK
 * exception). `retryable` is derived from `statusCode`
 * (408/409/425/429/500/502/503/504) unless explicitly overridden.
 *
 * @public
 */
export class UpstreamTransportError extends AdapterError {
  /**
   * @param message - What failed at the transport layer.
   * @param options - Status code, cause, and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("upstream-transport", message, options);
  }
}

/**
 * The upstream spoke a protocol the adapter cannot accept (oversized SSE
 * frame, strict-envelope violation, unparseable non-streaming body).
 *
 * @public
 */
export class UpstreamProtocolError extends AdapterError {
  /**
   * @param message - Which protocol expectation failed.
   * @param options - Cause and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("upstream-protocol", message, options);
  }
}

/**
 * A canonical stream violated pairing/framing invariants in `fail` mode, or
 * a value failed strict JSON validation.
 *
 * @public
 */
export class ProtocolViolationError extends AdapterError {
  /**
   * @param message - Which invariant was violated.
   * @param options - Cause and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("protocol-violation", message, options);
  }
}

/**
 * Accumulated tool-input fragments did not parse as JSON. Tool-level
 * channel: the run continues.
 *
 * @public
 */
export class ToolInputParseError extends AdapterError {
  /**
   * @param message - Why the tool input could not be parsed.
   * @param options - Cause and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("tool-input-parse", message, options);
  }
}

/**
 * Accumulated tool-input fragments exceeded the configured byte cap.
 * Tool-level channel: the run continues.
 *
 * @public
 */
export class ToolInputTooLargeError extends AdapterError {
  /**
   * @param message - The cap that was exceeded.
   * @param options - Cause and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("tool-input-too-large", message, options);
  }
}

/**
 * An observer or finish hook threw. Reported to `onError`; the stream is
 * never affected.
 *
 * @public
 */
export class ObserverError extends AdapterError {
  /**
   * @param message - Which observer failed.
   * @param options - Cause (the observer's thrown value) and overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("observer", message, options);
  }
}

/**
 * An adapter invariant was violated — an adapter bug, not bad input. Thrown
 * in dev/test; in production the stream layer converts it to a masked
 * `run-error` and reports the full error server-side.
 *
 * @public
 */
export class AdapterInvariantError extends AdapterError {
  /**
   * @param message - Which invariant broke.
   * @param options - Cause and classification overrides.
   */
  constructor(message: string, options?: AdapterErrorOptions) {
    super("invariant", message, options);
  }
}

class UnknownAdapterError extends AdapterError {
  constructor(message: string, options?: AdapterErrorOptions) {
    super("unknown", message, options);
    this.name = "AdapterError";
  }
}

/**
 * Wraps any thrown value into the {@link AdapterError} hierarchy.
 * Foreign values (errors and non-errors alike) classify as `unknown`
 * with the fixed message "An upstream error occurred."; the original
 * value is preserved only in `cause` (ADR-045.2).
 *
 * @param error - The thrown value.
 * @returns An {@link AdapterError} (the value itself when already one).
 * @public
 */
export function toAdapterError(error: unknown): AdapterError {
  if (AdapterError.isInstance(error)) {
    return error;
  }
  return new UnknownAdapterError(FOREIGN_ERROR_MESSAGE, { cause: error });
}

/**
 * Serializes any thrown value to the allowlisted wire shape.
 *
 * Serializing registers the live error in the detail registry
 * (ADR-045.3): server-side deserialization of the returned object
 * recovers the live {@link AdapterError} with its `cause` chain, while
 * the serialized shape itself never contains `stack` or `cause`.
 *
 * @param error - The thrown value.
 * @returns The serialized error. Never contains `stack` or `cause`.
 * @public
 */
export function serializeError(error: unknown): SerializedAdapterError {
  const adapterError = toAdapterError(error);
  return adapterError.toJSON();
}

/**
 * Recovers the live {@link AdapterError} registered for a serialized
 * error, when the serialized object was produced in this process and
 * reached the caller by identity (ADR-045.3). JSON-round-tripped or
 * cloned serialized objects have no registered detail.
 *
 * @param serialized - The serialized error to resolve.
 * @returns The live error, or `undefined` when no detail is registered.
 * @internal
 */
export function resolveLiveAdapterError(
  serialized: SerializedAdapterError,
): AdapterError | undefined {
  return DETAIL_REGISTRY.get(serialized);
}
