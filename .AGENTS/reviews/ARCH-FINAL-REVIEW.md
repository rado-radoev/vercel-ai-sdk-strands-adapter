# Architect Final Review — `strands-ai-sdk-adapter@0.1.0`

**Reviewer:** Software Architect (final review, 2026-12-21)
**Tree reviewed:** `fix/integration` @ `72be50b` (B0–B7 merged; B7 evidence
`43352ca`, 1,579 tests, clean-verify ×2, smoke 79/79, E2E 13/13 at B7;
B6 E2E 14/14).
**Verdict: HOLD — one small follow-up batch (B8), then SHIP.**
The design record is coherent and the implementation conforms to it in
every area spot-checked (§4). Three defects found by B7/this review are
real but small and precisely scoped: declaration-prose stripping
(Q-B7-1), hook-approval correlation (Q-B7-2), and a duplicated
`InferUIMessageMetadata` with API-Extractor warnings in the goldens
(§6.5). B8 (§7) closes all three; no other changes are required. After
B8 + `verify` + E2E + a QA spot re-check of the B8 areas, the package
ships as v1. Research facts re-verified (§5): no drift.

---

## 1. Q-B7-1 — Pack budget vs emit fidelity → **ADR-051: restore declaration fidelity; budgets re-set**

### Evidence (measured this review, full emit vs shipped stripped dist, 155 files each)

| Component | Full emit | Shipped now | Delta to restore |
|---|---|---|---|
| `.d.ts` (prose) | 450,064 B | 181,786 B (tag-only) | **+268,278 B** |
| `.d.ts.map` | 193,952 B | excluded | **+193,952 B** |
| `.js.map` | 618,172 B | excluded | stays excluded |
| `.js` (comments) | 806,860 B | 595,918 B (stripped) | stays stripped |

Projected unpacked with prose + declaration maps:
1,863,345 + 268,278 + 193,952 = **2,325,575 B**. Tarball: prose and
JSON maps compress at roughly the current 0.21 ratio or better →
≈470–475 KB (implementer measures exactly; the gate follows the ruled
numbers below, not the estimate).

### Reasoning

