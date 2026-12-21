import { describe, expect, it } from "vitest";
import { defaultGenerateId } from "./ids.js";

describe("defaultGenerateId", () => {
  it("returns non-empty unique ids", () => {
    const first = defaultGenerateId();
    const second = defaultGenerateId();
    expect(first.length).toBeGreaterThan(0);
    expect(second).not.toBe(first);
  });
});
