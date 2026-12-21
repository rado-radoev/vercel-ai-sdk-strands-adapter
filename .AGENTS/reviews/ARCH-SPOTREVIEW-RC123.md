# ARCH-SPOTREVIEW-RC123 — RC-1/RC-2/RC-3 spot-review, completion rulings, Q-TP1/Q-TP2

Software Architect, 2026-12-21. Inputs: SPEC-REVISION-NOTES.md,
TESTPLAN-REVISION-NOTES.md, QUESTIONS-FOR-ARCHITECT.md (Q-TP1,
Q-TP2), revised SPEC.md (§3.2/§3.3/§3.5/§3.6, §4.1–§4.6, §5.1–§5.7,
§6.5.2, §9.4, §10.4/§10.5, §11.5), ARCHITECTURE.md (ADR-001…028).
SDK verification performed against the installed
`@strands-agents/sdk@1.29.0` scratch
(`.AGENTS/research/scratch-r2/node_modules/@strands-agents/sdk/dist/src/agent/tool-caller.{d.ts,js}`,
`agent/agent.d.ts:549-565`, `registry/tool-registry.{d.ts,js}`,
`tools/function-tool.js`, `tools/zod-tool.js`,
`types/messages.d.ts:445-475`). Verdicts below are on the SPEC text
as revised, not on the revision notes' summaries.

## 1. Spot-review verdicts

### RC-1 (stateless approval resume executes) — PASS-WITH-FIX

The execution paths are implementable against the real SDK surface.
Verified: `agent.tool` is a public `ToolCallerProxy` getter
(`agent.d.ts:565`); `agent.tool.<name>.invoke(input?: JSONValue,
options?: DirectToolCallOptions): Promise<ToolResultBlock>`
(`tool-caller.d.ts`, `ToolHandle.invoke`). The SPEC's named surface
(`agent.tool.<name>.invoke`, §5.7/§10.5/§11.5) is **correct** — no
surface correction needed. `invokeTool` port (§10.4), configuration
error on missing port, unpaired-seed prohibition, and forged-id
inertness (§5.7.1) are all present and consistent with ADR-008.

Six fixes are required; each is a localized SPEC edit (F1.1–F1.6):

- **F1.1 — Direct invocation must not record.** The SDK default
  `recordDirectToolCall: true` mints a **new** `toolUseId`
  (`tooluse_<uuid>`, tool-caller.js `_streamTool`), then records
  three messages into agent history, including a fabricated
  assistant text (`agent.tool.<name> was called.`). Combined with
  the SPEC's append-result-then-seed flow (§5.7.3), the default
  would duplicate the tool call under a mismatched id and inject
  fabricated text into model context (P6 violation). Fix: §10.5 and
  §11.5 must require `invoke(input, { recordDirectToolCall: false })`
  in `toStrandsAgentLike.invokeTool` and in the reference
  entrypoint. The adapter's append-then-seed is the only recording.
- **F1.2 — Re-key the returned result.** The returned
  `ToolResultBlock.toolUseId` is the SDK-generated id, not the
  history `toolCallId`. Fix: §10.4 must state the source re-keys
  the returned `StrandsToolResultData.toolUseId` to the history
  `toolCallId` unconditionally before appending (defensive even
  when an `invokeTool` implementation already sets it from its
  `toolCallId` parameter), and `toStrandsAgentLike` converts the
  `ToolResultBlock` instance to `StrandsToolResultData` via its
  `toJSON()` wire shape (`{toolResult:{…}}` unwrapped), preserving
  `status` and content blocks.
- **F1.3 — Exact-name guard; rejection becomes an error result.**
  The proxy resolves names with underscore→hyphen and
  case-insensitive normalization and throws `ToolNotFoundError`
  when unresolved (tool-registry.js `resolve`). Executing a
  normalized-match tool when the exact history name is absent
  executes a tool the model did not call. Fix: `toStrandsAgentLike`
  first checks `agent.toolRegistry.get(toolName)` (exact,
  tool-registry.d.ts:58); absent → reject. Port contract (§10.4):
  `invokeTool` resolves with a `status:"error"` result for
  tool-level failures (the SDK's own tools already convert throws
  to error blocks — function-tool.js:140 — but custom `Tool`
  subclasses and the unknown-name path can reject); the source
  catches any `invokeTool` rejection and appends a canonical
  tool-result with `status:"error"` and `errorText` from the
  classified error, then continues the model loop — mirroring
  agent-loop semantics (tool errors are results, the loop
  continues) and preserving pairing. Rejection never becomes a
  run failure. The reference entrypoint (§11.5) implements the
  same conversion agent-side.
