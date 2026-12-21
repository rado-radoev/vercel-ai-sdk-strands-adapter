import { describe, expect, it } from "vitest";

import { deterministicGenerateId, scriptedGenerateId } from "./ids.js";

describe("deterministicGenerateId", () => {
  it("mints prefixed ids in order", () => {
    const generateId = deterministicGenerateId({ prefix: "msg" });
    expect(generateId()).toBe("msg-1");
    expect(generateId()).toBe("msg-2");
    expect(generateId()).toBe("msg-3");
  });

  it("defaults to the id prefix and start 1", () => {
    const generateId = deterministicGenerateId();
    expect(generateId()).toBe("id-1");
  });

  it("honors a custom start", () => {
    const generateId = deterministicGenerateId({ prefix: "txt", start: 7 });
    expect(generateId()).toBe("txt-7");
    expect(generateId()).toBe("txt-8");
  });

  it("keeps counters independent between generators", () => {
    const first = deterministicGenerateId();
    const second = deterministicGenerateId();
    first();
    first();
    expect(second()).toBe("id-1");
    expect(first()).toBe("id-3");
  });
});

describe("scriptedGenerateId", () => {
  it("returns scripted ids first, then falls back to the counter", () => {
    const generateId = scriptedGenerateId(["msg-1", "txt-1"], { prefix: "auto" });
    expect(generateId()).toBe("msg-1");
    expect(generateId()).toBe("txt-1");
    expect(generateId()).toBe("auto-1");
    expect(generateId()).toBe("auto-2");
  });

  it("falls back immediately for an empty script", () => {
    const generateId = scriptedGenerateId([]);
    expect(generateId()).toBe("id-1");
  });
});
