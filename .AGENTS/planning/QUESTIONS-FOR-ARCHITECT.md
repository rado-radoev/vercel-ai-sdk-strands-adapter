# QUESTIONS FOR THE ARCHITECT

Routed via the manager per ARCHITECTURE.md §5. Each entry: question,
context, options, evidence, recommendation, blocking scope. Answers are
recorded as ADRs/rulings in ARCHITECTURE.md; the manager folds them into
SPEC/TEST-PLAN.

---

## Q-TP1 — Which warning code does retry-restream (F20) assert?

- **Asker:** Test Architect P2 (TEST-PLAN revision pass, 2026-12-21)
- **Question:** ARCH-REVIEW-TESTPLAN T-2 requires F20 to assert a warning
  ("step closes, text concatenates, warning asserted"), but no code in the
  RC-7 25-code registry covers retry-restream, and SPEC §5.3's retry path
  names no warning. Which code should F20/TC-S07 assert — or is no warning
  emitted on retry?
- **Context:** F20 retry-restream fixture + TC-S07 (Strands dialect retry
  transition). The draft step closes with canonical
  `step-finished{finishReason:'error'}`; streamed draft text is retained.
- **Options considered:**
  1. No warning on retry — T-2's "warning asserted" refers to asserting the
     canonical `step-finished{error}` signal; TEST-PLAN drops the warning
     assertion. (Registry stays closed at 25.)
  2. Reuse an existing code by analogy — candidates: `text-truncated`
     (draft block force-closed by the failed attempt — but SPEC §3.5 defines
     it as force-close by an abnormal *terminal*, and retry is not terminal),
     `assembled-text-mismatch` (no — no assembly disagreement occurs).
  3. Add a 26th registry code (e.g. `model-retry-restream`) via a
     superseding ruling on RC-7 — registry is public API and SPEC §3.5
     declares it closed for v1, so this needs an explicit ADR amendment.
- **Evidence:** RC-7 registry (ARCH-REVIEW-SPEC.md); SPEC §3.5 (registry
  closed for v1, FF-10 greps SPEC + TEST-PLAN); SPEC §5.3 Steps/retry
  paragraph (close blocks, `step-finished` error, new `step-started`
  attempt 2 — no warning named); ARCH-REVIEW-TESTPLAN T-2 F20 line.
- **Recommendation:** Option 1 if the retry signal is considered fully
  expressed by `step-finished{error}` + `attempt` (my lean — a warning
  would duplicate a first-class canonical signal); Option 3 only if you
  want consumers' `onWarning` hooks to observe non-retraction explicitly.
- **Blocking scope:** F20 + TC-S07 warning assertions only. The fixture's
  chunk/canonical expectations are complete and executable today; G27
  allowlists this pending assertion until ruled. Nothing else waits.

## Q-TP2 — Which warning code does input redaction emit?

- **Asker:** Test Architect P2 (TEST-PLAN revision pass, 2026-12-21)
- **Question:** SPEC §5.3 says `inputRedaction` → "warning only
  (history-side concern)", but the RC-7 registry defines only
  `output-redacted`. Which code does the input-redaction warning carry?
- **Context:** TC-S08 (Strands dialect redaction handling). Output
  redaction is fully specified (`strands-redaction` data event +
  `output-redacted` + accumulator repair, ADR-024); input redaction has a
  warning with no name.
- **Options considered:**
  1. Reuse `output-redacted` for both directions (one redaction code;
     message text distinguishes input vs output) — simplest, but the code
     name then misdescribes the input case in consumers' warning logs.
  2. Add `input-redacted` as a 26th code (symmetric with
     `output-redacted`; needs the same RC-7 amendment as Q-TP1 option 3 —
     the two could be ruled together).
  3. No warning — input redaction is history-side only and surfaces via
     the assembled message; SPEC §5.3's "warning only" is amended away.
     (Weakens P6 loud degradation for a guardrail action.)
