# ARCH-CONSULT-E1 — Architect rulings on E1's three questions

Architect, consultation round 2 (2026-12-21). Manager: fold the SPEC /
TEST-PLAN edits below verbatim, record ADR-030/031 in ARCHITECTURE.md,
and dispatch E2 with the three fix commits as its first work on the
stacked branch. E1's foundation is otherwise cleared to build on (see
assessment at the end).

---

## Q-E1-1 — accumulateMessage tool-result placement

**Ruling: REJECT inline placement. MODIFY the signature.**
`accumulateMessage` returns canonical history form — a message
sequence, not one assistant message with inline results:

```ts
accumulateMessage(events: AsyncIterable<CanonicalEvent>): Promise<{
  messages: readonly CanonicalMessage[];
  outcome: RunOutcome;
}>
```

**Reasoning + evidence.** Canonical history form is already decided
and load-bearing: §4.3 ("`tool-result` parts in a separate following
`tool` message"), the pairing invariant AC-13, TC-M06/M11, and E1's
own `messages.ts` doc ("A `tool` role message contains only
`tool-result` parts. An assistant message contains
text/reasoning/tool-call/… parts"). Inline placement creates a second
canonical shape that every consumer must special-case:
`canonicalToStrandsMessages` (§4.4) has no tool-result case in its
assistant mapping, so a persisted accumulated message re-entering
history would silently lose results — a P5 pairing violation and a
P6 silent-degradation. §3.6's "the final `CanonicalMessage`" was the
spec defect that forced E1's reading; the fix belongs in the
signature, not in a documented exception. E1's "complicates
finish-hook persistence" concern dissolves: `RouteFinishEvent.message`
is a UI message built by `canonicalToUIMessages`, which folds/merges
the sequence into one UI message (merge rule added below).

**Splitting rule (normative, mirrors §4.3).** Accumulation folds parts
in stream order into a current assistant segment. A pending tool
message collects `tool-result` parts. Flush the pending tool message
(emit it after the current segment, start a fresh segment) when a
non-`tool-result` part arrives and every tool call in the current
segment has a result, or at `step-finished` / run terminal. Results
are ordered by their calls' order in the segment. Calls still
unpaired at terminal stay in their segment (honest frontier state;
§4.3 frontier rules govern re-entry). `run-started.messageId` goes on
the first assistant segment only; later segments carry no `id`.
`step-start` parts stay in the segment where they occurred. Redaction
(§3.6) is unchanged and applies within segments.

**SPEC edits (manager folds):**
1. §3.6, first sentence → "`accumulateMessage` (§10.2) folds a
   canonical event stream into the final message sequence in
   canonical history form (§4.3) + `RunOutcome`…" and add the
   splitting rule above as a bullet.
2. §10.2 signature → the `messages` form above.
3. §4.2 add merge rule: "Consecutive assistant segments separated
   only by `tool` messages merge into one UI message: results fold
   into matching tool parts, segment parts concatenate in order,
   `step-start` parts are preserved, the merged `id` is the first
   segment's `id` (else `generateId()`), metadata from the first
   segment."
4. §7.2 pipeline sentence → "…with the accumulated messages built by
   `accumulate.ts` (redaction applied, §3.6) merged by
   `canonicalToUIMessages` into the single finish message…".
5. §4.4 add: "A `tool-result` part inside an `assistant` message is
   corrupt canonical history → `AdapterInputError` (ADR-028)."

**TEST-PLAN edits:** TC-D01–D03 assertions retarget from
`message.parts` to the `messages` sequence; F21's accumulated
assertion reads "first assistant segment's text part"; add **TC-D04**:
stream text → tool call → result → step → text accumulates to
`[assistant, tool, assistant]` satisfying AC-13 pairing, and
`canonicalToUIMessages` merges it to one UI message deep-equal to the
oracle final message for the same stream.

**Code changes — E2 fix commit #1 (first commit on the stacked
branch, before any messages-out work):**
- `src/core/accumulate.ts`: return `{ messages, outcome }`; assembly
  applies the splitting rule (new pure helper, e.g.
  `accumulate-split.ts`); delete the inline-placement doc paragraph
  (it contradicts `messages.ts`).
- `src/core/accumulate-state.ts`: assembly-time split only;
  `appendToolResult` and handlers in `accumulate-tools.ts` unchanged.
- `src/core/accumulate.test.ts`: update expectations to sequences;
  add TC-D04 cases.
- `src/core/index.ts`: export the result type if named; regenerate
  API Extractor report.

**E2 seam duties:** implement §4.2 fold+merge; converters assume the
invariant and fail fast on inline results per SPEC edit 5.

**ADR-030 (record):** accumulateMessage returns canonical history
form; single-message return rejected because it forced a second
canonical shape.

---

## Q-E1-2 — ChunkEmitter intent contract

**Ruling: ACCEPT the seam. MODIFY `ChunkEmitter` to return warnings
as values, and harden the driver.**

```ts
export type ChunkEmitterResult<Output> = {
  readonly outputs: readonly Output[];
  readonly warnings: readonly AdapterWarning[];
};
export type ChunkEmitter<Output> = (
  intent: TranslatorIntent,
) => ChunkEmitterResult<Output> | undefined; // undefined = no outputs, no warnings
```

**Reasoning + evidence.** The intent-as-canonical-event seam is right
(P3 one vocabulary; intents feed `accumulateMessage`/`onIntent`
directly; §5.5 already names `ChunkEmitter` the per-dialect output
strategy). But as built, the emitter has no warning channel, and
§5.6 assigns it three warning-producing duties: source dedup
(`source-deduped`), data-name validation (`data-name-invalid` /
`data-name-reserved`, via core `data-names.ts`), and ADR-023
descriptor mapping. Core trackers pass `source`/`data`/`raw` through
untouched (`route.ts`), so those warnings currently have nowhere to
go except a side-channel callback — untestable in pure transition
tests (TC-T15 asserts them at translator level) and a second warning
path beside `TransitionResult.warnings`. Warnings-as-values keeps
one channel: `transition` aggregates tracker warnings then emitter
warnings in intent order; the driver already forwards
`result.warnings` to hooks. Separately, `mapIntents`/`applyEvent`
let an emitter throw escape `driveTranslator`, violating P4
(nothing throws across the boundary once streaming starts).

**Contract (normative; add to §5.5 and `state.ts` docs):**
- Intents satisfy the §3.4 pairing invariants; the emitter may assume
  start-before-delta and first-terminal-wins.
- The emitter is exhaustive over the union, total, and non-throwing
  for well-formed intents. `undefined` means "no chunk
  representation" (e.g. `raw`, which drops silently — TC-T16 governs;
  §5.6's "+ `unknown-event` warning" is superseded, see edit below).
- Emitter instances are per-run (factory-created) and may hold
  closure state (source-dedup set). Never shared across runs.
- Core owns `providerExecuted` resolution and locking (E1's
  `tool-input-tracker` already does this; intents carry the locked
  value). The emitter forwards it verbatim and never re-resolves
  from `clientTools`. §5.6's resolution paragraph is amended to say
  resolution happens in the core translator; behavior and TC-T22 are
  unchanged.
- The emitter owns the §5.6 mapping: ADR-023 descriptor mapping,
  source dedup, data-name validation, framing chunks from step/run
  intents (`start.messageId` = intent `messageId` ?? factory
  `generateId()`).

**SPEC edits:**
1. §5.5: replace the `ChunkEmitter` mention with the result type +
   contract above.
2. §5.6 tools bullet: resolution sentence → "resolved once per tool
   call in the core translator and locked at start (RC-3, F3.1); the
   chunk edge forwards the locked value…".
3. §5.6 data bullet: "`raw` → dropped silently (the ingress
   `unknown-event` warning is the recorded one; TC-T16)".
