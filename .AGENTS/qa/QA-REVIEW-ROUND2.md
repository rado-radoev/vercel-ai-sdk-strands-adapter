# QA Re-Review Round 2 — `strands-ai-sdk-adapter@0.1.0`

**Reviewer:** QA Re-Review Engineer (combined re-review, lean finish)
**Tree under review:** branch `fix/integration` @ `72be50b` (B0–B7 merged)
**Date:** 2026-12-21
**Method:** independent re-verification — clean checkout, gate bite-proofs,
hand-written probes against the public API, README-only consumer build,
browser E2E. Engineer claims were treated as hypotheses, not evidence.

## Verdict: **SHIP**

No blocker or major defect found. Two minor findings and one process note
below; none blocks delivery. Every round-1 blocker/major class was
re-probed directly and is fixed. The re-review bar from
`ARCH-QA-TRIAGE.md` is met:

| Bar item | Result |
|---|---|
| Gates G1–G28 from clean checkout | **28/28** (details §1) |
| AC-01…AC-35 | **35/35 PASS** (details §2) |
| QA2 repros V1–V8 as regression tests | Present, passing, and independently re-probed (§3) |
| Round-4 five named tests | Present and passing; grep-verified (§3) |
| Consumer build from README alone | Passes: tsc 0, `next build` 0, 15/15 HTTP legs (§4) |
| E2E | **14/14**, observations inspected (§5) |

---

## 1. Gates G1–G28 (clean checkout)

Setup: `git clone --branch fix/integration` → `npm ci` (exit 0) →
`npm run clean-verify` → **exit 0** ("verify exit 0 from fresh clone" @
72be50b). The verify chain covers G1–G23 + G27; the remaining gates and
all bite-proofs were run by hand in the same checkout.

| Gate | Evidence (command → result) |
|---|---|
| G1 format | clean-verify chain exit 0 |
| G2 lint | exit 0; **bite-proofs**: nested-ternary probe file → eslint exit 1 (`no-nested-ternary`); `.then` probe → exit 1 (`no-restricted-syntax`, `promise/prefer-await-to-then`); probes deleted |
| G3 compiler | `npx tsc --version` → `7.1.2` |
| G4 typecheck | clean-verify exit 0; `grep -rn 'node:' src/core` → 0 hits |
| G5 libcheck | **bite**: appended `export declare const qaBroken: QaNonexistentType;` to `dist/core/warnings.d.ts` → `check:libcheck` exit 1 (`TS2304`, "diagnostics in this package's declarations"); restored → exit 0 |
| G6 type tests | clean-verify exit 0 |
| G7 unit/contract/integration | `npm run test:coverage` full run: **90 files, 1,580 tests, all pass** |
| G8 oracle dual-major | `fixture-oracle.test.ts` (98) + `oracle.test.ts` (56) = 154 pass; 48 legs/major (41 canonical + 7 programmatic) |
| G9 properties | P1–P11 present and green (properties suites in targeted runs; P3 byte-split, P4 pairing, P7 abort totality observed) |
| G10 coverage | exit 0; thresholds read from config: 90/90/90/85 global, 100% all four for `src/core/translator/**`, `src/agentcore/sse.ts`, `src/strands/guards.ts` — **not lowered** vs TEST-PLAN; istanbul run deterministic this round |
| G11 build | deleted `dist/index.d.ts` → build regenerates; stale `dist/.tsbuildinfo` planted → build still regenerates (build cleans dist first) |
| G12 no `any` | grep over `dist/**/*.d.ts`: 1 hit, the word "anything" in a comment — 0 real `any` |
| G13 TS-only | 0 `.py` files; `grep -ri python src README.md` → only the scope-disclaimer line |
| G14 assertion style | `toMatchSnapshot\|toMatchInlineSnapshot` in src → 0 |
| G15 lint disables | 37 `eslint-disable` in src, **all** carry `-- reason`; spot-checked reasons are specific (SPEC citations) |
| G16 file sizes | lint `max-lines` (300 counted) green; exemptions are test files + `src/test-utils` only; largest shipped files ≤300 counted lines |
| G17 exhaustiveness | **bite**: added `QaProbeEvent` variant → `tsc` exit 2, 4 errors (chunk-emitter handler map, accumulate `never`, event-guards validator map, +1); reverted → exit 0 |
| G18 package shape | `check:package` in clean-verify exit 0 (publint --strict + attw esm-only) |
| G19 API surface | `check:api` exit 0; changesets present for surface changes (`b5-strands-sdk-factory`, `adr048-event-restamped`, `b7-api-surface`, …). One golden warning noted as Minor-2 |
| G20 docs | **bite**: appended undocumented `export const qaUndocumentedExport` to `src/core/index.ts` → `check:docs` exit 4 ("does not have any documentation") despite `disableSources: true`; restored → exit 0. README sync green in clean-verify |
| G21 pack | PK1/PK2/PK15 pass: tarball **399,879 B** (≤500 KB), unpacked 1,901,272 B / 469 files (≤2 MB), no `.py`/`.AGENTS`/`examples`/`e2e`/`scripts`/test/fixture entries; my pack sha256 `06b3c52f…121129` |
| G22 examples | `check:examples` in clean-verify exit 0 (incl. README snippet sync) |
| G23 smoke matrix | clean-verify: node22/ai6 legs PASS (PK11 terminator, PK16 require(esm) documented ESM-only failure, PK6 strict consumer typecheck); full matrix green per clean-verify OK |
| G24 E2E | my run: **14/14** (§5) |
| G25 Strands legs | `contract.test.ts` (1.29.0) + `contract-v119.test.ts` (1.19.0): 9/9 pass; `npm view @strands-agents/sdk version` → `1.29.0` = pinned, no drift |
| G26 evidence bundle | B7 bundle complete (numbered logs 01–29, ff-checklist, tarball.sha256, manifest) but cut at `43352ca`; HEAD is `72be50b`. This report re-verifies `72be50b` end-to-end — see Process note |
| G27 warnings | 31 codes, snapshot == registry, zero pending; **bite**: added registry code without `warnings:update` → exit 1 ("registry and etc/warning-codes.json disagree"); restored → exit 0 |
| G28 FF sweep | B7 checklist rows re-verified independently: FF-1 lint, FF-2 smoke bare-core, FF-3 oracle runs, FF-4 my G17 bite, FF-5 my G2 bites, FF-6 check:api, FF-7 smoke matrix, FF-8 my E2E, FF-9 my coverage run, FF-10 my G27 bite, FF-11/12 suite, FF-13 my contract run + npm view, FF-14 tarball sha256 |

