#!/usr/bin/env node
/**
 * README snippet sync check (TEST-PLAN PK13).
 *
 * Every fenced ```ts / ```tsx / ```typescript block in README.md
 * must be preceded by an HTML comment marker:
 *
 *   <!-- source: examples/<path>#<region> -->
 *
 * The block's content must equal the region between
 * `// #region <region>` and `// #endregion <region>` in that file
 * (whitespace-normalized: trailing spaces and leading/trailing
 * blank lines ignored). Unmarked TypeScript blocks fail the check,
 * so README code can never drift from the typechecked examples.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const README = join(ROOT, "README.md");

function normalize(text) {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

function extractRegion(fileText, region, filePath) {
  const startMarker = `// #region ${region}`;
  const endMarker = `// #endregion ${region}`;
  const start = fileText.indexOf(startMarker);
  if (start === -1) {
    throw new Error(`${filePath}: region "${region}" start marker not found`);
  }
  const contentStart = fileText.indexOf("\n", start) + 1;
  const end = fileText.indexOf(endMarker, contentStart);
  if (end === -1) {
    throw new Error(`${filePath}: region "${region}" end marker not found`);
  }
  return fileText.slice(contentStart, end);
}

function checkReadme() {
  const readme = readFileSync(README, "utf8");
  const lines = readme.split("\n");
  const failures = [];
  let pendingSource = undefined;
  let checked = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const sourceMatch = /<!--\s*source:\s*(\S+)#(\S+)\s*-->/.exec(line);
    if (sourceMatch !== null) {
      pendingSource = { file: sourceMatch[1], region: sourceMatch[2], line: index + 1 };
      continue;
    }
    const fenceMatch = /^```(ts|tsx|typescript)\s*$/.exec(line);
    if (fenceMatch === null) {
      continue;
    }
    const blockStart = index + 1;
    let blockEnd = blockStart;
    while (blockEnd < lines.length && lines[blockEnd] !== "```") {
      blockEnd += 1;
    }
    const block = lines.slice(blockStart, blockEnd).join("\n");
    if (pendingSource === undefined) {
      failures.push(
        `README.md:${String(blockStart + 1)}: TypeScript block has no <!-- source: ... --> marker`,
      );
    } else {
      checked += 1;
      try {
        const fileText = readFileSync(join(ROOT, pendingSource.file), "utf8");
        const region = extractRegion(fileText, pendingSource.region, pendingSource.file);
        if (normalize(region) !== normalize(block)) {
          failures.push(
            `README.md:${String(blockStart + 1)}: block differs from ${pendingSource.file}#${pendingSource.region}`,
          );
        }
      } catch (error) {
        failures.push(
          `README.md:${String(pendingSource.line)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    pendingSource = undefined;
    index = blockEnd;
  }

  return { checked, failures };
}

const { checked, failures } = checkReadme();
if (failures.length > 0) {
  console.error("README snippet sync check FAILED:");
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}
console.log(`README snippet sync OK (${String(checked)} TypeScript blocks match their examples).`);
