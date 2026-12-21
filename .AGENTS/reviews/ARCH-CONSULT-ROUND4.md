# ARCH-CONSULT-ROUND4 — Rulings on Q-B1-1, Q-B1-2, Q-B1-3 + B1 integration flags

**Architect consultation round 4, 2026-12-21.** Fix batches B1–B5 are
complete. B1 (core translator/driver) raised three questions in
`QUESTIONS-FOR-ARCHITECT.md`; this document rules on each and judges
the two integration flags B1 raised. Every ruling was verified
against source in the batch worktrees and, where the ruling turns on
runtime or SDK behavior, against an executed probe or the installed
packages. Rulings are written as small follow-up commits on the
merged B1–B5 branch; ownership is named per change.

**Summary of decisions**

| Item | Ruling | ADR |
|---|---|---|
| Q-B1-1 restamp warning code | Add 31st code `event-restamped`; translator repair sites emit it | ADR-048 (amends ADR-046.2) |
| Q-B1-2 cleanup grace | Macrotask grace ratified; one shared bounded-cleanup mechanism | ADR-049 (amends ADR-039.3) |
| Q-B1-3 timeout provenance | Timeout = server provenance; abort chunk + fixed reason | ADR-050 (amends ADR-039.5) |
| Flag 1 barrier-pump composition | Sound in structure; two directed fixes (pump close on consumer-return unwind; shared grace primitive) | under ADR-039.7 / ADR-049 |
| Flag 2 D21 second leg | Required: inbound reads stash from `resultProviderMetadata` as fallback | under SPEC §4.5 / QA2-D21 |

---

## Q-B1-1 — Warning code for runId mismatch / sequence regression

### Decision

**Add `event-restamped` as the 31st registry code (ADR-048).** The
translator's two repair sites in `restampEvent`
(`src/core/translator/transition.ts`) emit `event-restamped` instead
of `unknown-event`. `unknown-event` keeps its established meaning:
an event or block shape the adapter does not recognize (the
exhaustive-fallback in `translator/route.ts`, unknown variants in
`accumulate.ts`, unrecognized Strands blocks in the dialect).

### Rationale

- **D47 is the controlling finding.** QA2-D47's complaint was
  precisely mislabeled warning codes ("delta-after-available
  mislabeled `event-after-terminal`"). A restamped event is fully
  recognized and repaired; calling it `unknown-event` is the same
  defect class B1 was sent to fix. Consumers filtering on
  `unknown-event` to detect dialect drift or version skew would
  receive false positives from a contract-repair path.
- **Precedent.** The registry grew 25 → 27 (ADR-029) and 27 → 30
  (ADR-046.2) for exactly this semantic-precision reason. ADR-046.2
  capped nothing; it ruled "registry grows to 30 codes this round"
  and defined the growth mechanics (`warnings:update` + reviewed
  snapshot diff + changeset + SPEC §3.5). A 31st code follows the
  established path.
- **B7 cost is negative.** `check:warnings` asserts registry ==
  snapshot and ≥1 emit site per code. `event-restamped` has two
  emit sites the moment it lands, so no `pendingEmitSites` entry is
  needed and B7's gate re-verification gets simpler, not harder.
- **Scope boundary (normative).** Only *contract-violation repairs*
  emit `event-restamped`: the translator restamping a foreign
  `runId` or a non-advancing `sequence`. By-design re-stamping does
  **not** warn: the AgentCore normalizer's passthrough adoption
  (SPEC §6.5 — the stream layer is the sequence authority) and the
  post-transform `restampSequences` are documented behavior, not
  repairs. B4/B7 must not wire the new code into those paths.
- **Message text.** Keep the current messages (they name the event
  type and the runIds/sequences involved). This matches the
  post-D47 convention B1 itself used for `step-id-mismatch`:
  adapter-generated identifiers in server-side warning messages are
  acceptable; payload excerpts are not, and none are embedded here.

### Required changes (follow-up commit, B1-owned files)

1. `src/core/warnings.ts`: add `"event-restamped"` to
   `AdapterWarningCode` and `ADAPTER_WARNING_CODES` (append at the
   end of both lists, preserving registry order).
2. `src/core/translator/transition.ts`: both `makeWarning` calls in
   `restampEvent` switch to `"event-restamped"`.
3. Run `npm run warnings:update`; commit the `etc/warning-codes.json`
   diff (31 codes) with a changeset (minor: new public warning code
   is additive API).
4. SPEC §3.5: add the code to the table, change "30 codes" to
   "31 codes", cite ADR-048 alongside ADR-029/ADR-046, and add the
   meaning: "`event-restamped` — a canonical event arrived with a
   foreign `runId` or a non-advancing `sequence` and was restamped
   onto the run's cursor (§5.5)."
5. API goldens regen (`check:api` will flag the union change).

### Regression tests

- `transition.test.ts`: "a foreign runId warns and restamps onto the
  run" and "a regressed sequence warns and restamps monotonically"
  assert `event-restamped` and assert `unknown-event` is **not**
  emitted. The unrecognized-event-type test (line ~305) keeps
  asserting `unknown-event`.
- `npm run check:warnings` green at 31 codes with no pending entry.

---

## Q-B1-2 — Cleanup grace: macrotask vs microtask

### Decision

**Ratified. One macrotask turn is the grace (ADR-049, amending
ADR-039.3).** B1's change to `abortGrace` in `src/core/abort.ts`
(commit `3d77c40`) stands. The bounded-cleanup mechanism is
thereafter *one* mechanism: B4's hand-rolled 100-microtask grace in
`closePump` (`src/agentcore/async-queue.ts`) is replaced with the
shared primitive (see Flag 1).

### Evidence (verified independently)

- B1's handler test "consumer cancel tears down without an error
  chunk" failed with `destroys() === 0` under two-microtask grace
  and passes under macrotask grace (commit `3d77c40`).
- Architect's probe (nested async-generator return chains, each
  layer's `finally` awaiting the inner `return()` before its own
  teardown — the driver → framing pump → transport-destroy shape):
  a 2-microtask grace loses the innermost teardown at depth 5; a
  6-microtask grace wins the innermost teardown but still races the
  outer ones; a one-macrotask grace lets the full chain settle at
  every depth tested (2, 3, 5). Microtask-count graces are
  depth-dependent; the macrotask bound is not.

