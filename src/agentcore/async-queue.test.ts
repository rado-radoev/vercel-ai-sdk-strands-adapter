/**
 * Barrier pump settlement tests (QA2-D4, ADR-039.7): no push may hang
 * after the downstream generator settles.
 */

import { describe, expect, it } from "vitest";

import { createBarrierPump } from "./async-queue.js";

describe("createBarrierPump", () => {
  it("push after downstream throw rejects with the stored error (QA2 V5b)", async () => {
    const pump = createBarrierPump<number, string, string>(async function* (input) {
      for await (const value of input) {
        if (value === 1) {
          throw new Error("downstream boom");
        }
        yield `out-${String(value)}`;
      }
      return "done";
    });
    await expect(pump.push(1)).rejects.toThrow("downstream boom");
    await expect(pump.push(2)).rejects.toThrow("downstream boom");
    expect(pump.error()).toBeInstanceOf(Error);
    await pump.finish();
  });

  it("push resolves after the downstream yields its outputs for the input", async () => {
    const pump = createBarrierPump<number, string, string>(async function* (input) {
      for await (const value of input) {
        yield `a-${String(value)}`;
        yield `b-${String(value)}`;
      }
      return "eof";
    });
    await pump.push(1);
    expect(pump.takeOutputs()).toEqual(["a-1", "b-1"]);
    await pump.push(2);
    expect(pump.takeOutputs()).toEqual(["a-2", "b-2"]);
    await pump.finish();
    expect(pump.outcome()).toBe("eof");
    expect(pump.error()).toBeUndefined();
  });

  it("push after clean downstream completion resolves with input discarded", async () => {
    const pump = createBarrierPump<number, string, string>(async function* (input) {
      for await (const value of input) {
        yield `out-${String(value)}`;
        return "early";
      }
      return "eof";
    });
    await pump.push(1);
    expect(pump.takeOutputs()).toEqual(["out-1"]);
    await pump.push(2);
    expect(pump.takeOutputs()).toEqual([]);
    expect(pump.outcome()).toBe("early");
    expect(pump.error()).toBeUndefined();
  });

  it("close resolves pending barriers and ends a downstream waiting for input", async () => {
    let downstreamReturned = false;
    const pump = createBarrierPump<number, string, string>(async function* (input) {
      try {
        for await (const value of input) {
          yield `out-${String(value)}`;
        }
        return "input-ended";
      } finally {
        downstreamReturned = true;
      }
    });
    await pump.push(1);
    expect(pump.takeOutputs()).toEqual(["out-1"]);
    await pump.close();
    await pump.finish();
    expect(downstreamReturned).toBe(true);
    await pump.push(2);
    expect(pump.takeOutputs()).toEqual([]);
  });

  it("finish with zero pushes still runs downstream EOF synthesis", async () => {
    const pump = createBarrierPump<number, string, string>(async function* (input) {
      for await (const value of input) {
        yield `out-${String(value)}`;
      }
      yield "terminal";
      return "eof";
    });
    await pump.finish();
    expect(pump.takeOutputs()).toEqual(["terminal"]);
    expect(pump.outcome()).toBe("eof");
    expect(pump.used()).toBe(true);
  });

  it("close with an error makes later pushes reject with it", async () => {
    const pump = createBarrierPump<number, string, string>(async function* (input) {
      for await (const value of input) {
        yield `out-${String(value)}`;
      }
      return "eof";
    });
    await pump.push(1);
    await pump.close(new Error("torn down"));
    await expect(pump.push(2)).rejects.toThrow("torn down");
    expect(pump.error()).toBeInstanceOf(Error);
  });
});
