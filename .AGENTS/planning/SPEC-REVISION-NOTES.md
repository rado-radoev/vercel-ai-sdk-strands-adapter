# SPEC-REVISION-NOTES — RC-1…RC-17 application record

Planner P1 (revision pass), 2026-12-21. Inputs: ARCH-REVIEW-SPEC.md
(verdict APPROVE-WITH-CHANGES, RC-1…RC-17), ARCHITECTURE.md
(ADR-001…ADR-028), ARCH-REVIEW-TESTPLAN.md (reconciliation points).
Files changed: `SPEC.md` (2,729 → ~2,970 lines), `DECISIONS.md`
(all 65 items architect-ruled). **No RC proved impossible or
contradictory; no questions filed** (`.AGENTS/planning/
QUESTIONS-FOR-ARCHITECT.md` was not needed). Four consequential
completions beyond the literal RC text are flagged at the end for
the architect's RC-1/RC-2/RC-3 spot-review.

## RC-by-RC checklist

| RC | Sections changed | Change |
|---|---|---|
| RC-1 | §5.7 (new normative flow), §10.4, §10.5, §4.3, §11.2, §11.5, AC-11 | Stateless approval resume executes: entrypoint direct-invokes `agent.tool.<name>.invoke` with the history-recorded input, appends result, then seeds; `StrandsAgentLike.invokeTool(toolName, input, toolCallId): Promise<StrandsToolResultData>` added, implemented by `./strands-sdk` (`toStrandsAgentLike`); missing port → pre-stream `AdapterConfigurationError` naming the remedy; unpaired approved `toolUse` never seeded; forged approvalId inert + `history-repaired`; mock `approval` scenario direct-executes mock-side |
| RC-2 | §5.6, §4.1, §4.2, §4.6, §3.6, §6.5.2, AC-07/15 | Tool-result media stays inside the result via the descriptor array (single text → string; single json → value; else `{type:"text"\|"json"\|"file"}` descriptors); §4.1 inverts descriptors exactly; separate-`file`-chunk rule deleted; `file` chunks only for canonical `file` events |
| RC-3 | §3.3, §5.2, §5.6, §9.4, §4.2, AC-21 | `providerExecuted?: boolean` on `ToolInputAvailableEvent` (and `ToolInputStartEvent`, see completions); Strands dialect sets `true` at start + available; chunk rule `event.providerExecuted ?? (toolName ∉ clientTools)`; `clientTools` honored only for parking sources |
| RC-4 | §5.6, §5.2, AC-07 | Approval chunk synthesizes `tool-input-available` only when the event carries `input`; otherwise degrades to persistent `data-strands-interrupt` chunk; `else {}` synthesis deleted; dialect sets `input` only from the interrupt payload |
| RC-5 | §3.6 (new), §5.3, §4.7 L-8, §7.2, §11 intro, §11.4, AC-07 | `accumulateMessage` applies `outputRedaction.replaceContent` to the affected text block (open block, else latest in step); README security notes mandated (client-held-history limitation + buffering recipe); `output-redacted` warning |
| RC-6 | §5.2, AC-07 | Block-only text: `contentBlockEvent` with no prior deltas emits synthesized start/delta/end, no warning; deltas-win only when deltas exist; reasoning parallel (see completions) |
| RC-7 | §3.5, §3.1, §4.1, §4.3, §4.4, §5.2–§5.6, §6.5, AC-19 | 14-code list replaced with the full 25-code registry; every usage site remapped (see sweep); new codes wired to behaviors (`tool-input-reconciled/-truncated/-unparseable`, `incomplete-tool-call-dropped`, `citation-document-unresolved`, `id-collision`, `data-name-invalid/-reserved`, `json-lossy-conversion`, `output-redacted`, `source-deduped`, `text-truncated`, `unknown-envelope`, `double-encoded-payload`, `non-streaming-response`, `block-not-open`, `duplicate-block-start`, `unsupported-part-dropped`); FF-10 completeness gate in AC-19 |
| RC-8 | §3.2, §5.3, §5.6, §4.2, §4.6, §5.7, §9.3 | Dash-form data names everywhere (`strands-usage`, `strands-redaction`, `strands-citation`, `strands-structured-output`, `strands-file-location`, `strands-interrupt-response`); dot→dash conversion deleted; name regex + sanitization + reserved-name registry (§3.2) |
| RC-9 | §5.3, §4.4, AC-07 | Document citation without registry entry → `strands-citation` data event (title preserved in payload) + `citation-document-unresolved`; title + invented `text/plain` fallback deleted; reverse conversion accepts the `documents` registry |
| RC-10 | §4.3, §4.4, §4.6, §7.3, §10.9, AC-13 | `onUnsupportedMedia` default `"error"` inbound (outbound degrades); blank latest user turn → `AdapterInputError`, blank historical → drop + `history-repaired`; duplicate `toolCallId` / unpaired non-final tool call / tool part in user message → `AdapterInputError`; frontier policy per ADR-028; defaults table updated |
| RC-11 | §6.3, AC-29 | Transcript format fixed exactly (`User: {text}` / `Assistant: {text}`, `\n`-joined, system + empty-text skipped, text parts only); legacy-agent guidance sentence added (prompt-only agents need `prompt-only` or `promptMirror:"transcript"`) |
| RC-12 | §6.5, §6.5.2, §3.3, §6.4, §6.6, AC-27 | `isCanonicalEvent` requires `runId: string` + `sequence: number` + variant fields; legacy discrimination field-based (legacy `text-delta` = `{text}`); NDJSON tolerance at the source layer (content-type or first-line heuristic), SSE parser stays pure |
| RC-13 | §6.6, AC-27 | Unknown non-streaming JSON → `strands-response` data event + `non-streaming-response` warning; no fabricated assistant text |
| RC-14 | §7.1, §7.2, §7.3, §6.1, §6.2, §6.6, §2.1, §9.4, §12, AC-04/25 | Handler answers `GET` → `204` (other methods `405`; example exports `GET = POST`); `runtimeUserId` removed from `RouteHandlerOptions`, added to `AgentCoreSourceOptions` as `string \| ((input, context) => …)`; `RunContext.request?: Request` added and set by the handler; SDK transport sets the command field from the invoke request |
| RC-15 | §5.5, §5.6, §3.3, §3.4, §5.2, AC-03 | `ToolOutputAvailableEvent.toolName?` added; output-without-input repair synthesizes `tool-input-start` only (name from event else `"unknown"`), oracle-contingent with drop + `block-not-open` fallback; never synthesizes input; `generateId`/open-id collisions suffix `-2/-3` + `id-collision`, LIFO routing; `duplicate-block-start` / `delta-without-start` / `block-not-open` / `text-truncated` repair semantics specified |
| RC-16 | §3.4, §3.3, §5.2, §6.5, §7.2, §9.1, AC-14 | Dialects assign real monotonic sequences at emission; pipeline re-stamps gapless after transforms; placeholder-zero language deleted; transforms observe real sequences |
| RC-17 | §1.2, §11.1, §11.2, §10.8, AC-33 | Exact `files` array with negations (`!src/**/*.test.ts`, `!src/**/*.test-d.ts`, `!src/test-utils/**`), `prepack` option deleted; mock scenario selection = payload `metadata.scenario` primary, keyword fallback; `approval` scenario in `MockScenario` + E2E E11 alignment; example forwards `?scenario=` as `metadata.scenario` |

