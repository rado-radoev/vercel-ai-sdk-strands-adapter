#!/usr/bin/env node
/**
 * API-golden hygiene gate (ADR-051, ADR-053).
 *
 * The API Extractor goldens in `etc/` are the reviewed public
 * surface. Two classes of extractor output are defects, not
 * decoration, and fail this gate:
 *
 * - any `ae-` warning (forgotten exports, incompatible release
 *   tags, …): a public signature must only reference symbols the
 *   entry point itself exports, at compatible release tags;
 * - any `(undocumented)` entry: shipped declarations carry full
 *   TSDoc prose (ADR-051), so an undocumented public export means
 *   missing source documentation.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const etcDir = join(root, "etc");

let failures = 0;
for (const name of readdirSync(etcDir)) {
  if (!name.endsWith(".api.md")) {
    continue;
  }
  const text = readFileSync(join(etcDir, name), "utf8");
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (line.includes("ae-") || line.includes("(undocumented)")) {
      console.log(`FAIL  ${name}:${index + 1} — ${line.trim()}`);
      failures += 1;
    }
  });
}

if (failures > 0) {
  console.error(`check-api-warnings FAILED: ${failures} defect line(s) in API goldens`);
  process.exit(1);
}
console.log("check-api-warnings OK: no ae- warnings, no (undocumented) exports");
