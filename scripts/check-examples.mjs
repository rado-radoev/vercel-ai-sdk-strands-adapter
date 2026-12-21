#!/usr/bin/env node
/**
 * Examples gate (TEST-PLAN PK13/PK14):
 *
 * 1. Build the adapter (examples consume the built package).
 * 2. Typecheck every example (including the AgentCore entrypoint).
 * 3. Run the mock AgentCore test suite.
 * 4. Run the contract-layer tests and demo.
 * 5. Build the Next.js example.
 * 6. Verify README snippets match the examples (check-readme.mjs).
 *
 * Prints a summary table and exits non-zero if any step fails.
 * The in-process demo's runtime needs the dialect edges; it is
 * typechecked here and exercised end-to-end by the E2E gate.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const results = [];

function step(name, command, args, cwd) {
  console.log(`\n=== ${name} ===`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  const ok = result.status === 0;
  results.push({ name, ok });
  return ok;
}

function ensureInstalled(dir) {
  if (!existsSync(join(dir, "node_modules"))) {
    step(`install ${dir}`, "npm", ["install", "--no-audit", "--no-fund"], dir);
  }
}

const MOCK = join(ROOT, "examples", "mock-agentcore");
const NEXT = join(ROOT, "examples", "nextjs-agentcore");
const IN_PROCESS = join(ROOT, "examples", "in-process-strands");
const CONTRACT = join(ROOT, "examples", "custom-contract-layer");

step("build adapter", "npm", ["run", "build"], ROOT);

for (const dir of [MOCK, NEXT, IN_PROCESS, CONTRACT]) {
  ensureInstalled(dir);
}

step("typecheck mock-agentcore", "npm", ["run", "typecheck"], MOCK);
step("test mock-agentcore", "npm", ["test"], MOCK);
step("typecheck nextjs-agentcore", "npm", ["run", "typecheck"], NEXT);
step(
  "typecheck agentcore-entrypoint",
  "npx",
  ["tsc", "--noEmit", "-p", "agentcore-entrypoint/tsconfig.json"],
  NEXT,
);
step("test agentcore-entrypoint", "npm", ["run", "test:entrypoint"], NEXT);
step("build nextjs-agentcore", "npm", ["run", "build"], NEXT);
step("typecheck in-process-strands", "npm", ["run", "typecheck"], IN_PROCESS);
step("typecheck custom-contract-layer", "npm", ["run", "typecheck"], CONTRACT);
step("test custom-contract-layer", "npm", ["test"], CONTRACT);
step("demo custom-contract-layer", "npm", ["run", "demo"], CONTRACT);
step("readme snippet sync", "node", ["scripts/check-readme.mjs"], ROOT);

console.log("\n=== summary ===");
let failures = 0;
for (const { name, ok } of results) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) {
    failures += 1;
  }
}
process.exit(failures === 0 ? 0 : 1);