### Rationale

- ADR-039.3's intent — "an already-settling cleanup wins,
  settlement never blocks on an uncooperative upstream" — is only
  well-defined as: a cleanup that progresses **without waiting for
  timers or I/O** wins. The event loop drains the entire microtask
  queue before any timer fires, so one macrotask turn is the exact
  bound for that class, at any nesting depth, including depths
  future layers add. Any fixed microtask count is an arbitrary
  constant that silently breaks when someone adds a layer — the
  failure B1 hit.
- Longer timer graces (10 ms, 100 ms) were considered and rejected:
  they delay abandonment of genuinely hung cleanups and make
  teardown timing nondeterministic in tests, for no determinism
  gain over the macrotask bound. Awaiting `return()` unconditionally
  reintroduces QA2-D1.
- **Accepted bound, stated plainly:** a cleanup that perpetually
  reschedules microtasks starves the timer — and equally starves
  every alternative mechanism, since all continuations are
  microtasks. That is a non-cooperative upstream outside the
  threat model; run settlement itself already happened on the
  abort-race win (ADR-039.3: settlement does not wait for cleanup).
- Latency cost is ~1 ms against the QA2-D1 100 ms probe bound.
  `setTimeout` exists in every target runtime (Node ≥22, browsers,
  edge workers); the zero-dependency core gains no dependency.

### ADR-039.3 amendment text (fold into ARCHITECTURE.md)

> 3. **Bounded cleanup.** `returnIteratorBounded(iterator, signal)`
> fires `iterator.return()`, races it against the abort promise
> plus a **one-macrotask grace**, and never blocks settlement on an
> uncooperative upstream; late rejections are caught. The grace is
> defined by progress class, not by count: a cleanup already
> settling through microtasks (nested generator returns, transport
> teardown) always wins within one macrotask turn, while a cleanup
> parked on timers or I/O is indistinguishable from hung and is
> abandoned. Fixed microtask-count graces are prohibited — they are
> depth-dependent and break when a layer is added (ADR-049).
> Settlement (terminal intents / controller close) happens on
> abort-race win, not after cleanup. This primitive is the *only*
> bounded-cleanup mechanism; no module hand-rolls its own grace.

### Required changes

1. ARCHITECTURE.md: ADR-039.3 replaced with the text above
   (recorded as ADR-049).