4. §5.6 sources bullet: append "the `source-deduped` warning flows
   through the emitter result (§5.5)".

**TEST-PLAN edits:** TC-T15/TC-T16 note "asserted through
`transition` with the production chunk emitter"; add **TC-T26**
(emitter warnings aggregate after tracker warnings, in intent order)
and **TC-T27** (emitter throws `AdapterInvariantError` → driver
settles `run-error`, generator does not throw — P4).

**Code changes — E2 fix commit #2:**
- `src/core/translator/state.ts`: `ChunkEmitterResult` type, new
  `ChunkEmitter` signature, contract docs.
- `src/core/translator/transition.ts`: `mapIntents` aggregates
  emitter warnings.
- `src/core/translator/driver.ts`: wrap the `transition` call in
  `applyEvent`; any throw settles via the existing synthetic
  run-error terminal.
- `transition.test.ts`, `driver.test.ts`, `property.test.ts`: update
  emitter lambdas to the result shape; add TC-T26/T27.
- `src/core/index.ts`: export `ChunkEmitterResult`; regenerate API
  report.

**E2 seam duties:** `createChunkEmitter(options)` factory in
`src/ai-sdk/chunks.ts`; `canonicalToUIMessageChunks` wires
`driveTranslator` `hooks.onWarning` to `options.onWarning` so tracker
and emitter warnings reach one sink.

**ADR-031 (record):** emitter warnings are values on the transition
result; side-channel warning callbacks rejected.

---

## Q-E1-3 — Unparseable fragments vs authoritative input

**Ruling: ACCEPT E1's recommendation. Forward the authoritative
input; warn `tool-input-unparseable`. No registry amendment.**

First, a correction to the consult framing: this question governs
**TC-T07 and A01**, not TC-T08. TC-T08 (output-without-input, RC-15)
is unaffected and stands as written.

