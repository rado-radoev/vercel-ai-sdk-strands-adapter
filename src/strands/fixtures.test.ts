/**
 * Golden fixtures (TEST-PLAN §2, ADR-046.8): manifest-driven legs.
 * Every catalogue fixture is its own `it`, named by fixture id, so a
 * skipped or missing fixture fails the gate. Strands legs replay
 * `.events.json` through the dialect to the recorded canonical
 * sequence and hand-derived warnings; the F24 leg replays SSE bytes
 * through the AgentCore source; programmatic legs assert their named
 * equivalent test exists. Meta schema: recorded fixtures carry an
 * `sdkVersion`; hand-authored fixtures carry a provenance reason;
 * `expectedWarnings` equal to the recorded warnings requires a
 * reviewer note.
 */

import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import { parseSseChunks, replaySseFixture } from "../test-utils/agentcore-fixtures.js";
import {
  agentcoreManifest,
  allManifestEntries,
  strandsManifest,
  type FixtureManifestEntry,
  type FixtureMeta,
  type ProgrammaticLeg,
} from "../test-utils/fixture-manifest.js";
import { collectCanonical } from "../test-utils/strands-events.js";
import type { StrandsToCanonicalOptions } from "./events.js";

const strandsDir = new URL("./fixtures/", import.meta.url);
const agentcoreDir = new URL("../agentcore/fixtures/", import.meta.url);
const repoRoot = new URL("../../", import.meta.url);

async function readJson(dir: URL, name: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(name, dir), "utf8")) as unknown;
}

async function loadMeta(dir: URL, entry: FixtureManifestEntry): Promise<FixtureMeta> {
  return (await readJson(dir, entry.legs?.meta ?? "")) as FixtureMeta;
}

function assertMetaSchema(entry: FixtureManifestEntry, meta: FixtureMeta): void {
  expect(typeof meta.recorded, `${entry.id} meta.recorded`).toBe("boolean");
  if (meta.recorded) {
    expect(typeof meta.sdkVersion, `${entry.id} recorded fixture needs sdkVersion`).toBe("string");
    expect(meta.sdkVersion?.length ?? 0).toBeGreaterThan(0);
  } else {
    expect(meta.sdkVersion, `${entry.id} hand-authored sdkVersion`).toBeNull();
    expect(meta.provenance.length, `${entry.id} hand-authored provenance reason`).toBeGreaterThan(
      30,
    );
  }
  if (JSON.stringify(meta.expectedWarnings) === JSON.stringify(meta.recordedWarnings)) {
    expect(
      meta.warningsReviewerNote?.length ?? 0,
      `${entry.id} equal warnings need a reviewer note`,
    ).toBeGreaterThan(0);
  }
}

async function assertProgrammaticLeg(leg: ProgrammaticLeg): Promise<void> {
  const source = await readFile(new URL(leg.file, repoRoot), "utf8");
  expect(source, `${leg.file} must contain "${leg.test}"`).toContain(leg.test);
}

function toJsonRoundTrip(events: readonly CanonicalEvent[]): unknown {
  return JSON.parse(JSON.stringify(events)) as unknown;
}

describe("fixture manifests (ADR-046.8 completeness)", () => {
  it("catalogue F01–F36 is fully covered across both manifests", () => {
    const ids = new Set(allManifestEntries.map((entry) => entry.id));
    for (let n = 1; n <= 36; n += 1) {
      const id = `F${String(n).padStart(2, "0")}`;
      expect(ids.has(id), `catalogue fixture ${id} missing from manifests`).toBe(true);
    }
    expect(ids.size).toBe(allManifestEntries.length);
  });

  it("every fixture file on disk is listed in its manifest", async () => {
    for (const [dir, manifest] of [
      [strandsDir, strandsManifest],
      [agentcoreDir, agentcoreManifest],
    ] as const) {
      const listed = new Set<string>();
      for (const entry of manifest.fixtures) {
        for (const file of Object.values(entry.legs ?? {})) {
          listed.add(file);
        }
      }
      const files = await readdir(dir);
      for (const file of files) {
        if (file === "manifest.json") {
          continue;
        }
        expect(listed.has(file), `${file} is not listed in the manifest`).toBe(true);
      }
      for (const file of listed) {
        expect(files, `manifest leg ${file} missing on disk`).toContain(file);
      }
    }
  });

  for (const entry of allManifestEntries) {
    it(`${entry.id} ${entry.name} meta schema`, async () => {
      if (entry.legs === undefined) {
        return;
      }
      const dir = strandsManifest.fixtures.includes(entry) ? strandsDir : agentcoreDir;
      assertMetaSchema(entry, await loadMeta(dir, entry));
    });
  }
});

describe("Strands→canonical fixture legs (TEST-PLAN §2)", () => {
  for (const entry of strandsManifest.fixtures) {
    it(`${entry.id} ${entry.name}`, async () => {
      if (entry.legs === undefined) {
        if (entry.programmatic !== undefined) {
          await assertProgrammaticLeg(entry.programmatic);
        }
        return;
      }
      const events = (await readJson(strandsDir, entry.legs.events ?? "")) as unknown[];
      const canonical = (await readJson(strandsDir, entry.legs.canonical)) as CanonicalEvent[];
      const meta = await loadMeta(strandsDir, entry);
      const options: StrandsToCanonicalOptions = {
        runId: "run-1",
        messageId: "msg-1",
        ...(meta.options ?? {}),
      };
      const { events: actual, warnings } = await collectCanonical(events, options);
      expect(toJsonRoundTrip(actual), entry.id).toEqual(canonical);
      const codes = warnings.map((warning) => warning.code);
      expect(codes, `${entry.id} recorded warnings`).toEqual(meta.recordedWarnings);
      expect(codes, `${entry.id} hand-derived expectedWarnings`).toEqual(meta.expectedWarnings);
      for (const variant of entry.variants ?? []) {
        await assertProgrammaticLeg(variant.programmatic);
      }
    });
  }
});

