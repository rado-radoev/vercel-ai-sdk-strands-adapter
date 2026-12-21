#!/usr/bin/env node
/**
 * Build-freshness assertion (ADR-046.4, QA1-D5).
 *
 * Runs as the tail of `npm run build`. Fails unless every published
 * entry point's declaration file exists and is non-empty, so a build
 * that silently no-ops on stale incremental state cannot pass.
 */
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const entries = [
  "dist/index.d.ts",
  "dist/core/index.d.ts",
  "dist/ai-sdk/index.d.ts",
  "dist/strands/index.d.ts",
  "dist/strands-sdk/index.d.ts",
  "dist/agentcore/index.d.ts",
  "dist/next/index.d.ts",
  "dist/testing/index.d.ts",
];

let failures = 0;
for (const entry of entries) {
  const path = join(root, entry);
  if (!existsSync(path) || statSync(path).size === 0) {
    console.error(`assert-dist FAILED: ${entry} missing or empty`);
    failures += 1;
  }
}

if (failures > 0) {
  process.exit(1);
}
console.log(`assert-dist OK: ${entries.length} entry declarations present`);
