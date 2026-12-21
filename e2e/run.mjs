#!/usr/bin/env node
/**
 * E2E gate runner (TEST-PLAN §6):
 *
 * 1. Build the adapter and `npm pack` the tarball.
 * 2. Copy examples/nextjs-agentcore to e2e/.app, install the
 *    tarball (not the file: link), build, and start Next on 13000.
 * 3. Start the mock AgentCore on 18080.
 * 4. Run Playwright (E1–E12); collect screenshots, observations,
 *    and the mock log into e2e/artifacts/.
 * 5. Tear everything down; exit with the Playwright status.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(E2E_DIR, "..");
const APP_DIR = join(E2E_DIR, ".app");
const ARTIFACTS = join(E2E_DIR, "artifacts");
const APP_PORT = process.env.E2E_APP_PORT ?? "13000";
const MOCK_PORT = process.env.E2E_MOCK_PORT ?? "18080";

const children = [];

function log(step, message) {
  console.log(`[e2e:${step}] ${message}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${String(result.status)}`);
  }
  return result;
}

function start(command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    ...options,
  });
  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  children.push(child);
  return child;
}

async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
      lastError = new Error(`HTTP ${String(response.status)}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timed out waiting for ${url}: ${String(lastError)}`);
}

function stopChildren() {
  for (const child of children) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
    }
  }
}

async function main() {
  mkdirSync(ARTIFACTS, { recursive: true });

  log("pack", "building adapter and packing tarball");
  run("npm", ["run", "build"], { cwd: ROOT });
  const pack = spawnSync("npm", ["pack", "--pack-destination", ARTIFACTS], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (pack.status !== 0) {
    process.stderr.write(pack.stderr);
    throw new Error("npm pack failed");
  }
  const tarballName = pack.stdout.trim().split("\n").at(-1);
  const tarball = join(ARTIFACTS, tarballName);
  log("pack", `tarball: ${tarballName}`);

  log("app", "copying Next.js example and installing tarball");
  rmSync(APP_DIR, { recursive: true, force: true });
  cpSync(join(ROOT, "examples", "nextjs-agentcore"), APP_DIR, {
    recursive: true,
    filter: (source) => !source.includes("node_modules") && !source.includes(".next"),
  });
  const appPackagePath = join(APP_DIR, "package.json");
  const appPackage = JSON.parse(readFileSync(appPackagePath, "utf8"));
  appPackage.dependencies["strands-ai-sdk-adapter"] = `file:${tarball}`;
  writeFileSync(appPackagePath, `${JSON.stringify(appPackage, null, 2)}\n`, "utf8");
  run("npm", ["install", "--no-audit", "--no-fund"], { cwd: APP_DIR });

  log("mock", `starting mock AgentCore on ${MOCK_PORT}`);
  const mockDir = join(ROOT, "examples", "mock-agentcore");
  if (!existsSync(join(mockDir, "node_modules"))) {
    run("npm", ["install", "--no-audit", "--no-fund"], { cwd: mockDir });
  }
  start("npx", ["tsx", "src/server.ts"], {
    cwd: mockDir,
    env: { ...process.env, MOCK_AGENTCORE_PORT: MOCK_PORT },
  });
  await waitForUrl(`http://localhost:${MOCK_PORT}/ping`, 30_000);

  log("app", "building Next.js example");
  run("npm", ["run", "build"], { cwd: APP_DIR });

  log("app", `starting Next on ${APP_PORT}`);
  start("npx", ["next", "start", "-p", APP_PORT], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      AGENTCORE_MODE: "mock",
      MOCK_AGENTCORE_URL: `http://localhost:${MOCK_PORT}`,
    },
  });
  await waitForUrl(`http://localhost:${APP_PORT}/`, 60_000);

  if (!existsSync(join(E2E_DIR, "node_modules"))) {
    log("playwright", "installing e2e dependencies");
    run("npm", ["install", "--no-audit", "--no-fund"], { cwd: E2E_DIR });
  }
  log("playwright", "ensuring Chromium is installed");
  run("npx", ["playwright", "install", "chromium"], { cwd: E2E_DIR });

  log("playwright", "running E1-E12");
  const result = spawnSync("npx", ["playwright", "test"], {
    cwd: E2E_DIR,
    stdio: "inherit",
    env: { ...process.env, E2E_APP_PORT: APP_PORT, E2E_MOCK_PORT: MOCK_PORT },
  });
  return result.status ?? 1;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error(`[e2e] failed: ${error instanceof Error ? error.message : String(error)}`);
  exitCode = 1;
} finally {
  stopChildren();
}
process.exit(exitCode);
