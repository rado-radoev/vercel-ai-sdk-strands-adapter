import { describe, expect, it } from "vitest";

import { collect } from "./collect.js";
import { MOCK_SCENARIOS, scriptedStrandsEvents, strandsScenarioEvents } from "./scenarios.js";

function eventTypes(events: readonly unknown[]): string[] {
  return events.map((event) => {
    const type: unknown =
      typeof event === "object" && event !== null ? Reflect.get(event, "type") : undefined;
    return typeof type === "string" ? type : "<missing>";
  });
}

describe("strandsScenarioEvents", () => {
  it("scripts every catalogue scenario as JSON values", () => {
    for (const scenario of MOCK_SCENARIOS) {
      const events = strandsScenarioEvents(scenario);
      expect(events.length).toBeGreaterThan(0);
      const serialized = JSON.stringify(events);
      expect(JSON.parse(serialized)).toEqual(events);
    }
  });

  it("text scenario streams five-plus deltas and ends with agentResultEvent", () => {
    const events = strandsScenarioEvents("text");
    const types = eventTypes(events);
    expect(types.at(-1)).toBe("agentResultEvent");
    const deltas = events.filter((event) => JSON.stringify(event).includes("textDelta"));
    expect(deltas.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(events)).toContain("Hello");
  });

  it("tool scenario fragments the calculator input mid-token", () => {
    const events = strandsScenarioEvents("tool");
    const serialized = JSON.stringify(events);
    expect(serialized).toContain('"{\\"a\\": 5,"');
    expect(serialized).toContain("tooluse_1");
    expect(serialized).toContain("The answer is 8.");
  });

  it("approval scenario ends interrupted with the approval interrupt", () => {
    const events = strandsScenarioEvents("approval");
    const serialized = JSON.stringify(events);
    expect(serialized).toContain("tool:tooluse_1:approval");
    expect(serialized).toContain("Tool execution interrupted");
    expect(serialized).toContain('"stopReason":"interrupt"');
  });

  it("error scenario has no agentResultEvent", () => {
    const types = eventTypes(strandsScenarioEvents("error"));
    expect(types).not.toContain("agentResultEvent");
  });

  it("slow scenario streams twenty deltas", () => {
    const events = strandsScenarioEvents("slow");
    const deltas = events.filter((event) => JSON.stringify(event).includes("textDelta"));
    expect(deltas).toHaveLength(20);
  });

  it("reasoning scenario carries a signature", () => {
    expect(JSON.stringify(strandsScenarioEvents("reasoning"))).toContain("sig-123");
  });
});

describe("scriptedStrandsEvents", () => {
  it("streams the scenario events", async () => {
    const streamed = await collect(scriptedStrandsEvents("text"));
    expect(streamed).toEqual(strandsScenarioEvents("text"));
  });

  it("throws a ModelError after partial text in the error scenario", async () => {
    const seen: unknown[] = [];
    await expect(async () => {
      for await (const event of scriptedStrandsEvents("error")) {
        seen.push(event);
      }
    }).rejects.toThrow("ModelError: boom");
    expect(seen.length).toBeGreaterThan(0);
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    const seen: unknown[] = [];
    for await (const event of scriptedStrandsEvents("slow", {
      delayMs: 5,
      signal: controller.signal,
    })) {
      seen.push(event);
      controller.abort();
    }
    expect(seen).toHaveLength(1);
  });
});
