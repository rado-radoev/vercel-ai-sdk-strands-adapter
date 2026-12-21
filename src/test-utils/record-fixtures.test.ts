/**
 * QA2-D42 fixture provenance gate (ADR-046.8): every recorded fixture
 * is re-derived from a real `@strands-agents/sdk` run (scripted fake
 * Model, see `record-scenarios.ts`) and must match the committed
 * `.events.json` byte-for-byte after serialization, so a fixture can
 * never silently drift from real SDK behavior. The canonical leg is
 * recomputed from the recorded events and must match the committed
 * `.canonical.json` and the hand-derived `expectedWarnings`.
 *
 * Serialization: `JSON.stringify` (the SDK's `toJSON` wire shapes)
 * with `trackingId` stripped recursively — the SDK mints a random
 * UUID per message, which is nondeterministic and ignored by the
 * dialect. A stream throw is recorded as a `{ __throw }` marker (the
 * `streamOf` replay format), carrying the error name/message and, for
 * `MaxTokensError`, the serialized `partialMessage`.
 *
 * Regeneration is manual and reviewed: run vitest on this file with
 * RECORD_FIXTURES=1 set; it rewrites `.events.json`,
 * `.canonical.json`, and meta `recordedWarnings`. `expectedWarnings`
 * is never written by the recorder — it stays hand-derived.
 */

import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { StrandsToCanonicalOptions } from "../strands/events.js";
import { replaySseFixture } from "./agentcore-fixtures.js";
import { collectCanonical } from "./strands-events.js";
import { recordScenarios, type RecordScenario } from "./record-scenarios.js";

const fixturesDir = new URL("../strands/fixtures/", import.meta.url);
const agentcoreFixturesDir = new URL("../agentcore/fixtures/", import.meta.url);
const recording = process.env["RECORD_FIXTURES"] === "1";

type FixtureMeta = {
  readonly expectedWarnings: readonly string[];
  readonly recordedWarnings: readonly string[];
  readonly options: StrandsToCanonicalOptions | null;
  readonly [key: string]: unknown;
};

function stripTrackingIds(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripTrackingIds(item));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key !== "trackingId") {
        out[key] = stripTrackingIds(entry);
      }
    }
    return out;
  }
  return value;
}

function serializeEvent(event: unknown): unknown {
  return stripTrackingIds(JSON.parse(JSON.stringify(event)) as unknown);
}

function serializeThrow(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return { __throw: { name: "Error", message: String(error) } };
  }
  const marker: Record<string, unknown> = { name: error.name, message: error.message };
  const partial: unknown = Reflect.get(error, "partialMessage");
  if (partial !== undefined) {
    marker["partialMessage"] = serializeEvent(partial);
  }
  return { __throw: marker };
}

async function recordEvents(scenario: RecordScenario): Promise<unknown[]> {
  const { agent, cancelSignal } = scenario.build();
  const events: unknown[] = [];
  try {
    for await (const event of agent.stream(
      scenario.prompt,
      cancelSignal === undefined ? undefined : { cancelSignal },
    )) {
      events.push(serializeEvent(event));
    }
  } catch (error) {
    events.push(serializeThrow(error));
  }
  return events;
}

async function readJson(name: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(name, fixturesDir), "utf8")) as unknown;
}

async function writeJson(name: string, value: unknown): Promise<void> {
  await writeFile(new URL(name, fixturesDir), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function loadMeta(fixture: string): Promise<FixtureMeta> {
  return (await readJson(`${fixture}.meta.json`)) as FixtureMeta;
}

async function recordCanonical(
  events: readonly unknown[],
  meta: FixtureMeta,
): Promise<{ canonical: CanonicalEvent[]; warnings: string[] }> {
  const options: StrandsToCanonicalOptions = {
    runId: "run-1",
    messageId: "msg-1",
    ...(meta.options ?? {}),
  };
  const { events: canonical, warnings } = await collectCanonical(events, options);
  return { canonical, warnings: warnings.map((warning) => warning.code) };
}

describe("QA2-D42 recorded fixtures match real SDK runs", () => {
  for (const scenario of recordScenarios) {
    it(`${scenario.id} ${scenario.fixture} re-records identically`, async () => {
      const meta = await loadMeta(scenario.fixture);
      const events = await recordEvents(scenario);
      const { canonical, warnings } = await recordCanonical(events, meta);
      const canonicalJson = JSON.parse(JSON.stringify(canonical)) as unknown;
      if (recording) {
        await writeJson(`${scenario.fixture}.events.json`, events);
        await writeJson(`${scenario.fixture}.canonical.json`, canonicalJson);
        await writeJson(`${scenario.fixture}.meta.json`, { ...meta, recordedWarnings: warnings });
        return;
      }
      expect(events, `${scenario.id} events drifted from the SDK recording`).toEqual(
        await readJson(`${scenario.fixture}.events.json`),
      );
      expect(canonicalJson, `${scenario.id} canonical drifted`).toEqual(
        await readJson(`${scenario.fixture}.canonical.json`),
      );
      expect(warnings, `${scenario.id} recorded warnings`).toEqual(meta.recordedWarnings);
      expect(warnings, `${scenario.id} hand-derived expectedWarnings`).toEqual(
        meta.expectedWarnings,
      );
    });
  }
});

describe("F24 AgentCore envelope fixture recording", () => {
  it("F24 canonical re-records identically through the agentcore source", async () => {
    const sse = await readFile(new URL("F24-agentcore-ts-envelope.sse.txt", agentcoreFixturesDir));
    const meta = JSON.parse(
      await readFile(new URL("F24-agentcore-ts-envelope.meta.json", agentcoreFixturesDir), "utf8"),
    ) as FixtureMeta;
    const { canonical, warnings } = await replaySseFixture(new Uint8Array(sse));
    const codes = warnings.map((warning) => warning.code);
    const canonicalJson = JSON.parse(JSON.stringify(canonical)) as unknown;
    if (recording) {
      await writeFile(
        new URL("F24-agentcore-ts-envelope.canonical.json", agentcoreFixturesDir),
        `${JSON.stringify(canonicalJson, null, 2)}\n`,
        "utf8",
      );
      await writeFile(
        new URL("F24-agentcore-ts-envelope.meta.json", agentcoreFixturesDir),
        `${JSON.stringify({ ...meta, recordedWarnings: codes }, null, 2)}\n`,
        "utf8",
      );
      return;
    }
    const committed = JSON.parse(
      await readFile(
        new URL("F24-agentcore-ts-envelope.canonical.json", agentcoreFixturesDir),
        "utf8",
      ),
    ) as unknown;
    expect(canonicalJson, "F24 canonical drifted").toEqual(committed);
    expect(codes, "F24 recorded warnings").toEqual(meta.recordedWarnings);
    expect(codes, "F24 hand-derived expectedWarnings").toEqual(meta.expectedWarnings);
  });
});