- **Evidence:** SPEC §5.3 Redaction paragraph ("`inputRedaction` → warning
  only"); RC-7 registry (only `output-redacted`); SPEC §3.5 meanings list
  (defines `output-redacted` family behavior for output only);
  ARCH-REVIEW-TESTPLAN T-6 (covers output-redaction accumulation; silent
  on input).
- **Recommendation:** Option 2 if Q-TP1 also lands on a registry addition
  (one amendment, two codes); otherwise Option 1 with the message-text
  distinction documented in SPEC §3.5 meanings. Option 3 only if you rule
  input redaction out of the warning surface entirely.
- **Blocking scope:** TC-S08's warning-code assertion only (the test
  currently asserts exactly one warning is emitted and records the code
  once ruled). G27 allowlists this pending assertion until ruled.

---

## Answers (manager record, 2026-12-21)

- **Q-TP1 — ANSWERED by ADR-029:** add `model-retry-restream` (see ARCH-SPOTREVIEW-RC123 §3 for semantics + emission site).
- **Q-TP2 — ANSWERED by ADR-029:** add `input-redacted` (see ARCH-SPOTREVIEW-RC123 §3).

Integration round (ARCH-CONSULT-INTEGRATION, 2026-12-21) answers
are recorded inline on Q-E2-1, Q-E3-1…Q-E3-5, and Q-E4-1…Q-E4-4
below (R-INT-01…R-INT-11; ADR-032…ADR-037). Original questions are
preserved verbatim.

Consultation round 4 (ARCH-CONSULT-ROUND4, 2026-12-21) answers are
recorded inline on Q-B1-1…Q-B1-3 below (ADR-048…ADR-050), with
judgments on B1's two integration flags (barrier-pump composition,
D21 second leg) in the consult document.

---

## E1 implementation questions (2026-12-21)

### Q-E1-1: accumulateMessage tool-result placement

- **Status: ANSWERED — ADR-030** (ARCH-CONSULT-E1 Q-E1-1): inline placement rejected; `accumulateMessage` returns the canonical-history message sequence. SPEC §3.6/§4.2/§4.4/§7.2/§10.2 and TEST-PLAN TC-D01…D04 folded.

- **Question:** `accumulateMessage` returns a single assistant `CanonicalMessage`. Tool results
  currently accumulate as inline `tool-result` parts in stream order inside that message (the
  return shape leaves no separate tool message). E2's `canonicalToUIMessages` must therefore
  fold inline tool-result parts into tool parts by `toolCallId`. Is inline placement the
  intended canonical shape, or should `accumulateMessage` instead return the assistant message
  plus a separate tool message (signature change)?
- **Evidence:** SPEC §3.6 (single-message return; tool-result part exists in the part union);
  ADR-023 (result content mapping at the chunk edge).
- **Recommendation:** Keep inline placement (implemented); E2 folds by `toolCallId`. A separate
  tool message would complicate finish-hook persistence for no consumer benefit.
- **Blocking scope:** None for E1 (implemented as recommended). Blocks E2's history conversion
  design if ruled otherwise.

### Q-E1-2: ChunkEmitter intent contract

- **Status: ANSWERED — ADR-031** (ARCH-CONSULT-E1 Q-E1-2): seam accepted; `ChunkEmitter` returns `ChunkEmitterResult` (warnings as values), driver settles emitter throws as `run-error`, core owns `providerExecuted` locking. SPEC §5.5/§5.6 and TEST-PLAN TC-T15/T16/T26/T27 folded.

- **Question:** The translator's `ChunkEmitter<Output>` receives `TranslatorIntent` = the
  repaired `CanonicalEvent` with block/tool ids resolved to output ids (collision suffixes
  applied) and framing synthesized. E2's AI SDK chunk emitter therefore maps canonical intents
  to `UIMessageChunk`s and owns source dedup + tool-result content mapping (ADR-023). Confirm
  this is the intended seam (vs. a separate intent type distinct from `CanonicalEvent`).
- **Evidence:** SPEC §5.5 (transition core + emitter); §5.2/§5.3 repair rules.
- **Recommendation:** Confirm (implemented). Reusing the canonical union keeps one vocabulary
  (P3) and lets `driveTranslator` intents feed `accumulateMessage` directly.
- **Blocking scope:** None for E1. E2 builds on this contract.