2. `src/core/abort.ts`: no code change (B1's implementation already
   matches); the `abortGrace` comment already states the principle
   — keep it.
3. B4's `closePump` grace replaced (Flag 1, fix ii).

### Regression tests

- Existing: handler test "consumer cancel tears down without an
  error chunk" (the original failing repro) stays green.
- New, `src/core/abort.test.ts`: (a) a ≥3-level nested generator
  return chain completes its innermost teardown under
  `returnIteratorBounded` with an aborted signal; (b) a cleanup
  parked on a timer is abandoned — `returnIteratorBounded` settles
  without awaiting it (assert settlement order, not wall-clock).

---

## Q-B1-3 — Timeout abort provenance

### Decision

**Timeout is server provenance (ADR-050, amending ADR-039.5).** A
run aborted because its deadline fired emits the wire `abort`
chunk, with reason `"The run exceeded its time limit."` Client
disconnect and consumer cancellation remain signal provenance (no
abort chunk). The error classification is rejected: a timeout is
an aborted outcome, never an error.

### Rationale

Provenance exists to answer one question: *does the still-connected
client need to be told the run was cut short?* (ADR-021: the
client that pressed stop already knows; a disconnected client is
not listening.) A server-side `timeoutMs` is a server policy
cutoff with the client still connected — the exact case provenance
"server" was created for. The current signal classification
misinforms that client:

- Verified in the installed SDKs (ai@7.1.16 `ui-runtime`, ai@6.0.351
  dist): an `abort` chunk sets `isAborted = true`, which reaches
  the client's finish callback as `isAborted: true` and
  `outcome: {status: "aborted"}`. Without it, the finish callback
  reports `isAborted: false` and a non-aborted outcome.
