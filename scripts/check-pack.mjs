#!/usr/bin/env node
/**
 * Pack + manifest gate (TEST-PLAN PK1, PK2, PK12, PK15; ADR-046.5).
 *
 * - PK1: `files` deep-equals the RC-17 array; `npm pack --dry-run
 *   --json` file list matches that array's expansion (no `.AGENTS/`,
 *   `examples/`, `e2e/`, `scripts/`, test, or fixture files).
 * - PK2: tarball ≤ 550 KB, unpacked ≤ 2.6 MB (ADR-051).
 * - Declaration fidelity (ADR-051): shipped `.d.ts` carry TSDoc
 *   prose; every entrypoint `.d.ts.map` exists and its `sources`
 *   resolve to shipped `src` files.
 * - PK12: zero `.py` files outside node_modules; `python` mentions in
 *   src/examples/e2e/scripts/README only on allowlisted lines.
 * - PK15: manifest hygiene (type module, sideEffects false, engines,
 *   no runtime dependencies, peers + optionality, `types` condition
 *   first in every export entry, exact-pinned lint devDependencies).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : ` — ${detail}`}`);
  if (!ok) {
    failures += 1;
  }
}

// PK1: files array exact.
const expectedFiles = [
  "dist",
  "!dist/.tsbuildinfo",
  "!dist/**/*.js.map",
  "src",
  "!src/**/*.test.ts",
  "!src/**/*.test-d.ts",
  "!src/**/fixtures/**",
  "!src/test-utils/**",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
];
check(
  "PK1 files array",
  JSON.stringify(pkg.files) === JSON.stringify(expectedFiles),
  JSON.stringify(pkg.files),
);

// PK1 + PK2: pack dry-run expansion and budgets.
const packJson = execFileSync("npm", ["pack", "--dry-run", "--json"], {
  cwd: root,
  encoding: "utf8",
});
const pack = JSON.parse(packJson)[0];
const packedPaths = pack.files.map((file) => file.path);
const forbidden = packedPaths.filter(
  (path) =>
    path.startsWith(".AGENTS/") ||
    path.startsWith("examples/") ||
    path.startsWith("e2e/") ||
    path.startsWith("scripts/") ||
    path.includes("/fixtures/") ||
    path.includes("/test-utils/") ||
    path.endsWith(".test.ts") ||
    path.endsWith(".test-d.ts") ||
    path.endsWith(".py"),
);
check("PK1 pack contents clean", forbidden.length === 0, forbidden.join(", "));
check("PK2 tarball ≤ 550 KB", pack.size <= 550_000, `${pack.size} bytes`);
check(
  "PK2 unpacked ≤ 2.6 MB",
  pack.unpackedSize <= 2_600_000,
  `${pack.unpackedSize} bytes, ${packedPaths.length} files`,
);

// Declaration fidelity (ADR-051): prose ships in .d.ts; declaration
// maps exist per entrypoint and resolve into the shipped src tree.
const packedSet = new Set(packedPaths);
const indexDts = readFileSync(join(root, "dist/index.d.ts"), "utf8");
const prosePattern = /@(param|returns|remarks|example)\b/;
// The root entry is re-exports + package documentation: assert its
// summary prose ships, and that a sampled declaration with
// parameters carries @param/@returns prose (re-stripping either
// fails this gate).
const sampledDts = readFileSync(join(root, "dist/next/route-handler.d.ts"), "utf8");
check(
  "ADR-051 dist/index.d.ts carries TSDoc prose",
  indexDts.includes("translate between Strands") && prosePattern.test(sampledDts),
);
const dtsPaths = packedPaths.filter((path) => path.endsWith(".d.ts"));
const dtsWithProse = dtsPaths.filter((path) =>
  prosePattern.test(readFileSync(join(root, path), "utf8")),
);
check(
  "ADR-051 shipped .d.ts carry TSDoc prose across dist",
  dtsWithProse.length >= Math.floor(dtsPaths.length / 2),
  `${dtsWithProse.length}/${dtsPaths.length} declaration files carry prose tags`,
);
const entrypointTypes = Object.values(pkg.exports)
  .map((conditions) => conditions?.types)
  .filter((types) => typeof types === "string");