## 2. Acceptance criteria AC-01…AC-35

Each criterion below cites evidence I produced or re-ran, not engineer
test counts alone (suite evidence is named where the criterion is
inherently suite-shaped).

- **AC-01 PASS** — fixture-oracle + oracle suites 154/154 on both majors;
  consumer oracle legs (§4) terminate clean.
- **AC-02 PASS** — chunk probes show single leading `start`, balanced
  steps, terminal `finish` with reason; oracle legs enforce schema.
- **AC-03 PASS** — V2 probe: delta-without-start repair preserves
  `providerExecuted:false` for a client tool; D10 probe: duplicate
  settled id drops, first output kept (see Minor-1 on warning code).
- **AC-04 PASS** — consumer check: `x-vercel-ai-ui-message-stream: v1`,
  body ends `data: [DONE]`, GET → 204, PUT → 405; E2E drives the real
  `DefaultChatTransport`.
- **AC-05 PASS** — QA3-D1 probe: error chunk, no `finish`, partial text
  retained, blocks closed (`text-end` before terminal in ADR-050 probe).
- **AC-06 PASS** — V1/V1b probes: abort during hanging pull settles
  aborted <1.2 s, upstream `return()` runs, no error chunk; P7 abort
  totality property green.
- **AC-07 PASS** — 36 fixtures replay green (fixtures + fixture-oracle);
  meta provenance explicit (F04/F15: recorded from real SDK 1.29.0 Agent
  + scripted Model, canonical hand-checked, reviewer notes present).
- **AC-08 PASS** — V4b probe: deltas + stop + modelMessageEvent without
  `contentBlockEvent` → exactly one `text-start`, text `"Hello"` once.
- **AC-09 PASS** — P2 split-invariance property green; cap probe:
  >1 MiB fragments + small assembled input → `tool-input-error`, no
  resurrection (QA1-D13 fixed).
- **AC-10 PASS** — b2 regressions green (signature-split, block-only
  legs); fixtures F02/F03 oracle-clean.
- **AC-11 PASS** — consumer approval legs: approve → `output-available`
  `"8"` + final answer; deny → `output-denied`; D8 probe: approval
  input is the tracked real input, `reason.input` never reaches the
  wire (approval chunk carries ids only); composed-approval suite green.
- **AC-12 PASS** — structured-output fixtures in fixture-oracle green.
- **AC-13 PASS** — HTTP probes: duplicate `toolCallId` history → 400
  `invalid-input` with issues; blank latest user turn → 400.
- **AC-14 PASS** — P9/P10 properties green (JSON round-trip, gapless
  sequences after transforms).
- **AC-15 PASS** — P1 round-trip property green; descriptor tests green.
- **AC-16 PASS** — D21 oracle leg: signature survives via
  `resultProviderMetadata` fallback with call-side precedence.
- **AC-17 PASS** — V8 probe: `__proto__`/`toString`/`constructor` stop
  reasons → `"other"` (string), no crash, no fabricated media types.