- Without the abort chunk the only remaining signal is
  `finishReason` — `"interrupted"` on v7, but the ADR-032 probe
  degrades it to `"other"` on v6 (the user's app). On v6 a timed-out
  run is therefore indistinguishable from a normal completion of
  truncated content: finish{other}, isAborted false. Consumers
  driving "response stopped" UI or auto-continuation from these
  signals would act on a false completion.
- Error classification (run-error + error chunk) was considered
  and rejected: abort is an outcome, never an error (SPEC §5.5
  driver contract). An error chunk puts the chat into `error`
  status and fires `onError` for a deliberate policy cutoff,
  misrepresenting it as an upstream failure.

### Implementation (verified feasible end-to-end)

- `composeSignals` turns `timeoutMs` into `AbortSignal.timeout`
  (chat-stream.ts composes `[options.signal, request.signal,
  timeoutMs]`). Verified by probe on Node: `AbortSignal.timeout`'s
  reason is a `TimeoutError` DOMException, and `AbortSignal.any`
  propagates the first-firing input's reason — `TimeoutError` when
  the deadline wins, `AbortError` when disconnect wins. A
  reason-based split is therefore correct under both races.
- `resolveAbortProvenance` (`src/core/abort.ts`) becomes:
  signal aborted **and** `signal.reason` is TimeoutError-named →
  `"server"`; signal aborted otherwise → `"signal"`; not aborted →
  `"server"` (unchanged). Reuse the existing `isAbortNamed`
  discrimination (name check), narrowed to `TimeoutError`.
- The driver sets the canonical reason: in `syntheticTerminal`'s
  aborted path (driver.ts), when the session's signal aborted with
  a TimeoutError reason, the synthetic `run-aborted` carries
  `reason: "The run exceeded its time limit."` — adapter-authored
  fixed text (ADR-045.2 discipline), so the abort chunk, the
  outcome, and observers all carry it, and `canonicalToUIMessageChunks`
  replays it without needing the signal. Plain signal aborts keep
  no reason (no chunk is emitted for them anyway); source-emitted
  `run-aborted` reasons pass through untouched.
- The emitter needs no change: `emitRunAborted` already branches on
  `resolveAbortProvenance(context.signal)`.
- **Documented edge:** a consumer-supplied signal aborted with a
  TimeoutError reason (e.g. their own `AbortSignal.timeout`
  composed upstream) also resolves to server provenance. That is
  the correct semantics — a deadline reached while the client is
  connected — and is documented as such in the
  `resolveAbortProvenance` doc comment and SPEC §5.5/§7.1 wording.

### ADR-039.5 amendment text (fold into ARCHITECTURE.md)

> 5. **Provenance:** the driver records abort provenance and passes
> it to the emitter; the `abort` chunk is emitted only for
> `"server"` (ADR-021). `"signal"` means the run signal aborted
> for a client-side cause (disconnect, consumer cancellation).
> `"server"` means the source emitted `run-aborted` without the
> signal firing, **or the signal aborted because a deadline fired**
> (`TimeoutError` reason, as produced by `AbortSignal.timeout` /
> `timeoutMs`) — the client is still connected and must be told.
> A deadline-aborted run's synthetic `run-aborted` carries the
> fixed reason `"The run exceeded its time limit."`
> `canonicalToUIMessageChunks` gains the same provenance from its
> `signal` option. (ADR-050.)

### Required changes (follow-up commit; B1 owns core/emitter, B4 owns handler tests)

1. `src/core/abort.ts`: `resolveAbortProvenance` reason split +
   doc comment update (the `AbortProvenance` type doc currently
   lists timeout under `"signal"` — correct it).
2. `src/core/translator/driver.ts`: `syntheticTerminal` aborted
   path sets the fixed timeout reason when the session signal's
   reason is TimeoutError-named. The session already holds the
   signal (`isAborted` closure); thread the reason check through
   `settleAborted`.
3. `src/next/handler.test.ts`: the timeout test B1 updated in
   `3d77c40` flips back — timeout now expects
   `[…, abort{reason:"The run exceeded its time limit."}, finish]`;
   the client-disconnect test continues to expect no abort chunk.
4. SPEC §5.5/§7.1 provenance wording updated to the ADR-050 text;
   TEST-PLAN timeout cases (TC-H family) updated to expect the
   abort chunk.

### Regression tests

- `abort.test.ts` unit cases: TimeoutError-reasoned abort →
  `"server"`; AbortError-reasoned abort → `"signal"`; unaborted →
  `"server"`; composed signal where disconnect fires first →
  `"signal"`, where timeout fires first → `"server"`.
- Oracle legs (both majors): timeout-settled stream → final
  `onFinish` observation `isAborted: true`; disconnect-settled
  stream → no abort chunk in the chunk sequence.
- Handler test: timeout mid-stream retains partial text, emits
  abort chunk with the fixed reason, outcome `aborted` (not error).

---

## Flag 1 — Barrier pump composition (QA2-D4)

### Judgment

**The composition is sound in structure; two directed fixes are
required before QA re-review.** Bounded returns compose
layer-by-layer — driver bounded-returns the source iterator, the
source's `finally` bounded-returns the frame iterator (body
destroy proven deterministic by B1's handler test under the
macrotask grace), the pump's `close()` bounded-returns the
downstream normalizer. B1's worry that "the pump should abort the
run signal on consumer cancel" is answered by the layering: at the
source layer, iterator `return()` *is* the cancellation signal;
the run signal belongs to the driver/handler layer, which already
settled. No signal plumbing into the pump is needed.

Two defects in the current B4 code break the chain's last link:

1. **`streamFrames` never closes the pump on consumer-return
   unwind.** In `src/agentcore/source-stream.ts`, the `finally`
   block calls `pump.close()` only when a terminal outcome exists;
   the normal/abort paths rely on `pump.finish()` after the
   try/finally for EOF synthesis. When the consumer calls
   `return()` mid-stream, execution unwinds through `finally` and
   never reaches `finish()` — so the pump is neither closed nor
   finished, and the downstream normalizer's own cleanup (its
   `finally` blocks, its bounded return of its input iterator)
   never runs. Today this leaks nothing external (the transport
   body is destroyed by the same `finally`), but it violates
   ADR-039.7's letter ("consumer `return()`/`settleAborted` calls
   `pump.close()`") and leaves teardown completeness dependent on
   the downstream holding no resources — a fragile accident.
   **Fix:** track normal loop completion with a flag; in `finally`,
   call `pump.close()` when unwinding via consumer return (flag
   unset) or when a terminal outcome exists (current behavior).
   The normal-EOF and abort paths keep `finish()` (abort-path
   finish is intentional: it drains and settles aborted per
   ADR-042/B4's settlement design). Do not close unconditionally —
   `finish()` early-returns on a closed pump, which would break
   EOF synthesis on the normal path.
2. **`closePump` hand-rolls a 100-microtask grace.** Under ADR-049
   this is a second, depth-dependent bounded-cleanup mechanism.
   **Fix:** replace the grace loop with the shared primitive —
   `returnIteratorBounded(downstream, race)` semantics (fire
   return, race against abort + macrotask grace). `closePump`
   already closes the input queue first, which wakes a downstream
   parked on input so its `next()` settles and the return proceeds;
   keep that ordering. If `returnIteratorBounded`'s signature
   cannot express "also wait for pumpPromise within the same
   grace", export the grace from `core/abort.ts` as a named helper
   rather than re-implementing it — one mechanism, one definition.

### Regression test

Consumer-cancel composition test (source level): drive the
AgentCore source one frame, call `iterator.return()`, then assert
deterministically (after one macrotask flush, no sleeps): transport
body destroy called **and** the downstream normalizer's teardown
ran (observable via a probe downstream or pump state). This is the
test that proves the full chain, which B1's handler test proves
only down to the body.

---

## Flag 2 — D21 second leg (`resultProviderMetadata` inbound)

### Judgment

**Required. B1's start-chunk stash is not sufficient alone.** The
gap is mechanical and verified in both installed SDK majors:

- The emitter puts the §4.5 stash on the `tool-input-error` chunk
  (B1, `chunk-builders.ts`) intending preservation. The SDK's
  stream state assembles `tool-input-error` as state
  `"output-error"` and parks chunk `providerMetadata` in
  **`resultProviderMetadata`** — in both the existing-part and
  new-part branches (ai@7.1.16 `ui-runtime` `updateToolPart`;
  ai@6.0.351 dist lines 6350/6369, same mapping).
- When a genuine `tool-input-start` carrying the stash preceded the
  error, `callProviderMetadata` survives and B1's main leg holds.
  On the repair path — input error synthesized without a preceding
  stash-carrying start (available-without-start with unparseable
  input, output-without-input) — the stash exists **only** in
  `resultProviderMetadata`, and B3's inbound conversion
  (`messages-in-tool.ts`, reads `part["callProviderMetadata"]`
  only) drops the reasoning signature.
- The SDK's own `convertToModelMessages` applies exactly the
  fallback being directed here (ai@6 dist line 10100:
  `callProviderMetadata ?? (state === "output-error" ?
  resultProviderMetadata : undefined)`). Mirroring the SDK's
  precedence keeps our history conversion consistent with the
  platform's.

### Required change (B3-owned file)

`src/ai-sdk/messages-in-tool.ts`: the stash read becomes
`callProviderMetadata` first, falling back to
`resultProviderMetadata` when the call-side stash is absent (or
carries no `reasoningSignature`). Call-side wins when both are
present — it is the call's own carriage; the result side is the
fallback for the output-error assembly path. No outbound change:
`messages-out-parts.ts` already writes `callProviderMetadata`.

### Regression test

Round-trip on both majors: canonical stream with a reasoning
signature followed by a tool call whose input fails to parse on the
repair path (no genuine start) → chunks → `readUIMessageStream`
oracle → `uiMessagesToCanonical` → assert the canonical tool call
carries the original `reasoningSignature`. A companion case asserts
call-side precedence when both metadata slots carry a stash.

---

## Ownership summary for the integrator

All rulings land as one follow-up commit (or two: core rulings,
then B3/B4 legs) on the merged B1–B5 branch, before B6/B7 and QA
re-review:

| Change | Files | Batch owner |
|---|---|---|
| `event-restamped` code + emit sites + snapshot + changeset | `core/warnings.ts`, `core/translator/transition.ts`, `etc/warning-codes.json`, `.changeset/` | B1 |
| Timeout provenance + fixed reason | `core/abort.ts`, `core/translator/driver.ts` | B1 |
| Handler timeout test flip | `next/handler.test.ts` | B4 (test-only) |
| Pump close on consumer-return unwind + shared grace | `agentcore/source-stream.ts`, `agentcore/async-queue.ts` (+ maybe `core/abort.ts` grace export) | B4 |
| D21 inbound fallback | `ai-sdk/messages-in-tool.ts` | B3 |
| SPEC §3.5/§5.5/§7.1 + TEST-PLAN wording | `.AGENTS/planning/` | manager fold |
| API goldens regen | `etc/` goldens | integrator |

QA re-review bar additions: the five regression tests named above
exist and pass; `check:warnings` green at 31 codes; no
`event-restamped` emission from the AgentCore normalizer or
`restampSequences` paths (grep-verifiable).
