import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "@playwright/test";

export const MOCK_PORT = process.env["E2E_MOCK_PORT"] ?? "18080";
export const MOCK_URL = `http://localhost:${MOCK_PORT}`;

export type MockLogEntry = {
  readonly kind: "request" | "disconnect" | "complete";
  readonly at: string;
  readonly scenario: string;
  readonly sessionId?: string;
  readonly afterMs?: number;
  readonly payload?: unknown;
};

export async function resetMock(): Promise<void> {
  await fetch(`${MOCK_URL}/__reset`, { method: "POST" });
}

export async function mockLog(): Promise<MockLogEntry[]> {
  const response = await fetch(`${MOCK_URL}/__log`);
  const body = (await response.json()) as { entries: MockLogEntry[] };
  return body.entries;
}

export async function mockRequests(): Promise<MockLogEntry[]> {
  const entries = await mockLog();
  return entries.filter((entry) => entry.kind === "request");
}

export function payloadMessages(entry: MockLogEntry): unknown[] {
  const payload = entry.payload as { messages?: unknown } | undefined;
  return Array.isArray(payload?.messages) ? payload.messages : [];
}

export function payloadField(entry: MockLogEntry, field: string): unknown {
  const payload = entry.payload as Record<string, unknown> | undefined;
  return payload?.[field];
}

/** Collects distinct rendered text states until the stream settles. */
export async function observeTextStates(
  page: Page,
  selector: string,
  isSettled: () => Promise<boolean>,
): Promise<string[]> {
  const states: string[] = [];
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const text = await page
      .locator(selector)
      .first()
      .textContent()
      .catch(() => null);
    if (text !== null && text !== "" && states.at(-1) !== text) {
      states.push(text);
    }
    if (await isSettled()) {
      break;
    }
    await page.waitForTimeout(20);
  }
  return states;
}

export async function chatStatus(page: Page): Promise<string> {
  return (await page.getByTestId("chat-status").textContent()) ?? "";
}

export async function waitForStatus(page: Page, status: string): Promise<void> {
  await page.waitForFunction(
    (expected) => document.querySelector('[data-testid="chat-status"]')?.textContent === expected,
    status,
    { timeout: 20_000 },
  );
}

/** Assistant-message text parts only (user messages render text parts too). */
export function assistantText(page: Page) {
  return page.locator('[data-role="assistant"] [data-testid="text-part"]');
}

export async function sendMessage(page: Page, text: string): Promise<void> {
  await page.getByTestId("chat-input").fill(text);
  await page.getByTestId("send-button").click();
}

export type Observation = {
  readonly scenario: string;
  readonly facts: Record<string, unknown>;
};

const observations: Observation[] = [];

export function recordObservation(scenario: string, facts: Record<string, unknown>): void {
  observations.push({ scenario, facts });
}

export function writeObservations(artifactsDir: string): void {
  writeFileSync(
    join(artifactsDir, "e2e-observations.json"),
    `${JSON.stringify({ observations }, null, 2)}\n`,
    "utf8",
  );
}

export async function writeMockLog(artifactsDir: string): Promise<void> {
  const entries = await mockLog();
  writeFileSync(
    join(artifactsDir, "e2e-mock-log.json"),
    `${JSON.stringify({ entries }, null, 2)}\n`,
    "utf8",
  );
}

export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}
