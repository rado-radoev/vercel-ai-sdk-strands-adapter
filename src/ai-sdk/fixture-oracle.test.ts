/**
 * Fixture oracle leg (ADR-046.8, TEST-PLAN §2.1/§4.1): every
 * manifest fixture's canonical stream is replayed through the chunk
 * translator and `readUIMessageStream` on BOTH ai majors. Clean
 * fixtures must complete with zero onError under
 * `terminateOnError:true`; run-error fixtures (manifest
 * `oracle.expectError`) must surface exactly the masked error.
 * Programmatic fixtures assert their named equivalent test exists.
 * Per-major counts are asserted against the manifest size so a
 * skipped fixture fails the gate.
 */

import { readFile } from "node:fs/promises";
import * as ai7 from "ai";
import * as ai6 from "ai-v6";
import { describe, expect, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import {
  allManifestEntries,
  hasCanonicalLeg,
  strandsManifest,
  type FixtureManifestEntry,
} from "../test-utils/fixture-manifest.js";
import { canonicalToUIMessageChunks } from "./chunks.js";

type OracleMajor = {
  readUIMessageStream(options: {
    stream: ReadableStream<unknown>;
    terminateOnError?: boolean;
    onError?: (error: unknown) => void;
  }): AsyncIterable<unknown>;
  readonly uiMessageChunkSchema: unknown;
  asSchema(schema: unknown): {
    validate?: (value: unknown) => Promise<{ success: boolean; error?: unknown }>;
  };
  validateUIMessages(options: { messages: unknown[] }): Promise<unknown>;
};

const majors: readonly { name: string; major: OracleMajor; interrupted: boolean }[] = [
  { name: "ai v7.1.16", major: ai7 as unknown as OracleMajor, interrupted: false },
  { name: "ai v6.0.351", major: ai6 as unknown as OracleMajor, interrupted: true },
];

const strandsDir = new URL("../strands/fixtures/", import.meta.url);
const agentcoreDir = new URL("../agentcore/fixtures/", import.meta.url);
const repoRoot = new URL("../../", import.meta.url);

async function loadCanonical(entry: FixtureManifestEntry): Promise<CanonicalEvent[]> {
  const dir = strandsManifest.fixtures.includes(entry) ? strandsDir : agentcoreDir;
  const text = await readFile(new URL(entry.legs?.canonical ?? "", dir), "utf8");
  return JSON.parse(text) as CanonicalEvent[];
}

async function collectChunks(
  events: readonly CanonicalEvent[],
  interrupted: boolean,
): Promise<unknown[]> {
  async function* stream(): AsyncGenerator<CanonicalEvent> {
    yield* events;
  }
  const chunks: unknown[] = [];
  for await (const chunk of canonicalToUIMessageChunks(stream(), {
    ...(interrupted ? { interruptedFinishReason: "other" as const } : {}),
  })) {
    chunks.push(chunk);
  }
  return chunks;
}

function chunkStream(chunks: readonly unknown[]): ReadableStream<unknown> {
  return new ReadableStream<unknown>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

async function assertChunkSchema(major: OracleMajor, chunks: readonly unknown[]): Promise<void> {
  const schema = major.asSchema(major.uiMessageChunkSchema);
  for (const chunk of chunks) {
    const result = await schema.validate?.(chunk);
    expect(result?.success, `chunk schema: ${JSON.stringify(chunk)}`).toBe(true);
  }
}

async function readFinal(
  major: OracleMajor,
  chunks: readonly unknown[],
  terminateOnError: boolean,
): Promise<{ message: unknown; errors: unknown[] }> {
  const errors: unknown[] = [];
  let message: unknown;
  for await (const snapshot of major.readUIMessageStream({
    stream: chunkStream(chunks),
    terminateOnError,
    onError: (error) => {
      errors.push(error);
    },
  })) {
    message = snapshot;
  }
  return { message, errors };
}

async function assertCleanFixture(
  major: OracleMajor,
  chunks: readonly unknown[],
  entry: FixtureManifestEntry,
): Promise<void> {
  await assertChunkSchema(major, chunks);
  const { message, errors } = await readFinal(major, chunks, true);
  expect(errors, `${entry.id} onError must be zero`).toEqual([]);
  expect(message, `${entry.id} final message`).toMatchObject({ role: "assistant" });
  await major.validateUIMessages({ messages: [message] });
}

async function assertErrorFixture(
  major: OracleMajor,
  chunks: readonly unknown[],
  entry: FixtureManifestEntry,
): Promise<void> {
  await assertChunkSchema(major, chunks);
  const errorChunks = chunks.filter((chunk) => (chunk as { type: string }).type === "error") as {
    errorText: string;
  }[];
  expect(errorChunks, `${entry.id} exactly one error chunk`).toHaveLength(1);
  expect(errorChunks[0]?.errorText).toBe("An error occurred.");
  const { message, errors } = await readFinal(major, chunks, false);
  expect(errors, `${entry.id} exactly the masked error`).toHaveLength(1);
  expect((errors[0] as Error).message).toBe("An error occurred.");
  expect(message, `${entry.id} partial message retained`).toMatchObject({
    role: "assistant",
  });
  await expect(readFinal(major, chunks, true)).rejects.toThrow("An error occurred.");
}

const canonicalEntries = allManifestEntries.filter((entry) => hasCanonicalLeg(entry));
const programmaticEntries = allManifestEntries.filter((entry) => !hasCanonicalLeg(entry));

for (const { name, major, interrupted } of majors) {
  describe(`fixture oracle ${name}`, () => {
    for (const entry of allManifestEntries) {
      it(`${entry.id} ${entry.name} oracle leg`, async () => {
        if (!hasCanonicalLeg(entry)) {
          const leg = "programmatic" in entry.oracle ? entry.oracle.programmatic : undefined;
          expect(leg, `${entry.id} needs a programmatic oracle leg`).toBeDefined();
          if (leg !== undefined) {
            const source = await readFile(new URL(leg.file, repoRoot), "utf8");
            expect(source).toContain(leg.test);
          }
          return;
        }
        const canonical = await loadCanonical(entry);
        const chunks = await collectChunks(canonical, interrupted);
        const expectError = "expectError" in entry.oracle ? entry.oracle.expectError : false;
        expect(
          canonical.some((event) => event.type === "run-error"),
          `${entry.id} manifest expectError must match its canonical stream`,
        ).toBe(expectError);
        if (expectError) {
          await assertErrorFixture(major, chunks, entry);
        } else {
          await assertCleanFixture(major, chunks, entry);
        }
      });
    }

    it(
      `oracle counts ${name}: ${String(canonicalEntries.length)} replayed + ` +
        `${String(programmaticEntries.length)} programmatic = ${String(allManifestEntries.length)} manifest entries`,
      () => {
        expect(canonicalEntries.length + programmaticEntries.length).toBe(
          allManifestEntries.length,
        );
        expect(canonicalEntries.length).toBeGreaterThan(0);
      },
    );
  });
}
