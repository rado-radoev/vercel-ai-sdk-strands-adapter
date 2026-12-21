import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  assistantText,
  chatStatus,
  collectConsoleErrors,
  mockLog,
  mockRequests,
  observeTextStates,
  payloadField,
  payloadMessages,
  recordObservation,
  resetMock,
  sendMessage,
  waitForStatus,
  writeMockLog,
  writeObservations,
} from "./helpers.js";

const ARTIFACTS = join(process.cwd(), "artifacts");

test.beforeAll(() => {
  mkdirSync(ARTIFACTS, { recursive: true });
});

test.beforeEach(async () => {
  await resetMock();
});

test.afterAll(async () => {
  writeObservations(ARTIFACTS);
  await writeMockLog(ARTIFACTS);
});

async function openScenario(page: Page, scenario: string): Promise<string[]> {
  const errors = collectConsoleErrors(page);
  await page.goto(`/?scenario=${scenario}`);
  await expect(page.getByTestId("chat-input")).toBeVisible();
  await expect(page.getByTestId("scenario-select")).toHaveValue(scenario);
  return errors;
}

async function screenshot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(ARTIFACTS, `${name}.png`), fullPage: true });
}

test("E1 text stream renders incrementally", async ({ page }) => {
  const errors = await openScenario(page, "text");
  const startedAt = Date.now();
  await sendMessage(page, "hello");
  const states = await observeTextStates(
    page,
    '[data-role="assistant"] [data-testid="text-part"]',
    async () => (await chatStatus(page)) === "ready",
  );
  const firstTokenMs = Date.now() - startedAt;
  expect(states.length).toBeGreaterThanOrEqual(3);
  expect(states.at(-1)).toBe("Hello from the mock agent.");
  await expect(page.getByTestId("finish-reason")).toHaveText("stop");
  expect(errors).toEqual([]);
  await screenshot(page, "E1-text");
  recordObservation("E1", { states, firstTokenMs });
});

test("E2 reasoning renders in a details part", async ({ page }) => {
  const errors = await openScenario(page, "reasoning");
  await sendMessage(page, "think about it");
  await expect(page.getByTestId("reasoning-part")).toContainText("Let me think about this.");
  await expect(assistantText(page)).toHaveText("Here is the answer.");
  await waitForStatus(page, "ready");
  expect(errors).toEqual([]);
  await screenshot(page, "E2-reasoning");
  recordObservation("E2", { reasoning: "Let me think about this." });
});

test("E3 tool call streams input then output", async ({ page }) => {
  const errors = await openScenario(page, "tool");
  await sendMessage(page, "What is 5+3?");
  const card = page.getByTestId("tool-card");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-tool-name", "calculator");
  await expect(page.getByTestId("tool-output")).toHaveText("8");
  await expect(card).toHaveAttribute("data-state", "output-available");
  await expect(assistantText(page).last()).toHaveText("The answer is 8.");
  await waitForStatus(page, "ready");
  const input = await page.getByTestId("tool-input").textContent();
  expect(JSON.parse(input ?? "{}")).toEqual({ a: 5, b: 3 });
  expect(errors).toEqual([]);
  await screenshot(page, "E3-tool");
  recordObservation("E3", { input, output: "8" });
});

test("E4 parallel tools resolve out of order", async ({ page }) => {
  const errors = await openScenario(page, "parallel-tools");
  await sendMessage(page, "weather and time?");
  await expect(page.getByTestId("tool-card")).toHaveCount(2);
  await expect(
    page.locator('[data-testid="tool-card"][data-state="output-available"]'),
  ).toHaveCount(2);
  await expect(assistantText(page).last()).toContainText("12:00 PM");
  await waitForStatus(page, "ready");
  expect(errors).toEqual([]);
  await screenshot(page, "E4-parallel-tools");
  recordObservation("E4", { toolCards: 2 });
});

test("E5 tool error renders and the agent recovers", async ({ page }) => {
  const errors = await openScenario(page, "tool-error");
  await sendMessage(page, "add 5+3");
  const card = page.getByTestId("tool-card");
  await expect(card).toHaveAttribute("data-state", "output-error");
  await expect(page.getByTestId("tool-output")).toContainText("tool exploded");
  await expect(assistantText(page).last()).toContainText("answer directly: 8");
  await waitForStatus(page, "ready");
  expect(errors).toEqual([]);
  await screenshot(page, "E5-tool-error");
  recordObservation("E5", { state: "output-error" });
});