Also folded in from ARCH-REVIEW-TESTPLAN reconciliation points that
touch the SPEC: ADR-020 channel policy already stood (no 502 path —
§6.6 wording aligned); ADR-021 abort terminal already stood;
`limitStructuredOutputAttempts → error` already in §5.3 table;
AC-33 asserts `finishReason:"interrupted"` reaches `onFinish` (T-14);
`metadata.scenario` forwarding requires handler mapping
`extra.metadata` → `CanonicalRunInput.metadata` (§7.3, added).

## DECISIONS.md changes

- Header rewritten: all 65 items **architect-ruled**, zero
  "proposed" remain (verified by grep).
- Every row's status replaced with its ADR reference (24 distinct
  ADRs cited; all verified to exist in ARCHITECTURE.md — mechanical
  check below). Items confirmed without a dedicated ADR cite the
  ARCHITECTURE §3 ratification record.
- The two architect modifications recorded: **D-R1-15** circular
  JSON → tool-error path (decision text amended; SPEC §3.1) and
  **D-R5-3** GET 204 (decision text amended; SPEC §7.1).
- Decision texts amended where rulings changed substance: D-R1-7
  (canonical `providerExecuted`), D-R1-8/D-R2-4 (stateless execution
  completion; continuation loop v1-supported), D-R1-13/D-R2-7
  (inbound media error default), D-R2-6 (registry-or-data citations),
  D-R2-11 (field-based discrimination + NDJSON), D-R3-8
  (`strands-response`), D-R4-5 (`runtimeUserId` plumbing).
