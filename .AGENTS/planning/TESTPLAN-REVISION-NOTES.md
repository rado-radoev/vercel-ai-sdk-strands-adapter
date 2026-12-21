# TEST-PLAN REVISION NOTES — architect rulings folded in

Author: Test Architect P2 (revision pass). Date: 2026-12-21.
Inputs: ARCH-REVIEW-TESTPLAN.md (T-1…T-14), ARCHITECTURE.md
(ADR-001…ADR-028, FF-1…FF-14), ARCH-REVIEW-SPEC.md (RC-1…RC-17),
revised SPEC.md (spot-checked §3.2/§3.5/§5.3/§5.5), user's
`lib/wire.ts` (F31–F33 shapes). TEST-PLAN.md grew 884 → 1,179 lines.

## T-by-T checklist (T id → sections changed)

| T | Applied in |
|---|---|
| T-1 dual-major legs | §0.4, §0.6, §1.1 (L2/L5 rows), §4.1 (oracle ×2 majors), §4.2 (Strands 1.29.0 + 1.19.0 legs), §4.3 (dual typecheck legs), §6.1 (ai6 primary E2E stack, ai7 build+oracle leg), PK5/PK6/PK10, G8/G23/G24/G25 |
| T-2 fixture expectations | F08 (progress → transient `strands-tool-progress` data chunks, attributed id / F08b unattributed + `unattributed-tool-progress`), F14 (`abort` + `finish{interrupted}`), F15 (`finish{interrupted}` + approval part states), F20 (no `reset-step`; draft step closes `step-finished{error}`; text concatenates; warning pending Q-TP1), F21 (`strands-redaction` data event + `output-redacted`; streamed text retained **and** accumulated text `[redacted]` — both asserted), F26b (`strands-response` data part, no fabricated text). F10b stands (registry-or-data, ADR-010) |
| T-3 legacy fixtures F31–F33 | §2.2 rows F31/F32/F33 + §2.4 normative sketches (input frames from `lib/wire.ts` shapes, canonical sequences, chunk expectations, oracle outcomes); §1.2 layout (`legacy-wire.ts`), §1.3 coverage row (95/95/95/90); §2.1 `legacy-wire` fixture source |
| T-4 canonical passthrough F34 | §2.2 row F34 + §2.4 sketch (non-gapless input sequences → re-stamped gapless; missing-`sequence` frame → `raw` + `unknown-envelope`; legacy-shaped frame → legacy routing); TC-S10 unit leg; A29/A30 adversarial legs |
| T-5 approval-resume execution | New §3.7 series TC-R01…R05 (AgentCore stateless execute, in-process no-`invokeTool` → `AdapterConfigurationError`, with-`invokeTool` executes once with history input, denied → no execution, forged id → inert + `history-repaired`); TC-H04 (`interruptResponses` payload); E11 approval E2E + mock `approval` scenario (§6.1) |
| T-6 redaction accumulation | TC-D01…D03 (§3.7, `accumulateMessage` replaceContent targeting); F21 final-message assertion; property P11 (accumulated text never contains redacted span when `replaceContent` provided) |
| T-7 transcript/payload goldens | TC-H18 (byte-exact ADR-013 transcript for 3-turn history incl. system-skip + empty-skip), TC-H25 (sessionful new-turn-only), TC-H26 (`promptMirror:'transcript'` canonical mode + `'latest'` leg), TC-H23 (`runtimeUserId` server-derived plumbing, client-supplied ignored) |
| T-8 NDJSON tolerance | TC-E11 (NDJSON content-type + sniff variant → frames parsed), TC-E12 (SSE unaffected regression), A27 amended (JSON error body → NDJSON frame → masked error) |
| T-9 HTTP cases | TC-H08 (10 MB default asserted = `10_000_000`, configured-cap 413, 2 MB success leg), TC-H09/H10 (200 + masked `error` chunk, no ARN/stack/status in client text, `onError` detail), TC-H22 stands (GET 204) |
| T-10 history cases | TC-M02 (system join `"\n\n"`), TC-M04 (URL document → `AdapterInputError`) + TC-M23 (data-URL PDF success), TC-M11/M12 stand + TC-M21/M22 frontier cases (kept on continuation / dropped + `history-repaired` without), TC-M13 split → TC-M13a (latest blank → error) / TC-M13b (historical blank → drop + `history-repaired`) |
| T-11 properties | P4 amended (terminal = `finish` XOR `error` XOR `abort`+`finish{interrupted}`, both oracles), P9 added (canonical JSON round-trip except `raw`), P10 added (sequence gaplessness after drop/synthesize transforms), P11 added (T-6 redaction property) |
| T-12 warning alignment | §1.4 (full RC-7 25-code registry listed; every warning assertion renamed — see reconciliation list below); G27 added (FF-10 grep cross-check: SPEC+TEST-PLAN named warnings ⊆ `AdapterWarningCode`, exact command `npm run check:warnings`) |
| T-13 packaging | PK5 → Node 22/24 × ai 6/7 matrix, PK6 → consumer typecheck both majors, PK9 → `./strands-sdk` import succeeds type-only + `agentSource` non-Agent → `AdapterConfigurationError` (+ structural fake works; AWS-peer error leg), PK1 → RC-17 exact `files` array asserted verbatim + pack expansion match |
| T-14 E2E alignment | §6.1 mock scenario selection = `metadata.scenario` primary + keyword fallback, `?scenario=` forwarding; E11 added (approval flow); E7 split E7a (Stop → client-disconnect teardown) / E7b (`server-cancel` → `finishReason:'interrupted'` reaches `onFinish` probe); E12 added (legacy-wire agent, ADR-007 proof); E10 amended to ADR-020 (200 + masked error chunk) |

