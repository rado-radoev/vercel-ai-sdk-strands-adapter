/**
 * Rebuilds typed {@link AdapterError} instances from their serialized form.
 *
 * `run-error` canonical events carry the allowlisted
 * {@link SerializedAdapterError}; the chunk layer's `formatError` hook and
 * the route pipeline's `onError` observer both need the typed error back.
 * Known codes map to their real subclasses so `instanceof` checks keep
 * working; the `unknown` code preserves name/code/message verbatim.
 *
 * @packageDocumentation
 */

import {
  AdapterConfigurationError,
  AdapterError,
  AdapterInputError,
  AdapterInvariantError,
  ObserverError,
  ProtocolViolationError,
  ToolInputParseError,
  ToolInputTooLargeError,
  UpstreamProtocolError,
  UpstreamTransportError,
  resolveLiveAdapterError,
  type AdapterErrorCode,
  type SerializedAdapterError,
} from "../core/errors.js";

class DeserializedUnknownError extends AdapterError {
  constructor(serialized: SerializedAdapterError) {
    super("unknown", serialized.message, {
      ...(serialized.statusCode !== undefined ? { statusCode: serialized.statusCode } : {}),
      retryable: serialized.retryable,
    });
    this.name = serialized.name;
  }
}

const CONSTRUCTORS: Readonly<
  Record<
    Exclude<AdapterErrorCode, "unknown">,
    new (message: string, options?: { statusCode?: number; retryable?: boolean }) => AdapterError
  >
> = {
  configuration: AdapterConfigurationError,
  "invalid-input": AdapterInputError,
  "upstream-transport": UpstreamTransportError,
  "upstream-protocol": UpstreamProtocolError,
  "protocol-violation": ProtocolViolationError,
  "tool-input-parse": ToolInputParseError,
  "tool-input-too-large": ToolInputTooLargeError,
  observer: ObserverError,
  invariant: AdapterInvariantError,
};

/**
 * Rebuilds an {@link AdapterError} from its serialized form.
 *
 * When the serialized object carries registered live detail
 * (ADR-045.3) the live error is returned as-is, so server-side
 * observers receive the full `cause` chain. Serialized objects that
 * crossed a JSON boundary (or were cloned) rebuild from the allowlisted
 * fields only.
 *
 * @param serialized - The allowlisted serialized error.
 * @returns The typed error instance.
 * @internal
 */
export function deserializeAdapterError(serialized: SerializedAdapterError): AdapterError {
  const live = resolveLiveAdapterError(serialized);
  if (live !== undefined) {
    return live;
  }
  if (serialized.code === "unknown") {
    return new DeserializedUnknownError(serialized);
  }
  const errorClass = CONSTRUCTORS[serialized.code];
  return new errorClass(serialized.message, {
    ...(serialized.statusCode !== undefined ? { statusCode: serialized.statusCode } : {}),
    retryable: serialized.retryable,
  });
}