- Conflicts summary Q-A references replaced with ADR references.

## SPEC §14

Replaced "Questions for the Architect" (Q-A1…Q-A15 with options)
with "Rulings applied": outcome table (Q → ruling → ADR) + pointer
to ARCHITECTURE.md as the record + the two ratified-item
modifications. §13 engineering fallbacks Q1–Q7 unchanged
(pre-approved per ARCHITECTURE §5.5).

## Consistency sweep (mechanical)

Searches run over SPEC.md (before = pre-revision hits from the
initial sweep; after = final):

| Pattern | Before | After | Notes |
|---|---|---|---|
| `strands\.[a-z]` (dot-form data names) | 7 | 0 | RC-8 |
| `unknown-upstream-event` | 2 | 0 | → `unknown-event` |
| `end-without-start` (as code) | 1 | 0 | → `block-not-open` |
| `duplicate-terminal-tool-event` | 1 | 0 | → `event-after-terminal` |
| `tool-output-without-input` | 1 | 0 | → RC-15 repair / `block-not-open` |
| `file-too-large` | 2 | 0 | → `unsupported-media-dropped` / inbound policy |
| `redaction-after-stream` | 2 | 0 | → `output-redacted` |
| `malformed-wire-frame` | 1 | 0 | → `unknown-envelope` |
| `sequence: 0` placeholders | 1 | 0 | RC-16 (negated mention only) |
| `"text/plain"` citation fallback | 1 | 0 | RC-9 (mime table row remains, unrelated) |
| `prepack` clean option | 1 | 0 | RC-17 (negated mention only) |
| `Questions for the Architect` / `proposed — architect` | 16 / 30 | 0 / 0 | §14 replaced; DECISIONS statuses ruled |
| `RC-<n>` presence | — | all 17 present (2–12 mentions each) | checklist above |
| AC numbering | AC-01…AC-35 | AC-01…AC-35 sequential, unique | no renumbering; criteria amended in place |
| ADR references resolve | — | DECISIONS 24 ADRs, SPEC 22 ADRs, 0 missing | checked against ARCHITECTURE.md |
| Warning registry completeness | 14 codes, SPEC referenced unlisted codes | 25 codes; every registry code used ≥1× outside the registry; no suspect warning token outside the registry | FF-10-style check (scripted) |
| `runtimeUserId` locations | handler options + transport | source options + invoke request + transport + `RunContext.request` only | RC-14 |

Remaining intentional mentions of superseded terms are negations
("No dot→dash conversion exists", "no `prepack` mutation",
"never observe placeholder zeros") and the §14 summary of the
deleted `text/plain` fallback — each documents the ruling rather
than stating stale behavior.

## Consequential completions (flagged for architect spot-review)

These go one step beyond the literal RC text to keep the SPEC
internally consistent; none contradicts an ADR, but the architect
spot-reviews RC-1/RC-2/RC-3 diffs and should see them:

1. **RC-3:** `providerExecuted?` also added to
   `ToolInputStartEvent` (RC-3 named only `ToolInputAvailableEvent`).
   Reason: the `tool-input-start` chunk carries `providerExecuted`
   and is emitted before the available event exists; without the
   field on the start event, a Strands tool listed in `clientTools`
   would start `false` and flip `true` at available. Strands dialect
   sets `true` at start.
2. **RC-6:** block-only rule extended to reasoning blocks (assembled
   reasoning text emitted as a delta when no deltas arrived). RC-6
   named text; the same silent-drop defect existed for reasoning.
3. **RC-1:** new export `toStrandsAgentLike(agent)` in
   `./strands-sdk` as the named implementation of the `invokeTool`
   port (RC-1 says "`strands-sdk` implements it" without naming the
   surface; `agentSource` alone is sessionful-by-construction and
   cannot serve stateless `createAgent` factories).
4. **RC-2/RC-15 interaction:** `accumulateMessage` gives an
   output-without-input tool part `input: {}` **in the accumulated
   persisted message only** (§3.6) so `onFinish` messages stay valid
   `UIMessage`s; the wire repair itself never synthesizes input.

If the architect prefers any of these reverted to the literal RC
text, each is a localized edit (named sections above).

## Spot-review fix pass