- **PK2's numbers were never externally justified.** TEST-PLAN PK2
  itself defines the budget as a ratchet ("budget ratchets down to
  actual +20% after first pack") — a regression catcher, not a product
  constraint. Nothing in npm, install time, or the commission caps
  this package at 2 MB; install cost is dominated by file count (471)
  and network, and +85 KB of tarball is noise.
- **Declaration prose is the primary documentation surface.** The
  pitch is "import and use"; consumers meet this API through editor
  hover and go-to-definition. Tag-only `.d.ts` makes every hover a
  bare type, and the API goldens' `(undocumented)` entries show G19
  currently enforces tags, not documentation. TypeDoc output exists
  but is not published anywhere yet (no repo URL — §6.4), so hover is
  not a nicety, it is the reference docs.
- **Where the weight sits:** shipped `src` is 1,054,656 B (57% of
  unpacked). Dropping `src` was considered and rejected: declaration
  maps need it to resolve, and a pluggable contract layer invites
  consumers to read core source when writing middleware. `src` earns
  its weight; `.js.map` (618 KB, lowest value — per-file emit is
  already readable, and `src` + declaration maps give source access)
  does not.
- **Middle path exists and is cheap:** the build already emits with
  comments on. Restoring fidelity is a strip-script change (stop
  reducing `.d.ts`, keep `.d.ts.map`), not B7's two-pass build.

### Ruling (ADR-051, amends ADR-046.5 / ES-05 / PK2)

1. Ship `.d.ts` **with full TSDoc prose** and `.d.ts.map`; keep JS
   comment stripping and `.js.map` exclusion.
2. Budgets: **tarball ≤ 550,000 B, unpacked ≤ 2,600,000 B**
   (≈ +16% / +12% over the projected actuals — inside PK2's own
   ratchet principle, still tight enough to bite on accidental
   inclusions; PK1's exact `files` match remains the first line).
3. Implementation direction (exact):
   - `scripts/strip-dist-comments.mjs`: delete the `stripDts`
     reduction (`.d.ts` ships as emitted); delete only `.js.map`
     files; JS strip + re-parse self-check unchanged.
   - `package.json` `files`: remove `"!dist/**/*.d.ts.map"`.
   - `scripts/check-pack.mjs`: PK1 `expectedFiles` updated; PK2
     budgets → 550,000 / 2,600,000.
   - `npm run api:update`: goldens regen; the diff must show
     documentation replacing `(undocumented)` and nothing else
     semantic. Any `(undocumented)` remaining on a public export is
     a defect to fix in source comments, not in the golden.
   - New gate assertions in `check-pack.mjs` (bite-proven by
     re-stripping): (a) shipped `.d.ts` files contain TSDoc prose
     (assert `@param`/`@returns` or summary text present in
     `dist/index.d.ts` and across dist); (b) every entrypoint
     `.d.ts.map` exists and each `sources` entry resolves to a
     shipped `src` file.
   - Changeset: minor (package content/API-docs change, pre-1.0
     convention).
4. SPEC amendment (replace the budget sentences in §1.2's `src`
   paragraph and TEST-PLAN PK2):
   > `dist/.tsbuildinfo` and `dist/**/*.js.map` are excluded
   > (ADR-051): declaration files ship with full TSDoc prose and
   > declaration maps so editor hover and go-to-definition resolve
   > into the shipped, commented `src`; JS maps are excluded
   > (per-file emit is readable; `src` is the source reference).
   > PK2 budgets (ADR-051): tarball ≤ 550 KB, unpacked ≤ 2.6 MB.
   > TEST-PLAN PK2 row: "Tarball ≤ 550 KB, unpacked ≤ 2.6 MB
   > (ADR-051; budgets ratchet to actual +~15% on re-measure)."

## 2. Q-B7-2 — Hook approval interrupts → **ADR-052: correlate `hook:beforeToolCall` in v1**

### Evidence (installed `@strands-agents/sdk@1.29.0`, dist JS)

Interrupt-id grammars, verified in source:

| Source | Id grammar | Carries toolUseId |
|---|---|---|
| tool (`ToolContext.interrupt`) | `tool:<toolUseId>:<name>` (F15 recorded) | yes |
| hook `BeforeToolCallEvent.interrupt()` (`hooks/events.js:265`) | `hook:beforeToolCall:<toolUseId>:<name>` | **yes** |
| hook `BeforeModelCallEvent` (`events.js:372`) | `hook:beforeModelCall:<name>` | no |
| hook `BeforeToolsEvent` (`events.js:649`) | `hook:beforeTools:<name>` | no (batch) |
| multiagent hook (`multiagent/events.js:94`) | `multiagent-hook:beforeNodeCall:<nodeId>:<name>` | no |

The SDK's flagship approval mechanism is hook-based: interventions
`confirm()` ("Request human approval. Only supported on
beforeToolCall") raises via `event.interrupt({name: handlerName,
reason: prompt})` (`interventions/registry.js:93`) and evaluates the
resume response with `defaultEvaluate`, which accepts **only** bare
`true` or `'y'`/`'yes'` (`interventions/actions.js:10`). Two
consequences B7's question did not surface:

1. Not correlating means the SDK's own approval pattern can never
   complete the useChat approval loop — a headline-feature gap in a
   v1 that advertises approvals.
2. Naively correlating while keeping the current resume shape
   (`{approved: true}` object, `interrupt-responses.ts:61`) would
   make every `confirm()` approval evaluate as denied. The response
   shape must split by id grammar.

### Ruling (ADR-052, extends ADR-038.5)

**Implement correlation for `hook:beforeToolCall:<toolUseId>:<name>`
in v1.** Scope, precisely:

1. **Dialect** (`src/strands/events-tools.ts`):
   `interruptToolCallIdOf` additionally matches
   `^hook:beforeToolCall:([^:]+):(.+)$`. Everything downstream is
   unchanged ADR-038.5 discipline: tracked tool required, finalized
   input only (never `reason`-fabricated), duplicate/settled
   blockers, `approvalId = interrupt.id`, synthetic
   interrupted-result correlation via the same function
   (`resolvePendingInterruptedResult`).
2. **Resume response shape splits by grammar** (single site:
   `frontierApprovalResponses` in `src/strands/interrupt-responses.ts`;
   AgentCore payload already reuses `extractInterruptResponses`):
   - `tool:*` → `{ approved, reason? }` (unchanged).
   - `hook:beforeToolCall:*` → **bare boolean** `true`/`false`
     (the `defaultEvaluate` contract; raw hooks receive a boolean —
     this is the adapter's documented hook-approval contract).
     Denial `reason` is not forwarded to hooks (confirm's cancel
     text derives from its prompt; documented below).
3. **Topology unchanged** (ADR-038.3): stateless approved
   hook-linked calls execute via `invokeTool` (the hook does not
   re-run statelessly — documented limitation); sessionful resumes
   natively, the hook re-runs and `confirm` proceeds/cancels.
   Sessionful denied hook approvals resume with `false`; the SDK's
   cancel produces an error tool result, which the dialect forwards
   as `tool-output-error` carrying the SDK's cancel text
   (agent-authored content, ADR-045-consistent). Stateless denied
   seeds `output-denied` as today.
4. **Entrypoint + mock accept both shapes**: approved :=
   `response === true || response.approved === true`
   (`examples/nextjs-agentcore/agentcore-entrypoint/turn.ts`,
   mock payload parsing). SPEC §11.5 RC-1 amended accordingly.
5. **Non-correlated hooks stay generic**: `beforeModelCall`,
   `beforeTools`, and `multiagent-hook` interrupts surface as
   `interrupt-requested` and resume via
   `strands-interrupt-response` data parts, unchanged.
6. **Fixture**: record F15c from the real SDK (fake Model +
   `confirm` intervention or `BeforeToolCall` hook interrupt)
   through the B7 record-fixtures harness; canonical expectation is
   `tool-approval-requested` with the hook interrupt id.

### SPEC §5.7 amendment text (verbatim-ready)

Replace "(approval-responded parts with `interruptId` → response
`{ approved, reason? }`; …)" with:

> (approval-responded parts with `interruptId` → response by id
> grammar, ADR-052: `tool:<toolUseId>:<name>` →
> `{ approved, reason? }`; `hook:beforeToolCall:<toolUseId>:<name>`
> → bare boolean `true`/`false`, the SDK interventions
> `defaultEvaluate` contract — denial reasons are not forwarded to
> hooks)

And add to §5.7's interrupt mapping:

> Tool-linked interrupts correlate to approval requests by
> `toolCallId` under two id grammars (ADR-052): tool-source
> `tool:<toolUseId>:<name>` and hook-source
> `hook:beforeToolCall:<toolUseId>:<name>`. Both require the tracked
> tool's finalized input; `reason` never supplies input.
> `beforeModelCall`, `beforeTools`, and multi-agent hook interrupts
> carry no single tool call and surface as generic
> `interrupt-requested` events.

### README text (approvals section, verbatim-ready)

> Approvals work for both Strands approval patterns: tool-raised
> interrupts (`tool:<id>:…`) and hook/intervention approvals
> (`confirm()` on `beforeToolCall`, `hook:beforeToolCall:<id>:…`)
> both render as useChat approval requests. On resume, tool
> interrupts receive `{ approved, reason? }` and hook approvals
> receive a bare boolean (`true`/`false`, matching the SDK's
> `defaultEvaluate`); denial reasons are not forwarded to hooks.
> Stateless sources execute an approved call directly — hook logic
> beyond approve/deny does not re-run; sessionful sources resume
> the agent, so the hook re-runs and decides. Interrupts from
> `beforeModelCall`/`beforeTools` hooks have no single tool call:
> they surface as generic interrupts, answered via
> `strands-interrupt-response` data parts.

### Named regression tests (B8)

- **TC-S-HOOK1** — hook interrupt → `tool-approval-requested`
  (approvalId = hook id, tracked input; `reason.input` fabrication
  blocked; held synthetic interrupted result discarded, no spurious
  `tool-output-error`).
- **TC-S-HOOK2** — real-SDK contract (fake Model + `confirm`):
  approve → resume `true` → tool executes exactly once →
  `tool-output-available`; deny → resume `false` → no execution,
  canonical `tool-output-error` (assert status/shape, not the
  SDK's literal cancel string).
- **TC-S-HOOK3** — response-shape split: hook → boolean,
  tool → `{approved, reason?}`, asserted at
  `extractInterruptResponses` and in the AgentCore payload leg.
- **TC-S-HOOK4** — `beforeModelCall`/`beforeTools` interrupts remain
  generic `interrupt-requested` (no approval fabrication).
- **TC-S-HOOK5** — stateless composed-handler leg: hook-linked
  approval executes via `invokeTool` exactly once with the history
  input; oracle final part `output-available`.
- **E2E** — mock hook-approval scenario: approval loop completes in
  browser (approve leg; deny leg if the mock supports it cheaply).

## 3. `InferUIMessageMetadata` → **ADR-053: one public definition**

Found in this review (§6.5): the type is defined twice —
`src/ai-sdk/chunk-emitter.ts:53` (`@public`) and
`src/next/chat-types.ts:27` (`@internal`) — and the goldens carry
the consequences: `ae-incompatible-release-tags` (public
`messageMetadata` referencing the `@internal` copy,
`etc/strands-ai-sdk-adapter.next.api.md:119`) and two
`ae-forgotten-export` warnings (root entry does not export the
type its own signatures reference,
`etc/strands-ai-sdk-adapter.api.md:920,927`). A public signature
must not reference an internal, unexported-from-root type; consumers
cannot name it.

**Ruling:** keep the single `@public` definition in
`ai-sdk/chunk-emitter.ts`; `next/chat-types.ts` imports and
re-exports it (duplicate deleted); root `src/index.ts` exports it.
Regen goldens; add a gate assertion that `check:api` goldens contain
no `ae-` warnings (API Extractor warnings in goldens are defects,
not decoration). Changeset: minor (surface correction; the
`@internal` copy was never a stable export).

## 4. Spec conformance sweep (spot-checked against code, `72be50b`)

| Area | Check | Result |
|---|---|---|
| Frontier (ADR-038) | `findFrontier` consumers | 24 non-test sites across strands/agentcore/ai-sdk/next — single definition, frontier-scoped extraction/validation as spec'd |
| Abort (ADR-039/049) | `pullWithAbort` sites; grace | 26 non-test pull sites; `setTimeout(resolve, 0)` macrotask grace at `src/core/abort.ts:287`; no hand-rolled graces found |
| Terminal synthesis (ADR-042) | EOF → `run-error`/`upstream-protocol` | `agentcore/normalizer-terminal.ts`, `normalize.ts` settle as spec'd; strands terminal synthesis in `events-translator-terminal.ts` |
| Finish boundary (ADR-043) | failed run → empty assistant | `emptyAssistantMessage` at `src/next/chat-finish.ts:110`, used on both failure paths |
| System prompt (ADR-044) | exactly one warning | 4 emit sites (strands source, agentcore prepare, next route-input, next chat-stream) but route-input pre-applies the server prompt so chat-stream's inequality guard cannot re-fire; test asserts exactly `["system-prompt-overridden"]` (`handler-coverage.test.ts:791`) |
| Error detail (ADR-045) | WeakMap registry, fixed wire text | `DETAIL_REGISTRY` WeakMap at `src/core/errors.ts:120`; fixed texts at emit sites (B4/B5 evidence) |
| Warnings (ADR-048) | `event-restamped` sites | Exactly 2, both in `src/core/translator/transition.ts:152,161`; by-design re-stamping paths silent |
| Timeout provenance (ADR-050) | `TimeoutError` split | `src/core/abort.ts:105-117` reason-name split as ruled |
| Steps (§5.2/§5.3) | tool phase creates no step | `translator-handlers.ts` toolResultEvent: no step creation, ADR-033 deferral frames outputs into the producing step; F04 canonical shape matches |
| Pack (ES-05/PK2) | fidelity vs SPEC §1.2 | **Drift = Q-B7-1**, ruled in ADR-051 (SPEC text amended by B8) |

No other drift found. SPEC amendments from B1–B7 (frontier §4.3,
§5.4 cap, §5.6/§5.7, §6.x, §10.5, citation limitation §5.3) are
present and consistent with the code they describe.

## 5. Research-facts re-verification (registry, 2026-12-21)

| Fact | Research claim | Today | Holds |
|---|---|---|---|
| `ai` latest | 7.1.16 | `latest: 7.1.16` | ✓ |
| `ai` v6 line | 6.0.351 | dist-tag `ai-v6: 6.0.351` | ✓ peer `^6.0.0 \|\| ^7.0.0` valid |
| `@ai-sdk/react` | 4.0.212 | 4.0.212 | ✓ |
| `@strands-agents/sdk` | 1.29.0 latest | 1.29.0 | ✓ no drift (B7 pin correct) |
| `bedrock-agentcore` (TS) | 0.6.0 pre-1.0 | 0.6.0 | ✓ AgentCore SSE contract unchanged |
| `@aws-sdk/client-bedrock-agentcore` | 3.1194.0 | 3.1195.0 | patch drift only; peer `^3.0.0` covers; devDep pin may bump opportunistically, not required |

No load-bearing fact moved. FF-13's "latest drift report" is this
table: strands 1.29.0 remains latest, so the 1.19.0 + 1.29.0
contract legs still bracket the supported range.

## 6. Judgment calls — confirmations and corrections

1. **B2 lazy step-started, as amended by integration — CONFIRMED
   sound.** Final shape: steps open explicitly on model calls
   (`beginStep` on `beforeModelCallEvent`); `ensureStep`'s lazy
   path covers model/content streams lacking explicit step events
   and suppresses content-free steps; the tool phase creates no
   step, so outputs/approvals frame into the producing model step
   (ADR-033 deferral) — the shape ai@6's approval-continuation
   scan requires. Run usage counts model-call steps only.
   No change.
2. **B5 sessionful-denied interpretation — CONFIRMED.** Denied
   interrupt-linked calls resume natively; unlinked seed directly.
   SPEC §10.4 already codifies this ("denied interrupt-linked
   calls resume natively with `approved: false`"); native resume
   preserves the agent's pending execution state, and seeding a
   denied result for a linked call would double-record it. No
   change. (ADR-052 extends the same topology to hook-linked
   calls, with the boolean response.)
3. **B2 classify-path citation-warning limitation — CONFIRMED as
   an accepted v1 limitation.** Recorded in SPEC §5.3 ("Known
   limitation (B2, recorded at B7)"): malformed citations inside
   assembled `CitationsBlock`s drop silently; the delta path
   warns. The citation itself is dropped either way — only the
   warning is missing, on advisory metadata. Threading a warning
   sink into classify is v1.1 work; it does not block v1.
4. **TypeDoc `disableSources` merge fix — CONFIRMED correct.**
   `package.json` carries no `repository` URL and there is no
   public repo yet; source links would be dead or leak local
   paths. TypeDoc is generated from `src`, so documentation
   fidelity is unaffected. Publish checklist item: when the
   repository URL exists, set `repository` in package.json and
   remove `disableSources` so docs link to source.
5. **`InferUIMessageMetadata` @internal vs @public — CORRECTED
   by ADR-053** (§3). The `@internal` duplicate referenced by
   public signatures, plus root `ae-forgotten-export` warnings,
   is a defect; single `@public` definition, exported from root
   and `./next`.

## 7. B8 — the one follow-up batch (scope)

One engineer, one branch off `fix/integration`, three ruling
groups, no other changes:

1. **ADR-051 pack fidelity** (§1.3 implementation direction +
   gate assertions + SPEC/TEST-PLAN text + goldens + changeset).
2. **ADR-052 hook approvals** (§2 scope items 1–6 + TC-S-HOOK1…5
   + F15c fixture + E2E scenario + SPEC/README text).
3. **ADR-053 type dedup** (§3 + goldens + `ae-` gate assertion).

**Re-review bar after B8:** `npm run verify` exit 0 from clean
checkout (B7's clean-verify), `test:e2e` green including the hook
scenario, goldens free of `(undocumented)` public exports and
`ae-` warnings, pack gate green at the new budgets with the
fidelity assertions bite-proven, TC-S-HOOK1…5 present and passing,
tarball rebuilt with sha256 recorded (FF-14: prior evidence void
on source change — B8's bundle replaces it).

## 8. Verdict

**HOLD for B8, then SHIP.** The architecture (P1–P12, ADR-001…053)
is coherent, the implementation conforms to the spec in every
area examined, the research facts hold, and the QA kickback loop
closed its findings with regression tests rather than assertions.
The three B8 items are the difference between "correct" and
"finished": a library whose hover docs are blank, whose SDK's own
approval pattern can't complete the loop, and whose API goldens
carry extractor warnings is not the top-notch deliverable the
commission requires. All three are small, precisely scoped, and
testable. On B8 completion against §7's bar, this review's verdict
converts to **SHIP** without further architect input; remaining
not-verified labels (live AWS AgentCore, npm publish) stand as
recorded and are the user's calls, not design gaps.