test("E6 mid-stream error is masked in the UI", async ({ page }) => {
  await openScenario(page, "mid-stream-error");
  await sendMessage(page, "break mid-stream");
  await expect(page.getByTestId("error-banner")).toContainText("An error occurred.");
  const bodyText = (await page.locator("body").textContent()) ?? "";
  expect(bodyText).not.toContain("boom");
  await expect(assistantText(page).first()).toContainText("Partial");
  await screenshot(page, "E6-mid-stream-error");
  recordObservation("E6", { masked: true, boomAbsent: true });
});

test("E7a client stop disconnects the mock within 1s", async ({ page }) => {
  await openScenario(page, "slow");
  await sendMessage(page, "stream slowly");
  await expect(assistantText(page).first()).toContainText("Streaming slowly");
  const stopAt = Date.now();
  await page.getByTestId("stop-button").click();
  await expect
    .poll(
      async () => {
        const entries = await mockLog();
        return entries.some((entry) => entry.kind === "disconnect");
      },
      { timeout: 5_000 },
    )
    .toBe(true);
  const disconnectLatencyMs = Date.now() - stopAt;
  expect(disconnectLatencyMs).toBeLessThan(1_000);
  await waitForStatus(page, "ready");
  await screenshot(page, "E7a-abort");
  recordObservation("E7a", { disconnectLatencyMs });
});

test("E7b server cancel finishes as interrupted", async ({ page }) => {
  const errors = await openScenario(page, "server-cancel");
  await sendMessage(page, "cancel me");
  await expect(assistantText(page).first()).toContainText("Working");
  // ADR-032: ai@7 accepts finish{interrupted}; ai@6 rejects it, so the
  // adapter emits the subset-safe finish{other}. The example app pins
  // ai@6, hence "other" here (canonical outcome stays interrupted).
  await expect(page.getByTestId("finish-reason")).toHaveText("other");
  await waitForStatus(page, "ready");
  expect(errors).toEqual([]);
  await screenshot(page, "E7b-server-cancel");
  recordObservation("E7b", { finishReason: "other (ai@6 subset-safe interrupted)" });
});

test("E8 multi-turn history reaches the mock intact", async ({ page }) => {
  const errors = await openScenario(page, "tool");
  await sendMessage(page, "What is 5+3?");
  await expect(page.getByTestId("tool-output")).toHaveText("8");
  await waitForStatus(page, "ready");
  await sendMessage(page, "Now 10+20?");
  await expect(assistantText(page).last()).toHaveText("The answer is 30.");
  await waitForStatus(page, "ready");
  const requests = await mockRequests();
  expect(requests.length).toBe(2);
  const secondRequest = requests[1];
  if (secondRequest === undefined) {
    throw new Error("second mock request missing");
  }
  const secondMessages = payloadMessages(secondRequest);
  expect(secondMessages.length).toBeGreaterThanOrEqual(3);
  const serialized = JSON.stringify(secondMessages);
  expect(serialized).toContain("tooluse_1");
  expect(serialized).toContain("10+20");
  expect(errors).toEqual([]);
  await screenshot(page, "E8-multi-turn");
  recordObservation("E8", {
    requestCount: requests.length,
    secondTurnMessages: secondMessages.length,
  });
});

test("E9 regenerate replaces the assistant message", async ({ page }) => {
  const errors = await openScenario(page, "text");
  await sendMessage(page, "hello");
  await expect(assistantText(page).first()).toHaveText("Hello from the mock agent.");
  await waitForStatus(page, "ready");
  await page.getByTestId("regenerate-button").click();
  await waitForStatus(page, "ready");
  await expect(page.locator('[data-role="assistant"]')).toHaveCount(1);
  const requests = await mockRequests();
  expect(requests.length).toBe(2);
  const regenerateRequest = requests[1];
  if (regenerateRequest === undefined) {
    throw new Error("regenerate mock request missing");
  }
  expect(payloadField(regenerateRequest, "trigger")).toBe("regenerate-message");
  expect(errors).toEqual([]);
  await screenshot(page, "E9-regenerate");
  recordObservation("E9", { trigger: "regenerate-message" });
});

test("E10 pre-stream 424 surfaces as a masked error", async ({ page }) => {
  await openScenario(page, "pre-stream-error");
  await sendMessage(page, "fail before streaming");
  await expect(page.getByTestId("error-banner")).toContainText("An error occurred.");
  const bodyText = (await page.locator("body").textContent()) ?? "";
  expect(bodyText).not.toContain("mock pre-stream failure");
  await screenshot(page, "E10-pre-stream-error");
  recordObservation("E10", { masked: true });
});