Planner P1 (final fix pass), 2026-12-21. Input:
`ARCH-SPOTREVIEW-RC123.md` §1–§4 (verdicts PASS-WITH-FIX on
RC-1/RC-2/RC-3; completion (b) ACCEPT-WITH-FIX; Q-TP1/Q-TP2 ruled
as ADR-029, registry 25→27). Files changed: `SPEC.md`,
`DECISIONS.md`. **Nothing proved impossible as written; no
questions filed** in `QUESTIONS-FOR-ARCHITECT.md`. The four
consequential completions above stand as ruled: (a) accepted
subject to F3.1 locking, (b) accepted with the §5.2 fixes below,
(c) accepted subject to F1.1–F1.3, (d) accepted subject to F2.3.

| Fix | Sections changed | Change |
|---|---|---|
| F1.1 | §5.7 step 2, §10.5, §11.5, AC-11 | `invoke(input, { recordDirectToolCall: false })` required in `toStrandsAgentLike.invokeTool` and the reference entrypoint; adapter append-then-seed is the only recording (SDK default would mint a new `toolUseId` + record fabricated assistant text) |
| F1.2 | §10.4, §10.5, §11.5, AC-11 | Source re-keys returned `StrandsToolResultData.toolUseId` to the history `toolCallId` unconditionally before appending; `toStrandsAgentLike` converts `ToolResultBlock` via `toJSON()` (`{toolResult:{…}}` unwrapped), preserving `status` + content |
| F1.3 | §5.7 step 3, §10.4, §10.5, §11.5, AC-11 | Exact-name guard `agent.toolRegistry.get(toolName)` (absent → reject; no normalized-match execution); port contract: `invokeTool` resolves `status:"error"` for tool-level failures and the source converts any rejection into a canonical `status:"error"` tool-result (`errorText` from the classified error), loop continues, never a run failure; entrypoint mirrors agent-side |
| F1.4 | §5.7 steps 2–3, §10.4, §10.5, §11.5, AC-11 | Direct execution emitted to the client stream: in-process source emits `tool-output-available`/`tool-output-error` after `run-started`, before agent stream events (implicit step per §5.6); entrypoint yields `{ data: { type: "toolResultEvent", result } }` with the re-keyed result before `agent.stream()` events; tool progress during direct execution dropped in v1, documented as a known limitation in §5.7/§10.4/§10.5/§11.5 |
| F1.5 | §5.7 steps 1–3, §10.4, §11.5, AC-11 | Multiple approved frontier calls execute sequentially in history order, all results in one `tool` message (§4.3 shape); entrypoint matches `interruptResponses` by `approval.interruptId === interruptId`, executes only on `response.approved === true` with history-recorded input, non-matching inert; explicit sentence: statelessly `approvalId` itself is not validated — integrity rests on history-recorded input + agent-side authority (ADR-008) |
| F1.6 | §5.7 step 5, §10.4, §8, AC-11 | Missing-port failure reworded: run fails before any canonical content event as `run-error` carrying `AdapterConfigurationError`, unpaired seed never happens; masked `error` chunk (HTTP 200), never HTTP 500 (ADR-020). §8 gained a matching channel row and its HTTP-status mapping is now scoped to pre-`Response` failures (consistency edit) |
| F2.1 | §5.6, §4.2, §4.1, AC-15 | Single-json emits the bare value unless it is `[]` or a descriptor-shaped array, in which case the one-element descriptor array `[{type:"json",value}]` is emitted; §4.1 reconstructs it exactly; empty content `[]` still emits/reconstructs `[]` |
| F2.2 | §4.1, AC-15 | Descriptor recognition is exact-key: text `{type,text}` (`text: string`); json `{type,value}`; file `{type,mediaType}` + any subset of `{url,data,filename}`, all string-typed, no other keys; anything else is a JSON value |
| F2.3 | §5.6, §4.1, §3.6, AC-15 | File descriptor is `{type:"file",mediaType,url?,data?,filename?}` carrying whatever the canonical file carries (both `url` and `data` when present); §4.1 reconstructs verbatim. §3.6: accumulation assembles canonical content directly from canonical events (descriptors only at the §5.6/§4.2 UI boundary); output-without-input part's `toolName` = `event.toolName ?? "unknown"`; accumulation carries `providerExecuted` from `tool-input-available` (else the start event) |
| F3.1 | §5.6, §9.4, AC-21, DECISIONS D-R1-7 | `providerExecuted` locked at start: resolved = `start.providerExecuted ?? available.providerExecuted ?? (toolName ∉ clientTools)`, computed once when the start chunk is emitted and reused for the available chunk; a disagreeing available value is ignored; available-only sources resolve from the available event. The former "available wins" wording is deleted |
| F3.2 | §6.5.2, AC-21 | Legacy `tool-input-start` maps to canonical `tool-input-start` with `providerExecuted: true` (same server-executed source as `tool-call`) |
| F3.3 | §5.5, AC-21 | Repaired (output-without-input) synthesized `tool-input-start` chunk derives `providerExecuted` as `toolName ∉ clientTools`; `"unknown"` resolves `true` under default empty `clientTools` |
| (b) | §5.2, AC-07 | Block-only reasoning: (i) synthesized `reasoning-start` emitted explicitly before the delta (start is lazy, may not exist); (ii) delta only when assembled reasoning text is non-empty — redacted-only/signature-only blocks emit start+end with stash, no delta (L-2); (iii) same deltas-exist comparison as text (deltas win + `assembled-text-mismatch`, incl. maxTokens assembled-suffix rule) |
| ADR-029 | §3.5, §5.2, §5.3, §14, AC-07, AC-19 (via FF-10), DECISIONS header + D-R2-9 | Registry 25→27: `"input-redacted"` inserted adjacent to `"output-redacted"`, `"model-retry-restream"` adjacent to `"text-truncated"`; both meanings added to the §3.5 meanings paragraph; §3.5 now states the 27-code count. §5.2: `model-retry-restream` emitted at the retry transition only when the failed attempt emitted ≥1 canonical content event (text/reasoning/tool delta or available) remaining in the stream, `eventType: "step-finished"`; content-free retry emits none. §5.3: `input-redacted` once per `modelRedactionEvent` carrying `inputRedaction`; no data event (output-only); warning message embeds no redacted/replacement content |

