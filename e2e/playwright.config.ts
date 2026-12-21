import { defineConfig } from "@playwright/test";

const APP_PORT = process.env["E2E_APP_PORT"] ?? "13000";

export default defineConfig({
  testDir: ".",
  testMatch: "chat.spec.ts",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  reporter: [
    ["list"],
    ["json", { outputFile: "artifacts/playwright-results.json" }],
    ["html", { outputFolder: "artifacts/playwright-report", open: "never" }],
  ],
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