test("E11 approval flow executes the tool after approval", async ({ page }) => {
  const errors = await openScenario(page, "approval");
  await sendMessage(page, "add 5+3");
  const card = page.getByTestId("tool-card");
  await expect(card).toHaveAttribute("data-state", "approval-requested");
  await expect(page.getByTestId("approve-button")).toBeVisible();
  await page.getByTestId("approve-button").click();
  await expect(card).toHaveAttribute("data-state", "output-available");
  await expect(page.getByTestId("tool-output")).toHaveText("8");
  await expect(assistantText(page).last()).toHaveText("The answer is 8.");
  await waitForStatus(page, "ready");
  const requests = await mockRequests();
  expect(requests.length).toBe(2);
  const resumePayload = JSON.stringify(requests[1]?.payload ?? {});
  expect(resumePayload).toContain("tool:tooluse_1:approval");
  expect(errors).toEqual([]);
  await screenshot(page, "E11-approval");
  recordObservation("E11", { approved: true, output: "8" });
});

test("E11b approval deny renders output-denied and the agent recovers", async ({ page }) => {
  const errors = await openScenario(page, "approval");
  await sendMessage(page, "add 5+3");
  const card = page.getByTestId("tool-card");
  await expect(card).toHaveAttribute("data-state", "approval-requested");
  await expect(page.getByTestId("deny-button")).toBeVisible();
  await page.getByTestId("deny-button").click();
  await expect(card).toHaveAttribute("data-state", "output-denied");
  await expect(assistantText(page).last()).toHaveText(
    "Understood — I will not run the calculator.",
  );
  await waitForStatus(page, "ready");
  const requests = await mockRequests();
  expect(requests.length).toBe(2);
  const resumePayload = JSON.stringify(requests[1]?.payload ?? {});
  expect(resumePayload).toContain("tool:tooluse_1:approval");
  expect(errors).toEqual([]);
  await screenshot(page, "E11b-approval-denied");
  recordObservation("E11b", { approved: false, state: "output-denied" });
});

test("E15 hook approval flow executes the tool after approval (ADR-052)", async ({ page }) => {
  const errors = await openScenario(page, "hook-approval");
  await sendMessage(page, "add 5+3");
  const card = page.getByTestId("tool-card");
  await expect(card).toHaveAttribute("data-state", "approval-requested");
  await expect(page.getByTestId("approve-button")).toBeVisible();
  await page.getByTestId("approve-button").click();
  await expect(card).toHaveAttribute("data-state", "output-available");
  await expect(page.getByTestId("tool-output")).toHaveText("8");
  await expect(assistantText(page).last()).toHaveText("The answer is 8.");
  await waitForStatus(page, "ready");
  const requests = await mockRequests();
  expect(requests.length).toBe(2);
  const resumePayload = JSON.stringify(requests[1]?.payload ?? {});
  expect(resumePayload).toContain("hook:beforeToolCall:tooluse_1:approval");
  // ADR-052: the hook resume response is the bare boolean.
  expect(resumePayload).toContain('"response":true');
  expect(errors).toEqual([]);
  await screenshot(page, "E15-hook-approval");
  recordObservation("E15", { approved: true, output: "8", grammar: "hook" });
});

test("E15b hook approval deny renders output-denied (ADR-052)", async ({ page }) => {
  const errors = await openScenario(page, "hook-approval");
  await sendMessage(page, "add 5+3");
  const card = page.getByTestId("tool-card");
  await expect(card).toHaveAttribute("data-state", "approval-requested");
  await expect(page.getByTestId("deny-button")).toBeVisible();
  await page.getByTestId("deny-button").click();
  await expect(card).toHaveAttribute("data-state", "output-denied");
  await expect(assistantText(page).last()).toHaveText(
    "Understood — I will not run the calculator.",
  );
  await waitForStatus(page, "ready");
  const requests = await mockRequests();
  expect(requests.length).toBe(2);
  const resumePayload = JSON.stringify(requests[1]?.payload ?? {});
  expect(resumePayload).toContain("hook:beforeToolCall:tooluse_1:approval");
  expect(resumePayload).toContain('"response":false');
  expect(errors).toEqual([]);
  await screenshot(page, "E15b-hook-approval-denied");
  recordObservation("E15b", { approved: false, state: "output-denied", grammar: "hook" });
});

test("E12 legacy wire events render like native ones", async ({ page }) => {
  const errors = await openScenario(page, "legacy-tool");
  await sendMessage(page, "legacy please");
  const card = page.getByTestId("tool-card");
  await expect(card).toHaveAttribute("data-state", "output-available");
  await expect(page.getByTestId("tool-output")).toHaveText("8");
  await expect(page.locator("body")).toContainText("The answer is 8.");
  await waitForStatus(page, "ready");
  expect(errors).toEqual([]);
  await screenshot(page, "E12-legacy-wire");
  recordObservation("E12", { output: "8" });
});
