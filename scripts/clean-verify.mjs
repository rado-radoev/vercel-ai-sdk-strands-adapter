#!/usr/bin/env node
/**
 * Clean-checkout reproducibility proof (ADR-046.1, QA1-D1).
 *
 * Clones the current branch into a fresh temp directory, runs
 * `npm ci` and `npm run verify`, and exits with verify's status.
 * No worktree state, no pre-built dist, no hand-installed examples:
 * if verify needs anything a fresh clone lacks, this fails.
 *
 * Usage: `npm run clean-verify` (evidence runs it twice; the second
 * run is a fresh clone again, which subsumes `rm -rf node_modules
 * dist`).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
console.log(`clean-verify: branch ${branch} @ ${head}`);

const baseTmp = process.env.CLEAN_VERIFY_TMPDIR ?? tmpdir();
const dir = mkdtempSync(join(baseTmp, "adapter-clean-verify-"));
const clone = join(dir, "repo");
let step = "clone";
try {
  run("git", ["clone", "--branch", branch, "--single-branch", root, clone], dir);
  step = "npm ci";
  run("npm", ["ci", "--no-audit", "--no-fund"], clone);
  step = "verify";
  run("npm", ["run", "verify"], clone);
  console.log(`clean-verify OK: ${branch} @ ${head} verify exit 0 from fresh clone`);
} catch (error) {
  console.error(`clean-verify FAILED at step "${step}": ${branch} @ ${head}`);
  console.error(`exit status: ${error.status ?? "unknown"} signal: ${error.signal ?? "none"}`);
  process.exitCode = 1;
} finally {
  if (process.env.CLEAN_VERIFY_KEEP !== "1") {
    rmSync(dir, { recursive: true, force: true });
  } else {
    console.log(`clean-verify: kept clone at ${clone}`);
  }
}