## RC-driven reconciliations beyond the T list (task item 2 sweep)

- **RC-2/ADR-023 tool-result files:** §2.3 mapping rule made definite
  (descriptor array, never split into `file` chunks); TC-T23 + TC-M24 added.
- **RC-3 `providerExecuted`:** F04/§2.3 note, TC-S09 (dialect sets `true`),
  TC-T22 (chunk-rule matrix `event ?? (toolName ∉ clientTools)`), F31 chunks.
- **RC-4 no fabricated approval input:** F15 input flow made explicit
  (input available from assembled block); F15b added (no-input interrupt →
  `data-strands-interrupt` fallback).
- **RC-5 redaction reaches final message:** F21 + TC-D01…D03 + P11 (T-6).
- **RC-6 block-only text emitted:** F18c amended (synthesized start/delta/end,
  no warning).
- **RC-7 registry:** every warning name in the plan renamed to the 25-code
  registry — `duplicate-start`→`duplicate-block-start`,
  `end-without-start`→`block-not-open`, `output-without-input`→`block-not-open`,
  `duplicate-tool-terminal`→`event-after-terminal`,
  `tool-open-at-step-end`→`incomplete-tool-call-dropped`,
  `unknown-strands-event`/`unwrapped-model-event`→`unknown-event`,
  `tool-progress-unattributed`→`unattributed-tool-progress`,
  `assembled-mismatch`→`assembled-text-mismatch`,
  `data-part-dropped`/`source-part-dropped`→`unsupported-part-dropped`,
  `tooluse-stop-without-tools`→`incomplete-tool-call-dropped`,
  `message-stop-without-start`→`block-not-open`,
  `duplicate-tool-call-id`→`duplicate-block-start`,
  `empty-tool-call-id`→guard-reject `unknown-event`,
  `data-name-unnamespaced`→`data-name-invalid` (TC-T15 rewritten to ADR-025
  sanitization), `raw-dropped`→ingress warning only (TC-T16).
  Registry codes with no prior assertion gained one: `text-truncated`
  (F12/F14/TC-T12, absence asserted in TC-T04), `source-deduped` (F09),
  `tool-input-unparseable` (TC-T07/A01), `tool-input-truncated` (A02),
  `unsupported-media-dropped` (TC-T21), `data-name-reserved` (TC-T15/A25).
  Codes with no registry home were removed, not renamed:
  `invalid-tool-name` (A20 forwards verbatim, no warning),
  `citation-url-scheme` (A26 asserts verbatim + no-fetch instead).
- **RC-8/ADR-025 dash-form data names:** F11 (`strands.metrics`→`metrics`),
  TC-W01 (`a-seen`/`b-seen`), TC-T15, A25 (reserved = unregistered
  `strands-*` per SPEC §3.2).
