import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_MAX_TOOL_INPUT_BYTES,
} from "./limits.js";
import { DEFAULT_MAX_TOOL_INPUT_BYTES as STATE_DEFAULT } from "./translator/state.js";

describe("shared limit defaults (QA2-D51)", () => {
  it("holds the SPEC defaults in one module", () => {
    expect(DEFAULT_MAX_TOOL_INPUT_BYTES).toBe(1_048_576);
    expect(DEFAULT_MAX_FILE_BYTES).toBe(10_000_000);
    expect(DEFAULT_MAX_BODY_BYTES).toBe(10_000_000);
    expect(DEFAULT_MAX_FRAME_BYTES).toBe(10_000_000);
  });

  it("the translator state re-export is the shared constant", () => {
    expect(STATE_DEFAULT).toBe(DEFAULT_MAX_TOOL_INPUT_BYTES);
  });
});
