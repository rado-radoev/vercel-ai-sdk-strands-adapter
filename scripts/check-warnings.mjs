#!/usr/bin/env node
/**
 * FF-10 warning-registry gate (SPEC §3.5, ADR-046.2).
 *
 * The tracked snapshot `etc/warning-codes.json` is the source of truth:
 * 1. The registry in src/core/warnings.ts equals the snapshot, in order.
 * 2. Every code has at least one emit site in shipped source, or an
 *    explicit `pendingEmitSites` entry naming the batch that wires it;
 *    a pending entry with an emit site is stale and fails.
 * 3. When the workspace planning docs are present, SPEC §3.5 and doc
 *    warning mentions are cross-checked too (fresh clones skip this).
 *
 * Registry changes go through `npm run warnings:update` plus a reviewed
 * snapshot diff and a changeset.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkSpecDocs,
  countEmitSites,
  readRegistry,
  readSnapshot,
  specPresent,
} from "./warning-gate-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`check:warnings FAILED: ${message}`);
  process.exit(1);
}

let registry;
let snapshot;
try {
  registry = readRegistry(root);
  snapshot = readSnapshot(root);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

if (new Set(registry).size !== registry.length) {
  fail("registry contains duplicate codes");
}
if (JSON.stringify(registry) !== JSON.stringify(snapshot.codes)) {
  fail(
    "registry and etc/warning-codes.json disagree; run `npm run warnings:update` and review the snapshot diff",
  );
}

const emitCounts = countEmitSites(root, registry);
const pendingByCode = new Map();
for (const entry of snapshot.pendingEmitSites) {
  if (typeof entry?.code !== "string" || typeof entry?.batch !== "string" || entry.batch === "") {
    fail("every pendingEmitSites entry needs a code and a non-empty batch");
  }
  if (!registry.includes(entry.code)) {
    fail(`pendingEmitSites names unregistered code "${entry.code}"`);
  }
  if (pendingByCode.has(entry.code)) {
    fail(`pendingEmitSites lists "${entry.code}" twice`);
  }
  pendingByCode.set(entry.code, entry);
}
for (const code of registry) {
  const sites = emitCounts.get(code) ?? 0;
  const pending = pendingByCode.get(code);
  if (sites === 0 && pending === undefined) {
    fail(`code "${code}" has no emit site and no pendingEmitSites entry`);
  }
  if (sites > 0 && pending !== undefined) {
    fail(
      `code "${code}" has ${sites} emit site(s) but is still pending for ${pending.batch}; remove its pendingEmitSites entry`,
    );
  }
}

let specNote = "SPEC cross-check skipped (planning docs absent)";
if (specPresent(root)) {
  const failures = checkSpecDocs(root, registry);
  if (failures.length > 0) {
    fail(failures.join("; "));
  }
  specNote = "SPEC §3.5 cross-check passed";
}

const pendingNote =
  pendingByCode.size === 0
    ? "every code has an emit site"
    : `${pendingByCode.size} code(s) pending emit sites (${[...pendingByCode.values()]
        .map((entry) => `${entry.code}:${entry.batch}`)
        .join(", ")})`;
console.log(
  `check:warnings OK: ${registry.length} codes, registry == etc/warning-codes.json, ${pendingNote}, ${specNote}.`,
);
