#!/usr/bin/env node
/**
 * Post-build JS comment strip (ADR-051).
 *
 * The build emits with comments on. This pass:
 *
 * - JS files under `dist`: removes every comment (comments are dead
 *   weight in shipped JS; the shipped `src` is the readable
 *   reference) and drops the now-invalid `.js.map` files.
 * - Declaration files ship **as emitted**, with full TSDoc prose and
 *   their `.d.ts.map` declaration maps (ADR-051): editor hover and
 *   go-to-definition are the primary documentation surface, and the
 *   declaration maps resolve into the shipped, commented `src`.
 *
 * Comment ranges come from the TypeScript parser's leading/trailing
 * comment ranges on every node — never a standalone scanner (which
 * desyncs on template literals) and never regex. Every stripped JS
 * file is re-parsed and the build fails if the output does not
 * parse cleanly, so a strip bug can never ship silently.
 */
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "dist");

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      yield* walk(path);
    } else {
      yield path;
    }
  }
}

function commentRanges(text) {
  const sourceFile = ts.createSourceFile("file.js", text, ts.ScriptTarget.ES2022, true);
  const seen = new Set();
  const ranges = [];
  const add = (range) => {
    const key = `${range.pos}:${range.end}`;
    if (!seen.has(key)) {
      seen.add(key);
      ranges.push(range);
    }
  };
  const visit = (node) => {
    for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) {
      add(range);
    }
    for (const range of ts.getTrailingCommentRanges(text, node.getEnd()) ?? []) {
      add(range);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  ranges.sort((a, b) => a.pos - b.pos);
  return ranges;
}

function replaceRanges(text, ranges, replacementFor) {
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    out += text.slice(cursor, range.pos);
    out += replacementFor(text.slice(range.pos, range.end));
    cursor = range.end;
  }
  out += text.slice(cursor);
  return out;
}

function stripJs(text, path) {
  const ranges = commentRanges(text);
  const stripped = replaceRanges(text, ranges, (comment) =>
    comment.includes("\n") ? "\n" : "",
  ).replace(/\n{2,}/g, "\n");
  const reparsed = ts.createSourceFile("file.js", stripped, ts.ScriptTarget.ES2022, true);
  if (reparsed.parseDiagnostics.length > 0) {
    const first = reparsed.parseDiagnostics[0];
    throw new Error(
      `strip-dist-comments: ${path} does not parse after stripping: ${ts.flattenDiagnosticMessageText(first.messageText, " ")}`,
    );
  }
  return stripped;
}

let jsCount = 0;
let dtsCount = 0;
let mapCount = 0;
for (const path of walk(distDir)) {
  if (path.endsWith(".js.map")) {
    rmSync(path);
    mapCount += 1;
  } else if (path.endsWith(".d.ts")) {
    dtsCount += 1;
  } else if (path.endsWith(".js")) {
    writeFileSync(path, stripJs(readFileSync(path, "utf8"), path));
    jsCount += 1;
  }
}
console.log(
  `strip-dist-comments OK: ${jsCount} js stripped, ${dtsCount} d.ts shipped with prose, ${mapCount} js maps removed`,
);