- **F1.4 — The direct execution must be emitted to the client
  stream.** §5.7.3 appends the result to seeded history but never
  emits it. Without emission, the client's tool part stays in
  `approval-responded`/`input-available` forever — the stateless
  path would strand the UI exactly as the sessionful path does
  not (native resume emits `toolResultEvent`). Fix: §5.7/§10.4 —
  the in-process source emits `tool-output-available` /
  `tool-output-error` canonical events for each direct execution
  after `run-started` and before forwarding agent stream events
  (chunk layer assigns the implicit step, §5.6 — the same shape
  native resume produces). §11.5 — the entrypoint yields a
  `toolResultEvent`-shaped frame (`{type:"toolResultEvent",
  result}` with the re-keyed result) before yielding
  `agent.stream()` events. Tool progress during direct execution
  is dropped in v1 (`invoke()` discards `ToolStreamEvent`s);
  §5.7 and §11.5 must document this as a known limitation, not
  leave it silent.
- **F1.5 — Parallel approvals; entrypoint matching rule.** §5.7 is
  written singular. Fix: multiple approved frontier calls execute
  **sequentially in history order**; all results append in one
  `tool` message after the assistant message carrying the calls
  (mirroring the §4.3 splitter). §11.5 must state the entrypoint
  matches `interruptResponses` to history tool calls by
  `approval.interruptId === interruptId`, executes only on
  `response.approved === true` with the history-recorded input,
  and treats a non-matching response as inert (mirror §5.7.1).
  Add the explicit sentence §5.7 currently implies: statelessly,
  `approvalId` itself is not validated (nothing exists to
  validate against); integrity rests on history-recorded input
  and agent-side execution authority (ADR-008).
- **F1.6 — Configuration-error channel wording.** §5.7.5 says the
  missing-port failure is "thrown pre-stream". Under ADR-020 the
  route handler returns the `Response` before the source runs, so
  a source-thrown `AdapterConfigurationError` surfaces as a masked
  `error` chunk (HTTP 200) with server-side detail — it cannot be
  an HTTP 500. Fix wording: the run fails before any canonical
  content event, as `run-error` carrying
  `AdapterConfigurationError`; the unpaired seed never happens.
  (TEST-PLAN TC-R02 asserts at source level and stands.)

### RC-2 (tool-result descriptor mapping) — PASS-WITH-FIX

The descriptor design (§5.6 outbound, §4.1 inbound, §4.2 inverse,
§4.6 exemption, §6.5.2 legacy reuse) is sound and the
separate-`file`-chunk deletion is complete. Round-trip is exact
for text, multi-content, and file content. Three exactness holes
remain:

- **F2.1 — Single-JSON collision.** Outbound single-json → bare
  value collides inbound when the value is an array whose every
  element is descriptor-shaped (including `[]`, vacuously): a
  tool returning JSON `[{type:"text",text:"x"}]` would round-trip
  into text content (JsonBlock becomes TextBlock next turn).
  Fix (§5.6 + §4.2): single-json emits the bare value **unless**
  the value is `[]` or a descriptor-shaped array, in which case
  it emits the one-element descriptor array
  `[{type:"json",value}]`. Inbound then reconstructs
  `[{type:"json",value}]` exactly. Empty content `[]` still emits
  `[]` and reconstructs to `[]`.
- **F2.2 — Descriptor recognition must be exact-key.** §4.1 does
  not define "is a descriptor" precisely. Fix: recognition
  requires exact key sets — text: `{type,text}` with
  `text: string`; json: `{type,value}`; file: `{type,mediaType}`
  plus any subset of `{url,data,filename}`, all string-typed,
  no other keys. Anything else is a JSON value, not a descriptor.
