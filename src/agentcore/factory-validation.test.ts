import { describe, expect, it } from "vitest";
import { AdapterConfigurationError } from "../core/errors.js";
import { createAgentCoreHttpTransport } from "./http-transport.js";
import { createAgentCoreSdkTransport } from "./sdk-transport.js";
import type { AgentCoreSdkTransportOptions } from "./transport.js";

/**
 * B7 smoke-matrix finding: factory validation must be total over bad
 * input — a missing ARN threw a raw `TypeError` instead of the typed
 * `AdapterConfigurationError` (QA2-D46 factory-validation ruling).
 */
describe("transport factory validation totality (B7)", () => {
  it("SDK transport: missing agentRuntimeArn throws AdapterConfigurationError", () => {
    const missing: unknown = {};
    expect(() => createAgentCoreSdkTransport(missing as AgentCoreSdkTransportOptions)).toThrow(
      AdapterConfigurationError,
    );
  });

  it("SDK transport: undefined options throws AdapterConfigurationError", () => {
    expect(() =>
      createAgentCoreSdkTransport(undefined as unknown as AgentCoreSdkTransportOptions),
    ).toThrow(AdapterConfigurationError);
  });

  it("SDK transport: non-string agentRuntimeArn throws AdapterConfigurationError", () => {
    expect(() =>
      createAgentCoreSdkTransport({
        agentRuntimeArn: 42,
      } as unknown as AgentCoreSdkTransportOptions),
    ).toThrow(AdapterConfigurationError);
  });

  it("SDK transport: malformed ARN throws AdapterConfigurationError", () => {
    expect(() => createAgentCoreSdkTransport({ agentRuntimeArn: "not-an-arn" })).toThrow(
      AdapterConfigurationError,
    );
  });

  it("HTTP transport: missing url throws AdapterConfigurationError", () => {
    const missing: unknown = {};
    expect(() => createAgentCoreHttpTransport(missing as { url: string })).toThrow(
      AdapterConfigurationError,
    );
  });
});