Consistency edits beyond the literal fix list (mechanical, no
design change): §8 channel row + status-mapping scope (F1.6);
§9.4 "canonical `providerExecuted` wins" → start-event locking
wording (F3.1); AC-07/AC-11/AC-15/AC-21 amended to assert the new
behaviors; §14 header updated to ADR-001…ADR-029 with the
spot-review + ADR-029 record; DECISIONS header (ADR range +
ADR-029 note) and decision texts D-R1-7 (locking precedence),
D-R1-8 (F1.1–F1.6 execution discipline + `run-error` channel),
D-R1-14 (`approvalId` not validated statelessly), D-R2-9
(ADR-029 warning codes).

## Grep verification (spot-review fix pass)

Run over `SPEC.md` + `DECISIONS.md` after the edits:

| Check | Result |
|---|---|
| `25-code` / `25 codes` remnants | 0 hits (the registry is stated as 27-code; "25 to 27" appears only as the ADR-029 amendment record in §3.5/§14) |
| Registry size | 27 codes in the `AdapterWarningCode` union (scripted count) |
| `input-redacted` | union (adjacent to `output-redacted`) + §3.5 meaning + §5.3 emission + AC-07 — 5 hits |
| `model-retry-restream` | union (adjacent to `text-truncated`) + §3.5 meaning + §5.2 emission + AC-07 — 5 hits |
| Every registry code used ≥1× outside the registry | 27/27 (scripted; FF-10 shape) |
| `recordDirectToolCall` | §5.7, §10.5, §11.5, AC-11, DECISIONS D-R1-8 |
| `else {}` approval synthesis remnants | 0 hits; §5.6 retains the RC-4 rule (synthesize `tool-input-available` only when the event carries `input`, else degrade to `data-strands-interrupt`) |
| Stale wordings (`available event's explicit value wins`, `url\|data`, `warning only`, `thrown pre-stream`/`fails pre-stream` for the missing-port failure) | 0 hits |
| Fix markers F1.1–F3.3 present | all 12 present (2–7 mentions each) |

Historical note: the RC-pass sections above describe the registry
as it stood after RC-7 (25 codes at that pass). Those mentions are
the record of that pass and are superseded by ADR-029 as recorded
in this section; the normative documents (`SPEC.md`,
`DECISIONS.md`) carry no stale count.

*End of SPEC-REVISION-NOTES.*

## Consultation round 2 fold (ARCH-CONSULT-E1, Q-E1-1/2/3)