describe("AgentCore fixture legs (TEST-PLAN §2.2/§2.4)", () => {
  for (const entry of agentcoreManifest.fixtures) {
    it(`${entry.id} ${entry.name}`, async () => {
      if (entry.legs === undefined) {
        if (entry.programmatic !== undefined) {
          await assertProgrammaticLeg(entry.programmatic);
        }
        return;
      }
      const meta = await loadMeta(agentcoreDir, entry);
      const canonical = (await readJson(agentcoreDir, entry.legs.canonical)) as CanonicalEvent[];
      if (entry.legs.sse !== undefined) {
        const bytes = new Uint8Array(await readFile(new URL(entry.legs.sse, agentcoreDir)));
        const replay = await replaySseFixture(bytes);
        expect(toJsonRoundTrip(replay.canonical), entry.id).toEqual(canonical);
        const codes = replay.warnings.map((warning) => warning.code);
        expect(codes, `${entry.id} recorded warnings`).toEqual(meta.recordedWarnings);
        expect(codes, `${entry.id} hand-derived expectedWarnings`).toEqual(meta.expectedWarnings);
        return;
      }
      // Legacy F31–F33 replay legs live in legacy-fixtures.test.ts;
      // here the manifest leg asserts the recorded canonical shape.
      expect(canonical[0]?.type).toBe("run-started");
      expect(canonical.map((event) => event.sequence)).toEqual(canonical.map((_, index) => index));
    });
  }

  it("F24 shorthand hello opens its own step; custom frame is raw; emoji text intact", async () => {
    const canonical = (await readJson(
      agentcoreDir,
      "F24-agentcore-ts-envelope.canonical.json",
    )) as CanonicalEvent[];
    const types = canonical.map((event) => event.type);
    expect(types).toContain("raw");
    const hello = canonical.find((event) => event.type === "text-delta" && event.delta === "hello");
    expect(hello).toMatchObject({ blockId: "shorthand-text-1" });
    const answer = canonical.find(
      (event) => event.type === "text-delta" && event.delta.startsWith("The answer is 8."),
    );
    expect(answer?.type === "text-delta" ? answer.delta : "").toBe("The answer is 8. 😀");
    const stepIds = canonical.flatMap((event) =>
      event.type === "step-started" ? [event.stepId] : [],
    );
    expect(stepIds).toEqual(["step-1", "agentcore-step-1", "step-2"]);
  });

  it("F27 F24 SSE bytes parse identically at every split offset", async () => {
    const bytes = new Uint8Array(
      await readFile(new URL("F24-agentcore-ts-envelope.sse.txt", agentcoreDir)),
    );
    const reference = JSON.stringify(await parseSseChunks([bytes]));
    expect(reference.length).toBeGreaterThan(100);
    for (let offset = 1; offset < bytes.length; offset += 1) {
      const frames = await parseSseChunks([bytes.slice(0, offset), bytes.slice(offset)]);
      if (JSON.stringify(frames) !== reference) {
        throw new Error(`F27 split invariance broke at byte ${String(offset)}`);
      }
    }
  }, 60_000);
});

describe("normative fixture assertions (TEST-PLAN §2.3)", () => {
  it("F01 canonical sequence matches TEST-PLAN §2.3 exactly", async () => {
    const canonical = (await readJson(
      strandsDir,
      "F01-plain-text.canonical.json",
    )) as CanonicalEvent[];
    expect(canonical.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-delta",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    const finished = canonical[canonical.length - 1];
    expect(finished?.type).toBe("run-finished");
    if (finished?.type === "run-finished") {
      expect(finished.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    }
    expect(canonical.map((event) => event.sequence)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("F28 output is identical to F01 (contentBlockIndex ignored)", async () => {
    const f01 = await readJson(strandsDir, "F01-plain-text.canonical.json");
    const f28 = await readJson(strandsDir, "F28-content-block-index-present.canonical.json");
    expect(f28).toEqual(f01);
  });

  it("F20 retry opens attempt 2 and warns exactly once", async () => {
    const canonical = (await readJson(
      strandsDir,
      "F20-retry-restream.canonical.json",
    )) as CanonicalEvent[];
    const stepStarts = canonical.filter((event) => event.type === "step-started");
    expect(stepStarts).toHaveLength(2);
    expect(stepStarts[1]).toMatchObject({ attempt: 2 });
    const meta = (await readJson(strandsDir, "F20-retry-restream.meta.json")) as FixtureMeta;
    expect(meta.expectedWarnings).toEqual(["model-retry-restream"]);
  });

  it("F12 canonical tail is text-end then run-error (upstream-protocol)", async () => {
    const canonical = (await readJson(
      strandsDir,
      "F12-mid-stream-model-error.canonical.json",
    )) as CanonicalEvent[];
    const tail = canonical.slice(-2);
    expect(tail[0]?.type).toBe("text-end");
    expect(tail[1]?.type).toBe("run-error");
    if (tail[1]?.type === "run-error") {
      expect(tail[1].error.code).toBe("upstream-protocol");
    }
    expect(canonical.some((event) => event.type === "step-finished")).toBe(false);
  });
});
