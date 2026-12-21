/**
 * Shared logic for the warning-registry gates (SPEC §3.5, ADR-046.2).
 *
 * The tracked snapshot `etc/warning-codes.json` is the verify gate's
 * source of truth: the gate compares the code registry against the
 * snapshot and asserts every code has at least one emit site. A code
 * whose emit sites land in a later fix batch is listed in the snapshot's
 * `pendingEmitSites` with its owning batch; the gate fails when a
 * pending entry goes stale (an emit site appeared) so the entry is
 * removed in the same change that wires the code. The SPEC cross-check
 * runs only when the workspace planning docs are present, so a fresh
 * clone never fails on gitignored files (QA1-D3).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Reads the registry codes from src/core/warnings.ts, in registry order. */
export function readRegistry(root) {
  const source = readFileSync(join(root, "src/core/warnings.ts"), "utf8");
  const block = source.match(/ADAPTER_WARNING_CODES[^=]*=\s*\[([\s\S]*?)\]/);
  if (!block) {
    throw new Error("could not locate ADAPTER_WARNING_CODES in src/core/warnings.ts");
  }
  return [...block[1].matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]);
}

/** Reads and shape-checks etc/warning-codes.json. */
export function readSnapshot(root) {
  const path = join(root, "etc/warning-codes.json");
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (parsed.version !== 1 || !Array.isArray(parsed.codes)) {
    throw new Error("etc/warning-codes.json must hold { version: 1, codes: [...] }");
  }
  const pending = parsed.pendingEmitSites ?? [];
  if (!Array.isArray(pending)) {
    throw new Error("etc/warning-codes.json pendingEmitSites must be an array");
  }
  return { codes: parsed.codes, pendingEmitSites: pending };
}

function collectSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "test-utils") {
        files.push(...collectSourceFiles(path));
      }
      continue;
    }
    if (!entry.name.endsWith(".ts")) {
      continue;
    }
    if (entry.name.includes(".test.") || entry.name === "warnings.ts") {
      continue;
    }
    files.push(path);
  }
  return files;
}

/**
 * Counts literal emit-site mentions per code across shipped source.
 * A mention is the quoted code string outside the registry module,
 * tests, and test utilities.
 */
export function countEmitSites(root, codes) {
  const files = collectSourceFiles(join(root, "src"));
  const texts = files.map((file) => readFileSync(file, "utf8"));
  const counts = new Map();
  for (const code of codes) {
    const needle = `"${code}"`;
    let count = 0;
    for (const text of texts) {
      count += text.split(needle).length - 1;
    }
    counts.set(code, count);
  }
  return counts;
}

/**
 * Cross-checks the registry against SPEC §3.5 and warning mentions in
 * the planning docs. Returns a list of failure messages; empty means
 * the docs agree with the registry.
 */
export function checkSpecDocs(root, registry) {
  const failures = [];
  const registrySet = new Set(registry);
  const specPath = join(root, ".AGENTS/planning/SPEC.md");
  const spec = readFileSync(specPath, "utf8");
  const sectionStart = spec.indexOf("### 3.5");
  const sectionEnd = spec.indexOf("### 3.6", sectionStart);
  if (sectionStart < 0 || sectionEnd < 0) {
    return ["could not locate SPEC §3.5 warning table"];
  }
  const section = spec.slice(sectionStart, sectionEnd);
  const unionBlock = section.match(/AdapterWarningCode\s*=([\s\S]*?);/);
  if (!unionBlock) {
    return ["could not locate AdapterWarningCode union in SPEC §3.5"];
  }
  const specCodes = [...unionBlock[1].matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]);
  const specSet = new Set(specCodes);
  for (const code of registrySet) {
    if (!specSet.has(code)) {
      failures.push(`code "${code}" is in the registry but missing from SPEC §3.5`);
    }
  }
  for (const code of specSet) {
    if (!registrySet.has(code)) {
      failures.push(`code "${code}" is in SPEC §3.5 but missing from the registry`);
    }
  }
  const mentionPattern = /warning\s+`([a-z0-9-]+)`|`([a-z0-9-]+)`\s+warning/gi;
  const docs = [["SPEC.md", spec]];
  const testPlanPath = join(root, ".AGENTS/planning/TEST-PLAN.md");
  if (existsSync(testPlanPath)) {
    docs.push(["TEST-PLAN.md", readFileSync(testPlanPath, "utf8")]);
  }
  for (const [name, doc] of docs) {
    for (const match of doc.matchAll(mentionPattern)) {
      const code = match[1] ?? match[2];
      if (!registrySet.has(code)) {
        failures.push(`${name} mentions unregistered warning code "${code}"`);
      }
    }
  }
  return failures;
}

/** True when the workspace planning SPEC is present. */
export function specPresent(root) {
  return existsSync(join(root, ".AGENTS/planning/SPEC.md"));
}