**Reasoning + evidence.** P2 designates assembled blocks as the
source of truth for tool input; fragments are the streaming
representation (R1 §9.1: deltas forwarded verbatim, the available
event's input is final). §5.4 already rules "authoritative wins" for
parseable disagreement (`tool-input-reconciled`, F19). Discarding a
valid authoritative input because advisory fragments garbled —
possible via transforms or a dialect bug — destroys a fact the
adapter holds, the mirror image of P6 fabrication. The existing
code `tool-input-unparseable` fits exactly: it names the fact
(fragments unparseable); the outcome differs by context and the
message distinguishes. The 27-code registry (ADR-029) stays closed;
no amendment warranted.

**Behavior matrix (canonical core, at `tool-input-available`):**
- No fragments accumulated → forward `input`, no warning.
- Fragments parse, deep-equal → forward, no warning.
- Fragments parse, differ → forward + `tool-input-reconciled`.
- Fragments fail parse → **forward + `tool-input-unparseable`**
  (message: "…could not be parsed; authoritative input forwarded").
- Cap already tripped → call is `input-error`
  (`tool-input-truncated`); a later available is
  `event-after-terminal` and ignored. The cap is a safety bound on
  authoritative input too (dialect duty below).

**Dialect leg (E2, Strands source):** at block stop, if an assembled
`ToolUseBlock.input` exists, emit `tool-input-available` with it
(core reconciles per the matrix). If none exists and fragments fail
parse, emit `tool-input-error` (`ToolInputParseError`,
`inputText` = fragments) and emit `tool-input-unparseable` through
the source's `onWarning`. If the assembled input's serialized size
exceeds `maxToolInputBytes`, emit `tool-input-error`
(`ToolInputTooLargeError`) + `tool-input-truncated` instead of
available. Warning ownership rule: whichever layer detects the parse
failure emits the warning, once.

**SPEC edits:**
1. §5.4 bullet 2 → two bullets: (a) dialect block-stop parse failure
   with no assembled input → `tool-input-error` +
   `tool-input-unparseable`, run continues; (b) core reconciliation
   at `tool-input-available` per the matrix above.
2. §3.5 meaning → "`tool-input-unparseable` — streamed tool-input
   fragments could not be parsed as JSON; when an authoritative
   input exists it is forwarded, otherwise a tool-input error is
   emitted (§5.4)."

**TEST-PLAN edits:**
- TC-T07 splits: **TC-T07a** (canonical: truncated deltas +
  `tool-input-available{input:{a:5}}` → available forwarded with
  `{a:5}` + `tool-input-unparseable`; run continues) and **TC-T07b**
  (dialect: truncated fragments, no assembled input →
  `tool-input-error` with `inputText` + `tool-input-unparseable`).
- Add **TC-T07c**: cap tripped, then available → ignored,
  `event-after-terminal`.
- A01: same split (canonical leg forwards authoritative; dialect
  leg errors); `''` → `{}` unchanged.

**Code changes — E2 fix commit #3:**
- `src/core/translator/tool-input-tracker.ts`:
  `reconcileAvailable` failed-parse branch forwards `event.input`
  (status `input-available`, intent emitted) with the
  `tool-input-unparseable` warning; remove the now-unused
  `ToolInputParseError`/`inputErrorIntent` use there (the error
  class stays in `errors.ts` for the dialect).
- `tool-tracker.test.ts`: update the unparseable expectations to
  TC-T07a; add TC-T07c.
- Accumulation unchanged (dialect-leg `tool-input-error` still
  accumulates as an error result part).

---

## Foundation assessment (E1, commit f675c06)

E1's foundation is sound and aligned with the principles: a pure
transition core with explicit state (P5 pairing enforced by
construction), repair-inbound/strict-outbound with the fail mode
(P3), output-without-input repair that synthesizes lifecycle only
(P6/RC-15), `Map`-keyed accumulation, pull-based driver with
terminal settling (P4), and `providerExecuted` locked at a single
resolution point in core — better than §5.6's implied chunk-edge
resolution, ratified in Q-E1-2. Nothing in the foundation blocks
E2–E4 once the three fix commits above land (Q-E1-1's signature is
the only breaking change; it goes first). One blemish: `accumulate.ts`
documented inline placement as design while `messages.ts` stated the
opposite invariant — an internal contradiction E1 should have caught
without asking; the fix commit reconciles the docs.

Deviations — all ratified, with conditions:
- **Boundaries TS resolver:** ratified. Boundaries v7 over NodeNext
  `.js` specifiers needs it; R5 pre-approved the fallback; the gate
  is enabled and verify is green.
- **`errors.ts` `max-classes-per-file` off:** ratified — SPEC §8's
  cohesive hierarchy is one module by design.
- **Test lint relaxations:** ratified as scoped — `require-await`
  off for async-generator fixtures, size/complexity off,
  `no-unnecessary-condition` demoted to warn (not off);
  strictTypeChecked and the `no-unsafe-*` family still apply to
  tests, so type honesty is retained.
- **Coverage excludes:** ratified — `ports.ts`, `messages.ts`,
  `event-base.ts`, `tool-events.ts` verified type-only (no runtime
  exports in `ports.ts`); barrels standard. Condition:
  `promise-interop.ts` exports nothing today; its exclude is removed
  in the same commit that adds real interop code.
- **Two `v8 ignore` branches:** ratified — both are
  defensive-unreachable fallbacks with explanatory comments
  (transition `runId` fallback; driver settled-outcome fallback),
  translator otherwise at 100%. Condition: the count stays at two;
  any new ignore needs an architect note, and QA greps the count.