- **RC-10 inbound strictness:** TC-M04/M05/M13a/M13b/M21/M22 (T-10);
  outbound mirror TC-T21.
- **RC-11 transcript format:** TC-H18/H26 byte goldens (T-7).
- **RC-12 discrimination + NDJSON:** TC-S10, F34, TC-E11/E12, A29/A30.
- **RC-13 unknown JSON → data part:** F26b (T-2).
- **RC-14 GET 204 + runtimeUserId:** TC-H22 stands; TC-H23 added.
- **RC-15 repair + id collisions:** TC-T08 (synthesize start only,
  `toolName` from event else `"unknown"`, `block-not-open`), §4.1 item 8
  (dual-major oracle proof + pre-written drop fallback), TC-I03 (suffix +
  `id-collision` + LIFO routing per revised SPEC §5.5).
- **RC-16 real sequences:** TC-T19, TC-W11 (transforms observe real
  sequences), P10, F34 re-sequencing.
- **RC-17 packaging + mock:** PK1 exact `files` array; §6.1 mock scenario
  selection (T-14).
- **ADR-020 channel policy sweep:** TC-H15 (text/plain → shorthand terminal;
  invalid UTF-8 → masked error), TC-H19 (`buildPayload` throw → 200 +
  masked error chunk, not 500 — the hook runs inside the source after
  commit), TC-H13 (pre-aborted → teardown, zero chunk frames), E10.
- **ADR-021 abort sweep:** F14, P4, TC-H12 (disconnect = teardown only),
  TC-H24 (server-detected → abort + finish interrupted), E7a/E7b, A23.
- **StopReason ruling:** §4.2.6 (`limitStructuredOutputAttempts` →
  `finish{error}`, `interrupt` → `interrupted`, approval-pause terminal
  removed).
- **TC-W10 ruled:** no runtime freeze; test deep-freezes inputs and asserts
  adapter stages never mutate.
- **Preliminary outputs:** F08 no longer uses them; TC-T25 added for the
  canonical-event preliminary mapping (arch-review table requirement).
- **TC-T24 pull-counter** added (arch review cited it; plan previously had
  only TC-P14/TC-H16) — FF-12 now maps to TC-T24 + TC-P14 + TC-H16.

## Counts (before → after)

| Surface | Before | After |
|---|---|---|
| Fixtures | F01–F30 (30) | F01–F34 (34) + variants F08b, F10b, F15b, F18b, F18c, F26b, F32b |
| Unit/integration cases (TC rows) | 125 | **152** — S:10, M:25, T:25, P:14, E:12, N:7, X:8, W:11, I:6, R:5, D:3, H:26 |
| Properties | P1–P8 (8) | P1–P11 (11) |
| Adversarial | A01–A28 (28) | A01–A31 (31) |
| E2E scenarios | E1–E10 (10) | E1–E12 (12; E7 has legs a/b) |
| Packaging gates | PK1–PK16 (16) | PK1–PK16 (16; PK5/PK6/PK9/PK10/PK15 restructured) |
| QA gates | G1–G26 (26) | G1–G28 (28; G27 FF-10 warning grep, G28 FF sweep) |
| ES coverage | ES-01…40 → gates | ES-01…40 → gates (ES-02/ES-17 as amended by ADR-001) + FF-1…FF-14 → gates index, swept by G28 |

New cases added: TC-S09, TC-S10, TC-M13b (split), TC-M21, TC-M22, TC-M23,
TC-M24, TC-T21…T25, TC-E11, TC-E12, TC-W11, TC-R01…R05, TC-D01…D03,
TC-H23…H26, P9, P10, P11, A29, A30, A31, E11, E12.

## Consistency searches run (all clean after fixes)

1. `reset-step` — remaining hits are all negations ("no `reset-step`").
2. `502` — remaining hits are all "no 502 path" (ADR-020).
3. `preliminary` — only TC-T25 (canonical-event mapping) + F08 ruling text.
4. Dot-form data names (`strands.`, `a.seen`, `.metrics`) — zero hits.
5. Stale warning names (21 pre-registry names incl. `unknown-strands-event`,
   `end-without-start`, `duplicate-start`, `tooluse-stop-without-tools`,
   `redaction-after-stream`, `unknown-upstream-event`, `file-too-large`) —
   zero hits.
