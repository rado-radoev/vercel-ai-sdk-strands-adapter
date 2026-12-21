/**
 * Legacy WireEvent golden fixtures (TEST-PLAN F31–F33, ADR-036):
 * replayed through the envelope normalizer, the sole legacy
 * implementation's public path.
 */

import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { AdapterWarning } from "../core/warnings.js";
import { normalizeAgentCoreFrames } from "./normalize.js";

type FixtureMeta = {
  readonly expectedWarnings: readonly string[];
};

const fixturesDir = new URL("./fixtures/", import.meta.url);

async function loadFixture(name: string): Promise<{
  events: unknown[];
  canonical: CanonicalEvent[];
  meta: FixtureMeta;
}> {
  const events = JSON.parse(
    await readFile(new URL(`${name}.events.json`, fixturesDir), "utf8"),
  ) as unknown[];
  const canonical = JSON.parse(
    await readFile(new URL(`${name}.canonical.json`, fixturesDir), "utf8"),
  ) as CanonicalEvent[];
  const meta = JSON.parse(
    await readFile(new URL(`${name}.meta.json`, fixturesDir), "utf8"),
  ) as FixtureMeta;
  return { events, canonical, meta };
}

async function replay(events: readonly unknown[]): Promise<{
  actual: CanonicalEvent[];
  warnings: AdapterWarning[];
}> {
  const warnings: AdapterWarning[] = [];
  const actual: CanonicalEvent[] = [];
  async function* frames(): AsyncGenerator<{ data: string }> {
    for (const event of events) {
      yield { data: JSON.stringify(event) };
    }
  }
  for await (const event of normalizeAgentCoreFrames(frames(), {
    runId: "run-1",
    generateId: () => "msg-1",
    onWarning: (warning) => {
      warnings.push(warning);
    },
  })) {
    actual.push(event);
  }
  return { actual, warnings };
}

describe("legacy golden fixtures (TEST-PLAN §2.4, F31–F33)", () => {
  it("replays every fixture to its recorded canonical sequence and warnings", async () => {
    const files = await readdir(fixturesDir);
    const names = files
      .filter((file) => file.endsWith(".events.json"))
      .map((file) => file.replace(".events.json", ""))
      .sort();
    expect(names).toEqual([
      "F31-legacy-wire-text-tool",
      "F32-legacy-wire-citation-usage",
      "F32b-legacy-wire-done-no-stopreason",
      "F33-legacy-wire-error",
    ]);
    for (const name of names) {
      const { events, canonical, meta } = await loadFixture(name);
      const { actual, warnings } = await replay(events);
      expect(JSON.parse(JSON.stringify(actual)) as unknown, name).toEqual(canonical);
      expect(
        warnings.map((warning) => warning.code),
        name,
      ).toEqual(meta.expectedWarnings);
    }
  });

  it("F31 canonical sequence matches TEST-PLAN §2.4 exactly", async () => {
    const { canonical } = await loadFixture("F31-legacy-wire-text-tool");
    expect(canonical.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "tool-input-start",
      "tool-input-delta",
      "tool-input-delta",
      "tool-input-available",
      "tool-output-available",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    const available = canonical.find((event) => event.type === "tool-input-available");
    expect(available).toMatchObject({ input: { a: 5, b: 3 }, providerExecuted: true });
  });

  it("F32 source uses src-1 and usage lands on run-finished only", async () => {
    const { canonical } = await loadFixture("F32-legacy-wire-citation-usage");
    expect(canonical).toContainEqual(
      expect.objectContaining({
        type: "source",
        sourceId: "src-1",
        source: { kind: "url", url: "https://example.com/paris", title: "Paris" },
      }),
    );
    const finished = canonical.at(-1);
    expect(finished).toMatchObject({
      type: "run-finished",
      finishReason: "stop",
      usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
    });
    const stepFinished = canonical.find((event) => event.type === "step-finished");
    expect(stepFinished?.type === "step-finished" ? stepFinished.usage : "missing").toBeUndefined();
  });

  it("F33 canonical tail is text-end then run-error, no step-finished", async () => {
    const { canonical } = await loadFixture("F33-legacy-wire-error");
    expect(canonical.slice(-2).map((event) => event.type)).toEqual(["text-end", "run-error"]);
    expect(canonical.some((event) => event.type === "step-finished")).toBe(false);
    const error = canonical.at(-1);
    if (error?.type === "run-error") {
      expect(error.error.message).toBe("Legacy agent reported an error.");
      expect(JSON.stringify(error.error)).not.toContain("model exploded");
    }
  });
});
