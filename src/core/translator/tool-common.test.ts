import { describe, expect, it } from "vitest";
import { createTranslatorState, resolveTranslatorOptions } from "./state.js";
import { lookupCall, resolveProviderExecuted } from "./tool-common.js";

describe("tool-common helpers", () => {
  it("lookupCall returns undefined when the alias has no call record", () => {
    const state = {
      ...createTranslatorState(),
      toolIdAliases: new Map([["t-1", "t-1"]]),
    };
    expect(lookupCall(state, "t-1")).toBeUndefined();
    expect(lookupCall(state, "missing")).toBeUndefined();
  });

  it("resolveProviderExecuted prefers start, then available, then clientTools", () => {
    const options = resolveTranslatorOptions({ clientTools: ["client"] });
    expect(resolveProviderExecuted(options, "server", false, true)).toBe(false);
    expect(resolveProviderExecuted(options, "server", undefined, false)).toBe(false);
    expect(resolveProviderExecuted(options, "server", undefined, undefined)).toBe(true);
    expect(resolveProviderExecuted(options, "client", undefined, undefined)).toBe(false);
  });
});