- **AC-18 PASS** — stop-reason + usage suites green (b2 regressions:
  usage omission/counting legs).
- **AC-19 PASS** — coverage scopes at 100% branch for translator + SSE
  parser enforced and green; 31-code registry gate green.
- **AC-20 PASS** — zero oracle-rejected chunks across 154 oracle legs
  incl. repaired-input fixtures.
- **AC-21 PASS** — transforms suite green; V7 probes (tail delivered,
  cancel propagates); V2 providerExecuted locking correct.
- **AC-22 PASS** — P3 property: F24 fixture parses identically at every
  byte offset; random chunkings preserve frames.
- **AC-23 PASS** — D11 probe: circular JSON tool output →
  `tool-output-error`, stream finishes, no run-level error; D2 probes:
  wire masked, observer cause chain carries ECONNREFUSED (both shipped
  HTTP transport and custom-transport raw throw).
- **AC-24 PASS** — backpressure/pull-bound tests green (TC-T24/P7 in
  suite); V7 cancel probe settles upstream.
- **AC-25 PASS** — transports suite green; ARN probes: missing/malformed
  ARN → `AdapterConfigurationError` (code `configuration`), never raw
  TypeError.
- **AC-26 PASS** — session-id property suite green; my probes: lone
  surrogates `\uD800`/`\uDE00`/`\uFFFD` derive distinct ids,
  deterministic, shape `^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$`.
- **AC-27 PASS** — normalize suites green; V5b strict two-frame probe
  settles without hang; E12 legacy-wire E2E green.
- **AC-28 PASS** — retry legs in transports/source suites green
  (pre-first-event only, retryable set).
- **AC-29 PASS** — payload suite green (v1 shape, prompt-only bytes,
  sessionful slice).
- **AC-30 PASS** — clean-verify exit 0 from fresh clone; my G2
  bite-proofs confirm probe files fail as designed.
- **AC-31 PASS** — smoke matrix green in clean-verify (Node 22.14.0 +
  24.22.1 × ai 6/7); consumer build on ai@6 (§4); bare `./strands-sdk`
  import without SDK installed covered by smoke PK9 legs.
- **AC-32 PASS** — contract legs 9/9 (1.29.0 + 1.19.0, real Agent +
  fake Model).
- **AC-33 PASS** — E2E 14/14 with artifacts (§5); live AWS labelled
  not-verified (out of scope).
- **AC-34 PASS** — examples typecheck/build in clean-verify; README
  snippets diff-clean (sync gate); README-alone consumer proof (§4).
- **AC-35 PASS** — 0 `.py`; 0 `node:` imports under `src/core`; PK15
  zero runtime dependencies; tarball contents + size recorded (G21).

## 3. Round-1 repros and round-4 tests

**QA2 V1–V8** — each exists as named regression tests (driver-abort,
transforms V7 legs, b2-regressions, tool-tracker QA1 P3, handler
TC-H09/ADR-050, source consumer-cancel) and each was re-probed by hand
against the built package:

| Repro | My probe result |
|---|---|
| V1 abort-during-pull hang | settles aborted promptly; upstream `return()` runs |
| V2 repair `providerExecuted` | `false` preserved for client tool |
| V3b lookahead text loss | `"AB"` retained before throw |
| V4b `"HelloHello"` | single start, text once |
| V5b barrier pump hang | strict two-frame settles, no hang |
| V6 `onFinish` previous answer | empty assistant message, no replay |
| V7 transform tail loss | tail delivered; cancel propagates |
| V8 prototype keys | all → `"other"` |

Additional round-1 blockers re-probed: QA1-D7 empty upstream →
`run-error`/`upstream-protocol`; QA1-D10 duplicate id dropped;
QA1-D11 circular output → tool-error channel; QA1-D13 cap binds
assembled input; QA2-D8 approval input integrity; QA3-D1 partial text
retained; QA3-D2 observer cause + masked wire.

**Round-4 five tests** — all present and passing (targeted run: 317
tests across the nine relevant files, exit 0): ADR-048 restamp tests in
`transition.test.ts` (assert `event-restamped`, absence of
`unknown-event`); ADR-049 `abort.test.ts` three-level teardown +
timer-parked abandonment; pump-close consumer-cancel test in
`source.test.ts`; ADR-050 provenance units (both `AbortSignal.any`
races) + handler timeout test + oracle legs; D21 `resultProviderMetadata`
round-trip in `oracle.test.ts`. Grep: `event-restamped` emits only from
`restampEvent`'s two sites in `transition.ts`; `restampSequences` and
the AgentCore normalizer emit nothing (verified by grep + code read).

## 4. Consumer re-run (QA3 bar)