Planner P1 (doc-fold pass), 2026-12-21. Input:
`.AGENTS/reviews/ARCH-CONSULT-E1.md` (architect rulings with
verbatim-ready edit text). Files changed: `SPEC.md`,
`TEST-PLAN.md`, `ARCHITECTURE.md`, `DECISIONS.md`,
`QUESTIONS-FOR-ARCHITECT.md`. Documentation only; no code.

| Ruling | Sections changed | Change |
|---|---|---|
| Q-E1-1 → ADR-030 | SPEC §3.6, §4.2, §4.4, §7.2, §7.3, §10.2, §2 layout comment, L-8; TEST-PLAN F21, TC-D01…D04 | `accumulateMessage` returns `{messages, outcome}` in canonical history form; splitting rule normative in §3.6; §4.2 merge rule (segments + `tool` messages → one UI message); §4.4 fail-fast on inline `tool-result` in an assistant message; §7.2 pipeline wording (accumulated messages merged into the single finish message); TC-D01–D03 retargeted to the `messages` sequence, TC-D04 added (`[assistant, tool, assistant]` + merge deep-equal to oracle) |
| Q-E1-2 → ADR-031 | SPEC §5.5, §5.6, §9.4, §10.2, AC-21; TEST-PLAN TC-T15/T16 notes, TC-T26/T27 | `ChunkEmitterResult` + `TranslatorIntent = CanonicalEvent` defined; emitter contract normative (exhaustive/total/non-throwing, per-run instances, `undefined` = silent no-representation); `transition` aggregates tracker-then-emitter warnings in intent order; driver settles any throw as `run-error` (P4); core owns `providerExecuted` resolution/locking, chunk edge forwards verbatim; `raw` drops silently (ingress warning is the recorded one); `source-deduped` flows through the emitter result |
| Q-E1-3 (no new ADR) | SPEC §3.5, §5.4; TEST-PLAN TC-T07a/b/c, A01a/b | §5.4 rewritten as (a) dialect leg (assembled input → available; none + parse failure → `tool-input-error` + `tool-input-unparseable` via source `onWarning`, warning emitted once by the detecting layer) and (b) core reconciliation matrix (no fragments → forward; parse+equal → forward; parse+differ → forward + `tool-input-reconciled`; parse-fail → forward authoritative + `tool-input-unparseable`); cap binds authoritative input too, post-cap available → `event-after-terminal`; §3.5 meaning updated; TC-T07 split a/b/c, A01 split a/b (`''` → `{}` unchanged). Correction recorded: Q-E1-3 governs TC-T07/A01, not TC-T08 |

ARCHITECTURE.md: ADR-030 and ADR-031 appended in full ADR format
(decision/context/evidence); ADR-range references updated to
ADR-001…ADR-031 (ARCHITECTURE ratification record, DECISIONS
header, SPEC §1/§14, TEST-PLAN header/risk note); ADR-017 carries
an ADR-030 amendment note. QUESTIONS-FOR-ARCHITECT.md: Q-E1-1/2/3
marked ANSWERED with ADR/consult references. DECISIONS.md:
D-R1-7 (core-translator `providerExecuted` ownership, ADR-031),
D-R1-16 (accumulated sequence + merge, ADR-030), D-R2-9
(Q-E1-3 reconciliation matrix).

## Grep verification (round-2 fold)

Run over `SPEC.md` + `TEST-PLAN.md` + `DECISIONS.md` +
`ARCHITECTURE.md` after the edits:

| Check | Result |
|---|---|
| Stale singular-accumulate wording (`final CanonicalMessage`, `message: CanonicalMessage`, `canonical events -> CanonicalMessage `) | 0 hits in normative text (ADR-030's Context quotes the superseded §3.6 wording as the defect record) |
| `raw` + warning remnants (`dropped + unknown-event`) | 0 hits; §5.6 reads "dropped silently (the ingress `unknown-event` warning is the recorded one; TC-T16)" |
| `ChunkEmitterResult` in SPEC | present (§5.5 definition + contract, §10.2 export list) |
| TC-T07c / TC-D04 / TC-T26 / TC-T27 in TEST-PLAN | all present; TC-T07 and A01 exist only in split form (a/b/c, a/b); no bare `TC-T07` or `TC-D01…D03` references remain |
| ADR-030 / ADR-031 in ARCHITECTURE | present, full format, placed before the ratification record |
| ADR-range references | all read ADR-001…ADR-031 in normative docs (SPEC-REVISION-NOTES historical sections keep their as-of ranges) |
| Q-E1-1/2/3 status | ANSWERED with ADR-030 / ADR-031 / consult references |
