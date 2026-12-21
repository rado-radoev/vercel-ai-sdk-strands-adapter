# ARCH-REVIEW-TESTPLAN — Architect review of TEST-PLAN.md

Reviewer: Software Architect. Date: 2026-12-21. Inputs: TEST-PLAN.md
(884 lines), SPEC.md as ruled in ARCH-REVIEW-SPEC.md, R1–R5,
ARCHITECTURE.md ADRs.

## Verdict: **APPROVE-WITH-CHANGES**

The plan genuinely protects the architecture: bite-proofs prove the
gates can fail, the oracle bar is applied universally, fixtures assert
exact chunk sequences (snapshots banned), and adversarial cases target
the real protocol seams. It was written before the SPEC landed, so
its P1-conditional items now have rulings; the amendments below fold
those rulings in and close four coverage gaps (legacy dialect,
dual-major legs, approval-resume execution, redaction accumulation).
Overall test volume (30 fixtures, 125 cases, 8 properties, 28
adversarial, 10 E2E) is proportionate for a two-SDK protocol adapter;
the apparent overlap between TC-T pure-transition cases and fixtures
is intentional (unit isolation + integration proof) and is not
over-testing.

**Clearance:** QA may execute the plan once T-1…T-14 are applied.
No second architect pass required; the manager verifies the diff.

## Rulings on decisions the plan assumed (architectural)

| Plan assumption | Ruling |
|---|---|
| `reset-step` primary expectation (F20, F21) | **Rejected** — v7-only chunk; unavailable under ADR-001 subset. The plan's pre-written fallbacks become primary: draft text closes as its own step (F20); redaction = data event + accumulated-message replacement (F21, ADR-024). |
| Approval finish `tool-calls` (F15) | **Rejected** — SPEC stands: `finish{interrupted}` (run paused awaiting human, not awaiting client tool results). F15 amends. |
| Tool progress as preliminary `tool-output-available` (F08) | **Rejected** — SPEC stands: transient `strands-tool-progress` data chunks (progress data is arbitrary, not output-shaped). F08 amends. Preliminary-output mapping is still tested via a canonical-event unit case (add TC-T case). |
| Pre-stream transport failure → HTTP 502 (TC-H09/H10) | **Rejected** — ADR-020: handler commits `200` before the source runs; failure surfaces as masked `error` chunk. TC-H09/H10 amend; TC-H21 (response resolves while transport blocked) stands and is consistent with this. |
| Body cap default 1 MiB (TC-H08) | **Rejected** — SPEC 10 MB stands. TC-H08 amends (cap behavior tested at configured cap + default asserted = 10_000_000). |
| Unsupported media → `AdapterInputError` (TC-M05) | **Ratified** for inbound conversion (ADR-010/028); SPEC amended (RC-10). Outbound degradation remains drop+warn (TC-T cases). |
| Blank user text → error (TC-M13) | **Ratified with split**: blank latest turn → error; blank historical → drop+warn. TC-M13 splits into two cases. |
| Unpaired toolUse → error (TC-M11) | **Ratified with frontier distinction** (ADR-028): non-final unpaired → error; frontier incomplete → kept/dropped per continuation classification. Add frontier cases. |
| `abort` chunk, no `finish` (F14) | **Rejected** — ADR-021: `abort` + `finish{interrupted}`. F14 amends; oracle legs prove acceptance on v6+v7. |
| F26b unknown JSON → stringified text | **Rejected** — ADR-020/RC-13: `strands-response` data part + warning; no fabricated text. F26b amends. |
| Tool-output file descriptors (§2.3) | **Ratified** — adopted into SPEC via RC-2. |
| Output-without-input repair (TC-T08) | **Ratified as modified** by RC-15: synthesize `tool-input-start` only (never input); oracle proof obligation with drop fallback. |
| Transform immutability (TC-W10) | **Ruled**: no runtime freeze (hot path); readonly types + documented shared references; TC-W10 asserts adapter stages never mutate (deep-freeze inputs in the test). |
| generateId collision (TC-I03) | **Ruled** (RC-15): suffix + `id-collision` warning. |
| StopReason mapping list (§4.2.6) | **Amend**: add `limitStructuredOutputAttempts → finish{error}`; interrupt → `interrupted` (no separate approval-pause terminal). |
| `ai@^7` smoke matrix (§0.6, PK5, §6.1) | **Rejected** — dual-major per ADR-001 (T-1). |

## Required amendments

