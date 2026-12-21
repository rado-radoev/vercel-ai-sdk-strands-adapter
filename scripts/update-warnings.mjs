#!/usr/bin/env node
/**
 * Regenerates `etc/warning-codes.json` from the code registry
 * (ADR-046.2). Run after changing `ADAPTER_WARNING_CODES`, then review
 * the snapshot diff and add a changeset in the same change.
 *
 * Pending entries whose code gained an emit site are pruned (with a
 * note). A code with no emit site and no pending entry is an error:
 * add a `pendingEmitSites` entry naming the owning batch by hand, so
 * unwired codes are always an explicit decision.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countEmitSites, readRegistry, readSnapshot } from "./warning-gate-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registry = readRegistry(root);
const previous = readSnapshot(root);
const emitCounts = countEmitSites(root, registry);

const pending = [];
for (const entry of previous.pendingEmitSites) {
  if ((emitCounts.get(entry.code) ?? 0) > 0) {
    console.log(`warnings:update pruned stale pending entry "${entry.code}" (emit site found)`);
    continue;
  }
  pending.push(entry);
}
const pendingCodes = new Set(pending.map((entry) => entry.code));
for (const code of registry) {
  if ((emitCounts.get(code) ?? 0) === 0 && !pendingCodes.has(code)) {
    console.error(
      `warnings:update FAILED: code "${code}" has no emit site; add a pendingEmitSites entry naming its owning batch, or wire an emit site first`,
    );
    process.exit(1);
  }
}

const snapshot = { version: 1, codes: registry, pendingEmitSites: pending };
writeFileSync(join(root, "etc/warning-codes.json"), `${JSON.stringify(snapshot, null, 2)}\n`);
console.log(`warnings:update OK: snapshot holds ${registry.length} codes.`);