let mapsOk = entrypointTypes.length > 0;
const mapProblems = [];
for (const typesPath of entrypointTypes) {
  const mapPath = `${typesPath.replace(/^\.\//, "")}.map`;
  if (!packedSet.has(mapPath) || !existsSync(join(root, mapPath))) {
    mapsOk = false;
    mapProblems.push(`${mapPath} missing`);
    continue;
  }
  const map = JSON.parse(readFileSync(join(root, mapPath), "utf8"));
  for (const source of map.sources ?? []) {
    const resolved = relative(root, resolve(join(root, dirname(mapPath)), source));
    if (!packedSet.has(resolved)) {
      mapsOk = false;
      mapProblems.push(`${mapPath} -> ${resolved} not shipped`);
    }
  }
}
check(
  "ADR-051 entrypoint declaration maps resolve to shipped src",
  mapsOk,
  mapProblems.slice(0, 5).join(", "),
);

// PK12: no Python anywhere (scope is TypeScript-only).
const pyFiles = execFileSync(
  "find",
  [
    ".",
    "-name",
    "*.py",
    "-not",
    "-path",
    "./node_modules/*",
    "-not",
    "-path",
    "./examples/*/node_modules/*",
    "-not",
    "-path",
    "./e2e/.app/*",
  ],
  { cwd: root, encoding: "utf8" },
).trim();
check("PK12 zero .py files", pyFiles === "", pyFiles);

// Allowlisted scope-disclaimer lines: the only places "python" may appear.
const PYTHON_ALLOWLIST = [
  /TypeScript-only/i,
  /no Python/i,
  /Python.*out of scope/i,
  /python.*scope-disclaimer/i,
];
function grepPython() {
  try {
    return execFileSync(
      "grep",
      [
        "-ri",
        "python",
        "src",
        "examples",
        "e2e",
        "scripts",
        "README.md",
        "--exclude-dir=node_modules",
        "--exclude-dir=.app",
        "--exclude-dir=.next",
        "--exclude=check-pack.mjs",
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();
  } catch {
    return "";
  }
}
const pythonHits = grepPython();
const badPythonLines = pythonHits
  .split("\n")
  .filter((line) => line !== "" && !PYTHON_ALLOWLIST.some((pattern) => pattern.test(line)));
check(
  "PK12 python mentions allowlisted only",
  badPythonLines.length === 0,
  badPythonLines.slice(0, 5).join(" | "),
);

// PK15: manifest hygiene.
check("PK15 type module", pkg.type === "module");
check("PK15 sideEffects false", pkg.sideEffects === false);
check("PK15 engines.node", pkg.engines?.node === ">=22", String(pkg.engines?.node));
check(
  "PK15 no runtime dependencies",
  pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0,
);
check("PK15 ai peer range", pkg.peerDependencies?.ai === "^6.0.0 || ^7.0.0");
check(
  "PK15 optional peers",
  pkg.peerDependenciesMeta?.["@strands-agents/sdk"]?.optional === true &&
    pkg.peerDependenciesMeta?.["@aws-sdk/client-bedrock-agentcore"]?.optional === true,
);
let typesFirst = true;
for (const [entry, conditions] of Object.entries(pkg.exports)) {
  if (entry === "./package.json") {
    continue;
  }
  if (Object.keys(conditions)[0] !== "types") {
    typesFirst = false;
  }
}
check("PK15 types condition first in every export", typesFirst);
const lintPins = ["eslint", "typescript-eslint", "@eslint/js", "prettier"];
const unpinned = lintPins.filter(
  (name) => !/^\d+\.\d+\.\d+$/.test(pkg.devDependencies?.[name] ?? ""),
);
check("PK15 exact-pinned lint devDependencies", unpinned.length === 0, unpinned.join(", "));

if (failures > 0) {
  console.error(`check-pack FAILED: ${failures} check(s)`);
  process.exit(1);
}
console.log("check-pack OK");
