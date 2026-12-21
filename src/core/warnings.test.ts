import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADAPTER_WARNING_CODES, isAdapterWarningCode, makeWarning } from "./warnings.js";

describe("warning registry (SPEC §3.5)", () => {
  it("TC-W13: registry holds exactly 31 unique codes", () => {
    expect(ADAPTER_WARNING_CODES).toHaveLength(31);
    expect(new Set(ADAPTER_WARNING_CODES).size).toBe(31);
    expect(ADAPTER_WARNING_CODES).toContain("event-restamped");
  });

  it("includes the ADR-029 additions", () => {
    expect(ADAPTER_WARNING_CODES).toContain("model-retry-restream");
    expect(ADAPTER_WARNING_CODES).toContain("input-redacted");
  });

  it("includes the ADR-046 additions", () => {
    expect(ADAPTER_WARNING_CODES).toContain("system-prompt-overridden");
    expect(ADAPTER_WARNING_CODES).toContain("step-id-mismatch");
    expect(ADAPTER_WARNING_CODES).toContain("repair-synthesized-start");
    expect(isAdapterWarningCode("system-prompt-overridden")).toBe(true);
  });

  it("the tracked snapshot mirrors the registry exactly (ADR-046.2)", () => {
    const snapshotUrl = new URL("../../etc/warning-codes.json", import.meta.url);
    const snapshot: unknown = JSON.parse(readFileSync(snapshotUrl, "utf8"));
    expect(snapshot).toMatchObject({ version: 1 });
    const codes = (snapshot as { codes: unknown }).codes;
    expect(codes).toEqual([...ADAPTER_WARNING_CODES]);
  });

  it("isAdapterWarningCode accepts registered codes and rejects others", () => {
    expect(isAdapterWarningCode("id-collision")).toBe(true);
    expect(isAdapterWarningCode("made-up-code")).toBe(false);
    expect(isAdapterWarningCode(42)).toBe(false);
    expect(isAdapterWarningCode(undefined)).toBe(false);
  });

  it("makeWarning builds a warning with code and message", () => {
    const warning = makeWarning("unknown-event", "something odd");
    expect(warning.code).toBe("unknown-event");
    expect(warning.message).toBe("something odd");
  });
});
