#!/usr/bin/env node
/**
 * Strict libcheck gate (ADR-046.3, gate G5, QA1-D4).
 *
 * Builds a TypeScript program over the published `dist` entry points
 * with `skipLibCheck: false` and fails only on diagnostics located in
 * this package's own files (`dist/` or `src/`). Diagnostics inside
 * dependencies are counted and reported, never fatal: they reproduce
 * with a bare `import "ai"` probe and are not ours to fix.
 */
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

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
].map((entry) => join(root, entry));

const program = ts.createProgram(entries, {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  skipLibCheck: false,
  noEmit: true,
  types: ["node"],
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
});

const diagnostics = ts.getPreEmitDiagnostics(program);

function isOurs(fileName) {
  const rel = relative(root, fileName);
  return rel.startsWith("dist/") || rel.startsWith("src/");
}

const ours = [];
let dependencyCount = 0;
for (const diagnostic of diagnostics) {
  if (diagnostic.file === undefined) {
    dependencyCount += 1;
    continue;
  }
  if (isOurs(diagnostic.file.fileName)) {
    ours.push(diagnostic);
  } else {
    dependencyCount += 1;
  }
}

console.log(
  `check:libcheck: ${diagnostics.length} diagnostics total, ` +
    `${ours.length} in dist/src, ${dependencyCount} in dependencies (reported, not fatal)`,
);

if (ours.length > 0) {
  const formatHost = {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => root,
    getNewLine: () => "\n",
  };
  console.error(ts.formatDiagnostics(ours, formatHost));
  console.error("check:libcheck FAILED: diagnostics in this package's declarations");
  process.exit(1);
}
console.log("check:libcheck OK");