### Q-E1-3: Unparseable accumulated tool input overrides authoritative input

- **Status: ANSWERED — ARCH-CONSULT-E1 Q-E1-3 (no new ADR; registry stays closed per ADR-029):** forward the authoritative input + `tool-input-unparseable`. Correction to the consult framing: this governs TC-T07 and A01, not TC-T08 (TC-T08 stands). SPEC §3.5/§5.4 and TEST-PLAN TC-T07a/b/c, A01a/b folded.

- **Question:** When streamed tool-input fragments fail to parse at `tool-input-available`, the
  core emits `tool-input-error` and discards the authoritative `event.input`. Alternative:
  forward the authoritative input with a `tool-input-unparseable` warning (fragments are
  advisory; the assembled block is authoritative per R2). Which behavior does the SPEC intend?
- **Evidence:** SPEC §5.3 (partial-JSON accumulation + reconciliation); R2 (authoritative input
  on the assembled ToolUseBlock; fragments are raw JSON text).
- **Recommendation:** Forward authoritative input + warning. The current error behavior treats
  a dialect-side fragment bug as a tool failure even though a valid input exists. Implemented
  behavior is the error path; flipping is a small change in `reconcileAvailable`.
- **Blocking scope:** TC-T08 expectation only; E2 dialect tests should not encode either
  behavior until ruled.

### Q-E2-1: RunOutcome.message → messages (fix commit #1 companion change)

- **Status: ANSWERED — R-INT-07 (ARCH-CONSULT-INTEGRATION §8):** rename ratified; `RunOutcome.messages` (plural) is the shape, the dual-shape shim is deleted, SPEC §2.1 amended.
- **Question:** ARCH-CONSULT-E1 Q-E1-1 changes `accumulateMessage` to return
  `{ messages, outcome }` but does not list `src/core/ports.ts`. `RunOutcome.message`
  (singular `CanonicalMessage`) cannot hold the history-form sequence, and
  `accumulateMessage` was its only writer. E2 replaced it with
  `messages?: readonly CanonicalMessage[]` (set by `accumulateMessage` to the same
  sequence it returns), applying ADR-030's rationale to the outcome shape. Confirm, or
  direct a revert to `message` = first assistant segment.
- **Evidence:** ARCH-CONSULT-E1 Q-E1-1 (signature + splitting rule; ports.ts not listed);
  SPEC §2.1 RunOutcome; ADR-030 rationale (single-message shape rejected).