6. Warning audit: every `` warning `<code>` `` in the plan is one of the
   RC-7 25 (23 distinct codes via that pattern; `json-lossy-conversion`
   asserted in A12, `text-truncated` in F12/F14/TC-T12).
7. `P1-conditional` / `SPEC picks` / `SPEC fixes` / "whichever shape" —
   zero live hits (only the §0.7/§10 statements that none remain).
8. `ai@^7`-only / `^7.0.0 only` — zero hits; all oracle/smoke references
   dual-major.
9. Count references (`F01–F30`, `E1–E10`, `G1–G26`, `P1–P8`) — zero hits;
   all updated to F01–F34 / E1–E12 / G1–G28 / P1–P11.
10. `finishReason:'tool-calls'` for approval pause, stringified-JSON text
    (F26b), `499`, pre-stream `500` for hook throws — zero hits.
11. Cross-reference integrity (script): every `TC-*` id referenced is
    defined (152 defined rows, no duplicate definitions); every F/A/E/G/
    PK/P reference resolves (F10b defined inline in F10 row); ES-01…40 all
    referenced; FF-1…14 all referenced.
12. `1 MiB` — remaining hits are the tool-input cap (SPEC §5.4 default,
    correct) and TC-H08's historical note; body cap is 10 MB throughout.

One self-inflicted defect was caught and fixed during the sweep: the
TC-H23 row was mangled by a sequential edit (its tail appended to TC-H26);
restored and re-verified by the cross-reference script.

## Open questions filed

Two amendments could not be applied as written because the warning codes
they require do not exist in the closed RC-7 registry. Filed in
`.AGENTS/planning/QUESTIONS-FOR-ARCHITECT.md` (not improvised):

- **Q-TP1** — F20/TC-S07 retry-restream warning code (T-2 requires a
  warning assertion; SPEC §5.3 names none). Assertions marked pending;
  G27 allowlists until ruled.
- **Q-TP2** — TC-S08 input-redaction warning code (SPEC §5.3 says
  "warning only"; registry has only `output-redacted`). Same handling.

Everything else in T-1…T-14 and RC-1…RC-17 is applied. QA may execute
once the manager verifies the diff (per ARCH-REVIEW-TESTPLAN clearance);
Q-TP1/Q-TP2 block only their two warning assertions.

## Spot-review fix pass (ARCH-SPOTREVIEW-RC123 §4 items 6–10)

Author: Test Architect P2 (final fix pass). Date: 2026-12-21.
Inputs: ARCH-SPOTREVIEW-RC123.md §3 (ADR-029 semantics) and §4 items
6–10, F1.1–F1.6 / F2.1–F2.3 / F3.1 fix texts. All five items applied;
nothing was impossible, so no new QUESTIONS-FOR-ARCHITECT.md entries
were filed. Q-TP1/Q-TP2 are answered by ADR-029 (the manager marks
them answered in QUESTIONS-FOR-ARCHITECT.md per the spot-review).

