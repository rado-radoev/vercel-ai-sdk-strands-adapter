import { describe, expect, it } from "vitest";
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
  isAdapterError,
  isAdapterErrorCode,
  resolveLiveAdapterError,
  serializeError,
  toAdapterError,
} from "./errors.js";

describe("error hierarchy (SPEC §8)", () => {
  it("TC-X04: subclasses carry their codes", () => {
    expect(new AdapterConfigurationError("x").code).toBe("configuration");
    expect(new AdapterInputError("x").code).toBe("invalid-input");
    expect(new UpstreamTransportError("x").code).toBe("upstream-transport");
    expect(new UpstreamProtocolError("x").code).toBe("upstream-protocol");
    expect(new ProtocolViolationError("x").code).toBe("protocol-violation");
    expect(new ToolInputParseError("x").code).toBe("tool-input-parse");
    expect(new ToolInputTooLargeError("x").code).toBe("tool-input-too-large");
    expect(new ObserverError("x").code).toBe("observer");
    expect(new AdapterInvariantError("x").code).toBe("invariant");
  });

  it("TC-X04: upstream transport retryability derives from status code", () => {
    for (const statusCode of [408, 409, 425, 429, 500, 502, 503, 504]) {
      expect(new UpstreamTransportError("x", { statusCode }).retryable).toBe(true);
    }
    expect(new UpstreamTransportError("x", { statusCode: 402 }).retryable).toBe(false);
    expect(new UpstreamTransportError("x", { statusCode: 400 }).retryable).toBe(false);
    expect(new UpstreamTransportError("x").retryable).toBe(false);
  });

  it("TC-X04: explicit retryable wins over derivation", () => {
    expect(new UpstreamTransportError("x", { statusCode: 400, retryable: true }).retryable).toBe(
      true,
    );
    expect(new ProtocolViolationError("x").retryable).toBe(false);
  });

  it("TC-X05: serializeError emits only the allowlist", () => {
    const error = new UpstreamTransportError("upstream said no", { statusCode: 503 });
    const serialized = serializeError(error);
    expect(serialized.name).toBe("UpstreamTransportError");
    expect(serialized.code).toBe("upstream-transport");
    expect(serialized.message).toBe("upstream said no");
    expect(serialized.statusCode).toBe(503);
    expect(Object.keys(serialized).sort()).toEqual(
      ["code", "message", "name", "retryable", "statusCode"].sort(),
    );
  });

  it("TC-X05: serializeError omits statusCode when absent", () => {
    const serialized = serializeError(new ProtocolViolationError("bad stream"));
    expect(serialized.statusCode).toBeUndefined();
    expect("statusCode" in serialized).toBe(false);
  });

  it("TC-X06: isAdapterError recognizes instances and branded cross-realm copies", () => {
    expect(isAdapterError(new AdapterInputError("x"))).toBe(true);
    expect(isAdapterError(new Error("x"))).toBe(false);
    expect(isAdapterError("x")).toBe(false);
    expect(isAdapterError(undefined)).toBe(false);
    const branded = new Error("foreign copy");
    Object.defineProperty(branded, Symbol.for("strands-ai-sdk-adapter.AdapterError"), {
      value: true,
    });
    expect(isAdapterError(branded)).toBe(true);
  });

  it("toAdapterError passes AdapterError through and wraps unknowns", () => {
    const original = new AdapterInputError("keep me");
    expect(toAdapterError(original)).toBe(original);
    const plain = new Error("plain");
    const wrapped = toAdapterError(plain);
    expect(wrapped.code).toBe("unknown");
    expect(wrapped.message).toBe("An upstream error occurred.");
    expect(wrapped.cause).toBe(plain);
    expect(wrapped).toBeInstanceOf(AdapterError);
    const wrappedString = toAdapterError("string failure");
    expect(wrappedString.code).toBe("unknown");
    expect(wrappedString.message).toBe("An upstream error occurred.");
    expect(wrappedString.cause).toBe("string failure");
  });

  it("AdapterInputError defaults statusCode to 400", () => {
    expect(new AdapterInputError("x").statusCode).toBe(400);
    expect(new AdapterInputError("x", { statusCode: 413 }).statusCode).toBe(413);
  });

  it("isAdapterErrorCode guards the code union", () => {
    expect(isAdapterErrorCode("invariant")).toBe(true);
    expect(isAdapterErrorCode("nope")).toBe(false);
  });

  it("ADR-045.2: foreign text never reaches the serialized message", () => {
    const foreign = new Error("connect ECONNREFUSED https://internal.example/arn:aws:secret");
    const serialized = serializeError(foreign);
    expect(serialized.message).toBe("An upstream error occurred.");
    expect(JSON.stringify(serialized)).not.toContain("internal.example");
    expect(JSON.stringify(serialized)).not.toContain("arn:aws");
    const serializedString = serializeError("thrown string with arn:aws:secret");
    expect(serializedString.message).toBe("An upstream error occurred.");
    expect(JSON.stringify(serializedString)).not.toContain("arn:aws");
  });

  it("ADR-045.3: detail registry round-trips the live error by identity", () => {
    const cause = new Error("connect ECONNREFUSED 127.0.0.1:9");
    const live = new UpstreamTransportError("AgentCore invoke failed.", {
      cause,
      statusCode: 503,
    });
    const serialized = serializeError(live);
    expect(resolveLiveAdapterError(serialized)).toBe(live);
    expect(resolveLiveAdapterError(serialized)?.cause).toBe(cause);
    const spreadEvent = { ...{ type: "run-error", error: serialized } };
    expect(resolveLiveAdapterError(spreadEvent.error)).toBe(live);
  });

  it("ADR-045.3: detail never crosses a JSON boundary or a clone", () => {
    const live = new UpstreamTransportError("AgentCore invoke failed.", {
      cause: new Error("root cause detail"),
      statusCode: 503,
    });
    const serialized = serializeError(live);
    const roundTripped: unknown = JSON.parse(JSON.stringify(serialized));
    expect(resolveLiveAdapterError(roundTripped as typeof serialized)).toBeUndefined();
    expect(resolveLiveAdapterError({ ...serialized })).toBeUndefined();
    expect(JSON.stringify(serialized)).not.toContain("root cause detail");
  });

  it("cause is preserved", () => {
    const cause = new Error("root");
    const error = new ProtocolViolationError("wrapped", { cause });
    expect(error.cause).toBe(cause);
  });
});