- **F2.3 — File descriptor carries both `url` and `data`.**
  `CanonicalFile` permits both (mutual exclusivity is "in
  practice" only, §3.2); the descriptor notation `url|data`
  (§5.6) would drop one. Fix: the file descriptor is
  `{type:"file",mediaType,url?,data?,filename?}` carrying
  whatever the canonical file carries; §4.1 reconstructs it
  verbatim. Also fix §3.6's wording: accumulation assembles
  canonical content directly from canonical events — descriptors
  appear only at the §5.6/§4.2 UI boundary, not "inverted" during
  accumulation. And §3.6 must state the accumulated
  output-without-input part's `toolName` source
  (`event.toolName ?? "unknown"`, mirroring §5.5) and that
  accumulation carries `providerExecuted` from the
  `tool-input-available` event (else the start event) onto the
  tool-call part (completes RC-3 through persistence).

### RC-3 (canonical `providerExecuted`) — PASS-WITH-FIX

§3.3 (both events), §5.2 (dialect sets `true` at start and
available), §5.6 (chunk rule), §4.2 (part carry), §9.4, AC-21 are
consistent with ADR-009. Three precision fixes:

- **F3.1 — Lock the resolved value at start.** §5.6 says "an
  available event's explicit value wins over the start's". If the
  start chunk already committed `false` and the available chunk
  flips to `true`, the part's `providerExecuted` changes
  mid-part — the exact defect completion (a) exists to prevent.
  Fix the precedence: resolved value =
  `start.providerExecuted ?? available.providerExecuted ??
  (toolName ∉ clientTools)`, computed once per tool call when the
  start chunk is emitted and reused for the available chunk; a
  disagreeing explicit value on the available event is ignored
  (the dialect never disagrees; transforms that care flip the
  start event, which they see first). Where no start event exists
  (available-only sources), the available event's value resolves.
- **F3.2 — Legacy start sets `true`.** §6.5.2 sets
  `providerExecuted: true` only on the legacy `tool-call` →
  `tool-input-available` mapping. The legacy `tool-input-start`
  mapping must set `providerExecuted: true` on the canonical
  start event as well (same server-executed source).
- **F3.3 — Repaired starts.** The §5.5 output-without-input repair
  synthesizes a `tool-input-start` chunk; state its
  `providerExecuted` derivation: `toolName ∉ clientTools`
  (an emitted output implies provider execution; `"unknown"`
  resolves `true` under the default empty `clientTools`).

## 2. Rulings on the four flagged completions

- **(a) `providerExecuted?` on `ToolInputStartEvent` — ACCEPT.**
  The `tool-input-start` chunk carries `providerExecuted` and is
  emitted before the available event exists; without the field
  on the start event the start chunk cannot be resolved
  correctly. Subject to F3.1's locking rule.
- **(b) Block-only rule extended to reasoning — ACCEPT-WITH-FIX.**
  The silent-drop defect is identical for reasoning. Fixes:
  §5.2 must (i) emit the synthesized `reasoning-start` explicitly
  before the delta (start is lazy and may not exist yet);
  (ii) emit the delta only when assembled reasoning text is
  non-empty — redacted-only and signature-only blocks emit
  start+end with stash and no delta (L-2, §5.6); (iii) apply the
  same deltas-exist comparison as text (deltas win +
  `assembled-text-mismatch`), including the maxTokens
  assembled-suffix rule, so reasoning and text follow one rule.
- **(c) `toStrandsAgentLike` export — ACCEPT.** RC-1 requires a
  named `invokeTool` implementation usable by stateless
  `createAgent` factories; `agentSource` (sessionful by
  construction) cannot serve them. The export is the minimal
  correct surface. Subject to F1.1/F1.2/F1.3 implementation
  requirements (no-record, re-key + wire conversion, exact-name
  guard). It remains in `./strands-sdk` (@beta); API golden
  (ES-36) covers it.
- **(d) Accumulated `input: {}` for output-without-input parts —
  ACCEPT.** The wire repair never synthesizes input (RC-15
  stands); the accumulated persisted message must remain a valid
  `UIMessage`, and `{}` matches §4.1's inbound normalization for
  input-less tool parts, so client-history and server-accumulated
  forms converge on the next turn instead of diverging.
  `providerExecuted` stays unset on such parts (already
  specified). Subject to F2.3's `toolName`/`providerExecuted`
  accumulation statements.

## 3. Rulings on Q-TP1 and Q-TP2 — registry amended to 27 codes

Both questions expose real degradations that P6 requires to be
loud, and neither is honestly covered by an existing code. The
registry is not yet published; "closed for v1" (RC-7) means no
ad-hoc additions during implementation — architect amendment is
the mechanism, and this is it. **ADR-029 (new): the
`AdapterWarningCode` registry is amended from 25 to 27 codes.**

- **Q-TP1 — add `model-retry-restream`.** Reusing
  `text-truncated` is rejected: §3.5 defines it as force-close
  by an abnormal *terminal*; retry is non-terminal, and overloading
  it would corrupt F12/F14 assertions. "No warning" is rejected:
  retained draft text is a user-visible non-retraction
  degradation (L-8 family) that `onWarning` consumers must be
  able to observe without watching every canonical event.
  Registry entry: code `model-retry-restream`; semantics —
  informational degradation warning (never thrown, never
  client-visible, same class as all registry codes; the type
  carries no severity field); meaning — "a model-call retry
  re-streamed after the failed attempt had already emitted
  content; the draft content is retained and the retry's content
  concatenates (no retraction under the v6∩v7 subset)".
  Emission site: Strands dialect §5.2 retry transition, **only
  when the failed attempt emitted at least one canonical content
  event** (text/reasoning/tool delta or available) that remains
  in the stream; a retry after a content-free failure emits no
  warning. `eventType: "step-finished"` on the warning.
- **Q-TP2 — add `input-redacted`.** Reusing `output-redacted` is
  rejected: the code name would misdescribe the input case in
  consumers' warning logs, and the two directions have different
  remediation (output: accumulator repair exists; input:
  history-side only). "No warning" is rejected: a guardrail
  redaction is exactly the loud-degradation case P6 covers.
  Registry entry: code `input-redacted`; semantics — same
  informational class; meaning — "upstream input redaction
  (`modelRedactionEvent.inputRedaction`) was applied to input
  content; history-side concern, no stream content changed".
  Emission site: §5.3 redaction handling, once per
  `modelRedactionEvent` carrying `inputRedaction`. No data event
  is emitted for input redaction (the `strands-redaction` data
  event remains output-only); the warning message must not embed
  redacted or replacement content.

Mechanical registry amendment (SPEC §3.5): insert
`"input-redacted"` adjacent to `"output-redacted"` and
`"model-retry-restream"` adjacent to `"text-truncated"` in the
`AdapterWarningCode` union; add both meanings to the §3.5
meanings paragraph; change every "25-code" reference to
"27-code". TEST-PLAN: §1.4 registry list + G27 allowlist entries
for Q-TP1/Q-TP2 removed (codes now in-registry; `check:warnings`
must pass with no allowlist for these two).

## 4. Engineering clearance

**CLEARED AFTER LISTED FIXES.** No fix requires re-review of
design; all are localized, mechanical edits. I do not need to
see the diffs again — the manager verifies them against this
list (grep-level), per the ARCH-REVIEW-TESTPLAN clearance model.

SPEC edits (P1):
1. F1.1–F1.6 (§5.7, §10.4, §10.5, §11.5).
2. F2.1–F2.3 (§5.6, §4.1, §4.2, §3.6).
3. F3.1–F3.3 (§5.6, §6.5.2, §5.5).
4. Completion (b) fixes (§5.2 reasoning block-only paragraph).
5. ADR-029 registry amendment (§3.5 union + meanings + count;
   §5.2 retry emission; §5.3 input-redaction emission).

TEST-PLAN edits (P2):
6. F20/TC-S07 assert `model-retry-restream`; add the
   content-free-retry absence assertion (TC-S07 leg or TC-S07b).
7. TC-S08 asserts `input-redacted` exactly once.
8. §1.4 registry → 27 codes; G27 allowlist entries for
   Q-TP1/Q-TP2 removed.
9. TC-R02 wording aligned to F1.6 channel (source-level
   `run-error` carrying `AdapterConfigurationError`); add
   assertions for F1.4 emission (direct-execution output chunk
   reaches the oracle message) and F1.3 rejection→error-result
   if TC-R03 does not already cover rejection (it covers
   execution-with-port; add the rejection leg).
10. Descriptor tests: add F2.1 collision case (single-json
    descriptor-shaped array + `[]`) to the §2.3/TC-M24 area;
    F3.1 locking case to TC-T22 matrix (start explicit `false`,
    available explicit `true` → both chunks `false`).

ARCHITECTURE.md: ADR-029 to be appended by the manager (text in
§3 above) so the registry amendment is recorded as a ruling, and
QUESTIONS-FOR-ARCHITECT.md Q-TP1/Q-TP2 marked answered by
ADR-029.

Once items 1–10 land and the manager's diff check passes,
engineering is cleared to start. The RC-1/RC-2/RC-3 designs
themselves need no further architect input; remaining
implementation unknowns are governed by SPEC §13 fallbacks and
the §5 question protocol.

*End of ARCH-SPOTREVIEW-RC123.*