| Item | Applied in |
|---|---|
| 6. `model-retry-restream` | F20 row (warning asserted exactly once, `eventType:"step-finished"`); TC-S07 rewritten with the content-emitting failed attempt + exactly-once assertion; **new TC-S07b** (content-free retry → warning list exactly `[]`, ADR-029 emission condition) |
| 7. `input-redacted` | TC-S08 rewritten: `input-redacted` exactly once; no data event (no canonical `data`, no `data-strands-redaction` chunk); marker-string input proves the warning message embeds no redacted/replacement content; stream byte-identical to no-redaction control |
| 8. Registry → 27 codes | §1.4 list: `input-redacted` inserted adjacent to `output-redacted`, `model-retry-restream` adjacent to `text-truncated` (ADR-029 ordering); §0.7, §1.4, §8.3 updated to "27-code registry (RC-7 as amended by ADR-029)"; G27 rewritten — `check:warnings` passes with no allowlist entries for either code; header status + §10 risk 2 rewritten as resolved; §8.3 kickback updated |
| 9. F1.6/F1.4/F1.3 + F1.1/F1.2 | TC-R02 rewritten to the F1.6 channel (source-level `run-error` carrying `AdapterConfigurationError` before any canonical content event; agent spy at 0 / no unpaired seed; handler leg HTTP 200 + masked `error` chunk, never 500). TC-R03 gained the **F1.4 emission leg** (canonical `tool-output-available` after `run-started`, before forwarded agent events; chunk present; oracle final part `output-available` with `output:"8"`) — TC-R03 previously covered execution-with-port + seeding only, so the emission leg was missing and is now added; TC-R01 already covered AgentCore-side emission. **New TC-R06** (F1.3: `invokeTool` rejection → `status:"error"` tool-result appended + emitted, loop continues, no `run-error`). **New TC-R07** (F1.2 unconditional re-key to history `toolCallId` + `toJSON()` wire conversion; F1.1 `recordDirectToolCall:false` spy assertion). **New TC-R08** (F1.3 exact-name guard: normalized-match-only tool → rejection → error result, execution spy at 0). F15 cross-reference updated TC-R01…R08 |
| 10. Descriptor + locking tests | §2.3 rule text updated: F2.1 single-json wrap exception, F2.2 exact-key recognition definition, F2.3 file descriptor carries `url?`+`data?` both. **New TC-M25** (F2.1 collision: descriptor-shaped array + `[]` → one-element json descriptor wrap; empty content `[]` → `[]`; exact round-trip all legs). **New TC-M26** (F2.2 negatives: extra key ×2, non-string `data`, non-string `text` → JSON value, no fabricated blocks). TC-T22 rewritten as the F3.1 locking matrix (legs a–h): resolution computed once at start-chunk emission, reused on the available chunk; leg (e) start explicit `false` + available explicit `true` → **both chunks `false`**; legs (g)/(h) available-only resolution. TC-T08 gained the F3.3 clause (synthesized start chunk `providerExecuted = toolName ∉ clientTools`) as part of the same resolution family |

## Counts (before → after this pass)

| Surface | Before | After |
|---|---|---|
| Warning registry | 25 codes (RC-7) | **27 codes** (ADR-029: +`input-redacted`, +`model-retry-restream`) |
| Unit/integration cases (TC rows) | 152 | **158** — S:11 (+TC-S07b), M:27 (+TC-M25, TC-M26), T:25, P:14, E:12, N:7, X:8, W:11, I:6, R:8 (+TC-R06…R08), D:3, H:26 |
| Fixtures / Properties / Adversarial / E2E / PK / Gates | F01–F34 / P1–P11 / A01–A31 / E1–E12 / PK1–PK16 / G1–G28 | unchanged (F20 expectations amended in place; G27 text amended in place) |

## Grep verification (all clean)

1. `25-code` / `25 codes` in TEST-PLAN.md — **zero hits** (3 hits of
   `27-code` remain: §0.7, §1.4, §8.3).
2. `Q-TP1`/`Q-TP2` — remaining mentions are all "answered by ADR-029"
   (header status, G27, §10 risk 2); `pending architect`,
   `assertion pending`, `pending codes`, `marked pending` — zero hits.
   No allowlist covers either code (G27 asserts this explicitly).
3. TC id integrity (script): **158 defined rows, zero duplicate
   definitions**; every `TC-*` reference (including expanded ranges
   such as TC-R01…R08) resolves to a definition; stale range
   `TC-R01…R05` — zero hits.
4. Registry audit (script): §1.4 parenthetical lists exactly **27
   codes**; `input-redacted` immediately follows `output-redacted`,
   `model-retry-restream` immediately follows `text-truncated`;
   every `` warning `<code>` `` assertion in the plan is in the list.
5. Assertion presence (regex): F20 → `model-retry-restream`; TC-S07 →
   exactly once; TC-S07b → warning list exactly `[]`; TC-S08 →
   `input-redacted` exactly once; TC-R02 → `run-error` +
   `AdapterConfigurationError`; TC-R03 → F1.4 emission leg; TC-R06 →
   `status:"error"`; TC-T22 → both chunks `false` locking leg. All
   present.
6. New-id presence: TC-S07b (3 occurrences), TC-R06 (2), TC-R07 (1),
   TC-R08 (1), TC-M25 (2), TC-M26 (2) — each defined exactly once.

The historical "25-code" references in the earlier sections of this
notes file describe the pre-ADR-029 state and are superseded by this
section; TEST-PLAN.md itself carries zero remnants.
