#!/usr/bin/env node
/**
 * Fresh-install smoke matrix (TEST-PLAN G23, PK5–PK11, PK16; ADR-046.9).
 *
 * Packs the tarball once, then runs four cells — Node 22/24 ×
 * ai@6.0.351/7.1.16 — with consumers created under `os.tmpdir()`
 * (outside any worktree). Each cell installs the tarball + the cell's
 * `ai` + `@ai-sdk/react` + `typescript@7.1.2` and runs:
 *
 * - PK7: import every exports entry; documented symbols exist.
 * - PK9: optional-peer behavior without `@strands-agents/sdk` or the
 *   AWS client installed (bare strands-sdk import, typed
 *   configuration errors, structural fake agent works, SDK transport
 *   without the AWS peer fails typed).
 * - PK10: F04 events through the installed adapter into the cell's
 *   `readUIMessageStream`; final message deep-equals F04's expected
 *   message.
 * - PK11: `./next` handler headers deep-equal
 *   `UI_MESSAGE_STREAM_HEADERS`; body ends with `data: [DONE]\n\n`.
 * - PK6: consumer typecheck (route handler + `useChat` typing) under
 *   strict settings on the cell's ai major.
 * - PK16: `require()` outcome recorded verbatim (ESM-only documented).
 *
 * Plus a PK8 bare-core cell (tarball only: no `ai`, no SDK) and
 * example builds of `examples/nextjs-agentcore` under ai6 and ai7
 * (Node 24), consuming the packed tarball.
 *
 * Node 22 binary: `$SMOKE_NODE22_BIN`, else the sandbox download at
 * `~/workspace/tools/node-v22.14.0-linux-x64/bin/node`. If neither
 * exists the Node 22 cells FAIL loudly (no silent skip).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Consumers live outside any worktree (ADR-046.9). Default is
// os.tmpdir(); SMOKE_TMPDIR overrides for sandboxes whose /tmp is a
// small tmpfs that cannot hold a Next.js install.
const smokeTmp = process.env.SMOKE_TMPDIR ?? tmpdir();
const AI = { 6: "6.0.351", 7: "7.1.16" };
const REACT_AI = { 6: "3.0.354", 7: "4.0.212" };

const results = [];
function record(cell, leg, ok, detail = "") {
  results.push({ cell, leg, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  [${cell}] ${leg}${detail === "" ? "" : ` — ${detail}`}`);
}

function run(command, args, cwd, env = {}) {
  return execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
}

function node22Bin() {
  const candidates = [
    process.env.SMOKE_NODE22_BIN,
    join(homedir(), "workspace/tools/node-v22.14.0-linux-x64/bin/node"),
  ].filter((candidate) => candidate !== undefined && candidate !== "");
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function npmCliFor(nodeBin) {
  return join(dirname(nodeBin), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}

function npmInstall(nodeBin, cwd, packages) {
  if (nodeBin === process.execPath) {
    run("npm", ["install", "--no-audit", "--no-fund", ...packages], cwd);
    return;
  }
  run(nodeBin, [npmCliFor(nodeBin), "install", "--no-audit", "--no-fund", ...packages], cwd);
}

function npmRun(nodeBin, script, cwd) {
  if (nodeBin === process.execPath) {
    run("npm", ["run", script], cwd);
    return;
  }
  run(nodeBin, [npmCliFor(nodeBin), "run", script], cwd);
}

// --- Pack once -------------------------------------------------------------
console.log("smoke: building…");
run("npm", ["run", "build"], root);
const packDir = mkdtempSync(join(smokeTmp, "adapter-smoke-pack-"));
const packOutput = run("npm", ["pack", "--pack-destination", packDir], root);
const tarballName = packOutput.trim().split("\n").at(-1);
const tarballPath = join(packDir, tarballName);
const tarballBytes = readFileSync(tarballPath);
const sha256 = createHash("sha256").update(tarballBytes).digest("hex");
console.log(`smoke: tarball ${tarballName} (${tarballBytes.length} bytes, sha256 ${sha256})`);

const f04Events = readFileSync(
  join(root, "src/strands/fixtures/F04-single-tool-fragmented-json.events.json"),
  "utf8",
);
const f01Events = readFileSync(
  join(root, "src/strands/fixtures/F01-plain-text.events.json"),
  "utf8",
);

const consumerScript = `
import { createRequire } from "node:module";

const legs = [];
function leg(name, ok, detail = "") {
  legs.push({ name, ok, detail });
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (detail ? " — " + detail : ""));
}
async function* iterate(values) {
  for (const value of values) yield value;
}

// PK7: every exports entry resolves; documented symbols exist.
const rootMod = await import("strands-ai-sdk-adapter");
const core = await import("strands-ai-sdk-adapter/core");
const aiSdk = await import("strands-ai-sdk-adapter/ai-sdk");
const strands = await import("strands-ai-sdk-adapter/strands");
const strandsSdk = await import("strands-ai-sdk-adapter/strands-sdk");
const agentcore = await import("strands-ai-sdk-adapter/agentcore");
const next = await import("strands-ai-sdk-adapter/next");
const testing = await import("strands-ai-sdk-adapter/testing");
const require = createRequire(import.meta.url);
const pkgJson = require("strands-ai-sdk-adapter/package.json");
leg("PK7 subpath imports", pkgJson.name === "strands-ai-sdk-adapter");
leg("PK7 root symbols", typeof rootMod.agentCoreSource === "function" && rootMod.CANONICAL_PROTOCOL_VERSION === "1");
leg("PK7 core symbols", typeof core.driveTranslator === "function" && typeof core.accumulateMessage === "function");
leg("PK7 ai-sdk symbols", typeof aiSdk.canonicalToUIMessageChunks === "function");
leg("PK7 strands symbols", typeof strands.strandsEventsToCanonical === "function");
leg("PK7 strands-sdk symbols", typeof strandsSdk.agentSource === "function");
leg("PK7 agentcore symbols", typeof agentcore.createAgentCoreSdkTransport === "function" && typeof agentcore.createAgentCoreHttpTransport === "function");
leg("PK7 next symbols", typeof next.createRouteHandler === "function");
leg("PK7 testing symbols", typeof testing.createStrandsWireFactory === "function");

// PK9a: bare strands-sdk import succeeded above with no SDK installed.
// PK9b: non-agent values fail typed.
try {
  strandsSdk.toStrandsAgentLike(42);
  leg("PK9b toStrandsAgentLike(42)", false, "did not throw");
} catch (error) {
  leg("PK9b toStrandsAgentLike(42)", error instanceof rootMod.AdapterConfigurationError, error.constructor.name);
}
try {
  strandsSdk.agentSource(42);
  leg("PK9b agentSource(non-function)", false, "did not throw");
} catch (error) {
  leg("PK9b agentSource(non-function)", error instanceof rootMod.AdapterConfigurationError, error.constructor.name);
}
// PK9c: structural fake agent works without the SDK (streams F01 wire events).
const f01 = JSON.parse(process.env.SMOKE_F01_EVENTS);
const fakeAgent = {
  tool: {},
  toolRegistry: { get: () => undefined },
  stream: async function* () {
    yield* f01;
  },
};
const fakeSource = strandsSdk.agentSource(() => fakeAgent);
const fakeEvents = [];
const context = {
  runId: "smoke-run",
  signal: new AbortController().signal,
  generateId: () => "smoke-id",
};
for await (const event of fakeSource.run(
  { messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }], turn: { kind: "submit" } },
  context,
)) {
  fakeEvents.push(event);
}
const fakeText = fakeEvents.filter((e) => e.type === "text-delta").map((e) => e.delta).join("");
leg(
  "PK9c structural fake agent",
  fakeText.length > 0 && fakeEvents.at(-1).type === "run-finished",
  JSON.stringify(fakeText),
);
// PK9d: SDK transport without the AWS peer fails typed, never ERR_MODULE_NOT_FOUND.
const sdkTransport = agentcore.createAgentCoreSdkTransport({
  agentRuntimeArn: "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/abc",
  region: "us-east-1",
});
try {
  await sdkTransport.invoke({ payload: "{}", sessionId: "s".repeat(40) });
  leg("PK9d SDK transport without AWS peer", false, "did not throw");
} catch (error) {
  const typed = error instanceof rootMod.AdapterConfigurationError;
  leg("PK9d SDK transport without AWS peer", typed, error.constructor.name + ": " + String(error.message).slice(0, 160));
}

// PK10: F04 through the installed adapter into this cell's oracle.
const ai = await import("ai");
const f04 = JSON.parse(process.env.SMOKE_F04_EVENTS);
const canonical = strands.strandsEventsToCanonical(iterate(f04), { runId: "run-1", messageId: "msg-1" });
const chunks = aiSdk.canonicalToUIMessageChunks(canonical, { messageId: "msg-1" });
const chunkStream = new ReadableStream({
  async pull(controller) {
    const nextChunk = await chunks.next();
    if (nextChunk.done) controller.close();
    else controller.enqueue(nextChunk.value);
  },
});
let oracleErrors = 0;
let finalMessage;
for await (const message of ai.readUIMessageStream({ stream: chunkStream, terminateOnError: true, onError: () => { oracleErrors += 1; } })) {
  finalMessage = message;
}
const parts = finalMessage.parts;
const toolPart = parts.find((p) => p.type === "dynamic-tool");
const textPart = parts.find((p) => p.type === "text");
leg(
  "PK10 F04 oracle final message",
  oracleErrors === 0 && parts.length === 4 && toolPart?.state === "output-available" && toolPart?.output === "8" &&
    JSON.stringify(toolPart?.input) === JSON.stringify({ a: 5, b: 3 }) && textPart?.text === "The answer is 8.",
  "errors=" + oracleErrors + " parts=" + parts.length,
);

// PK11: handler headers deep-equal UI_MESSAGE_STREAM_HEADERS; body ends with [DONE].
const handler = next.createRouteHandler({
  source: testing.createRecordingScriptedSource(testing.canonicalTextRun(["hello from smoke"])).source,
});
const response = await handler(new Request("http://localhost/api/chat", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    id: "chat-1",
    trigger: "submit-message",
    messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
  }),
}));
const body = await response.text();
const expectedHeaders = ai.UI_MESSAGE_STREAM_HEADERS;
let headersOk = response.status === 200;
for (const [name, value] of Object.entries(expectedHeaders)) {
  if (response.headers.get(name) !== value) headersOk = false;
}
leg("PK11 handler headers", headersOk, "status=" + response.status);
leg("PK11 body terminator", body.endsWith("data: [DONE]\\n\\n"), JSON.stringify(body.slice(-24)));

// PK16: require(esm) outcome recorded verbatim.
try {
  const required = require("strands-ai-sdk-adapter");
  leg("PK16 require(esm)", true, "succeeded; exports=" + Object.keys(required).length);
} catch (error) {
  leg("PK16 require(esm)", true, "failed as documented ESM-only: " + error.code);
}

const failed = legs.filter((entry) => !entry.ok);
console.log("SMOKE_LEGS " + JSON.stringify(legs));
process.exit(failed.length === 0 ? 0 : 1);
`;

const consumerTypes = `
import { createRouteHandler } from "strands-ai-sdk-adapter/next";
import { agentCoreSource, createAgentCoreHttpTransport } from "strands-ai-sdk-adapter";
import type { CanonicalEvent, CanonicalMessage } from "strands-ai-sdk-adapter/core";
import type { UIMessage } from "ai";
import { useChat } from "@ai-sdk/react";

const source = agentCoreSource({
  transport: createAgentCoreHttpTransport({ url: "https://example.invalid/invocations" }),
});
export const POST = createRouteHandler({ source });

type ChatResult = ReturnType<typeof useChat<UIMessage>>;
export function chatStatus(result: ChatResult): string {
  return result.status;
}

const message: CanonicalMessage = { role: "user", parts: [{ type: "text", text: "hi" }] };
const event: CanonicalEvent = {
  runId: "r",
  sequence: 0,
  type: "run-started",
  protocolVersion: "1",
  messageId: "m-1",
};
export const fixture = { message, event };
`;

const consumerTsconfig = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    // skipLibCheck:true is the consumer-ecosystem default (Next.js
    // templates); with false, tsc reports errors inside ai's own
    // declarations under exactOptionalPropertyTypes (dependency
    // diagnostics — the class ADR-046.3 filters in G5, which proves
    // this package's declarations clean under skipLibCheck:false).
    skipLibCheck: true,
    noEmit: true,
    types: ["node"],
    lib: ["ES2022", "DOM", "DOM.Iterable"],
  },
  include: ["consumer.ts"],
};

async function runCell(nodeLabel, nodeBin, aiMajor) {
  const cell = `node${nodeLabel}/ai${aiMajor}`;
  if (nodeBin === undefined) {
    record(cell, "node binary", false, "Node 22 binary not found (set SMOKE_NODE22_BIN)");
    return;
  }
  const version = run(nodeBin, ["--version"], root).trim();
  const consumer = mkdtempSync(join(smokeTmp, `adapter-smoke-${cell.replace("/", "-")}-`));
  try {
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({ name: "smoke-consumer", private: true, type: "module" }, null, 2),
    );
    npmInstall(nodeBin, consumer, [
      tarballPath,
      `ai@${AI[aiMajor]}`,
      `@ai-sdk/react@${REACT_AI[aiMajor]}`,
      "typescript@7.1.2",
      "@types/node@24.19.5",
    ]);
    writeFileSync(join(consumer, "smoke.mjs"), consumerScript);
    const output = run(nodeBin, ["smoke.mjs"], consumer, {
      SMOKE_F04_EVENTS: f04Events,
      SMOKE_F01_EVENTS: f01Events,
    });
    for (const line of output.split("\n")) {
      if (line.startsWith("PASS") || line.startsWith("FAIL")) {
        const ok = line.startsWith("PASS");
        record(
          cell,
          line.slice(6).split(" — ")[0],
          ok,
          line.includes(" — ") ? line.split(" — ").slice(1).join(" — ") : "",
        );
      }
    }
    record(cell, "runtime legs exit", true, version);
    writeFileSync(join(consumer, "consumer.ts"), consumerTypes);
    writeFileSync(join(consumer, "tsconfig.json"), JSON.stringify(consumerTsconfig, null, 2));
    run(
      nodeBin,
      [join(consumer, "node_modules/typescript/bin/tsc"), "--noEmit", "-p", "tsconfig.json"],
      consumer,
    );
    record(cell, "PK6 consumer typecheck (strict + exactOptionalPropertyTypes)", true);
  } catch (error) {
    const detail =
      String(error.stdout ?? "") + String(error.stderr ?? "") + String(error.message ?? "");
    record(cell, "cell execution", false, detail.slice(-1500));
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}

// PK8: bare-core cell — tarball only, no ai, no SDK.
async function runBareCore() {
  const cell = "bare-core";
  const consumer = mkdtempSync(join(smokeTmp, "adapter-smoke-bare-"));
  try {
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({ name: "smoke-bare", private: true, type: "module" }, null, 2),
    );
    npmInstall(process.execPath, consumer, [tarballPath]);
    writeFileSync(
      join(consumer, "bare.mjs"),
      `
import { composeTransforms, mapEvents, restampSequences, createTranslatorState, transition } from "strands-ai-sdk-adapter/core";

async function* events() {
  yield { runId: "r", sequence: 0, type: "run-started", protocolVersion: "1", messageId: "m-1" };
  yield { runId: "r", sequence: 1, type: "text-start", blockId: "b-1" };
  yield { runId: "r", sequence: 2, type: "text-delta", blockId: "b-1", delta: "bare" };
  yield { runId: "r", sequence: 3, type: "text-end", blockId: "b-1" };
  yield { runId: "r", sequence: 4, type: "run-finished", finishReason: "stop" };
}
const pipeline = composeTransforms([mapEvents((event) => event)]);
const context = {
  runId: "r",
  signal: new AbortController().signal,
  input: { messages: [], turn: { kind: "submit" } },
  warn: () => {},
};
const out = [];
for await (const event of restampSequences(pipeline(events(), context))) out.push(event);
const sequences = out.map((event) => event.sequence);
const state = createTranslatorState();
const first = transition(state, out[0], (intent) => ({ outputs: [intent], warnings: [] }));
if (JSON.stringify(sequences) !== JSON.stringify([0, 1, 2, 3, 4])) throw new Error("sequences " + sequences);
console.log("bare-core OK", out.length, typeof first);
`,
    );
    const output = run(process.execPath, ["bare.mjs"], consumer);
    record(
      cell,
      "PK8 bare-core import + transform",
      output.includes("bare-core OK"),
      output.trim(),
    );
  } catch (error) {
    record(
      cell,
      "PK8 bare-core import + transform",
      false,
      String(error.stderr ?? error.message).slice(-800),
    );
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
}

// Example builds under ai6 + ai7 (Node 24), consuming the tarball.
async function runExampleBuild(aiMajor) {
  const cell = `example/ai${aiMajor}`;
  const dir = mkdtempSync(join(smokeTmp, `adapter-example-ai${aiMajor}-`));
  try {
    cpSync(join(root, "examples/nextjs-agentcore"), dir, {
      recursive: true,
      filter: (source) => !source.includes("node_modules") && !source.includes(".next"),
    });
    const pkgPath = join(dir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    pkg.dependencies["strands-ai-sdk-adapter"] = `file:${tarballPath}`;
    pkg.dependencies["ai"] = AI[aiMajor];
    pkg.dependencies["@ai-sdk/react"] = REACT_AI[aiMajor];
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    npmInstall(process.execPath, dir, []);
    npmRun(process.execPath, "build", dir);
    record(cell, "next build", true);
  } catch (error) {
    const detail = String(error.stdout ?? "") + String(error.stderr ?? "");
    record(cell, "next build", false, detail.slice(-1500));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const node22 = node22Bin();
await runCell("22", node22, 6);
await runCell("22", node22, 7);
await runCell("24", process.execPath, 6);
await runCell("24", process.execPath, 7);
await runBareCore();
await runExampleBuild(6);
await runExampleBuild(7);

rmSync(packDir, { recursive: true, force: true });
const failures = results.filter((entry) => !entry.ok);
console.log(`\nsmoke matrix: ${results.length - failures.length}/${results.length} legs PASS`);
console.log(`tarball sha256 ${sha256}`);
if (failures.length > 0) {
  console.error(`smoke FAILED: ${failures.length} leg(s)`);
  process.exit(1);
}
console.log("smoke OK");
