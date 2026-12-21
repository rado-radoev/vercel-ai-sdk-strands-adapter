# ARCH-REVIEW-SPEC — Architect review of SPEC.md (2,729 lines) + DECISIONS.md

Reviewer: Software Architect. Date: 2026-12-21. Inputs: SPEC.md,
DECISIONS.md (65 items), R1–R5, TEST-PLAN.md, user's app (verified
directly). Rulings recorded as ADRs in ARCHITECTURE.md.

## Verdict: **APPROVE-WITH-CHANGES**

The SPEC is a strong, evidence-dense design. Its central deviations
from research defaults (dual-major peer range, legacy WireEvent
dialect, subset emission) are correct and well-justified by direct
evidence from the user's app. The required changes below are
localized: two semantic completions (stateless approval execution,
tool-result file round-trip), several precision fixes, and
reconciliations with TEST-PLAN.md. No structural redesign is needed.

**Engineering clearance:** engineering is cleared to start once
RC-1…RC-17 are folded into SPEC.md (and DECISIONS.md statuses
updated per ADR references) and the TEST-PLAN amendments in
ARCH-REVIEW-TESTPLAN.md are applied. A second full architect pass
is **not** required. The manager verifies the SPEC diff against
this list; the architect spot-reviews only the RC-1, RC-2, and RC-3
diffs. If folding any RC proves impossible as written, that RC
returns to the architect as a question (ARCHITECTURE.md §5) — it is
not resolved unilaterally.

## Q-A1…Q-A15 rulings (summary; full text in ARCHITECTURE.md ADRs)