**T-1 — Dual-major legs everywhere (§0.6, G23, PK5, §6.1, §5.3).**
Oracle + typecheck legs run on `ai@6.0.351` and `ai@7.1.16`.
Consumer smoke matrix: Node 22/24 × ai 6/7. E2E example primary
stack = `ai@^6` + `@ai-sdk/react@^3` (the user's actual stack);
ai7 leg = build + oracle only. Strands contract legs: 1.29.0 +
1.19.0 pinned, latest-1.x drift report (G25 amended).

**T-2 — Fixture expectation updates.** F08 (progress → data chunks,
transient), F14 (abort + finish interrupted), F15 (finish
interrupted; approval part states), F20 (no reset-step; step closes,
text concatenates, warning asserted), F21 (data event + final
accumulated text `[redacted]`; streamed text retained — assert both),
F26b (data part, no text). F10b stands as written (ADR-010).

**T-3 — New fixtures F31–F33 (legacy WireEvent dialect).** Recorded
from the user's actual wire shapes: F31 text+tool WireEvent stream
(`tool-input-delta` fragments → `tool-call` authoritative), F32
citation+usage+done, F33 error mid-stream. Each asserts canonical
events + chunks + oracle message. Add `legacy-wire.ts` to §1.3
coverage table (95% line / 90% branch).

**T-4 — New fixture F34 (canonical passthrough).** Agent yields
canonical-event JSON frames; assert re-sequencing, validation
(`isCanonicalEvent` base-field requirement), and oracle outcome.
Include a malformed canonical frame (missing `sequence`) → legacy/raw
routing assertion (RC-12 discrimination).

**T-5 — Approval-resume execution tests (new TC series or extend
TC-I).** (a) AgentCore stateless resume: payload carries
`interruptResponses`; mock entrypoint direct-executes and continues —
assert tool result in final message. (b) In-process stateless
without `invokeTool` → `AdapterConfigurationError`. (c) In-process
stateless with `invokeTool` (fake) → executed once with history
input, result seeded, run completes. (d) Denied approval → error
result, no execution. (e) Forged approvalId (no matching interrupt)
→ inert (no execution; warning/error per SPEC). E2E: add **E11**
approval flow (mock approval scenario: request renders, approve,
tool executes, final answer renders).

**T-6 — Redaction accumulation test.** Unit: `accumulateMessage`
with `outputRedaction` replaces block text; integration: F21 final
message assertion (T-2). Add property: accumulated message text
never contains redacted span when `replaceContent` provided.

**T-7 — Transcript + payload goldens.** TC-H18 amended: prompt-only
body equals the ADR-013 transcript bytes for a 3-turn history
(incl. system-skip and empty-skip cases). Add sessionful-mode
payload case (new turn only) and `promptMirror:"transcript"`
canonical-mode case. Add `runtimeUserId` plumbing case (SDK
transport receives server-derived id; client-supplied id ignored).

**T-8 — NDJSON tolerance case (TC-E series).** NDJSON body (bare
JSON lines) → frames parsed; SSE body unaffected. Add content-type
variant.

**T-9 — HTTP cases amended.** TC-H08 (10 MB default), TC-H09/H10
(200 + masked error chunk + `onError` detail; assert no ARN/stack in
client-visible text), TC-H22 stands (GET 204, RC-14).

**T-10 — History cases amended.** TC-M02 (system join `"\n\n"` per
SPEC), TC-M04 (URL document → `AdapterInputError` under inbound
error default), TC-M11/M12 stand + frontier cases added, TC-M13
split (latest vs historical blank).

**T-11 — Properties.** P4 amended: terminal family = `finish` XOR
`error` XOR (`abort` + `finish{interrupted}`); exactly one terminal
outcome. Add **P9**: canonical event JSON round-trip
(`JSON.parse(JSON.stringify(e))` deep-equals `e`, except `raw`).
Add **P10**: pipeline sequence gaplessness after transforms that
drop/synthesize (RC-16).

**T-12 — Warning-code alignment.** All warning assertions use the
RC-7 registry names (`unattributed-tool-progress`,
`assembled-text-mismatch`, `duplicate-block-start`, …). Add FF-10
grep cross-check (SPEC-named warnings ⊆ `AdapterWarningCode`) to
G-gates.

**T-13 — Packaging gates.** PK5 → dual-major matrix (T-1). PK9
amended: importing `./strands-sdk` without the SDK installed
succeeds (type-only); passing a non-Agent to `agentSource` throws
typed `AdapterConfigurationError`. PK1 allowlist per RC-17 exact
`files` array.

**T-14 — E2E alignment.** Mock scenario selection =
`metadata.scenario` primary, keyword fallback (RC-17); E-scenarios
set `metadata.scenario` via the example's `?scenario=` forwarding.
Add E11 (T-5). E7 abort: assert `finishReason:"interrupted"`
reaches `onFinish` (ADR-021).

## Gaps noted, no amendment required

- **Performance testing:** pull-counter tests (TC-T24, P7) are the
  right altitude for v1; no load testing required (attribute ranked
  last, ARCHITECTURE §2). Chunk-size/time-to-first-chunk assertions
  in E2E observations suffice.
- **Live AWS:** correctly excluded; mock fidelity (406, session
  header) is the right substitute. The evidence bundle must label
  live AgentCore "not verified" (already required).
- **Snapshot ban for streams** is correct and stands; the plan's
  explicit-sequence assertions are the architecture's FF-3.

## Over/under-testing assessment

- **Under-tested before amendments:** legacy dialect, dual-major,
  approval execution, redaction accumulation, NDJSON, transcript
  bytes — all closed by T-1…T-14.
- **Over-tested:** nothing material. The adversarial A-series (28
  cases) maps 1:1 to named protocol seams in R1/R2/R3; trimming it
  would weaken FF-3. TC-T/fixture overlap is deliberate isolation
  vs integration coverage.

*End of ARCH-REVIEW-TESTPLAN.*
