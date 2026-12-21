#!/usr/bin/env node
/**
 * Workspace-only SPEC cross-check for the warning registry
 * (ADR-046.2). Unlike `check:warnings` (part of `verify`), this script
 * requires the planning docs and fails when they are absent; it is run
 * in this workspace, never in a fresh clone's verify chain.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSpecDocs, readRegistry, specPresent } from "./warning-gate-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

if (!specPresent(root)) {
  console.error("check:warnings:spec FAILED: .AGENTS/planning/SPEC.md not present");
  process.exit(1);
}

const failures = checkSpecDocs(root, readRegistry(root));
if (failures.length > 0) {
  console.error(`check:warnings:spec FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("check:warnings:spec OK: SPEC §3.5 and doc mentions match the registry.");