- **Recommendation:** Confirm `messages` (implemented in fix commit #1).
- **Blocking scope:** None for E2. E3/E4 consume `RunOutcome` in route/onFinish wiring;
  a revert would be a small rename if ruled otherwise.

### Q-E4-1: ./testing exports beyond the SPEC §10.8 list

- **Status: ANSWERED — R-INT-11 Q-E4-1 (ARCH-CONSULT-INTEGRATION §12):** superset ratified as public API; SPEC §10.8 lists the full surface and every export appears in the `./testing` golden (oracle helpers keep lazy `ai` import).
- **Question:** E4's brief required fixture loaders, an oracle assertion helper
  (`readUIMessageStream` wrapper), deterministic id generators, a mock transport,
  and scripted Strands scenario builders in `./testing`, beyond the SPEC §10.8
  surface list. E4 implemented all of them as public exports of the subpath
  (`createCanonicalEventFactory`, `scriptedCanonicalSource`, `collect`,
  `deterministicGenerateId`, `createStrandsWireFactory`, `strandsScenarioEvents`,
  `mockAgentCoreTransport`, `parseCanonicalEventsFixture`, `readFinalUIMessage`,
  `assertValidUIMessageStream`, SSE fixture helpers). Ratify as public API, or
  direct a trim to the §10.8 list with the extras moved to `src/test-utils/`?
- **Evidence:** E4 brief scope item 1; SPEC §10.8; TEST-PLAN §2 fixture/oracle
  harness expectations. The mock AgentCore and the E2E suite consume these
  exports from the built package, so they must ship in `dist/testing/` either way.
- **Recommendation:** Ratify. The helpers are the package's own test harness;
  shipping them is what makes consumer-side testing (PK gates, oracle checks)
  practical.
- **Blocking scope:** None for E4. API Extractor golden for the subpath should
  be generated at integration once ratified.

### Q-E4-2: Mock AgentCore location

- **Status: ANSWERED — R-INT-11 Q-E4-2 (ARCH-CONSULT-INTEGRATION §12):** `examples/mock-agentcore/` confirmed as the standalone mock package; SPEC §11.1/§11.2 and TEST-PLAN §6 paths amended.
- **Question:** Three documents place the mock differently: SPEC §11.1 tree
  (`examples/nextjs-agentcore/mock-agentcore/`), TEST-PLAN (`e2e/mock-agentcore.ts`),
  E4 brief (`examples/mock-agentcore/` as its own example package). E4 built
  `examples/mock-agentcore/` (standalone package, own tests, imported by the E2E
  runner). Confirm, or direct a move?
- **Evidence:** E4 brief scope item 5; SPEC §11.1/§11.2; TEST-PLAN §6.
- **Recommendation:** Keep `examples/mock-agentcore/` — it is user-facing
  (local development without AWS) as well as E2E infrastructure, and a
  standalone package keeps its tests runnable without the browser harness.
- **Blocking scope:** None. A move would be mechanical.

### Q-E4-3: Wiring check:examples / check:readme into verify

- **Status: ANSWERED — R-INT-11 Q-E4-3 (ARCH-CONSULT-INTEGRATION §12):** `check:examples` added to `verify` (order `… build && check:api && test:smoke && check:examples`); `test:e2e` stays separate.
- **Question:** E4 wired `test:e2e` → `node e2e/run.mjs` and replaced the
  `check:examples` placeholder (which now includes the README snippet sync,
  PK13). Should `verify` gain `check:examples` (and should `test:e2e` stay
  separate)? E4 did not edit `verify` (brief limited script edits to
  `test:e2e` + `check:examples` entries).
- **Evidence:** TEST-PLAN PK13/PK14 gates; root `verify` currently excludes
  examples (E1 placeholder note).
- **Recommendation:** Add `check:examples` to `verify` at integration; keep
  `test:e2e` separate (browser download + multi-minute runtime).
- **Blocking scope:** Integration only.

### Q-E4-4: Prettier markdown embedded-formatting override

- **Status: ANSWERED — R-INT-11 Q-E4-4 (ARCH-CONSULT-INTEGRATION §12):** Prettier `*.md` override (`embeddedLanguageFormatting: "off"`) ratified; README is not excluded from Prettier.
- **Question:** Prettier's default markdown embedded formatting rewraps and
  dedents fenced TypeScript blocks, which fights the PK13 byte-sync between
  README snippets and example regions. E4 added a `.prettierrc.json` override
  (`*.md` → `embeddedLanguageFormatting: "off"`) so `format:check` and
  `check-readme` can both be green. Ratify, or prefer README exclusion from
  Prettier?
- **Evidence:** E4 verify run 2026-12-21: with embedded formatting on, 2 of 11
  blocks diverge after `prettier --write README.md`; with the override both
  gates pass.
- **Recommendation:** Ratify the override (prose still formatted; code blocks
  governed by the stricter sync check).
- **Blocking scope:** None.

### Q-E3-1: AgentCore Strands-dialect seam default wiring

- **Status: ANSWERED — R-INT-08 / ADR-037 (ARCH-CONSULT-INTEGRATION §9):** option (a) with the seam contract in core (`StrandsDialectPort`); root `agentCoreSource` pre-wires `strandsDialectTranslator`, `./agentcore` stays unwrapped and fails loudly on Strands frames without a translator.
- **Question:** Boundaries (FF-1) forbid `agentcore` importing the Strands
  dialect, so `agentCoreSource` accepts an injected
  `StrandsDialectTranslator` (`isEvent` + `translate`, mirroring E2's
  `strandsEventsToCanonical` signature, SPEC §5.2). Without a translator,
  Strands-shaped frames degrade to `raw` + `unknown-envelope`. Who wires
  E2's translator as the default for `./agentcore` consumers?
- **Options:** (a) Root composition wraps `agentCoreSource` with E2's
  translator as the default `strandsTranslator`; (b) amend boundaries to
  let `agentcore` import Strands guards only; (c) require explicit seam
  injection from every consumer.
- **Evidence:** SPEC §6.5/§6.6 assume Strands frames translate by default;
  FF-1 forbids the import; the seam type mirrors §5.2 exactly (verified
  2026-12-21 against `StrandsToCanonicalOptions`).
- **Recommendation:** (a) — root barrel composition; `./agentcore`
  subpath consumers who need Strands frames pass the translator from
  `./strands` explicitly (documented), root consumers get it by default.
- **Blocking scope:** Integration (root `src/index.ts` wiring).

### Q-E3-2: Legacy canonical block ids — SPEC §6.5.2 vs TEST-PLAN F31

- **Status: ANSWERED — R-INT-06 (ARCH-CONSULT-INTEGRATION §7):** SPEC wins (`text-0`/`reasoning-0`); TEST-PLAN F31 asserts core-minted chunk ids structurally instead of sketch literals; no code change.
- **Question:** SPEC §6.5.2 fixes legacy text/reasoning block ids at
  `text-0`/`reasoning-0` (switching closes the other); TEST-PLAN F31's
  literal expected chunk ids are `txt-1`/`txt-2`. E3 implemented SPEC.
  The oracle outcome is identical either way (the core translator
  suffixes re-opened ids), but F31's literal sequence will not match
  byte-for-byte.
- **Evidence:** SPEC §6.5.2 normative text; F31 sketch in TEST-PLAN §2.4;
  oracle legs green with SPEC ids (2026-12-21).
- **Recommendation:** Confirm SPEC wins; amend F31's literal ids to the
  SPEC ids (or assert oracle-level equality for F31).
- **Blocking scope:** F31 fixture expectation at integration/QA.

### Q-E3-3: TC-N07 (missing chatId) vs SPEC §6.3 (mint per run)

- **Status: ANSWERED — R-INT-09 Q-E3-3 (ARCH-CONSULT-INTEGRATION §10):** SPEC wins for stateless (per-run mint, TC-N07a) with a sessionful guard (missing chatId + no override → `AdapterConfigurationError` at run start, TC-N07b); SPEC §6.3 amended.
- **Question:** TC-N07 expects `AdapterConfigurationError` when no
  `chatId` is available for session derivation; SPEC §6.3 says mint a
  fresh id per run from `context.generateId()` in that case. E3 followed
  SPEC (`deriveSessionId(context.generateId())`).
- **Evidence:** SPEC §6.3 session-id derivation paragraph; TC-N07 row.
- **Recommendation:** Amend TC-N07 to the SPEC behavior (minted session id
  is 33–256 chars, differs per run), or rule TC-N07 wins and E3 changes
  `resolveSessionId`.
- **Blocking scope:** TC-N07 test expectation.

### Q-E3-4: Frontier-drop warning code — TC-M22 vs SPEC §4.3

- **Status: ANSWERED — R-INT-09 Q-E3-4 (ARCH-CONSULT-INTEGRATION §10; ADR-028 amendment):** split ratified — `input-streaming` → `incomplete-tool-call-dropped`, `input-available`/approval-state → `history-repaired`; SPEC §4.3 amended, TC-M22 stands.
- **Question:** SPEC §4.3 names `incomplete-tool-call-dropped` for
  frontier calls dropped on non-continuation turns; TC-M22 expects
  `history-repaired` for an `input-available` frontier call dropped on a
  fresh submit. E3 implemented: `input-streaming` frontier drops →
  `incomplete-tool-call-dropped`; `input-available`/approval-state drops
  → `history-repaired` (the call was complete, history is being
  repaired).
- **Evidence:** SPEC §4.3 frontier rules; TC-M22 row; warning registry
  carries both codes (ADR-029).
- **Recommendation:** Ratify the split (it matches both texts read
  together), or rule one code for all frontier drops.
- **Blocking scope:** TC-M22 / §4.3 warning assertions.

### Q-E3-5: `finish{interrupted}` rejected by ai@6 — ADR-021 vs ADR-001 (R1 evidence error)

- **Status: ANSWERED — R-INT-02 / ADR-032 (ARCH-CONSULT-INTEGRATION §3; amends ADR-021):** probe ratified (option a) — `finish{interrupted}` only where the installed major accepts it, else `finish{other}`; F14/F15/TC-H24 major-parameterized; R1's identical-`FinishReason` claim superseded by E-1 evidence.
- **Question:** R1 §2 claimed `FinishReason` is identical in v5/v6/v7
  including `"interrupted"`. Verified 2026-12-21 against the installed
  packages: **ai@6.0.351's `FinishReason` excludes `"interrupted"`**
  (`'stop'|'length'|'content-filter'|'tool-calls'|'error'|'other'`),
  its `uiMessageChunkSchema` rejects `finish{interrupted}`, and its
  `DefaultChatTransport` **throws** on the chunk ("Type validation
  failed"). ai@7.1.16 accepts it. ADR-021 mandates
  `finish{interrupted}` for server-detected cancellation and approval
  pauses (F14/F15); ADR-001 mandates emitting only the v6∩v7 subset
  (the user's app runs ai@^6). Unconditional `"interrupted"` breaks
  every v6 consumer on abort/pause; unconditional `"other"` loses
  ADR-021's honest terminal state on v7. (v6 `readUIMessageStream`
  tolerates the chunk — only schema-validating paths reject it, which
  is why ADR-021's oracle proof passed.)
- **What E3 shipped:** a one-time probe of the installed
  `uiMessageChunkSchema` (`src/ai-sdk/finish-reason-probe.ts`): emit
  `"interrupted"` only when the installed major accepts it, else
  `"other"`. Consumer override `interruptedFinishReason` pins it. The
  canonical/server-side outcome keeps `"interrupted"` on both majors
  (TC-H24 unaffected). Dual-major oracle + transport legs green
  2026-12-21 (v6 leg pins the probe's v6 resolution, `"other"`).
- **Options:** (a) ratify the probe (self-verifying emission, no
  consumer version option); (b) always emit `"other"` (amend ADR-021,
  F14, F15, TC-H24 chunk expectations); (c) always emit
  `"interrupted"` and drop v6 from the peer range (contradicts
  ADR-001's rationale — uninstallable in the user's app).
- **Recommendation:** (a). It preserves both ADRs' intent; the probe
  verifies against the consumer's actual install rather than sniffing
  versions, and degrades to the subset-safe value on any probe failure.
- **Blocking scope:** F14/F15 normative chunk sequences are now
  major-dependent (`"interrupted"` on v7, `"other"` on v6); TEST-PLAN
  §2.3/§4.1 wording should record the split. No code blocked.

---

## Q-B1-1 — Warning code for runId mismatch / sequence regression (QA2-D47)

- **Status: ANSWERED — ADR-048** (ARCH-CONSULT-ROUND4 Q-B1-1): add
  `event-restamped` as the 31st code; translator repair sites emit
  it; by-design re-stamping (normalizer adoption, `restampSequences`)
  never warns. SPEC §3.5 + snapshot + changeset in the follow-up
  commit.
- **Asker:** Fix Engineer F1 (Batch B1, 2026-12-21)
- **Question:** The translator now repairs foreign runIds and regressed
  sequences by restamping onto the run cursor (QA2-D47). No code in the
  ruled 30-code registry covers identity/sequence repair, so B1 emits
  `unknown-event`. Is that acceptable, or should a dedicated code
  (e.g. `event-restamped`) be ruled in?
- **Context:** `restampEvent` in `src/core/translator/transition.ts`;
  registry capped at 30 ruled codes (ADR-046), so B1 could not add a
  code unilaterally.
- **Options considered:**
  1. Keep `unknown-event` — semantics stretch ("unknown" vs "repaired")
     but no registry change.
  2. Rule a 31st code via superseding ADR; B1 swaps the emit site.
- **Recommendation:** Option 2 at next registry revision; `unknown-event`
  is misleading for consumers filtering warnings.
- **Blocking scope:** Non-blocking; B1 shipped with option 1.

## Q-B1-2 — Cleanup grace: macrotask vs microtask (ADR-039.3)

- **Status: ANSWERED — ADR-049** (ARCH-CONSULT-ROUND4 Q-B1-2):
  macrotask grace ratified; grace defined by progress class, not
  count; fixed microtask-count graces prohibited;
  `returnIteratorBounded` is the only bounded-cleanup mechanism
  (B4's `closePump` grace replaced with the shared primitive).
- **Asker:** Fix Engineer F1 (Batch B1, 2026-12-21)
- **Question:** ADR-039.3 specifies "abort promise plus a microtask
  grace" for `returnIteratorBounded`. B0 implemented two microtasks.
  B1 found a nested generator-return chain (driver → framing pump →
  transport destroy) needs more microtask turns than that, so consumer
  cancel abandoned a progressing teardown and transport destroy was
  not deterministic. B1 changed the grace to one macrotask turn
  (`setTimeout 0`): microtask-progressing cleanups always win; cleanups
  parked on timers/IO are still abandoned. Ratify, or restore microtask
  grace and accept non-deterministic destroy timing?
- **Evidence:** `src/next/handler.test.ts` "consumer cancel tears down
  without an error chunk" failed with `destroys() === 0` under
  two-microtask grace, passes under macrotask grace (fix/b1-core
  3d77c40). Abort settlement latency impact ~1ms, far under the
  QA2-D1 100ms probe bound.
- **Recommendation:** Ratify macrotask grace; amend ADR-039.3 wording
  to "a grace that lets an already-settling cleanup win".
- **Blocking scope:** Non-blocking; B1 shipped with macrotask grace.

## Q-B1-3 — Timeout abort provenance (ADR-039.5)

- **Status: ANSWERED — ADR-050** (ARCH-CONSULT-ROUND4 Q-B1-3):
  option 2 — timeout is server provenance via `TimeoutError` reason
  check in `resolveAbortProvenance`; abort chunk emitted with fixed
  reason `"The run exceeded its time limit."`; B4 handler timeout
  test flips back to expecting the abort chunk.
- **Asker:** Fix Engineer F1 (Batch B1, 2026-12-21)
- **Question:** ADR-039.5 defines provenance "signal" as "the run signal
  aborted". A server-side `timeoutMs` aborts the run signal, so B1
  classifies timeouts as signal-provenance and emits no `abort` chunk
  (finish + aborted outcome only). The pre-ruling handler test expected
  an `abort` chunk on timeout; B1 updated it to the ruling. Is
  timeout-as-signal intended, or should server-initiated timeouts be
  server-provenance (abort chunk emitted, client still connected)?
- **Context:** Client disconnect and timeout are indistinguishable from
  the composed run signal alone; distinguishing needs the handler (B4)
  to thread a provenance hint (e.g. abort reason inspection:
  `TimeoutError` reason → server). `isCausedByAbort` already treats
  `TimeoutError` specially, so a reason-based split is implementable.
- **Options considered:**
  1. Timeout = signal (current B1 behavior; literal ADR-039.5).
  2. Timeout = server via `TimeoutError` reason check in
     `resolveAbortProvenance`; B4 confirms handler timeout uses
     `AbortSignal.timeout` semantics end-to-end.
- **Recommendation:** Option 2 — on timeout the client is still
  connected and benefits from the explicit `abort` chunk; on disconnect
  nobody is listening either way.
- **Blocking scope:** Non-blocking for B1; B4 handler work should not
  finalize timeout UX until ruled.

## Q-B7-1 — Pack budget (PK2) vs emit fidelity (ES-05): interim resolution needs ratification

- **Status: ANSWERED — ADR-051** (ARCH-FINAL-REVIEW §1): option B
  refined — restore `.d.ts` prose + `.d.ts.map` via strip-script
  change (no two-pass build needed), `.js.map` stays excluded;
  budgets re-set to tarball ≤550,000 B / unpacked ≤2,600,000 B
  (measured projection 2,325,575 B unpacked); fidelity gate
  assertions added. Implemented in B8.

**Conflict.** ES-05/SPEC §1.3 require `declaration` + `declarationMap` + `sourceMap` and shipping `src` so maps resolve. PK2 (re-asserted by ADR-046.5) caps the tarball at 500 KB and unpacked at 2 MB. Measured on `fix/b7-gates` (codebase ≈ 994 KB of shipped src):

| Configuration | Unpacked | Tarball | Budget |
|---|---|---|---|
| Full fidelity (comments on, all maps, src, tsbuildinfo excluded) | ≈3.02 MB | ≈610 KB | ✗ |
| + `removeComments` (JS 596 KB, d.ts 174 KB, both map kinds, src) | 2.56 MB | 507 KB | ✗ |
| **Interim (shipped): `removeComments` + `!dist/**/*.js.map` + declaration maps + src** | **1,973,316 B** | **408,636 B** | ✓ |
| Two-pass build (d.ts comments kept, JS comments stripped, no js.map, d.ts.map + src) | ≈2.25 MB | ≈460 KB | ✗ unpacked |

**Update (final measured state, after the TypeDoc documentation pass grew `src` to 1,054,656 B).** The interim above measured 2,023,639 B unpacked — over budget. Final interim additionally excludes `dist/**/*.d.ts.map`: **389,413 B tarball, 1,855,682 B unpacked** (gate green with 144 KB headroom). Restore levels: unpacked budget ≥2.2 MB restores declaration maps (go-to-source into commented `src`); ≥2.5 MB additionally restores commented `.d.ts` via the two-pass build.

**Interim costs.** (1) Emitted `.d.ts` files carry no TSDoc comments, so IDE hover shows types without prose. (2) No declaration maps ship, so go-to-definition lands on the `.d.ts` rather than shipped `src` (which remains the commented reference; TypeDoc output is generated from `src` and unaffected). (3) No `.js.map` ships, so runtime stack traces resolve to compiled JS lines (readable, per-file emit) rather than TS lines.

**Options for ruling.**
- **A. Ratify interim** (budget wins; fidelity loss documented in SPEC §1.3 as a known tradeoff).
- **B. Raise PK2 unpacked budget to 2.5 MB** and switch to the two-pass build (d.ts comments restored; JS maps still excluded). Tarball stays ≤500 KB.
- **C. Raise budget to ≈3.2 MB** and restore full fidelity (comments on, js.map shipped).

B7 proceeded with the interim so `verify` is green from a clean checkout; the gate (`scripts/check-pack.mjs`) asserts the ruled 500 KB / 2 MB numbers and will follow whichever budget the ruling sets. Non-blocking for QA re-review if A is ratified or the budget is amended before sign-off.

## Q-B7-2 — Hook-based approval interrupts don't correlate to tool approvals

- **Status: ANSWERED — ADR-052** (ARCH-FINAL-REVIEW §2): correlate
  `hook:beforeToolCall:<toolUseId>:<name>` in v1 under ADR-038.5
  discipline; resume response splits by grammar (hook → bare
  boolean per SDK `defaultEvaluate`, tool → `{approved, reason?}`);
  entrypoint/mock accept both shapes; other hook interrupts stay
  generic. Fixture F15c + TC-S-HOOK1…5 in B8.

**Observation (B7 fixture re-recording, F15 probing).** Strands SDK 1.29 hook-based approvals emit interrupts named `hook:beforeToolCall:<id>:approval` (and `hook:beforeModelCall:approval`), which do not match the dialect's `^tool:` approval correlation. They surface as generic `interrupt-requested` canonical events, never `tool-approval-request`, so a hook-gated tool call cannot complete the useChat approval loop. The SDK's native tool-approval interrupts (`tool:<toolUseId>:approval`) correlate correctly.

**Question.** Should the dialect correlate hook approval interrupts to their tool call (the interrupt payload names the tool use), emitting `tool-approval-request` with the recorded input — or is generic interrupt surfacing the intended v1 behavior for hook approvals, documented as a limitation? B7 took no position; no fixture covers the hook-approval shape yet. Non-blocking for B7 gates; QA re-review should know the gap exists.
