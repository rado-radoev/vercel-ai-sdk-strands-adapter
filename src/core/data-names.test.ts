import { describe, expect, it } from "vitest";
import {
  RESERVED_DATA_NAMES,
  isReservedDataName,
  isValidDataName,
  sanitizeDataName,
  validateDataName,
} from "./data-names.js";

describe("data names (SPEC §3.2)", () => {
  it("validates dash form", () => {
    expect(isValidDataName("custom-thing")).toBe(true);
    expect(isValidDataName("a1")).toBe(true);
    expect(isValidDataName("Custom")).toBe(false);
    expect(isValidDataName("has.dot")).toBe(false);
    expect(isValidDataName("-leading")).toBe(false);
    expect(isValidDataName("trailing-")).toBe(false);
    expect(isValidDataName("double--dash")).toBe(false);
    expect(isValidDataName("")).toBe(false);
  });

  it("registers the reserved strands-* names", () => {
    expect(RESERVED_DATA_NAMES).toContain("strands-usage");
    expect(RESERVED_DATA_NAMES).toContain("strands-redaction");
    expect(RESERVED_DATA_NAMES).toContain("strands-checkpoint");
    expect(validateDataName("strands-checkpoint")).toEqual({
      name: "strands-checkpoint",
      warnings: [],
    });
    expect(isReservedDataName("strands-usage")).toBe(true);
    expect(isReservedDataName("strands-custom")).toBe(false);
    expect(isReservedDataName("custom")).toBe(false);
  });

  it("sanitizes invalid names", () => {
    expect(sanitizeDataName("Hello World")).toBe("ello-orld");
    expect(sanitizeDataName("a..b")).toBe("a-b");
    expect(sanitizeDataName("...")).toBeUndefined();
    expect(sanitizeDataName("")).toBeUndefined();
  });

  it("validateDataName passes valid names untouched", () => {
    expect(validateDataName("custom-thing")).toEqual({ name: "custom-thing", warnings: [] });
    expect(validateDataName("strands-usage")).toEqual({ name: "strands-usage", warnings: [] });
  });

  it("validateDataName warns on unregistered reserved names but forwards", () => {
    const result = validateDataName("strands-custom");
    expect(result.name).toBe("strands-custom");
    expect(result.warnings[0]?.code).toBe("data-name-reserved");
  });

  it("validateDataName sanitizes invalid names with a warning", () => {
    const result = validateDataName("Not Valid!");
    expect(result.name).toBe("ot-alid");
    expect(result.warnings[0]?.code).toBe("data-name-invalid");
  });

  it("validateDataName drops names that sanitize to empty", () => {
    const result = validateDataName("!!!");
    expect(result.name).toBeUndefined();
    expect(result.warnings[0]?.code).toBe("data-name-invalid");
  });
});
