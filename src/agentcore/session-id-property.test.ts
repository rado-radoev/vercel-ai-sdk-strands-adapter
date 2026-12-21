/**
 * Property P8 (TEST-PLAN §3.6): session-id derivation. For random
 * unicode chat ids (length 0..400), `deriveSessionId` always matches
 * the AgentCore session-id pattern, is deterministic, and distinct
 * inputs do not collide across the generated sample.
 *
 * Fixed seeds (gate G9 evidence): P8 = 20261228, 500 runs per leg.
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { assertValidSessionId, deriveSessionId } from "./payload-session.js";

const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$/;

function isWellFormedString(value: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
}

const chatIdArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 400 }),
  fc.constantFrom(
    "",
    "a",
    "__proto__",
    "chat with spaces/slashes\\and.dots",
    "\uD83D",
    "\uDE00",
    "😀".repeat(100),
    "e\u0301".repeat(150),
    "x".repeat(400),
    "日本語チャット",
    "-leading-dash",
    "_leading_underscore",
  ),
  fc
    .array(fc.constantFrom("a", "Z", "0", "-", "_", " ", "/", "é", "😀", "\uD83D"), {
      maxLength: 400,
    })
    .map((chars) => chars.join("")),
);

describe("P8: session-id derivation", () => {
  it("P8: derived ids always match the AgentCore pattern and are deterministic", async () => {
    await fc.assert(
      fc.property(chatIdArb, (chatId) => {
        const derived = deriveSessionId(chatId);
        expect(derived).toMatch(SESSION_ID_PATTERN);
        expect(derived.length).toBeGreaterThanOrEqual(33);
        expect(derived.length).toBeLessThanOrEqual(256);
        expect(deriveSessionId(chatId)).toBe(derived);
        expect(() => {
          assertValidSessionId(derived);
        }).not.toThrow();
      }),
      { seed: 20261228, numRuns: 500 },
    );
  });

  it("P8: distinct chat ids do not collide across the generated sample", async () => {
    // Well-formed strings only: lone-surrogate inputs collide
    // deterministically today (see the skipped regression below), so
    // the hash-bounded collision assertion runs over the well-formed
    // sample while the defect is tracked separately.
    const wellFormedChatIdArb = chatIdArb.filter(isWellFormedString);
    await fc.assert(
      fc.property(
        fc.uniqueArray(wellFormedChatIdArb, { minLength: 2, maxLength: 40 }),
        (chatIds) => {
          const derived = chatIds.map((chatId) => deriveSessionId(chatId));
          expect(new Set(derived).size).toBe(chatIds.length);
          for (const id of derived) {
            expect(id).toMatch(SESSION_ID_PATTERN);
          }
        },
      ),
      { seed: 20261228, numRuns: 500 },
    );
  });

  // Regression (found by P8 shrinking, seed 20261228; fixed in B7 by
  // hashing UTF-16 code units): distinct chat ids
  // that differ only in lone-surrogate code units derive the SAME
  // session id. Minimal counterexample: "\uD83D" vs "\uDE00" (also
  // "\uD83D" vs "\uFFFD"). Mechanism: `fnv1a64Hex` hashes
  // `TextEncoder` output, and TextEncoder replaces every lone
  // surrogate with U+FFFD, so the hash input is lossy; the sanitized
  // prefix also maps each lone surrogate to "-", so both halves of
  // the derived id coincide. Two such chats would share one AgentCore
  // runtime session. Fix belongs in `payload-session.ts` (hash the
  // UTF-16 code units, or reject/replace lone surrogates before
  // encoding).
  it("P8 regression: lone-surrogate chat ids derive distinct session ids", () => {
    expect(deriveSessionId("\uD83D")).not.toBe(deriveSessionId("\uDE00"));
    expect(deriveSessionId("\uD83D")).not.toBe(deriveSessionId("\uFFFD"));
    expect(deriveSessionId("a\uD83Db")).not.toBe(deriveSessionId("a\uDE00b"));
  });
});