Built a fresh Next.js 16 app using **only code blocks extracted
mechanically from README.md** (route, transport, page, MessageParts,
ToolCard — `examples/` never opened for app code), tarball-installed
(`strands-ai-sdk-adapter-0.1.0.tgz`, sha256 `06b3c52f…`), ai@6.0.351 +
@ai-sdk/react@3 (the user's majors):

- `tsc --noEmit` → exit 0; `next build` (Turbopack) → exit 0.
- Against the mock AgentCore over HTTP, oracle-verified with
  `readUIMessageStream({terminateOnError:true})`: **15/15 legs pass** —
  text turn (final text "Hello from the mock agent."), approval
  requested → approve → `output-available` `"8"` + final answer, deny →
  `output-denied`, mid-stream error (partial text on wire, masked error
  chunk, no finish), GET 204 / PUT 405.
- README install section is honest: tarball-first, npm publish pending,
  AWS SDK peer instruction present, factory-form `agentSource`
  documented with migration note.

## 5. E2E

`npm run test:e2e` on the merged tree: **14/14 passed** (33 s).
`e2e-observations.json` inspected: E1 shows 4 incremental DOM states
(≥3 required) with first-token timing; E7a disconnect latency 391 ms
(<1 s); E7b finishReason `other` (ai@6 subset-safe interrupted per
ADR-032 probe — expected on the user's major); E11 approved output
`"8"`; E11b `output-denied`; E6/E10 masked with upstream "boom" absent.
Screenshots present for all scenarios.

## 6. Merged-tree scrutiny (manager's B6+B7 resolutions)

- **chat-types.ts**: merge is correct — B7 doc comments on every option,
  B6 transforms factory widening in the type, `@internal` on
  `InferUIMessageMetadata`. Runtime factory-form transforms work through
  the handler (transforms suite + consumer build). See Minor-2.
- **typedoc `disableSources: true`**: docs gate still bites (G20
  bite-proof above: undocumented export fails with exit 4). The setting
  only drops source links, which need a public repo URL that does not
  exist yet.
- **README link targets**: snippet-sync gate green; my mechanical
  extraction found all 16 regions and the assembled app builds.
- **B7 defect fixes spot-probed**: wire tool-result unwrap ✓
  (`tool-output-available`, no `raw`), session-id injectivity ✓, ARN
  validation ✓ (typed configuration errors), empty `toolCallId` flows
  through with valid chunks ✓.

## 7. Findings

**Minor-1 — warning code for settled-id re-start via `tool-input-available`.**
ADR-040.3 specifies `duplicate-block-start` for translator re-start of a
settled id. The start-event path emits it (shipped QA1 P3 test asserts
it), but a re-start arriving as `tool-input-available` warns
`event-after-terminal` instead. Behavior is correct in both paths (call
dropped, first output kept, no second client-visible part — verified by
chunk dump). Warning-semantics nuance only; recommend aligning the
available path to `duplicate-block-start` or amending ADR-040.3's
wording. Repro: canonical `available(dup) → output(dup) →
available(dup) → output(dup)` yields warnings
`repair-synthesized-start, event-after-terminal, event-after-terminal`.

**Minor-2 — `InferUIMessageMetadata` is `@internal` but public-facing.**
It is referenced by the public `RouteHandlerOptions.messageMetadata`
type and exported from `./ai-sdk`; api-extractor records an
`ae-internal-missing-underscore` warning in the golden. Consumers can
use the option via inference, but naming the type requires importing an
`@internal` symbol that TypeDoc hides (`excludeInternal`). Recommend
the architect either promote it to `@public` or rename with the
underscore convention. No runtime impact.

**Process note — evidence bundle freshness.** The B7 bundle
(`.AGENTS/qa/evidence/2026-12-21-43352ca/`) predates the B6+B7 merge
commits. TEST-PLAN §8.4 voids a bundle when code changes after it; the
merge touched goldens, docs, and chat-types comments. This report
re-verifies HEAD `72be50b` completely, but the manager should re-cut
the bundle (or attach this report) at the handover commit so G26's
letter holds.

**Not verified (by design):** live AWS AgentCore/Bedrock (needs the
user's account; first real-runtime test is documented in the README
quickstart — run `examples/nextjs-agentcore` with `AGENTCORE_MODE=sdk`
against a deployed runtime); npm registry publish (user's account;
tarball install is v1).

## 8. Conclusion

Round-1 QA was right to kick this back; the fix loop was equally right
to take all 92 findings seriously. On independent re-verification the
merged tree meets every element of the re-review bar: gates honest and
green from a clean checkout, all 35 acceptance criteria pass, every
round-1 repro is fixed and regression-tested, the README alone carries
a consumer to a working app, and the browser E2E is green with real
observations. **SHIP**, with Minor-1/Minor-2 as follow-ups for the
architect's discretion and the evidence bundle re-cut at handover.
