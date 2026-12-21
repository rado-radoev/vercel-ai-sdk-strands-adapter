/**
 * Fixture manifest types and loaders (ADR-046.8): the tracked
 * manifests in `src/strands/fixtures/` and `src/agentcore/fixtures/`
 * list every catalogue fixture with its legs — files on disk, or a
 * named programmatic equivalent test where no files exist. The
 * manifest-driven fixture and oracle tests iterate these entries so
 * a fixture can never be silently skipped.
 */

import { readFileSync } from "node:fs";

import type { StrandsToCanonicalOptions } from "../strands/events.js";

/** A named programmatic equivalent: a test title inside a test file. */
export type ProgrammaticLeg = {
  readonly file: string;
  readonly test: string;
};

/** One manifest entry: a catalogue fixture and its legs. */
export type FixtureManifestEntry = {
  readonly id: string;
  readonly name: string;
  readonly legs?: {
    readonly events?: string;
    readonly sse?: string;
    readonly canonical: string;
    readonly meta: string;
  };
  readonly programmatic?: ProgrammaticLeg;
  readonly variants?: readonly {
    readonly id: string;
    readonly programmatic: ProgrammaticLeg;
  }[];
  readonly oracle: { readonly expectError: boolean } | { readonly programmatic: ProgrammaticLeg };
};

/** A fixture manifest file. */
export type FixtureManifest = {
  readonly version: number;
  readonly fixtures: readonly FixtureManifestEntry[];
};

/** The `.meta.json` schema (ADR-046.8). */
export type FixtureMeta = {
  readonly provenance: string;
  readonly recorded: boolean;
  readonly sdkVersion: string | null;
  readonly expectedWarnings: readonly string[];
  readonly recordedWarnings: readonly string[];
  readonly warningsReviewerNote?: string;
  readonly recordingNotes?: string;
  readonly knownDefect?: string;
  readonly options: StrandsToCanonicalOptions | null;
};

const strandsManifestUrl = new URL("../strands/fixtures/manifest.json", import.meta.url);
const agentcoreManifestUrl = new URL("../agentcore/fixtures/manifest.json", import.meta.url);

/**
 * Loads a manifest synchronously so tests can be generated per entry
 * at collection time.
 *
 * @param url - The manifest file URL.
 * @returns The parsed manifest.
 */
export function loadManifest(url: URL): FixtureManifest {
  return JSON.parse(readFileSync(url, "utf8")) as FixtureManifest;
}

/** The Strands fixture manifest. */
export const strandsManifest: FixtureManifest = loadManifest(strandsManifestUrl);

/** The AgentCore fixture manifest. */
export const agentcoreManifest: FixtureManifest = loadManifest(agentcoreManifestUrl);

/** Every manifest entry across both manifests. */
export const allManifestEntries: readonly FixtureManifestEntry[] = [
  ...strandsManifest.fixtures,
  ...agentcoreManifest.fixtures,
];

/**
 * Whether an entry carries a canonical file leg for the oracle.
 *
 * @param entry - The manifest entry.
 * @returns True when the oracle replays the entry's canonical file.
 */
export function hasCanonicalLeg(entry: FixtureManifestEntry): boolean {
  return entry.legs !== undefined;
}