| Q | Ruling | ADR |
|---|---|---|
| Q-A1 peer range | **Accept** `^6.0.0 \|\| ^7.0.0`, subset emission, dual-major CI. ES-17/ES-02 amended. Evidence: user's `ai@^6.0.289` verified; R1 §10–11 wire/subset identity. R5's ^7-only is overturned on direct evidence (R5 §8.1 asked for confirmation; confirmation failed). | ADR-001 |
| Q-A2 build | **Accept** per-file `tsc` emit. | ADR-004 |
| Q-A3 AG-UI/transport | **Accept** exclusion of both from v1. | ADR-006 |
| Q-A4 legacy WireEvent | **Accept** support, with conditions (isolation, field-based discrimination, fixtures from her shapes, migration docs). Evidence verified: 12-type union exact match; server yields `{data: WireEvent}`. | ADR-007 |
| Q-A5 approvals depth | **Accept with modification**: full depth, plus stateless execution completion (entrypoint direct-tool execution; optional `invokeTool` port in-process; fail-fast otherwise). | ADR-008 |
| Q-A6 client tools | **Accept with modification**: continuation loop is v1-supported (state it); mid-run bridging defers; canonical `providerExecuted` field added. | ADR-009 |
| Q-A7 citations/media | **Modify**: no invented `text/plain` (registry-or-data-part); inbound media errors by default, outbound degrades. | ADR-010 |
| Q-A8 data defaults | **Accept** (sources on; usage/lifecycle opt-in). | ADR-011 |
| Q-A9 history authority | **Accept** stateless default. | ADR-012 |
| Q-A10 prompt/session | **Accept** `"latest"` + FNV-1a; transcript format fixed to her verified format; legacy-agent guidance required. | ADR-013 |
| Q-A11 license | **Accept** MIT. | ADR-014 |
| Q-A12 name claim | **Accept** no placeholder publish (external action; user's call at publish time). | ADR-015 |
| Q-A13 canonical vocabulary | **Accept** adapter-owned union. | ADR-005 |
| Q-A14 retries | **Accept** opt-in only. | ADR-016 |
| Q-A15 persistence | **Accept** hooks only. | ADR-017 |

DECISIONS.md: all 35 "architect-ratified" items confirmed (two
modifications recorded in ARCHITECTURE.md: D-R1-15 circular-JSON
handling, D-R5-3 GET 204). All 30 "proposed" items ruled via ADRs.

## Required changes (apply verbatim; each names section + change + why)

**RC-1 — §5.7, §10.4, §11.5: stateless approval resume must execute.**
Add: (a) reference entrypoint: on `interruptResponses` approving a
call, execute via direct tool invocation (`agent.tool.<name>.invoke`),
append the tool result, then continue; (b) `StrandsAgentLike` gains
optional `invokeTool(toolName, input, toolCallId): Promise<...>` used
only for stateless approval resume; `strands-sdk` implements it;
(c) stateless in-process approval-continuation without `invokeTool`
→ `AdapterConfigurationError` naming the remedy. State explicitly:
unpaired approved `toolUse` is never seeded into a fresh agent.
*Why:* as written, stateless approvals produce history providers
reject (R2 §7.1); the loop cannot complete. ADR-008.

**RC-2 — §5.6, §4.1: tool-result files stay inside the result.**
Replace the separate-`file`-chunk rule for tool-result media with the
descriptor-array mapping (ADR-023): single text → string; single
json → value; otherwise array of `{type:"text"|"json"|"file", …}`
descriptors. Inbound §4.1 inverts descriptors into canonical
tool-result content. `file` chunks are emitted only for canonical
`file` events. *Why:* splitting files into message-level file parts
loses tool-result association on round-trip and produces assistant
media blocks providers reject.

**RC-3 — §3.3, §5.6, §9.3: canonical `providerExecuted`.**
Add `providerExecuted?: boolean` to `ToolInputAvailableEvent`
(Strands dialect sets `true`). Chunk rule:
`event.providerExecuted ?? (toolName ∉ clientTools)`. Document that
`clientTools` is honored only for sources that park execution.
*Why:* marking a server-executed tool `providerExecuted:false` fires
client `onToolCall` and double-executes (R1 §5.3). ADR-009.

**RC-4 — §5.6 approvals: no fabricated input.**
Synthesize `tool-input-available` before `tool-approval-request`
only when the interrupt payload carries the input; otherwise fall
back to the `interrupt-requested` data part. Remove the `else {}`
synthesis. *Why:* P6 (never fabricate); R1 invariant 4.

**RC-5 — §5.3, §3 (accumulate.ts), §4.7 L-8: redaction reaches the
final message.** Specify `accumulateMessage` applies
`outputRedaction.replaceContent` to the affected text block.
README security notes document the client-held-history limitation
and the buffering-transform recipe. *Why:* otherwise server-side
persistence retains content the guardrail redacted. ADR-024.

**RC-6 — §5.2: block-only text is emitted.** When a text
`contentBlockEvent` arrives with no prior deltas for that block,
emit synthesized start/delta/end from the assembled text (warning
none; this is the block-only model path). Deltas-win applies only
when deltas exist. *Why:* as written, deltas-win against an empty
concatenation silently drops block-only model output (TEST-PLAN
F18c).

**RC-7 — §3.5: complete the warning-code registry.** Replace the
14-code list with the full registry (codes are public API):
`duplicate-block-start`, `block-not-open`, `delta-without-start`,
`event-after-terminal`, `unknown-event`, `unknown-envelope`,
`double-encoded-payload`, `non-streaming-response`,
`assembled-text-mismatch`, `tool-input-reconciled`,
`tool-input-truncated`, `tool-input-unparseable`,
`incomplete-tool-call-dropped`, `history-repaired`,
`unsupported-media-dropped`, `unsupported-part-dropped`,
`citation-document-unresolved`, `unattributed-tool-progress`,
`id-collision`, `data-name-invalid`, `data-name-reserved`,
`json-lossy-conversion`, `output-redacted`, `source-deduped`,
`text-truncated`. TEST-PLAN warning names align to this registry
(ARCH-REVIEW-TESTPLAN T-12). *Why:* SPEC text and tests reference
warnings the closed union cannot express (FF-10).

**RC-8 — §3.2, §5.3, §5.6, §9.3: dash-form data names.** Canonical
data names are dash form (`strands-usage` etc., ADR-025); remove
dot→dash conversion; add name validation + `data-name-invalid`.
Rename `strands.redaction`/`strands.citation` mentions accordingly.
*Why:* round-trip name drift.

**RC-9 — §5.3 citations: remove invented mediaType.** Document
citation without registry entry → `strands-citation` data event +
`citation-document-unresolved` warning (title preserved inside the
data payload). Delete the title + `text/plain` fallback. ADR-010.

**RC-10 — §4.3, §4.4, §4.6, §10.9: inbound strictness defaults.**
(a) `onUnsupportedMedia` default `"error"` for canonical→Strands
conversion; outbound degradation stays drop+warn. (b) Blank latest
user turn → `AdapterInputError`; blank historical user messages →
drop + `history-repaired`. (c) Unpaired tool-call in non-final
position and duplicate `toolCallId` → `AdapterInputError`; frontier
incompleteness per ADR-028. Update §10.9 defaults table. *Why:*
corrupt history must fail fast; silent drops make the model answer
without content the user sent. ADR-010/028.

**RC-11 — §6.3: fix the transcript format.** Define exactly:
user/assistant messages with non-empty extracted text, lines
`User: {text}` / `Assistant: {text}`, joined `\n`; system and
empty-text messages skipped; text parts only. Add the legacy-agent
guidance sentence (prompt-only agents need `prompt-only` mode or
`promptMirror:"transcript"`). *Why:* byte-compat with the user's
deployed prompt-only agent (verified format). ADR-013.

**RC-12 — §6.5: envelope discrimination + NDJSON tolerance.**
(a) `isCanonicalEvent` requires base fields (`runId: string`,
`sequence: number`) plus variant fields; legacy WireEvent
discrimination is field-based (legacy `text-delta` is `{text}`).
(b) Source layer tolerates NDJSON bodies per ADR-027. *Why:* type
strings collide across dialects; real deployments emit both
framings (verified in her route parser).

**RC-13 — §6.6: unknown non-streaming JSON → data part.** A JSON
body that normalizes to `raw` becomes a `strands-response` data
event carrying the JSON + `non-streaming-response` warning; no
assistant text is fabricated. *Why:* P6; R3 §6.2 step 4.

**RC-14 — §7.1, §7.3, §6.4, §2.1: GET 204 + runtimeUserId plumbing.**
(a) The returned handler answers `GET` with `204` (empty body).
(b) Remove `runtimeUserId` from `RouteHandlerOptions`; add
`request?: Request` to `RunContext`; add
`runtimeUserId?: string | ((input, context) => string | undefined)`
to `AgentCoreSourceOptions`; SDK transport sets the command field.
*Why:* reconnect semantics (ES-26); identity plumbing was undefined
and identity must be server-derived (R3 §7). ADR-026.

**RC-15 — §5.5, §5.6, §3.3: output-without-input repair + id
collisions.** (a) `ToolOutputAvailableEvent` gains optional
`toolName`. Repair for output without prior input: synthesize
`tool-input-start` (toolName from event, else `"unknown"`), then
emit output; QA oracle legs must prove start+output acceptance on
v6+v7, else fall back to drop + `block-not-open` warning. Never
synthesize input. (b) `generateId` collision among open blocks →
suffix (`-2`, `-3`, …) + `id-collision` warning. *Why:* R1
invariant 4 + P6; duplicate open ids corrupt client state.

**RC-16 — §3.4: real sequence numbers.** Dialects assign monotonic
sequences at emission; the pipeline re-stamps gapless after
transforms. Transforms never observe placeholder zeros. *Why:*
transform authors legitimately order/correlate by sequence.

**RC-17 — §1.2, §11.2: packaging precision + mock alignment.**
(a) Specify the exact `files` array with negations
(`"!src/**/*.test.ts"` etc.) instead of "prepack clean or explicit
negation". (b) Mock AgentCore scenario selection: payload
`metadata.scenario` primary, keyword fallback; add the approval
scenario to the E2E matrix alignment (TEST-PLAN E11). *Why:*
implementers should not guess at publish shape or test hooks.

## Confirmed sound (no change; recorded so engineering does not re-litigate)

- Dual-major peer + subset emission + raw-stream core (ADR-001/002).
- Reasoning fidelity via `providerMetadata` stash (§4.5) — the only
  UI-protocol carrier; signature loss breaks thinking-model
  multi-turn (R2 §6.2).
- Lossy seams L-1…L-10 named honestly (§4.7) — keep; L-8 updated by
  RC-5.
- StopReason table (§5.3) incl. `MaxTokensError → length` and
  `limitStructuredOutputAttempts → error` finish.
- Abort `abort` + `finish{interrupted}` (§5.6) stands (ADR-021);
  TEST-PLAN F14 amends.
- Tool progress as transient `strands-tool-progress` data (§5.6)
  stands over preliminary-output rendering: Strands progress data is
  arbitrary, not output-shaped; preliminary outputs remain available
  via canonical events from custom sources. TEST-PLAN F08 amends.
- One-event lookahead for synthetic interrupt results (§5.2) —
  bounded, documented, correct.
- `maxBodyBytes` 10 MB default (§7.3) stands (history + data-URL
  files exceed 1 MiB routinely); TEST-PLAN TC-H08 amends.
- HTTP channel policy (§8) stands per ADR-020 (no 502 path).
- SPEC §13 Q1–Q7 engineering fallbacks pre-approved (ARCHITECTURE
  §5.5).

## ES-01…ES-40 compliance

Compliant throughout, with ES-02/ES-17 amended by ADR-001 (dual-major
replaces v7-only; the SPEC's dual typecheck + oracle legs satisfy the
amended items). No other ES deviations found. ES-13 (≤300-line
files): `chunks.ts` + `chunk-builders.ts` split is the right shape;
QA gate G5 enforces.

*End of ARCH-REVIEW-SPEC.*
