import { describe, expect, it } from "vitest";
import {
  UpstreamTransportError,
  serializeError,
  type SerializedAdapterError,
} from "../core/errors.js";
import { deserializeAdapterError } from "./deserialize-error.js";

describe("deserializeAdapterError (ADR-045.3)", () => {
  it("returns the live error with its cause chain for in-process serialized errors (QA3-D2)", () => {
    const cause = new Error("connect ECONNREFUSED 127.0.0.1:9");
    const live = new UpstreamTransportError("AgentCore invoke failed.", {
      cause,
      statusCode: 503,
    });
    const deserialized = deserializeAdapterError(serializeError(live));
    expect(deserialized).toBe(live);
    expect(deserialized.cause).toBe(cause);
    expect(deserialized.statusCode).toBe(503);
  });

  it("rebuilds from allowlisted fields after a JSON round-trip", () => {
    const live = new UpstreamTransportError("AgentCore invoke failed.", {
      cause: new Error("root cause detail"),
      statusCode: 503,
    });
    const wire: SerializedAdapterError = JSON.parse(
      JSON.stringify(serializeError(live)),
    ) as SerializedAdapterError;
    const deserialized = deserializeAdapterError(wire);
    expect(deserialized).not.toBe(live);
    expect(deserialized).toBeInstanceOf(UpstreamTransportError);
    expect(deserialized.message).toBe("AgentCore invoke failed.");
    expect(deserialized.cause).toBeUndefined();
    expect(deserialized.retryable).toBe(true);
  });
});
