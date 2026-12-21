# TEST PLAN + QA GATES — Strands ↔ Vercel AI SDK Adapter

- Author: Test Architect P2 (planning swarm)
- Date: 2026-12-21
- Status: binding on the QA swarm; engineering builds to this plan, QA executes it verbatim.
  **Revision 2026-12-21 (architect rulings folded in):** amended per
  `.AGENTS/reviews/ARCH-REVIEW-TESTPLAN.md` (T-1…T-14), `ARCHITECTURE.md`
  (ADR-001…ADR-031, fitness functions FF-1…FF-14), and
  `.AGENTS/reviews/ARCH-REVIEW-SPEC.md` (RC-1…RC-17). Where this plan and a
  ruling conflict, the ruling wins and this plan has been amended to match.
  **Spot-review fix pass 2026-12-21:** amended per
  `.AGENTS/reviews/ARCH-SPOTREVIEW-RC123.md` §4 items 6–10 (F1.1–F1.6,
  F2.1–F2.3, F3.1 test legs). Q-TP1 and Q-TP2 are answered by ADR-029: the
  warning registry is 27 codes (`model-retry-restream`, `input-redacted`
  added); no warning assertion is pending and no allowlist covers either code.
- Sources (read in full): `.AGENTS/MANAGER-BRIEF.md`,
  `.AGENTS/research/R1-vercel-ai-sdk.md` (AI SDK oracle + invariants, v5/v6/v7),
  `.AGENTS/research/R2-strands-ts-sdk.md` (@strands-agents/sdk 1.29.0 event catalogue + wire JSON),
  `.AGENTS/research/R3-agentcore-runtime.md` (AgentCore SSE/envelope/session findings),
  `.AGENTS/research/R5-code-quality-patterns.md` (§4 testing, §6 Engineering Standards ES-01…ES-40),
  `.AGENTS/planning/SPEC.md` (canonical vocabulary §3.3, as ruled by RC-1…RC-17),
  `.AGENTS/planning/ARCHITECTURE.md`, both architect reviews, R4 (packaging gates, skimmed),
  and the user's `lib/wire.ts` (legacy WireEvent shapes, architect-verified).

## 0. Ground rules and binding decisions

1. **TypeScript only** (ES-01). No Python code, fixtures, or docs anywhere. Every
   fixture in this plan is TypeScript-Strands-shaped. Python envelope variants from
   R2/R3 are explicitly out of scope and must not appear as test inputs.
2. **Canonical vocabulary** is SPEC §3.3 as ruled (`run-started`, `step-started`,
   `text-start`, `tool-input-delta`, `tool-progress`, `run-finished`, `run-error`,
   `run-aborted`, `data`, `raw`, …), with base fields `runId` + `sequence` on
   every event (RC-12/RC-16). Fixture expectations bind to these names and
   fields exactly.
3. **Deterministic ids in every test.** All stream tests inject
   `generateId` = a counter producing `msg-1`, `txt-1`, `txt-2`, `rsn-1`, `step-1`,
   `src-1`, … in minting order, and `runId: 'run-1'`. `toolCallId`s are never
   minted by the adapter; they pass through from Strands (`tooluse_1`, …).
   Expected outputs below are written against this scheme, so they are exact,
   not illustrative.
4. **The oracle is law, on both majors.** Any stream the adapter emits must
   survive `readUIMessageStream({ terminateOnError: true })` from **both**
   `ai@6.0.351` and `ai@7.1.16` with zero `onError` firings (R1 §8, ES-31 as
   amended by ADR-001/ADR-022). The adapter emits only the v6∩v7 chunk subset
   (no `reset-step` or other v7-only chunks). A test that only checks chunk
   arrays is necessary but never sufficient.
5. **No snapshots for streams** (ES-28). Stream assertions are explicit,
   order-sensitive `toEqual` sequences written literally in the test.
6. **Dual-major legs (ADR-001, T-1):** peer `ai: ^6.0.0 || ^7.0.0`. Oracle,
   typecheck, and consumer-smoke legs run on `ai@6.0.351` **and** `ai@7.1.16`
   (smoke matrix: Node 22/24 × ai 6/7). The E2E example's primary stack is
   `ai@^6` + `@ai-sdk/react@^3` (the user's actual stack); the ai7 leg is
   build + oracle only. Strands contract legs run against pinned
   `@strands-agents/sdk@1.29.0` **and** `@strands-agents/sdk@1.19.0` (the
   user's range floor), plus a latest-1.x drift report (G25).
7. **Architect rulings are folded in; there are no P1-conditional tests left.**
   The load-bearing rulings for expected outcomes: no `reset-step` anywhere
   (retry closes the draft as its own step, F20; redaction repairs the
   accumulated message sequence, F21/ADR-024/ADR-030); server-detected abort emits `abort` +
   an interrupted `finish` — `finish{finishReason:'interrupted'}` on ai@7,
   `finish{finishReason:'other'}` on ai@6 (F14/ADR-021 as amended by
   ADR-032's capability probe; canonical outcomes keep `interrupted` on
   both majors); tool progress is a
   transient `strands-tool-progress` data chunk, never a preliminary output
   (F08); approval pause finishes interrupted (same major split), never `tool-calls` (F15);
   pre-stream transport failures surface as a masked `error` chunk on HTTP
   200 — there is no 502 path (TC-H09/H10, ADR-020); request body cap default
   is 10 MB (TC-H08); unknown non-streaming JSON becomes a `strands-response`
   data part, never fabricated text (F26b/RC-13); canonical data names are
   dash form (ADR-025); all warning assertions use the 27-code registry
   (RC-7 as amended by ADR-029, §3.5 of SPEC as ruled). The only pre-written fallback remaining is RC-15's
   output-without-input oracle fallback (§4.1 item 8).

---

## 1. Test strategy

### 1.1 Layers

| Layer | What it proves | Runner / location | Real vs mocked |
|---|---|---|---|
| **L1 Unit** | Pure functions and the pure `transition(state, event)` core do exactly one thing correctly | Vitest 5.1.2, colocated `src/**/*.test.ts` beside the module | Everything faked at the port boundary: hand-written async-generator fakes typed against the ports (never `vi.mock` of SDK modules). No network, no timers, no filesystem except fixture reads. |
| **L2 Contract** | The adapter speaks both SDKs' real languages: AI SDK accepts our output on both majors; our Strands types match the real SDK at both range ends | Vitest, `src/**/*.test.ts` + `src/**/*.test-d.ts` (typecheck mode) | **Real** `ai@6.0.351` + `ai@7.1.16` oracles (`readUIMessageStream`, `uiMessageChunkSchema`, `validateUIMessages`); **real** `@strands-agents/sdk@1.29.0` + `@strands-agents/sdk@1.19.0` (fake-`Model` agent probes + `Message.fromJSON` round-trips). Only the model/provider and the network are fake. |
| **L3 Integration** | The Next.js route handler behaves correctly as an HTTP endpoint | Vitest, `src/next/*.test.ts` | Real `Request`/`Response` objects (undici), real handler code, fake `AgentCoreTransport` port implementation returning scripted byte streams. Real `AbortController`. |
| **L4 E2E** | The whole chain works in a browser: mock AgentCore → tarball-installed adapter → Next.js → `useChat` UI | Playwright 1.66.1 against the built example app; `e2e/` package | Real HTTP everywhere, real `next build` + `next start`, real Chromium. The only fake is the AgentCore server (TypeScript mock emitting recorded Strands events). Live AWS is out of scope (manager brief). |
| **L5 Packaging** | `npm install` works for a stranger on either AI SDK major | Shell scripts under `scripts/`, run by `npm run test:smoke` / `check:package` | Real `npm pack`, real installs into clean temp dirs, Node 22/24 × ai 6/7 matrix, real `publint`/`attw`/API Extractor. |

### 1.2 Colocated layout (ES-27)

Tests live beside the module they test; fixtures live beside the dialect that
owns them. No `__tests__/` folders, no `tests/` mirror tree.

```text
src/
  core/
    events.ts            events.test.ts        events.test-d.ts
    messages.ts          messages.test.ts
    errors.ts            errors.test.ts
    abort.ts             abort.test.ts
    bridge.ts            bridge.test.ts
    accumulate.ts        accumulate.test.ts   (final-message fold; redaction repair, ADR-024)
    compose.ts           compose.test.ts
    transforms.ts        transforms.test.ts
    observers.ts         observers.test.ts
    translator/
      transition.ts      transition.test.ts
      text-block-tracker.ts    text-block-tracker.test.ts
      tool-call-tracker.ts     tool-call-tracker.test.ts
      step-tracker.ts          step-tracker.test.ts
      driver.ts          driver.test.ts
  strands/
    guards.ts            guards.test.ts
    from-strands-event.ts  from-strands-event.test.ts
    to-strands-messages.ts to-strands-messages.test.ts
    fixtures/            (F-series inputs + expected canonical events)
  agentcore/
    sse-parser.ts        sse-parser.test.ts
    envelope.ts          envelope.test.ts
    legacy-wire.ts       legacy-wire.test.ts  (WireEvent dialect, ADR-007, @beta)
    session-id.ts        session-id.test.ts
    source.ts            source.test.ts       (payload build, NDJSON tolerance, resume)
    transports.ts        transports.test.ts
    fixtures/            (.sse.txt wire captures, incl. F31–F34)
  strands-sdk/
    agent-source.ts      agent-source.test.ts (in-process source; invokeTool resume port, ADR-008)
  ai-sdk/
    from-ui-messages.ts  from-ui-messages.test.ts
    to-ui-chunks.ts      to-ui-chunks.test.ts
    oracle.test.ts       (every fixture through readUIMessageStream)
    fixtures/            (expected UIMessageChunk[] + final UIMessage)
  next/
    handler.ts           handler.test.ts
  testing/               (shipped consumer test utils; tested by its own tests)
  test-utils/            (internal helpers; excluded from build + coverage)
e2e/                     (Playwright specs + mock AgentCore server)
scripts/                 (smoke, pack-contents, readme-sync, scope checks)
```

Rules: every non-barrel module has a colocated test or a named exception in the
QA report (ES-27). `test-utils/` is the only internal test-only folder.
`globals: false` — explicit Vitest imports everywhere.

### 1.3 Coverage thresholds per layer (ES-32)

Istanbul provider (the v8 provider's per-file range conversion
intermittently misaligned statement maps for rarely-executed
functions, flaking the 100% translator gate with all tests passing;
istanbul's static instrumentation merges counters deterministically —
integration commit `e118542`, spot-verified at B7),
`include: ['src/**/*.ts']` so untested files report as 0%.

| Scope | Lines | Statements | Functions | Branches |
|---|---|---|---|---|
| Global `src/**` | 90 | 90 | 90 | 85 |
| `src/core/translator/**` (state machine) | 100 | 100 | 100 | **100** |
| `src/agentcore/sse.ts` (SSE parser) | 100 | 100 | 100 | **100** |
| `src/strands/guards.ts`, `src/agentcore/normalize-classify.ts` (envelope classifier) | 100 | 100 | 100 | 95 |
| `src/agentcore/legacy-wire.ts` | 95 | 95 | 95 | 90 |
| `src/core/accumulate.ts` | 100 | 100 | 100 | 95 |
| `src/core/**` (rest) | 95 | 95 | 95 | 90 |
| `src/ai-sdk/**`, `src/next/**` | 90 | 90 | 90 | 85 |
| `src/compose.ts` | 90 | 90 | 90 | 85 |

Exclusions (reviewed like code, R5 §4.7): `src/**/index.ts` barrels, type-only
files, `src/test-utils/**`, `src/**/fixtures/**`. Thresholds ratchet up only;
lowering one requires a changeset explaining why. Never exclude a file to pass.

### 1.4 Assertion rules for streams

- Primary assertion: `expect(await collect(out)).toEqual([ ...literal chunks... ])`.
  Full-object equality, order-sensitive. This catches reordering, missing
  `start`/`finish`, unpaired `text-start`/`text-end`, and wrong ids — the exact
  failure class that breaks `useChat` (R1 §5.1).
- Long streams: assert the full type sequence **and** deep-equal every
  payload-bearing chunk individually. Never assert only the type sequence.
- Every stream fixture additionally passes the L2 oracle (§4.1): final
  `UIMessage` deep-equals the fixture's expected message, zero `onError` calls.
- Canonical-event assertions follow the same rule (explicit sequences, `sequence`
  numbers asserted, not stripped).
- Warnings are asserted, not eyeballed: every repair/ignore path asserts the
  exact warning codes emitted via the observer/`onWarning` hook. Every code
  named anywhere in this plan is a member of the 27-code registry
  (RC-7 as amended by ADR-029)
  (`duplicate-block-start`, `block-not-open`, `delta-without-start`,
  `event-after-terminal`, `unknown-event`, `unknown-envelope`,
  `double-encoded-payload`, `non-streaming-response`,
  `assembled-text-mismatch`, `tool-input-reconciled`, `tool-input-truncated`,
  `tool-input-unparseable`, `incomplete-tool-call-dropped`, `history-repaired`,
  `unsupported-media-dropped`, `unsupported-part-dropped`,
  `citation-document-unresolved`, `unattributed-tool-progress`, `id-collision`,
  `data-name-invalid`, `data-name-reserved`, `json-lossy-conversion`,
  `output-redacted`, `input-redacted`, `source-deduped`, `text-truncated`,
  `model-retry-restream`); gate G27 (FF-10)
  greps SPEC + this plan against `AdapterWarningCode` so a name outside the
  registry fails mechanically.
- Input non-mutation: translator tests deep-freeze inputs (or snapshot-compare
  before/after) and assert the input object is unchanged (ES-18).

### 1.5 Determinism

- Fixed fast-check seed in CI (recorded in the evidence bundle); local runs may
  vary the seed but a failure must be reproduced at the CI seed before fixing.
- No fake timers anywhere (R5 §4.1): translation is event-driven. The one
  time-adjacent behavior (stream timeout) is tested via `AbortSignal`, not clocks.
- No test depends on wall-clock ordering; E2E timing assertions use generous
  upper bounds and recorded observations, never exact durations (§6).

---

## 2. Fixture catalogue

### 2.1 Fixture format

Each stream fixture is a directory entry with up to four files (ES-29):

```text
src/strands/fixtures/<name>.events.json     # Strands TS wire events (toJSON shapes, R2 §9)
src/agentcore/fixtures/<name>.sse.txt       # raw SSE bytes exactly as they arrive (where applicable)
src/strands/fixtures/<name>.canonical.json  # expected CanonicalEvent[]
src/ai-sdk/fixtures/<name>.chunks.json      # expected UIMessageChunk[]
src/ai-sdk/fixtures/<name>.message.json     # expected final UIMessage (oracle assertion)
src/strands/fixtures/<name>.meta.json       # { source, recorded: boolean, strandsVersion, notes }
```

- `source` values are TypeScript-only: `strands-ts-probe` (recorded by driving a
  real `Agent` with a fake `Model`, R2 probe method), `agentcore-ts` (recorded
  from the TypeScript `bedrock-agentcore@0.6.0` app), `legacy-wire` (F31–F33:
  recorded from the user's actual WireEvent shapes in `lib/wire.ts`, delivered
  as `.sse.txt` frames — these fixtures have no `.events.json` Strands input;
  the `.sse.txt` is the primary input), `canonical` (F34: hand-authored
  canonical-event frames; meta records that no SDK emits these today — the
  fixture proves the passthrough contract), or `hand-authored`
  (meta must say why recording was impossible).
- Recorded is the default. Hand-authored fixtures are permitted only for
  adversarial inputs (§9) that a real SDK would never emit.
- CI never regenerates expected files. Regeneration is a manual script whose
  diff gets human review (R5 §4.2).
- The same `.events.json` drives three assertions: Strands→canonical (L1),
  canonical→chunks (L1), and chunks→oracle final message (L2). A fixture is
  not "covered" until all three pass.

### 2.2 The catalogue (F01–F36)

Event notation: `MSU(x)` = `modelStreamUpdateEvent` wrapping inner event `x`;
`CBE` = `contentBlockEvent`; `MME` = `modelMessageEvent`;
`ARE` = `agentResultEvent`. All inputs omit `contentBlockIndex` (it is always
`undefined` in 1.29.0, R2 §3.2) except F28, which proves it is ignored.

| ID | Name | Scenario | Key expected behavior |
|---|---|---|---|
| F01 | `plain-text` | One model turn: `MSU(modelMessageStart)`, anonymous block start, 3 `textDelta`s (`"Hel"`, `"lo "`, `"world"`), block stop, `CBE(text)`, `MSU(modelMessageStop endTurn)`, `MME`, `ARE(endTurn)` | Exact chunk sequence in §2.3. Text rendered once despite triple emission. |
| F02 | `reasoning-then-text` | Reasoning block (2 deltas + signature delta), then text block, one step | `reasoning-start/delta×2/end` (signature on end's providerMetadata stash), then text part; final message has reasoning part `state:'done'` + text part. |
| F03 | `reasoning-signature-only` | Reasoning block whose only delta carries `signature`, no text | Reasoning part still emitted (start/end, empty text) with signature stashed; history round-trip restores `ReasoningBlock.signature` (§3.2, TC-M09). |
| F04 | `single-tool-fragmented-json` | `toolUseStart(calculator, tooluse_1)`, input deltas `'{"a": 5,'`, `' "b":'`, `' 3}'` (split mid-token), block stop, `CBE(toolUse {a:5,b:3})`, tool events, `toolResultEvent(success, [{text:"8"}])`, second model turn text `"The answer is 8."`. **Canonical input order is E2 order:** canonical `step-finished(tool-calls)` precedes `tool-output-available` (model-call step closes before tool execution, SPEC §5.2) | Exact chunk sequence in §2.3 on **both majors**: `… tool-output-available → finish-step → start-step → text…` via ADR-033 step deferral (no extra empty UI step); final parts `step-start, dynamic-tool(output), step-start, text`. Deltas forwarded verbatim; `tool-input-available.input` deep-equals `{a:5,b:3}`. One tolerant-inbound variant with output-before-finish canonical order asserts the same chunk sequence. |
| F05 | `parallel-tools` | One assistant message with two `toolUse` blocks (`tooluse_1` weather, `tooluse_2` time), input deltas interleaved by block, concurrent execution: `toolResultEvent(tooluse_2)` arrives **before** `toolResultEvent(tooluse_1)` | Both invocations open simultaneously; outputs attach to correct `toolCallId`s; no cross-contamination; oracle final message has two tool parts in start order. ADR-033 deferral: the single `finish-step` follows the **last** settling output (after `tooluse_1`), not the first. |
| F06 | `tool-error-result` | Tool throws: `toolResultEvent(status:'error', [{text:"Error: tool exploded"}])`, `afterToolCallEvent.error.message:"tool exploded"`, model recovers with text | `tool-output-error` with `errorText` from `afterToolCallEvent.error.message` (structured source preferred over content text, R2 §6.5); stream continues; final `finishReason:'stop'`. |
| F07 | `multi-step-tool-loop` | Two full tool rounds (tool → text-free tool turn → tool → final text), usage on both `modelMetadataEvent`s | Two `start-step`/`finish-step` pairs; each round defers and flushes independently (ADR-033: round 1's `finish-step` follows its output, before round 2's `start-step`; no cross-round deferral leakage); canonical `run-finished.usage` = sum of both steps (`inputTokens`, `outputTokens`, `totalTokens` each summed; cache fields summed when present on both, absent stays absent); final message contains two `step-start` parts. |
| F08 | `tool-progress` | Tool yields 3 progress values (`{progress:50}`, `"halfway"`, double-wrapped `{type:'toolStreamEvent',data:{progress:90}}`), single open tool call | Progress normalized (one unwrap level for the double-wrap, R2 §6.4) → canonical `tool-progress` events attributed to the single open `toolCallId` → transient chunks `{"type":"data-strands-tool-progress","id":"tooluse_1","data":<value>,"transient":true}`; **no** `tool-output-available` is emitted for progress (progress data is arbitrary, not output-shaped — architect ruling). Final real output follows as `tool-output-available`. With two open calls (variant F08b), progress is emitted unattributed (same chunk type, **no** `id`) with warning `unattributed-tool-progress` (no `toolUseId` exists to attribute by, R2 §6.4). Preliminary-output mapping from canonical events is tested separately (TC-T25). |
| F09 | `citations-web` | `citationsDelta` with one `web` citation (url + title) + generated content, repeated identically in a second delta | Exactly one `source-url` chunk (`sourceId:'src-1'`); the repeat is deduped by citation identity with warning `source-deduped` asserted; no `text-end.citations` emitted (v6∩v7 subset, ADR-001). |
| F10 | `citations-document` | `citationsDelta` with `documentChar` location (`documentIndex:0`) | With a documents registry option mapping index 0 → `{title, mediaType, filename}`: one `source-document` chunk. Without registry (F10b): no source chunk; one transient `data-strands-citation` chunk + warning `citation-document-unresolved`. |
| F11 | `data-passthrough` | Canonical-layer test: `data` events injected by a transform (dash-form name `metrics`, persistent + transient variants, same-`id` update) | Persistent `data-metrics` part appears in final message; transient reaches `onData` only and is absent from the persisted message; same-id update replaces in place (R1 §5.3). Name validation/sanitization cases are TC-T15. |
| F12 | `mid-stream-model-error` | Text deltas `"Partial ans"`, then the generator **throws** `ModelError` (no `ARE`; `afterModelCallEvent` with `error` precedes the throw) | Open text part closed (`text-end`) **before** the `error` chunk, with warning `text-truncated` asserted (block force-closed by an abnormal terminal, SPEC §3.5); `errorText` is exactly `"An error occurred."` (masked default); no `finish` chunk after `error`; oracle reports the error via `onError` path and final message keeps `"Partial ans"` with `state:'done'`. **Deferral variant (F12-tool):** the throw occurs during tool execution (after canonical `step-finished(tool-calls)`, output never arrives) → the ADR-033 deferral flushes as `finish-step{error}` before the `error` chunk. |
| F13 | `max-tokens-partial` | Text deltas, then `MaxTokensError` thrown with `partialMessage` | Partial text preserved; stream finishes with `finish{finishReason:'length'}` — **not** an `error` chunk (R2 §8.3); canonical `run-finished.finishReason:'length'`. |
| F14 | `cancellation` | Text deltas, then `ARE(stopReason:'cancelled', lastMessage: assistant "Cancelled by user")` | Canonical `run-aborted` (canonical expectations identical on both majors); UI stream: open text closed (warning `text-truncated` asserted — abnormal terminal force-close), then `abort` chunk, then the interrupted `finish` — **major-parameterized (ADR-032): v7 leg expects `finish{finishReason:'interrupted'}`, v6 leg expects `finish{finishReason:'other'}`** (ai@6.0.351's schema rejects `interrupted` and its transport throws on it; the probe resolves per installed major). No `error` chunk; the synthetic `"Cancelled by user"` text is **not** re-emitted as a text part (already-streamed partial text stands, R2 §8.1). Both oracle legs (ai6 + ai7) must accept their leg's abort+finish sequence through schema + `readUIMessageStream` + `DefaultChatTransport`; handler-level `onFinish` receives canonical `finishReason:'interrupted'` on both majors (TC-H24). **Deferral variant (F14-tool):** abort during tool execution (deferral pending) → **no** `finish-step` flush: `abort` → `finish` directly (ADR-033). Probe unit legs: probe resolves `interrupted` on v7 / `other` on v6, `interruptedFinishReason` override pins either value, `normalizeFinishReason('interrupted') === 'other'`. |
| F15 | `interrupt-tool-approval` | Tool raises interrupt: `toolUseStart` + input deltas + `CBE(toolUse)` (input available), then synthetic `"Tool execution interrupted"` error result + `afterToolsEvent`, then `interruptEvent {id:'tool:tooluse_1:approval', name:'approval', source:'tool'}`, `ARE(stopReason:'interrupt')` | Synthetic error result is **suppressed** (no `tool-output-error`); `tool-approval-request` chunk emitted for `tooluse_1` with `approvalId:'tool:tooluse_1:approval'` (input already available from the assembled block — nothing fabricated, RC-4); stream ends with the interrupted `finish` — **major-parameterized (ADR-032): `finish{finishReason:'interrupted'}` on the v7 leg, `finish{finishReason:'other'}` on the v6 leg** (run paused awaiting a human, architect ruling); canonical tail is `tool-approval-requested` + `run-finished{finishReason:'interrupted'}` on both majors; final tool part state is `approval-requested`. ADR-033: the `tool-approval-request` chunk precedes `finish-step` (approval does not settle the call; the deferral flushes at `run-finished` as `tool-calls`), and the interrupted `finish` is last. Variant **F15b**: interrupt whose payload carries **no** tool input and no prior `toolUse` block → no `tool-approval-request` chunk and no synthesized input; one transient `data-strands-interrupt` chunk instead, same major-parameterized finish (RC-4). Resume execution is TC-R01…R08 + E11. |
| F16 | `structured-output` | `strands_structured_output` tool call + result, `ARE.structuredOutput:{city:"San Diego", temp:72}` | **No** tool chunks for the synthetic tool; one `data-strands-structured-output` chunk with the structured value; `finish{finishReason:'stop'}`; final message has no tool part. |
| F17 | `unknown-future-event` | A valid text turn with an invented event `{"type":"modelFutureEvent","payload":{"x":1}}` and an unknown content block `{"futureBlock":{"y":2}}` inside `MME` injected mid-stream | Stream completes normally; unknown event → canonical `raw` (dropped outbound) + warning `unknown-event`; unknown block ignored in reconciliation (same warning); oracle passes on both majors; text intact. |
| F18 | `duplicate-suppression` | Text `"Hello"` via deltas, then `CBE(text "Hello")`, `MME` containing the same text, `messageAddedEvent` with the same message, `beforeToolsEvent`-style repeats | UI text is exactly `"Hello"` once; exactly one `text-start`; canonical text events emitted once. Variant F18b: assembled `CBE` text `"Hello!"` ≠ concatenated deltas `"Hello"` → deltas win, warning `assembled-text-mismatch`, output still `"Hello"`. Variant F18c: `CBE` text with **no** preceding deltas (block-only model) → `text-start`/`text-delta("Hello")`/`text-end` synthesized from the assembled text, **no warning** (RC-6: deltas-win applies only when deltas exist; block-only output is never dropped). |
| F19 | `tool-input-authoritative` | Fragments parse to `{"a":5}` but assembled `CBE(toolUse)` input is `{a:6}` (hook-rewritten) | `tool-input-available.input` is `{a:6}` (assembled block is authoritative, R2 §6.2) + warning `tool-input-reconciled`. |
| F20 | `retry-restream` | Attempt 1: text deltas `"Draft ans"`, `afterModelCallEvent(attemptCount:1, error: ModelThrottledError)`; attempt 2: `beforeModelCallEvent`, text `"Final answer"`, `ARE(endTurn)` | **No `reset-step`** (v7-only, excluded by ADR-001): the draft step closes (`text-end`, `finish-step`; canonical `step-finished{finishReason:'error', attempt:1}`), attempt 2 opens a new step (`step-started{attempt:2}`); oracle final message text is exactly `"Draft ansFinal answer"` across two steps (streamed text is never retracted in v1). Warning `model-retry-restream` is asserted **exactly once**, with `eventType:"step-finished"` on the warning (ADR-029): attempt 1 emitted canonical content (the `"Draft ans"` text deltas) that remains in the stream, so the retry is a loud non-retraction degradation. The content-free counterpart (retry after a failure that emitted no content → no warning) is TC-S07b. |
| F21 | `redaction` | Text `"Secret answer"` fully streamed, `modelMessageStop`, then `modelRedactionEvent {outputRedaction:{replaceContent:"[redacted]"}}` | **No `reset-step`** (ADR-001/ADR-024): one transient `data-strands-redaction` chunk carrying `{replaceContent:"[redacted]"}` + warning `output-redacted` asserted. **Both** text states asserted: the chunk stream and the oracle (client-held) final message retain `"Secret answer"` (streamed text cannot be retracted), while the accumulated first assistant segment's text part — merged by `canonicalToUIMessages` into the message delivered to `onFinish` (ADR-030) — has the block text replaced with exactly `"[redacted]"` (server-side persistence never retains redacted content). Unit + property legs: TC-D01…D04, P11. |
| F22 | `empty-and-whitespace` | (a) block start→stop with zero deltas; (b) whitespace-only text block `"   "`; (c) empty-string `textDelta` between real deltas | (a) no text part emitted at all; (b) whitespace preserved verbatim as a text part (never trimmed, R1 §9.9) even though Strands filters it from the final message; (c) empty delta produces no `text-delta` chunk and no warning. |
| F23 | `usage-absent` | Full text turn with **no** `modelMetadataEvent` | Canonical `run-finished.usage` is `undefined` (never zero-filled); `finish` chunk carries no invented metadata. |
| F24 | `agentcore-ts-envelope` | Same logical turn as F04, delivered as TS AgentCore SSE in this frame order: F04's Strands frames through `toolResultEvent`, one `{data:{…}}`-wrapped yield (unwrapped one level), one raw-string yield `data: hello\n\n`, one heartbeat comment `: ping\n\n`, one `event: custom\ndata: {"x":1}\n\n`, then F04's second-turn text frames | Canonical events identical to F04's for the Strands-event frames. The raw-string frame opens a shorthand text block (`text-delta "hello"`) in its own implicit step, closed before the following Strands step begins (shorthand never mixes with Strands framing mid-block, SPEC §6.5.1); oracle final parts: step-start, tool part, step-start, text `"hello"`, step-start, text `"The answer is 8."`. Heartbeat ignored; `event: custom` frame → canonical `raw` + warning `unknown-envelope`. |
| F25 | `agentcore-ts-error-frame` | Text deltas, then `event: error\ndata: {"error":"boom"}\n\n`, stream ends | Same expectations as F12 (parts closed, masked `error` chunk); the raw `"boom"` text never reaches the client `errorText`. |
| F26 | `agentcore-json-response` | Non-streaming `application/json` body `{"response":"Done."}` (agent returned a value, not a generator) | Single text part `"Done."`, full frame (`start`→`finish stop`); canonical `run-finished` with warning `non-streaming-response`. Variant F26b: body `{"unexpected":true}` → **no text is fabricated**: one `data-strands-response` part carrying the JSON `{"unexpected":true}` + warning `non-streaming-response`; final message contains the data part and no text part (RC-13, P6 never-fabricate). |
| F27 | `sse-split-invariance` | F24's `.sse.txt` bytes replayed through the SSE parser at **every** split offset (property test, §3.6) | Parsed frame sequence identical for every split, including splits inside the 4-byte emoji in F24's text and inside `\r\n` pairs. |
| F28 | `content-block-index-present` | F01 with `contentBlockIndex: 7` added to every delta | Output identical to F01, byte for byte. The field is ignored; positional tracking is unchanged. |
| F29 | `multi-turn-history` | Two sequential runs against one adapter instance factory: run 1 = F04; run 2 input history = run 1's final `UIMessage[]` + new user message "And 10+20?" | Run 2's Strands-side history contains run 1's toolUse/toolResult pair exactly once (no duplication, R2 §7.1); run 2 streams its own tool call with a fresh `toolCallId`; per-run state isolation (no leaked open blocks). |
| F30 | `lifecycle-only` | Stream containing only lifecycle events (`beforeInvocationEvent`, `beforeModelCallEvent`, `afterModelCallEvent`, `afterInvocationEvent`) then `ARE(endTurn)` with empty `lastMessage` | Well-formed empty assistant message: `start` → `start-step` → `finish-step` → `finish{finishReason:'stop'}`; final message `parts` contains only the `step-start` part; no error. |
| F31 | `legacy-wire-text-tool` | Legacy WireEvent SSE stream (§2.4): text delta, tool-input start + 2 fragments, authoritative `tool-call`, `tool-output`, closing text, `done` | Canonical + chunk + oracle expectations in §2.4. Single implicit step; `tool-call` input is authoritative over fragments; `providerExecuted:true` on tool chunks. |
| F32 | `legacy-wire-citation-usage` | Legacy stream (§2.4): reasoning delta, text delta, `citation` (web), `usage`, `done{stopReason:'endTurn'}` | `source-url` chunk from the raw citation; usage held for the terminal canonical event (no usage data chunk by default); `finish{stop}`. Variant F32b: `done` without `stopReason` → `finish{stop}`, usage absent → canonical usage `undefined`. |
| F33 | `legacy-wire-error` | Legacy stream (§2.4): text delta `"Partial ans"`, then `error{error:"model exploded"}`, stream ends without `done` | Text closed, then masked `error` chunk (`"An error occurred."`); no `finish`; canonical `run-error`; raw `"model exploded"` absent from client text, present in server-side `onError`. |
| F34 | `canonical-passthrough` | Canonical-event JSON frames (§2.4) with non-gapless input sequences (10, 20, 30, …), plus two discrimination probes: a frame missing `sequence`, and a legacy-shaped `text-delta` frame | Valid frames pass through validated with wire sequences preserved into the pipeline; **gapless re-stamping (0,1,2,…) is asserted at pipeline level** — after transforms, via `restampSequences` — not at normalizer emission, with `runId` preserved; oracle outcome in §2.4. Missing-`sequence` frame → not canonical (RC-12 base-field requirement) → legacy field check fails (no `text` field) → `raw` + `unknown-envelope`, no text fabricated. Legacy-shaped frame (`{type:'text-delta',text:'legacy hi'}`) → legacy routing → text delta `"legacy hi"`. |
| F35 | `checkpoint-pause` | Text turn ending `ARE(stopReason:'checkpoint', checkpoint:{position:'afterTools', cycleIndex:2, …})` (ADR-035) | Canonical: persistent `data` event `strands-checkpoint` carrying the checkpoint JSON verbatim, immediately before `run-finished{finishReason:'interrupted'}`; chunk stream carries a persistent `data-strands-checkpoint` part (present in the oracle final message) and the major-parameterized interrupted finish (v7 `finish{interrupted}`, v6 `finish{other}`, ADR-032). Variants: malformed (non-object) payload → `unknown-event` warning, no data part, still finishes interrupted; absent payload → finishes interrupted, nothing fabricated; payload on a non-checkpoint stop → ignored. `limitStructuredOutputAttempts` stop → `finish{error}` leg asserted alongside (SPEC §5.3). No auto-resume is attempted in v1. |
| F36 | `s3-media-round-trip` | Tool result carrying S3 media: document source `{location:{bucket:'docs',key:'report.docx',region:'us-east-1'}, format:'docx'}`, a `csv` document, an image `jpg`, plus a standalone S3 image; unknown-format variant (`format:'xyz'`) (ADR-034) | Round-trip Strands S3 tool result → canonical file `{mediaType, location:{kind:'s3',bucket,key,region}}` → UI file descriptor carrying `location` additively → canonical (exact-key recognition) → Strands S3 block: **bucket/key/region intact** at every hop. Media types from the format table only: docx → Office Open XML media type, csv → `text/csv`, jpg → `image/jpeg` (never `application/docx`/`application/csv`/`image/jpg`). Unknown format fabricates nothing: standalone → `strands-file-location` data `{bucket,key,region?,format}` + `unsupported-media-dropped`; tool-result item dropped + same warning. Standalone known-format file: `resolveFileUrl` rescue → `file` chunk; unresolved → persistent `data-strands-file-location` `{mediaType, uri:'s3://docs/report.docx', bucket, key, region, filename?}` + warning. Tool descriptors are **not** URL-resolved in v1 (asserted: `resolveFileUrl` spy not called for descriptor files). `canonicalToUIMessages` location-only file part → `data-strands-file-location` part. Oracle legs on both majors. |

### 2.3 Exact expected sequences (normative examples)

**F01 `plain-text`** — expected `UIMessageChunk[]` (ids per §0.3):

```json
[
  {"type":"start","messageId":"msg-1"},
  {"type":"start-step"},
  {"type":"text-start","id":"txt-1"},
  {"type":"text-delta","id":"txt-1","delta":"Hel"},
  {"type":"text-delta","id":"txt-1","delta":"lo "},
  {"type":"text-delta","id":"txt-1","delta":"world"},
  {"type":"text-end","id":"txt-1"},
  {"type":"finish-step"},
  {"type":"finish","finishReason":"stop"}
]
```

Oracle final `UIMessage`: `{id:"msg-1", role:"assistant", parts:[
{"type":"step-start"}, {"type":"text","text":"Hello world","state":"done"}]}`.

Canonical expectation (sequence numbers asserted): `run-started(0)`,
`step-started(1, step-1)`, `text-start(2, txt-1)`, `text-delta(3..5)`,
`text-end(6)`, `step-finished(7, finishReason:'stop')`,
`run-finished(8, finishReason:'stop', usage:{inputTokens:10,outputTokens:5,totalTokens:15})`
(usage from the fixture's `modelMetadataEvent`).

**F04 `single-tool-fragmented-json`** — expected chunks (step 1 tool, step 2 text):

```json
[
  {"type":"start","messageId":"msg-1"},
  {"type":"start-step"},
  {"type":"tool-input-start","toolCallId":"tooluse_1","toolName":"calculator","providerExecuted":true,"dynamic":true},
  {"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":"{\"a\": 5,"},
  {"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":" \"b\":"},
  {"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":" 3}"},
  {"type":"tool-input-available","toolCallId":"tooluse_1","toolName":"calculator","input":{"a":5,"b":3},"providerExecuted":true,"dynamic":true},
  {"type":"tool-output-available","toolCallId":"tooluse_1","output":"8","providerExecuted":true,"dynamic":true},
  {"type":"finish-step"},
  {"type":"start-step"},
  {"type":"text-start","id":"txt-1"},
  {"type":"text-delta","id":"txt-1","delta":"The answer is 8."},
  {"type":"text-end","id":"txt-1"},
  {"type":"finish-step"},
  {"type":"finish","finishReason":"stop"}
]
```

Oracle final message parts: `step-start`, `dynamic-tool` part
(`toolName:"calculator"`, `state:"output-available"`, `input:{a:5,b:3}`,
`output:"8"`), `step-start`, text `"The answer is 8."`.

Canonical input order (normative): the Strands dialect emits
`step-finished(tool-calls)` **before** `tool-output-available`
(E2 order — the model-call step closes before tool execution).
The chunk order above is produced by ADR-033 deferral in the core
translator, not by reordering canonical events; the oracle fixture
must use E2 order (a hand-built output-before-finish fixture does
not cover the real pipeline). Assert on both majors: chunk order
`… tool-output-available → finish-step → start-step → text…` and
the final parts above (no extra empty `step-start`).

Tool-output mapping rule asserted here and in TC-T06/TC-T23 (ADR-023, RC-2):
a `ToolResultBlock` whose content is a single `TextBlock` maps to that string;
a single `JsonBlock` maps to its JSON value — **except** when that value is
`[]` or a descriptor-shaped array (every element descriptor-shaped under the
exact-key recognition below, including `[]` vacuously), in which case it maps
to the one-element descriptor array `[{type:'json',value}]` so the inbound
conversion reconstructs the JSON value exactly instead of reinterpreting it
as content blocks (F2.1, TC-M25). Otherwise the output is an array
of descriptors — `{type:'text',text}`, `{type:'json',value}`,
`{type:'file',mediaType,url?,data?,filename?,location?}` (the file descriptor carries
both `url` and `data` when the canonical file carries both, F2.3; and the S3
`location:{kind:'s3',bucket,key,region?}` additively when the canonical file
carries one, ADR-034 — descriptors are not URL-resolved in v1, F36). Descriptor
recognition inbound is **exact-key** (F2.2, TC-M26): text requires exactly
`{type,text}` with `text` a string; json exactly `{type,value}`; file
`{type,mediaType}` plus any subset of `{url,data,filename}` (all
string-typed) plus optionally `location` as an exact-key
`{kind:'s3',bucket,key,region?}` object, no other keys — anything else is a JSON value, not a
descriptor. Tool-result media is **never**
split into separate `file` chunks (that would lose the tool-result
association on round-trip); `file` chunks are emitted only for canonical
`file` events. Inbound conversion inverts the descriptor array exactly
(TC-M24). The canonical `tool-input-available` event for this fixture carries
`providerExecuted:true` (Strands dialect, RC-3), which the chunk layer
forwards verbatim (TC-T22).

**F12 `mid-stream-model-error`** — expected tail (after the text deltas):

```json
[
  {"type":"text-end","id":"txt-1"},
  {"type":"error","errorText":"An error occurred."}
]
```

No `finish-step`, no `finish`, then SSE `[DONE]` at the wire layer. Canonical
tail: `text-end`, `run-error` with `error.code:'upstream-protocol'` (thrown
`ModelError` classified per R5 §3.6; `retryable:false`).

### 2.4 Legacy-wire and canonical-passthrough fixtures (F31–F34, normative sketches)

WireEvent shapes are the user's `lib/wire.ts` union verbatim (architect-verified):
`text-delta{text}`, `reasoning-delta{text}`,
`tool-input-start{toolCallId,toolName}`, `tool-input-delta{toolCallId,inputTextDelta}`,
`tool-call{toolCallId,toolName,input}`, `tool-output{toolCallId,output}`,
`tool-output-error{toolCallId,errorText}`, `tool-progress{toolCallId,data}`,
`citation{citation}`, `usage{usage}`, `error{error}`, `done{stopReason?}`.
The TS AgentCore runtime unwraps the agent's `{data: WireEvent}` yields one
level, so SSE frames carry bare WireEvent JSON; F31 includes one still-wrapped
`{"data":{…}}` frame to prove normalizer unwrapping on the direct-container path.
Legacy mapping (SPEC §6.5.2): text/reasoning deltas → shorthand-framed
canonical deltas (canonical block ids `text-0`/`reasoning-0`; switching kind
closes the open block); `tool-call` → `tool-input-available` (authoritative);
`tool-output` → `tool-output-available` with output content via the ADR-023
rules (string → text content, object → json content); `tool-progress` →
`tool-progress` attributed by its `toolCallId`; `citation` → §5.3 citation
mapping from the raw citation object; `usage` → held for the terminal event;
`done` → `run-finished` (absent `stopReason` → `'stop'`); `error` →
`run-error`. Legacy streams carry no step signals: exactly one implicit step
wraps the run.

**F31 input frames** (`.sse.txt`, in order):

```text
data: {"type":"text-delta","text":"Let me check. "}
data: {"type":"tool-input-start","toolCallId":"tooluse_1","toolName":"calculator"}
data: {"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":"{\"a\": 5,"}
data: {"data":{"type":"tool-input-delta","toolCallId":"tooluse_1","inputTextDelta":" \"b\": 3}"}}
data: {"type":"tool-call","toolCallId":"tooluse_1","toolName":"calculator","input":{"a":5,"b":3}}
data: {"type":"tool-output","toolCallId":"tooluse_1","output":"8"}
data: {"type":"text-delta","text":"The answer is 8."}
data: {"type":"done","stopReason":"endTurn"}
```

Expected canonical sequence: `run-started`, `step-started` (implicit),
`text-start(text-0)`, `text-delta("Let me check. ")`, `text-end(text-0)`
(closed on switch to tool), `tool-input-start(tooluse_1)`,
`tool-input-delta ×2` (verbatim fragments), `tool-input-available{input:{a:5,b:3}, providerExecuted:true}`,
`tool-output-available{content:[{type:'text',text:'8'}]}`,
`text-start(text-0)`, `text-delta("The answer is 8.")`, `text-end(text-0)`,
`step-finished{stop}`, `run-finished{stop}`. Expected chunks: `start`,
`start-step`, `text-start` + delta + `text-end`, `tool-input-start`
(`providerExecuted:true`, `dynamic:true`), two `tool-input-delta`s,
`tool-input-available`, `tool-output-available` (`output:"8"`),
`text-start` + delta + `text-end`, `finish-step`, `finish{stop}`.
Chunk text ids are **core-minted** (the translator resolves the
canonical `text-0` block id to output ids, suffixing the re-opened
block): assert id **structure** — each `text-start`/`text-delta`/
`text-end` triple shares one id, the two blocks carry distinct
ids, and the second id is the core's collision-suffixed form —
rather than literal sketch ids (`txt-1`/`txt-2` are not normative;
canonical ids `text-0`/`reasoning-0` per SPEC §6.5.2 are, R-INT-06).
Legacy terminal framing asserted here and in F33: a finished
terminal (`done`) closes the implicit step with the terminal
reason (`step-finished` then `run-finished`); error/cancelled
terminals emit no `step-finished`.
Oracle final parts: `step-start`, text `"Let me check. "`, dynamic-tool
(`output-available`, input `{a:5,b:3}`, output `"8"`), text
`"The answer is 8."` — one step, unlike F04's two.

**F32 input frames:**

```text
data: {"type":"reasoning-delta","text":"Checking sources…"}
data: {"type":"text-delta","text":"Paris is in France."}
data: {"type":"citation","citation":{"location":{"type":"web","url":"https://example.com/paris","title":"Paris"},"generatedContent":{"text":"Paris is in France."}}}
data: {"type":"usage","usage":{"inputTokens":12,"outputTokens":7,"totalTokens":19}}
data: {"type":"done","stopReason":"endTurn"}
```

Expected: reasoning part (`rsn-1`, done), text part, one `source-url` chunk
(`sourceId:'src-1'`, url + title verbatim), canonical
`run-finished{finishReason:'stop', usage:{inputTokens:12,outputTokens:7,totalTokens:19}}`,
no `data-strands-usage` chunk (default `sendUsage:false`). F32b: `done`
without `stopReason` and no `usage` frame → `finish{stop}`, canonical usage
`undefined`.

**F33 input frames:**

```text
data: {"type":"text-delta","text":"Partial ans"}
data: {"type":"error","error":"model exploded"}
```

Expected chunks: `start`, `start-step`, `text-start` (core-minted id),
`text-delta("Partial ans")`, `text-end`, `error{errorText:"An error occurred."}`;
no `finish-step`, no `finish` (error terminals emit no
`step-finished`); canonical tail `text-end`, `run-error`.
Server-side `onError` receives the detail containing `"model exploded"`;
the string appears nowhere in the client-visible stream.

**F34 input frames** (canonical JSON; `runId:'run-x'` throughout):

```text
data: {"type":"run-started","runId":"run-x","sequence":10,"protocolVersion":"1","messageId":"msg-1"}
data: {"type":"step-started","runId":"run-x","sequence":20,"stepId":"step-1"}
data: {"type":"text-start","runId":"run-x","sequence":30,"blockId":"text-0"}
data: {"type":"text-delta","runId":"run-x","sequence":40,"blockId":"text-0","delta":"Hi"}
data: {"type":"text-delta","runId":"run-x","blockId":"text-0","delta":"dropped"}
data: {"type":"text-delta","text":"legacy hi"}
data: {"type":"text-end","runId":"run-x","sequence":50,"blockId":"text-0"}
data: {"type":"step-finished","runId":"run-x","sequence":60,"stepId":"step-1","finishReason":"stop"}
data: {"type":"run-finished","runId":"run-x","sequence":70,"finishReason":"stop"}
```

Expected: frame 5 (missing `sequence`) fails `isCanonicalEvent` (base fields
`runId:string` + `sequence:number` required, RC-12), fails the legacy field
check (no `text` field), and routes to `raw` + `unknown-envelope` — `"dropped"`
never appears in output. Frame 6 routes legacy → shorthand `text-delta
"legacy hi"` appended to the open block. Valid canonical frames pass through
with their wire sequences preserved into the pipeline; **gapless
re-stamping is asserted at pipeline level**: the stream composed
through `restampSequences` (the post-transform re-stamp, SPEC
§3.4) yields sequences 0…n gapless in emission order (input
sequences 10/20/30… are not preserved past that stage;
`runId:'run-x'` is). The normalizer alone is not asserted to
re-stamp passthrough frames. Oracle final text:
`"Hilegacy hi"`, `finish{stop}`; both oracle legs pass.

---

## 3. Unit test cases per module area

Notation: **In** = input sketch, **Out** = expected output, **Inv** = invariant
checked. Every case asserts warnings exactly where a warning code is named.

### 3.1 Strands event guards + dialect normalization (`src/strands/`)

| ID | In | Out | Inv |
|---|---|---|---|
| TC-S01 | Each of the 16 `AgentStreamEvent` wire shapes (R2 §9 table), as parsed JSON | `isStrandsStreamEvent` returns `true`; normalized canonical sequence matches the fixture for that event | Guard accepts exactly the 1.29.0 catalogue |
| TC-S02 | `{"type":"modelStreamUpdateEvent","event":{"type":"modelContentBlockDeltaEvent","delta":{"type":"textDelta","text":"x"}}}` | Canonical `text-delta` (after synthesized `text-start`) | Wrapper triple-nesting is absorbed; raw-type checks on outer events (the stale-docs trap, R2 §3.4) never occur |
| TC-S03 | Bare inner event `{"type":"modelContentBlockDeltaEvent",…}` at top level (not wrapped) | Canonical `raw` + warning `unknown-event` | Dialect never guesses at malformed nesting |
| TC-S04 | `null`, `42`, `"text"`, `[]`, `{"type":123}`, `{"type":"textDelta"}` (delta shape at top level) | Each → `raw` + warning `unknown-event`; none throws | Guards are total over `unknown` (ES-12) |
| TC-S05 | In-process class-shaped event (object with `type` + methods, `agent` field present) | Accepted structurally; `agent`/`invocationState` fields stripped from canonical output | No `instanceof` against SDK classes (R2 §12.2.1); structural acceptance |
| TC-S06 | `modelContentBlockStartEvent` with `start:{type:'toolUseStart',name:'calc',toolUseId:'t1',reasoningSignature:'sig'}` | `tool-input-start` carrying the signature into the tool-call tracker's stash | `reasoningSignature` is captured for history round-trip (TC-M08) |
| TC-S07 | Attempt 1 emits text deltas `"Draft ans"`, then `afterModelCallEvent(attemptCount:1, error: ModelThrottledError)`, then attempt 2 (`beforeModelCallEvent`, text, `ARE(endTurn)`) — the F20 sequence | Failed attempt's step closes (`step-finished{finishReason:'error', attempt:1}`, open blocks closed first); new `step-started{attempt:2}`; no `reset-step` (F20); warning `model-retry-restream` emitted **exactly once**, `eventType:"step-finished"` (ADR-029 — the failed attempt emitted canonical content that remains in the stream) | Retry is a first-class transition, not an anomaly; retained draft text is a loud degradation, never silent |
| TC-S07b | Attempt 1 fails **before emitting any canonical content event** (`afterModelCallEvent(attemptCount:1, error: ModelThrottledError)` with no preceding text/reasoning/tool delta or available), then attempt 2 streams text and ends normally | Step closes/opens as in TC-S07; warning list is **exactly `[]`** — `model-retry-restream` is absent (ADR-029 emission condition: only when the failed attempt emitted at least one canonical content event that remains in the stream) | Content-free retries are not degradations; the warning never fires without retained content |
| TC-S08 | `modelRedactionEvent` with `inputRedaction` only, the redaction payload carrying a distinctive marker string (e.g. `"REDACTED-INPUT-TEXT"`) | No output change; warning `input-redacted` emitted **exactly once** (ADR-029); **no data event** is emitted (no canonical `data` event, no `data-strands-redaction` chunk — that data event remains output-only); the warning message contains neither the marker string nor any redacted/replacement content; stream content byte-identical to the no-redaction control | Input redaction never rewrites already-emitted output, and is loud without leaking redacted content into logs |
| TC-S09 | `CBE(toolUse)` assembled block (any tool call) | Canonical `tool-input-available` carries `providerExecuted:true` | Strands dialect always sets the field (RC-3); chunk-layer rule is TC-T22 |
| TC-S10 | Canonical discrimination probes: (a) `{type:'text-delta',runId:'r',sequence:3,blockId:'text-0',delta:'x'}`; (b) same minus `sequence`; (c) `{type:'text-delta',text:'x'}`; (d) `{type:'text-delta',runId:7,sequence:3,blockId:'text-0',delta:'x'}` | (a) `isCanonicalEvent` true; (b) false → legacy field check fails → `raw` + `unknown-envelope`; (c) canonical false, legacy true → shorthand text delta; (d) canonical false (base-field type check) → `raw` + `unknown-envelope` | Field-based discrimination, never type-string alone (RC-12, ADR-007) |

### 3.2 Message converters, both directions (`src/ai-sdk/from-ui-messages.ts`, `src/strands/to-strands-messages.ts`, `src/core/messages.ts`)

Canonical message shape (SPEC §3.2 owns exact fields; tests bind to these
behaviors): `{ role, parts: CanonicalPart[] }` with part kinds
`text | reasoning | tool-call | tool-result | file | source | data`.

| ID | In | Out | Inv |
|---|---|---|---|
| TC-M01 | `UIMessage[]`: system `"Be terse."`, user text `"hi"` | Strands side: `systemPrompt:"Be terse."`, messages `[{role:'user',content:[{text:'hi'}]}]` | System lifts out of history (Strands has no system role, R2 §7.2) |
| TC-M02 | Two system messages `"A"` and `"B"` | `systemPrompt:"A\n\nB"` (joined with `"\n\n"` per SPEC) | Concatenation is deterministic and documented |
| TC-M03 | User message with text + `file` part (`mediaType:'image/png'`, data URL `data:image/png;base64,iVBORw==`) | `[{text}, {image:{format:'png',source:{bytes:'iVBORw=='}}}]` | Base64 payload preserved byte-identical |
| TC-M04 | User `file` part `application/pdf`, hosted `https://…/spec.pdf`, filename `spec.pdf` | `AdapterInputError` (code `invalid-input`) with issue naming the part index — Strands document sources have no URL variant and the adapter never fetches URLs; inbound default is error (ADR-010/RC-10) | Unsupported media fails loudly, never silently drops |
| TC-M23 | User `file` part `application/pdf`, data URL `data:application/pdf;base64,JVBERi==`, filename `spec.pdf` | `{document:{name:'spec',format:'pdf',source:{bytes:'JVBERi=='}}}` | Data-URL documents convert with bytes preserved (the supported inbound document path) |
| TC-M05 | User `file` part `mediaType:'application/x-msdownload'` | `AdapterInputError` (code `invalid-input`) listing the offending part (inbound `onUnsupportedMedia` default `"error"`, RC-10; outbound degradation is TC-T21) | No silent media loss |
| TC-M06 | Assistant message: `step-start`, tool part `output-available` (input `{a:5}`, output `"8"`), `step-start`, text `"Done"` | Two Strands message groups: assistant `[{toolUse:{name,toolUseId,input:{a:5}}}]`, user `[{toolResult:{toolUseId,status:'success',content:[{text:'8'}]}}]`, assistant `[{text:'Done'}]` | Tool pairing invariant: every `toolUse` is followed by its `toolResult` (R2 §7.1); steps split message groups |
| TC-M07 | Tool part `output-error` (`errorText:"boom"`) | `toolResult` with `status:'error'`, content `[{text:'boom'}]` | Error state survives round-trip |
| TC-M08 | Tool part whose `callProviderMetadata` carries the adapter's namespaced stash `{strands:{reasoningSignature:'sig'}}` | `toolUse.reasoningSignature:'sig'` restored | Thinking-model multi-turn tool use survives (R2 §6.2) |
| TC-M09 | Reasoning part with stashed `{signature, redactedContent, providerData}` | `ReasoningBlock` data with all three restored | Reasoning fidelity (R5 planner decision 6: lossless) |
| TC-M10 | Tool part in `input-streaming` state (input never completed) at end of history | Dropped from Strands history + warning `incomplete-tool-call-dropped`; conversion does not throw | Incomplete *input* is dropped; frontier *output* incompleteness is TC-M21/M22 (ADR-028 distinction) |
| TC-M21 | Tool part in `input-available` state at the live frontier, turn classified as a continuation (approval-responded or client-tool resubmission in progress) | Tool call **kept** in converted history (pairing completed by the continuation machinery, §3.7/TC-H03/H04); no warning | Frontier incompleteness during a continuation is legitimate state, not corruption (ADR-028) |
| TC-M22 | Tool part in `input-available` state at the frontier (last assistant containing tool calls; trailing user turns do not move the frontier), turn classified as a fresh submit (no continuation) | Dropped + warning `history-repaired`; conversion succeeds — an abandoned call followed by a new user message repairs instead of 400ing forever (QA2-D18) | Frontier split (R-INT-09 Q-E3-4, ADR-028 as amended): complete-but-unpaired frontier calls warn `history-repaired`; the `input-streaming` companion (TC-M10) warns `incomplete-tool-call-dropped`. Approval-state frontier drops take the `history-repaired` leg. Never seeded unpaired |
| TC-M11 | Assistant history with a `toolUse` whose `toolResult` is missing **outside the frontier** (a later assistant message contains tool calls; hand-forged) | `AdapterInputError` naming the unpaired `toolCallId` | Pairing violations outside the ADR-038 frontier are input errors, not model-provider surprises. An unpaired call in the frontier assistant message (last assistant containing tool calls, trailing user turns included) is TC-M10/M21/M22 territory — kept on continuation, dropped + warned on submit (QA2-D18) |
| TC-M12 | Duplicate `toolCallId` across two tool parts in history | `AdapterInputError` naming the duplicate id | History ids are unique join keys |
| TC-M13a | **Latest** user turn with blank text `"   "` as sole part | `AdapterInputError` (Strands throws `TypeError` on blank user text, R2 §2.2 — adapter converts to its typed error) | The live turn is never forwarded in a form the SDK rejects opaquely |
| TC-M13b | **Historical** user message with blank text `"   "`, followed by valid turns | Blank message dropped + warning `history-repaired`; conversion succeeds | Historical blanks are repaired, not fatal (ADR-028 split) |
| TC-M14 | User message containing a tool part | `AdapterInputError` | User messages never carry `toolUse` (R2 §7.1) |
| TC-M15 | `data-*` parts and `source-url` parts in history | Dropped from Strands history; warning `unsupported-part-dropped` per dropped part; conversion succeeds | Documented lossy seams are loud, not silent |
| TC-M16 | Message with UUID-shaped `id` | Strands `trackingId` equals the id; non-UUID id → minted `trackingId` + id mapping retained for the response | Stable ids across the boundary (R2 §5.1) |
| TC-M17 | Reverse: Strands `MessageData[]` with text, reasoning (signature), toolUse+toolResult, image (bytes), citations block | `UIMessage[]` with matching parts; image bytes → `file` part data URL; citations → `source-*` parts per F09/F10 rules; reasoning stash written | Reverse direction is the exact inverse of TC-M03/M06/M09 on the shared subset |
| TC-M18 | Round-trip property (§3.6 P1): generated canonical messages over the lossless subset | `toStrands(fromStrands(m))` deep-equals `m`; `toUI(fromUI(m))` deep-equals `m` | Round-trip identity on the documented lossless subset; lossy kinds excluded by generator, listed in the test |
| TC-M19 | `dynamic-tool` part with `dynamic:false` (static origin normalized, R1 §9.2) | Converted as a static tool call with its `toolName`; round-trip preserves `dynamic:false` | The `dynamic:false` quirk is not mistaken for truly dynamic |
| TC-M20 | Tool output that is a JSON object `{temp:72}` | `toolResult` content `[{json:{temp:72}}]`; reverse maps back to the object, not a string | JSON tool results stay structured (JsonBlock, R2 §5.2) |
| TC-M24 | Tool part whose output is a descriptor array `[{type:'text',text:'chart:'},{type:'file',mediaType:'image/png',data:'iVBORw==',filename:'chart.png'}]` | `toolResult` content `[{text:'chart:'},{image:{format:'png',source:{bytes:'iVBORw=='}}}]`; reverse conversion reproduces the descriptor array exactly; no message-level file part is created in either direction | Tool-result files stay inside the result (ADR-023/RC-2); round-trip association preserved |
| TC-M25 | F2.1 collision: tool result whose content is a single `JsonBlock` with value `[{type:'text',text:'x'}]` (descriptor-shaped array); separately, single `JsonBlock` with value `[]`; separately, empty content `[]` (no blocks) | Outbound: the descriptor-shaped array maps to `[{type:'json',value:[{type:'text',text:'x'}]}]` and `[]` maps to `[{type:'json',value:[]}]` (one-element json descriptor wrap, **not** the bare value); empty content maps to `[]`. Round-trip is exact in all three legs: inbound reconstructs a single `JsonBlock` with the original value (the `[{type:'text',text:'x'}]` value never becomes a `TextBlock` next turn), and empty content reconstructs to `[]` | Single-JSON output can never collide with the descriptor-array encoding (F2.1); JSON round-trips as JSON |
| TC-M26 | F2.2 exact-key recognition negatives: tool-part outputs that are arrays containing (a) `{type:'text',text:'x',extra:1}` (extra key), (b) `{type:'json',value:1,note:'n'}` (extra key), (c) `{type:'file',mediaType:'image/png',data:42}` (non-string `data`), (d) `{type:'text',text:7}` (non-string `text`) | Each array is treated as a **JSON value**, not a descriptor array: inbound produces a single `JsonBlock` carrying the array verbatim; no `TextBlock`/`ImageBlock` is fabricated from any element; outbound re-emission reproduces the original JSON exactly (via the F2.1 wrap where the value is descriptor-shaped under a looser reading — it is not, so the bare value stands) | Descriptor recognition requires exact key sets with string-typed fields; anything else is JSON (F2.2) |

### 3.3 Canonical state machine (`src/core/translator/`)

Tests drive the pure `transition(state, event)` directly (no generators) so
every row is one call: state in, `{state, outputs, warnings}` out.

| ID | In (state, event) | Out | Inv |
|---|---|---|---|
| TC-T01 | Idle + `text-delta(txt-1,"x")` (no start) | Outputs `[text-start(txt-1), text-delta]`; warning `delta-without-start` | Repair synthesizes the start before the outbound edge (R1 §5.1) |
| TC-T02 | Open `txt-1` + `text-start(txt-1)` again | Outputs `[]`; warning `duplicate-block-start`; block remains open with original content | Duplicate start ignored, never resets content |
| TC-T03 | Idle + `text-end(txt-9)` | Outputs `[]`; warning `block-not-open` | Unmatched end dropped (an unmatched end corrupts the client reducer) |
| TC-T04 | Open `txt-1`, `rsn-1` + `run-finished` | Outputs `[text-end(txt-1), reasoning-end(rsn-1), step-finished, run-finished]` in that order; **no** `text-truncated` warning (normal terminal) | All open blocks close before any terminal event (ES-20); `text-truncated` is reserved for abnormal terminals |
| TC-T05 | Finished + any further event | Outputs `[]`; warning `event-after-terminal` | First terminal wins |
| TC-T06 | Tool input fragments `'{"a":'` + `'5}'` then input-complete | `tool-input-available` with parsed `{a:5}`; fragments forwarded raw before it | Parse once at completion; fragments never re-serialized (R1 §9.1) |
| TC-T07a | Canonical leg: deltas `'{"a":'` (truncated) then `tool-input-available{input:{a:5}}` | Available forwarded with input `{a:5}` + warning `tool-input-unparseable` ("…could not be parsed; authoritative input forwarded"); run continues | Authoritative input is the fact; garbled advisory fragments never destroy it (Q-E1-3, SPEC §5.4(b)) |
| TC-T07b | Dialect leg: fragments `'{"a":'` at block stop, **no** assembled `ToolUseBlock.input` | `tool-input-error` with `inputText:'{"a":'` + warning `tool-input-unparseable` via the source `onWarning`; run continues | With no authoritative input, parse failure is tool-level, never run-level (SPEC §5.4(a)) |
| TC-T07c | Cap tripped (`tool-input-error` + `tool-input-truncated` already emitted), then `tool-input-available` for the same call | Available ignored; warning `event-after-terminal`; call stays `input-error` | The cap is a safety bound on authoritative input too; first terminal wins (SPEC §5.4) |
| TC-T08 | `tool-output-available(t1, toolName:'calc')` with no prior input events; variant without `toolName` | Outputs `[tool-input-start(t1,'calc'), tool-output-available]` (variant: toolName `'unknown'`); the synthesized start chunk's `providerExecuted` is `toolName ∉ clientTools` — `true` for `'calc'` and for `'unknown'` under the default empty `clientTools` (an emitted output implies provider execution, F3.3); warning `block-not-open`; **no** synthesized `tool-input-available`, no fabricated `input` (RC-15). Oracle acceptance of start+output is proven on both majors in §4.1 item 8; if either oracle rejects, the pre-written fallback applies (drop output + `block-not-open`) and QA records which shipped | Synthesize lifecycle start only, never invent field values (P6) |
| TC-T09 | Second `tool-output-available(t1)` after a terminal output for `t1` | Outputs `[]`; warning `event-after-terminal` | Terminal tool events at most once per `toolCallId` (ES-20) |
| TC-T10 | Two interleaved tool calls, deltas alternating `t1,t2,t1,t2` | Each call's accumulated input equals its own fragments concatenated | Per-id accumulation; no cross-contamination |
| TC-T11 | `step-finished` while a tool call is `input-streaming` | Tool call closed with `tool-input-error` (`inputText` = accumulated fragments) before `step-finished`; warning `incomplete-tool-call-dropped` | Steps never end with dangling tool state |
| TC-T12 | `run-error` while tool call open; variant with a text block also open | Tool closed (`tool-input-error` if input incomplete; left `input-available` if input complete but no output — client renders it as interrupted), then `run-error`; variant: text block force-closed with warning `text-truncated` | Error path leaves every part in a terminal-renderable state |
| TC-T13 | Text block opened, zero deltas, `text-end` | Outputs `[]` for the whole block (lazy open: start suppressed until first non-empty delta) | No empty text parts persisted (R1 §9.9) |
| TC-T14 | Reasoning delta with `text:''` and signature only | No `reasoning-delta` output; signature stored; emitted on `reasoning-end` | Signature-only deltas are metadata, not content |
| TC-T15 | `data` events with names: (a) `"metrics"`; (b) `"my_metrics"`; (c) `"strands-custom"` (unregistered `strands-*`); (d) `"strands-usage"` (registered) | (a) forwarded as `data-metrics`, no warning; (b) sanitized to `"my-metrics"` (invalid chars → `-`, repeats collapsed) + warning `data-name-invalid`; (c) forwarded + warning `data-name-reserved`; (d) forwarded, no warning | Dash-form validation + reserved-namespace rules (ADR-025, SPEC §3.2); no dot→dash conversion exists. Asserted through `transition` with the production chunk emitter — warnings arrive via the emitter result (ADR-031) |
| TC-T16 | `raw` event | Outputs `[raw]` unchanged through the core; outbound dialect drops it (no second warning — the ingress `unknown-event`/`unknown-envelope` warning is the recorded one) | Escape hatch flows through the core, stops at the edge. Asserted through `transition` with the production chunk emitter (emitter returns `undefined` for `raw` — silent drop, ADR-031) |
| TC-T17 | Concurrent runs: two drivers interleaved event-by-event | Each run's outputs equal its solo-run outputs | Per-run state isolation by construction (ES-19) |
| TC-T18 | `onProtocolViolation:'fail'` + TC-T01 input | `run-error` output with `error.code:'protocol-violation'`; no synthesized start | Fail mode converts violations to run errors post-commit (ES-22) |
| TC-T19 | Sequence numbers: any 10-event input | Dialect-emitted canonical events carry real monotonic sequences at emission (never placeholder zeros); pipeline outputs carry `sequence` 0..n strictly increasing by 1 after re-stamping, `runId` constant | Monotonic cursor invariant (ES-18, RC-16); transform-visible sequences are TC-W11, gaplessness property is P10 |
| TC-T20 | Deep-frozen input events through the full translator | No throw; outputs correct | Inputs never mutated |
| TC-T21 | Outbound canonical `file` event with unsupported media (`mediaType:'application/x-msdownload'`, bytes present) | File dropped + warning `unsupported-media-dropped`; surrounding text flow intact; oracle passes | Outbound media degrades drop+warn (ADR-010) — the mirror of inbound TC-M05's error |
| TC-T22 | `providerExecuted` resolution matrix over the start+available pair (F3.1 locking): (a) start `providerExecuted:true`, `clientTools` contains the name; (b) start field absent, name ∈ `clientTools`; (c) start field absent, name ∉ `clientTools`; (d) start `providerExecuted:false`, name ∉ `clientTools`; (e) **locking:** start explicit `false`, available explicit `true`; (f) start explicit `true`, available explicit `false`; (g) **available-only** (no start event): available explicit `false`, name ∉ `clientTools`; (h) available-only, field absent, name ∈ `clientTools` | The resolved value is computed **once**, when the start chunk is emitted, as `start.providerExecuted ?? available.providerExecuted ?? (toolName ∉ clientTools)`, and reused verbatim on the available chunk: (a) both chunks `true`; (b) both `false`; (c) both `true`; (d) both `false`; (e) **both chunks `false`** (the available event's disagreeing `true` is ignored — the part's `providerExecuted` never flips mid-part); (f) both `true`; (g) available chunk `false` (available-only sources resolve from the available event); (h) available chunk `false` (clientTools rule) | F3.1 locking (RC-3): one resolution per tool call, locked at start; server-executed tools never fire client `onToolCall`, and no part changes execution ownership mid-stream |
| TC-T23 | Canonical `tool-output-available` with content `[{text:'chart:'},{file:image/png}]`; separately a canonical `file` event | Tool output chunk carries the descriptor array (ADR-023) and **no** `file` chunk is emitted for it; the `file` event emits exactly one `file` chunk | Tool-result files stay inside the result; `file` chunks are for `file` events only (RC-2) |
| TC-T24 | Backpressure pull counter: 1,000-event source, consumer pulls 10 outputs then stops | Upstream pulls ≤ outputs produced + 1 (bounded lookahead only where SPEC names it, e.g. interrupt one-event lookahead); no further upstream pulls while consumer is idle | Pull-based, never push-drains (P9/ES-23, FF-12) |
| TC-T25 | Canonical `tool-output-available` with `preliminary:true` from a custom source, then a final output for the same `toolCallId` | Chunk `tool-output-available` with `preliminary:true`, then the final non-preliminary chunk replacing it; oracle final part holds the final output | Preliminary-output mapping remains available via canonical events even though Strands progress uses data chunks (F08 ruling) |
| TC-T26 | Production chunk emitter producing warnings on two intents in one transition, with a tracker warning also present | `TransitionResult.warnings` = tracker warnings first, then emitter warnings in intent order; outputs unaffected | One warning channel: emitter warnings are values aggregated by `transition` (ADR-031, SPEC §5.5) |
| TC-T27 | Chunk emitter throws `AdapterInvariantError` on an intent mid-stream | Driver settles `run-error` (masked `error` chunk at the edge); the generator does **not** throw; upstream `iterator.return()` called | Nothing throws across the boundary once streaming starts (P4, SPEC §5.5) |
| TC-T28 | ADR-033 deferral, settle flush: `step-finished(tool-calls)` with one input-available pending call, then `tool-output-available` | No `step-finished` intent at the canonical finish (blocks/incomplete inputs still close); output intent emits inside the open step; deferred `step-finished` (original usage) emits immediately after the output | UI `finish-step` follows tool outputs (F04); canonical timing unchanged for observers |
| TC-T29 | ADR-033 deferral, last-output rule: two pending calls settle in reverse start order | `step-finished` emits only after the second (last) settling output | F05: one finish per step, after the last output |
| TC-T30 | ADR-033 non-settling events: `tool-progress`, then `tool-approval-requested`, during a pending deferral | Both intents emit inside the open step; deferral still pending after each; no synthesized `step-started` | Progress/approval never settle a call (F15 approval ordering) |
| TC-T31 | ADR-033 input-error settles: `tool-input-error` for the pending call during a deferral | Input-error intent emits, then the deferred `step-finished` flushes | `tool-input-error` after availability is terminal; not settling would strand the deferral (ADR-033 judgment call 1) |
| TC-T32 | ADR-033 duplicate finish: a second `step-finished` while a deferral is pending | Stored finish flushes once; duplicate dropped + warning `block-not-open`; exactly one `step-finished` intent total | One finish per step (ADR-033 judgment call 2) |
| TC-T33 | ADR-033 terminal flushes: (a) `step-started` during deferral; (b) `run-finished{interrupted}` during deferral; (c) `run-error` during deferral; (d) `run-aborted` during deferral; (e) fail-mode violation during deferral | (a) deferred finish flushes before the start; (b) flushes as `tool-calls` before terminal intents; (c) flushes as `step-finished{error}` (F12-tool); (d) **no** flush — no `step-finished` intent (F14-tool); (e) flushes as `error` before the synthetic `run-error` | Flush rules are terminal-specific (ADR-033); abort never flushes |
| TC-T34 | ADR-033 unknown output during deferral: `tool-output-available` for an unknown/already-settled id | Tolerant handling emits inside the open step; **no** synthesized step; deferral remains pending until its own calls settle | Outputs never synthesize a step while a deferral is pending |

### 3.4 SSE parser (`src/agentcore/sse-parser.ts`) — 100% branch

| ID | In | Out | Inv |
|---|---|---|---|
| TC-P01 | `data: {"a":1}\n\n` | One frame `{data:'{"a":1}'}` | Basic framing |
| TC-P02 | `data: line1\ndata: line2\n\n` | One frame `{data:'line1\nline2'}` | Multi-line data joins with `\n` (SSE spec) |
| TC-P03 | `event: custom\nid: 7\nretry: 100\ndata: x\n\n` | Frame `{event:'custom', id:'7', retry:100, data:'x'}` | All fields captured |
| TC-P04 | `: heartbeat\n\ndata: x\n\n` | One frame (heartbeat comment produces none) | Comments ignored (R3 §3.2) |
| TC-P05 | CRLF throughout: `data: x\r\n\r\n` | Identical to TC-P01 output | CRLF/LF equivalence |
| TC-P06 | Final frame without trailing blank line, then EOF | Frame flushed at EOF | EOF flush (R3 §5) |
| TC-P07 | UTF-8 BOM (`EF BB BF`) at stream start | BOM stripped; first frame intact | BOM tolerance |
| TC-P08 | Frame split at every byte offset (property, §3.6 P3) | Identical frame sequence for all splits | Split invariance incl. mid-UTF8, mid-CRLF |
| TC-P09 | Single event exceeding `maxEventBytes` (default 10 MiB, AgentCore chunk cap) | `UpstreamProtocolError` (`code:'upstream-protocol'`); parser stops | Bounded memory on untrusted streams |
| TC-P10 | `data:` with no space (`data:x\n\n`) and `data:  x` (two spaces) | `data:'x'` and `data:' x'` respectively | Exactly one leading space stripped (SSE spec) |
| TC-P11 | Unknown field `foo: bar\ndata: x\n\n` | Frame `{data:'x'}`; unknown field ignored | Forward compatibility |
| TC-P12 | Empty stream (zero bytes) | Zero frames; clean completion | No phantom events |
| TC-P13 | `\r` alone as line ending | Treated as line terminator per SSE spec; frames parse | Spec-complete line handling |
| TC-P14 | Backpressure: consumer pulls slowly from a 1,000-frame source | Parser pulls upstream only as downstream pulls (pull counter ≤ frames consumed + 1) | Pull-based, never push-drains (ES-23) |

### 3.5 Envelope normalizer + session id + errors + middleware + ids

**Envelope normalizer** (`src/agentcore/envelope.ts`, TS shapes only, R3 §6.2):

| ID | In (SSE frame data) | Out | Inv |
|---|---|---|---|
| TC-E01 | `{"type":"modelStreamUpdateEvent",…}` | Passed to Strands dialect unchanged | Raw Strands TS events are the primary shape |
| TC-E02 | `{"text":"hello"}` | Canonical text delta `"hello"` (block synthesized if none open) | `{text}` shorthand |
| TC-E03 | `hello` (raw, non-JSON) | Text delta `"hello"` | TS raw-string yields (R3 §3.3) |
| TC-E04 | `"hello"` (JSON string) | Text delta `"hello"` | JSON-quoted string yields |
| TC-E05 | `{"data":{"text":"hi"}}` | Text delta `"hi"` (one unwrap level) | `{data:…}` recursion, exactly one level per frame |
| TC-E06 | `{"data":"{\\"text\\":\\"hi\\"}"}` (double-encoded) | Lenient mode: text delta `"hi"` + warning `double-encoded-payload`; strict mode: `raw` + warning | Double-encoding is detected, never silently mangled |
| TC-E07 | Frame with `event:'error'`, data `{"error":"boom"}` | Canonical `run-error` (masked downstream) | TS error framing (F25) |
| TC-E08 | `{"error":"x","error_type":"ValueError","message":"…"}` as plain data | Canonical `run-error` | Error-shaped payloads recognized even without `event:` line |
| TC-E09 | `{"totally":"unknown"}` | Canonical `raw` + warning `unknown-envelope`; strict mode → `UpstreamProtocolError` | Unknown envelopes degrade, never crash (lenient default) |
| TC-E10 | `123`, `true`, `null` payloads | `raw` + warning `unknown-envelope` each; no text fabricated | Non-string scalars are not text |
| TC-E11 | NDJSON body: bare JSON lines (`{"type":"text-delta","text":"hi"}\n{"type":"done"}\n`) with content-type `application/x-ndjson`; variant with content-type `text/event-stream` but a body whose first non-empty line starts with `{` and contains no `data:` framing | Each line parsed as one frame through the same envelope normalizer; canonical output equals the SSE-delivered equivalent; sniff variant behaves identically | NDJSON tolerance at the source layer (ADR-027/RC-12); the SSE parser itself stays spec-pure |
| TC-E12 | Genuine SSE body (F24 bytes) through the NDJSON-tolerant source | Frame sequence identical to the pure-SSE path; tolerance never mis-sniffs `data:`/`event:`/comment-first bodies | Tolerance is additive, never a regression on SSE |

**Session-id derivation** (`src/agentcore/session-id.ts`, R3 §2.1/§6.3):

| ID | In | Out | Inv |
|---|---|---|---|
| TC-N01 | `chatId:'abc'` (3 chars) | Derived id length ≥33, matches `/^[a-zA-Z0-9][a-zA-Z0-9-_]*$/`, ≤256 | AWS 33–256 length + charset constraints always satisfied |
| TC-N02 | Same `chatId` twice | Identical derived id | Deterministic per conversation (warm microVM pinning) |
| TC-N03 | `chatId` with unicode, spaces, slashes (`'chat/üser 1'`) | Sanitized id matching the charset; two different unicode ids that sanitize to the same string still differ (hash suffix) | Sanitization never collides distinct chats |
| TC-N04 | `chatId` of 300 chars | Derived id ≤256 chars, still deterministic | Length cap respected |
| TC-N05 | Explicit `sessionId` override `'short'` | `AdapterConfigurationError` thrown synchronously | Overrides are validated, not trusted |
| TC-N06 | Explicit override of 40 valid chars | Used verbatim | Override path |
| TC-N07a | Stateless history (default), missing `chatId`, no `sessionId` override | Session id minted per run via `deriveSessionId(context.generateId())`: 33–256 chars, valid charset, distinct across runs; transport invoked normally | Stateless history is authoritative (ADR-012); the session id is only a warm-microVM pin (R-INT-09 Q-E3-3) |
| TC-N07b | Sessionful history (`history:'sessionful'`), missing `chatId`, no `sessionId` override | `AdapterConfigurationError` at **run start**, before the transport is invoked (transport call count 0); an explicit override or a chatId satisfies the guard | A per-run mint would silently defeat session pinning/dedupe; `chatId` is per-run input, so the guard is run-start, never factory-time (R-INT-09 Q-E3-3) |

**Error masking + taxonomy** (`src/core/errors.ts`, R5 §3.6):

| ID | In | Out | Inv |
|---|---|---|---|
| TC-X01 | Upstream throws `new Error('secret-arn-123')` mid-stream | Client `errorText` is exactly `"An error occurred."`; full error (with cause) delivered to server-side `onError` | Masked by default; detail stays server-side (R1 §5.4) |
| TC-X02 | Same, with `onError:(e)=>'custom:'+e.code` | `errorText` is `"custom:upstream-protocol"` | Opt-in richer text via the named option |
| TC-X03 | `onError` formatter itself throws | Falls back to `"An error occurred."`; stream still terminates cleanly | Formatter failure never breaks the stream |
| TC-X04 | Serialized error shape | Exactly `{name, code, message, retryable, statusCode?}`; assert absence of `stack`, `cause`, and any URL/ARN substring from the cause | Allowlist serialization (ES-25) |
| TC-X05 | `AdapterError.isInstance` on an error from a duplicated module copy (same `Symbol.for` brand, different class identity) | `true` | Brand-based classification survives duplicate installs |
| TC-X06 | Non-`Error` throw (`throw "oops"`, `throw 42`) upstream | Wrapped, classified `code:'unknown'`, masked client text | Total error handling |
| TC-X07 | Tool execution failure | `tool-output-error` only; assert no `run-error`/`error` chunk in the full sequence | Tool errors never promote to run errors |
| TC-X08 | Retryable classification: transport 429/409 vs 400/403 | `retryable:true` for 429/409/500-class, `false` for 400/403; adapter performs **no** automatic mid-stream retry (assert transport invoked once) | Classification is data; retry policy is the consumer's (R5 §3.6) |

**Middleware composition** (`src/core/compose.ts`, `transforms.ts`, `observers.ts`, ES-24):

| ID | In | Out | Inv |
|---|---|---|---|
| TC-W01 | Transforms `[A, B]` where A appends `data` event `a-seen`, B appends `b-seen` | Output order: original events, `a-seen` before `b-seen` for each input event | Array order = application order (`transforms[0]` sees inbound first) |
| TC-W02 | Filter transform dropping all `reasoning-*` events | No reasoning chunks downstream; text/tool flow intact; oracle passes | Filtering cannot corrupt pairing (drops are whole blocks) |
| TC-W03 | Transform that drops only `text-start` (hostile) | Outbound repair synthesizes the start; oracle passes; warning `delta-without-start` recorded | Core repair defends the wire against hostile middleware |
| TC-W04 | Async transform with internal buffering (coalesce 3 deltas into 1) | One delta with concatenated text; ordering vs other event kinds preserved | Buffering transforms are legal and ordered |
| TC-W05 | Transform throws `AdapterError` mid-stream | `run-error` emitted; open blocks closed first; upstream iterator `return()` called | Transform failure = run failure, cleanly terminated |
| TC-W06 | Observer `onEvent` throws on every event | Stream completes normally; `ObserverError` reported via `onError` per throw; outputs unaffected | Observers can never break the stream |
| TC-W07 | Observer returns a promise resolving after 50ms; stream ends | `onFinish` observer fires only after the outstanding promise settles | Persistence hooks complete before finish (R5 §3.5) |
| TC-W08 | Factory transform `() => counterTransform()` used in two concurrent runs | Each run's counter starts at 0 | Per-run state via factory + generator frame |
| TC-W09 | `mapEvents` helper: map `text-delta` → `[text-delta, data]` | Both outputs per input, order preserved | 1-to-many mapping helper semantics |
| TC-W10 | Deep-frozen canonical events through every adapter stage (dialects, pipeline with identity transforms, chunk layer) | No throw, outputs correct; snapshot-compare proves no stage mutated its input. Ruled contract: **no runtime freeze** on the hot path — `readonly` types + documented shared references; consumer transforms that mutate are contract violations the types forbid | Adapter stages never mutate; the contract is explicit, not accidental (architect ruling) |
| TC-W11 | Recording transform capturing `event.sequence` for a 10-event Strands-dialect run, with a drop-transform before it removing 3 events | Recorded sequences are the dialect's real emission sequences (strictly increasing, **not** all zero, gaps where drops occurred); downstream pipeline outputs are re-stamped gapless 0..n (P10) | Transforms observe real sequences; re-stamping happens after transforms (RC-16) |

**Id minting/pairing** (`src/ai-sdk/to-ui-chunks.ts`, `src/core/translator/`):

| ID | In | Out | Inv |
|---|---|---|---|
| TC-I01 | Two text blocks in one step (text, tool, text) | Ids `txt-1`, `txt-2`; each `text-end` reuses its start's id | Unique per part; pairing by id |
| TC-I02 | Reasoning block and text block open in the same step | `rsn-1` and `txt-1` namespaces independent; interleaved deltas route correctly | Kind-namespaced minting |
| TC-I03 | Consumer `generateId` returning a constant `"same"`; deltas for the collided canonical id continue after the second start | Collision among open blocks detected: adapter suffixes (`same`, `same-2`, `same-3`, …) + warning `id-collision` (RC-15 ruling); subsequent delta/end events for that canonical id route to the most recently opened instance (LIFO, SPEC §5.5); no two concurrently-open parts share an id in oracle output on either major | Adapter defends the wire against broken id generators |
| TC-I04 | `toolCallId` from Strands is `"__proto__"` and `"constructor"` | Tool flow works; `Object.prototype` unpolluted (assert `({}).polluted === undefined` after run) | Map-keyed state, never plain-object keying (R5 §3.4) |
| TC-I05 | Message id: consumer supplies `messageId:'m-42'` | `start` chunk carries `"m-42"`; oracle final message id is `"m-42"` | Consumer id schemes honored |
| TC-I06 | No consumer id, `originalMessages` continuation (last message is the same assistant message) | `start.messageId` reuses the continuation id (no duplicate assistant message on persistence) | Continuation semantics (R1 §5.6) |

### 3.6 Property tests (fast-check 5.0.1, ES-30)

Fixed CI seed; minimum 500 runs per property in CI (recorded in evidence).

| ID | Property | Generator sketch | Assertion |
|---|---|---|---|
| P1 | Message round-trips (lossless subset) | `canonicalMessage`: role ∈ {user, assistant}; parts: text (unicode strings incl. emoji/combining marks), reasoning with signature, tool-call/tool-result pairs with generated `toolCallId`s and JSON inputs/outputs (depth ≤3), file parts (image/png, application/pdf) | `toStrands(fromStrands(m)) ≡ m` and `toUI(fromUI(m)) ≡ m` (deep equal) |
| P2 | Tool-JSON split invariance | Any JSON value (depth ≤4, strings incl. escapes/unicode) serialized; split points = arbitrary subset of byte offsets | For every split set: concatenated fragments forwarded verbatim; final parsed input deep-equals the original value; no intermediate state throws |
| P3 | SSE byte-split invariance | Fixture `.sse.txt` byte arrays (F24 + generated frames with multi-byte UTF-8, CRLF/LF mixes, comments); split = arbitrary byte-offset subset (incl. every single offset for F24) | Parsed frame sequence identical across all splits |
| P4 | Id-pairing invariant over random event soup | Random sequences over the Strands event alphabet (valid and invalid orderings, unknown types sprinkled) | Outbound chunk stream **always** passes both oracles (ai6 + ai7) with `terminateOnError:true`; every `text-delta` is preceded by an unmatched `text-start` with the same id; exactly one terminal outcome: `finish` XOR `error` XOR (`abort` + `finish{finishReason:'interrupted'}`) (ADR-021) |
| P5 | Tool-id non-contamination | N ∈ [1..6] parallel tool calls with random interleavings of fragments and results | Each call's parsed input equals its own fragments' concatenation parsed; each output attaches to its own id |
| P6 | Duplicate-suppression | Random text split into deltas + assembled block + assembled message carrying the same text | Final oracle text equals the original string exactly once |
| P7 | Abort totality | Random valid streams; abort injected at a random event index (including 0 and past-end) | Stream always terminates; upstream `finally` runs exactly once; no chunk emitted after abort settles; no `error` chunk attributable to the abort |
| P8 | Session-id derivation | Random unicode strings length 0..400 (non-empty) | Derived id always matches `/^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$/`; derivation is deterministic; distinct inputs collide with probability bounded by hash (assert no collision across the generated sample) |
| P9 | Canonical JSON round-trip | Generated canonical events over all variants (JSON-safe field generators; `raw` events carry arbitrary JSON payloads) | `JSON.parse(JSON.stringify(e))` deep-equals `e` for every variant except `raw`, whose `payload` is excluded from the equality (P7/ADR-005 serializability) |
| P10 | Sequence gaplessness after transforms | Random canonical streams + random transform pipelines (drop / synthesize / map operations) | Pipeline outputs carry sequences 0..n strictly +1 with no gaps or duplicates, regardless of drops/syntheses (RC-16) |
| P11 | Redaction accumulation | Random text blocks + a `strands-redaction` data event with `replaceContent` targeting a generated block (redacted span = that block's streamed text) | Accumulated message text never contains the redacted span when `replaceContent` is provided; non-targeted blocks are unchanged (ADR-024) |

Generators must include adversarial atoms: empty strings, lone-surrogate
halves in text deltas (split emoji across two deltas), `__proto__` ids,
10k-character single deltas, and JSON with deeply nested arrays. Shrinking
failures are committed as regression fixtures (hand-authored, meta-noted).

### 3.7 Approval-resume execution + redaction accumulation (ADR-008, ADR-024)

**Approval resume** (`src/strands-sdk/agent-source.test.ts`,
`src/agentcore/source.test.ts`; handler legs in TC-H04, browser leg E11).
The invariant under test: a stateless approval continuation **executes** —
an unpaired approved `toolUse` is never seeded into a fresh agent (RC-1).

| ID | In | Out | Inv |
|---|---|---|---|
| TC-R01 | AgentCore stateless resume: history ends with `approval-responded` (approved, `approvalId:'tool:tooluse_1:approval'`, tool input `{a:5,b:3}` in history); mock entrypoint receives payload with `interruptResponses` | Payload carries `interruptResponses` naming the interrupt id + approval; mock entrypoint direct-executes the tool, appends the result, continues; resumed stream emits `tool-output-available` (`output:"8"`) then final text; oracle final message contains the tool result | Stateless AgentCore approvals complete the loop by execution, not by seeding unpaired history |
| TC-R02 | In-process stateless approval continuation, agent-like **without** `invokeTool` | Source-level failure through the F1.6 channel: the run fails **before any canonical content event** as `run-error` carrying `AdapterConfigurationError`, its server-side message naming the remedy (provide `invokeTool` / use `agentSource` / sessionful topology); the agent stream is never started and the unpaired seed never happens (agent spy at 0, no seeded messages). Handler leg: HTTP 200 with the masked `error` chunk (`"An error occurred."`), full detail via `onError` — never an HTTP 500 (ADR-020: the `Response` is returned before the source runs) | Configuration failure is loud, correctly channelled, and never silently seeds unpaired history |
| TC-R03 | In-process stateless approval continuation, agent-like **with** fake `invokeTool` returning a success result (`"8"`) | `invokeTool` called exactly once with `('calculator', {a:5,b:3}, signal)` (input from history, not client-substituted; the result is re-keyed to `tooluse_1` by the source, TC-R07); result seeded as the tool result; run completes with final text. **F1.4 emission leg:** the canonical stream contains `tool-output-available` for `tooluse_1` after `run-started` and before the first forwarded agent stream event; the chunk stream contains the matching `tool-output-available` chunk; the oracle final message's tool part reaches `output-available` with `output:"8"` (the client's part never strands in `approval-responded`/`input-available`) | Execution uses the history's recorded input exactly once, and the direct execution is emitted to the client stream, not only seeded (F1.4) |
| TC-R06 | In-process stateless approval continuation with a **custom `approvalId`** (`approvalId:'appr-123'`, no `tool:` prefix) on an input-available frontier call | The call **executes** exactly once with the history-recorded input; the result is seeded and emitted; the run completes with final text. The approval id is never validated (ADR-038.4, QA2-D9) — correlation is by `toolCallId` only | `approvalId` format is not an integrity signal; history-recorded input is |
| TC-R06b | In-process stateless approval continuation whose fake `invokeTool` **rejects** (e.g. `ToolNotFoundError` or a custom `Tool` subclass throw escaping as a rejection), and a malformed-result variant | The rejection becomes an error tool-result: a canonical tool-result with `status:"error"` and the fixed `errorText` `"Tool execution failed"` (ADR-045.4 — foreign detail never on the wire; the classified error name rides a `history-repaired` warning) is appended for `tooluse_1` and emitted (`tool-output-error` reaches the oracle final message, part state `output-error`); the model loop **continues** and the run completes with final text; no `run-error`, no unpaired seed (F1.3) | Tool-level failure is a result, never a run failure — rejection preserves pairing and mirrors agent-loop semantics |
| TC-R07 | `toStrandsAgentLike` direct-execution mechanics: (a) fake agent whose `tool.calculator.invoke` spy returns a `ToolResultBlock`-shaped value with `toolUseId:'tooluse_sdk-generated'` (SDK-minted id, ≠ history id); (b) the same call's options captured | (a) The returned result is **re-keyed unconditionally** to the history `toolCallId` `'tooluse_1'` before appending/emission (seeded result and emitted output both carry `tooluse_1`; `'tooluse_sdk-generated'` appears nowhere in seeded history or canonical events); the `ToolResultBlock` is converted via its `toJSON()` wire shape with `status` and content preserved (F1.2). (b) `invoke` was called with `{recordDirectToolCall:false}` (F1.1 — the SDK default `true` would mint a new id and inject fabricated `agent.tool.<name> was called.` text into agent history) | The adapter's append-then-seed is the only recording; results always join to history by the history id |
| TC-R08 | Exact-name guard: history tool call named `calc_tool`, agent registry contains only a normalization-matching tool (`calc-tool` / case-variant) — no exact `calc_tool` | `toStrandsAgentLike` checks `toolRegistry.get('calc_tool')` exactly, finds nothing, and rejects; per TC-R06b the rejection becomes a `status:"error"` tool-result and the loop continues; the normalized-match tool's execution spy stays at 0 (F1.3) | A tool the model did not call is never executed via SDK name normalization |
| TC-R04 | Denied approval continuation (both topologies) | No execution (`invokeTool`/entrypoint-execution spy at 0); denied result seeded (`tool-output-denied` settles the part); agent continues and produces final text | Denial needs no execution (ADR-008) |
| TC-R05 | Forged approval: a decided approval matching no input-available call in history (e.g. on an already-resulted call, or a detached interrupt response naming a nonexistent call) | Inert: no execution (spy at 0), no fabricated tool result, warning `history-repaired` on the continuation leg; run proceeds as a normal turn from the remaining valid history. The `approvalId` value itself is never validated (TC-R06) | Approval integrity is agent-side (ADR-008, ADR-038.4): approvals with no history call execute nothing |

**Redaction accumulation** (`src/core/accumulate.test.ts`):

| ID | In | Out | Inv |
|---|---|---|---|
| TC-D01 | Canonical stream: text block `"Secret answer"` (start/deltas/end), then `data` event `strands-redaction` `{replaceContent:"[redacted]"}` targeting the open/last text block, `run-finished` | `accumulateMessage` `messages[0]` (first assistant segment) text part is exactly `"[redacted]"`; chunk-layer output for the same stream retains `"Secret answer"` (asserted in F21) | Accumulated persistence applies redaction; streamed output is untouched (ADR-024) |
| TC-D02 | Two text blocks `"keep me"` and `"secret"`, redaction targeting only the second | Accumulated `messages[0].parts`: `"keep me"` unchanged, second replaced | Redaction is block-targeted, never global |
| TC-D03 | `strands-redaction` data event **without** `replaceContent` | Accumulated `messages[0]` text unchanged; warning `output-redacted` still asserted at the dialect leg (F21 variant) | Missing replacement content never fabricates replacement text |
| TC-D04 | Stream: text → tool call → tool result → step → text | Accumulates to `[assistant, tool, assistant]` satisfying AC-13 pairing (result in the `tool` message, ordered by call order; `run-started.messageId` on the first segment only); `canonicalToUIMessages` merges it to one UI message deep-equal to the oracle final message for the same stream | Canonical history form + §4.2 merge rule (ADR-030); no inline tool-result shape exists |

---

## 4. Contract tests

### 4.1 AI SDK oracle (L2, ES-31 as amended by ADR-001/ADR-022) — `src/ai-sdk/oracle.test.ts`

The oracle suite runs **twice**: once against `ai@6.0.351` and once against
`ai@7.1.16` (two aliased installs; the test file is parameterized by major and
evidence records both legs). For **every** fixture F01–F36 and every
property-generated stream (P4), on **each** major:

1. Feed the adapter's `ReadableStream<UIMessageChunk>` into
   `readUIMessageStream({ stream, terminateOnError: true, onError })`.
2. Assert: no throw; `onError` called zero times (except F12/F25/F33, where
   exactly one `onError` with message `"An error occurred."` is expected and
   `terminateOnError` is set to `false` for that leg so the final partial
   message can be asserted — the throw-leg is asserted separately). F20/F21's
   no-`reset-step` sequences must pass both majors identically — a sequence
   accepted by v7 but rejected by v6 is a kickback (subset discipline,
   ADR-001). Interrupted terminals are the one major-parameterized
   exception (ADR-032): F14/F15/F35 assert per-major sequences — v7 leg
   `finish{interrupted}`, v6 leg `finish{other}` — through schema,
   `readUIMessageStream`, and `DefaultChatTransport` legs alike (v6's
   transport throws on `finish{interrupted}`, so the transport leg is
   load-bearing, not redundant). Canonical expectations are identical
   on both legs.
3. Assert the final yielded `UIMessage` deep-equals `<name>.message.json`.
4. Assert every chunk passes `uiMessageChunkSchema` (parse each chunk; a
   schema failure fails the test even if the oracle tolerated it).
5. Assert `validateUIMessages({ messages: [finalMessage] })` resolves without
   error (with a test `ToolSet` for fixtures with static tools, if any).
6. Wire leg: pass the same stream through `createUIMessageStreamResponse`,
   read `response.text()`, assert: body matches `/^data: .*\n\n/` framing
   throughout, ends with `data: [DONE]\n\n`, and headers deep-equal
   `UI_MESSAGE_STREAM_HEADERS` (`content-type: text/event-stream`,
   `cache-control: no-cache`, `connection: keep-alive`,
   `x-vercel-ai-ui-message-stream: v1`, `x-accel-buffering: no` — R1 §2.2,
   identical on both majors).
7. Transport leg (one per fixture family, F01/F04/F12/F31): `DefaultChatTransport`
   with a fake `fetch` returning the adapter's `Response`; assert
   `sendMessages` yields the same chunk sequence and the captured request body
   deep-equals the expected `{id, messages, trigger}` shape.
8. **Output-without-input repair proof (RC-15):** the TC-T08 repaired sequence
   (`tool-input-start` synthesized, then `tool-output-available`, no
   `tool-input-available`) is fed through both oracles. Both must accept it
   with the tool part reaching `output-available`. If either major rejects
   start+output, QA applies the pre-written fallback (drop the output +
   `block-not-open` warning), records which behavior shipped in the evidence
   bundle, and the fixture expectations are amended by plan amendment — the
   adapter never synthesizes input either way.

Negative oracle tests (prove the gate bites): hand-crafted invalid streams —
`text-delta` without start, `tool-output-available` without invocation,
`text-end` with unknown id — must throw `UIMessageStreamError` through the
oracle. These assert our *understanding* of the invariants, so an AI SDK
behavior change fails loudly here instead of silently in production.

### 4.2 Strands contract + drift detection (L2)

Dev-dependencies pinned: `@strands-agents/sdk@1.29.0` **and**
`@strands-agents/sdk@1.19.0` (aliased installs; R2 §13, ADR-022). The 1.19.0
leg proves the user's range floor: structural assignability + guard
acceptance for every event/block shape present in 1.19.0. Fixture shapes
introduced after 1.19.0 (if any) are named in fixture meta and excluded from
the 1.19.0 leg with the reason recorded — never silently skipped.

1. **Fixture validity:** every `.events.json` fixture is validated event-by-event:
   inner model events pass the SDK's exported `isModelStreamEvent` guard;
   every `MessageData` in fixtures round-trips through `Message.fromJSON`
   without throwing and re-serializes deep-equal (modulo minted `trackingId`s,
   which fixtures pin explicitly).
2. **Live probe parity:** a test drives a real `Agent` (fake `Model` subclass,
   `printer:false`) through the F04 scenario and records its
   `agent.stream()` wire JSON (`JSON.stringify(event)` per event). Assert the
   recorded sequence, fed through the adapter, produces F04's canonical
   sequence. This proves fixtures match the real SDK's emission order
   (R2 §4: 44-event ordering, tool events before `messageAddedEvent`, etc.).
3. **Class-instance acceptance:** the same probe's in-process events (class
   instances, not JSON) fed directly to the Strands dialect produce identical
   canonical output to the JSON path (TC-S05 at integration scale).
4. **Structural assignability (type leg, §4.3):** `AgentStreamEvent` values
   from the real SDK are assignable to the adapter's structural input types
   without casts.
5. **Drift job (G25):** CI additionally runs the contract suite against
   `@strands-agents/sdk@latest` (weekly minors, R2 §1). A drift failure does
   not block the pinned gates (1.29.0 + 1.19.0) but must be reported in the
   evidence bundle with the `raw`-routed unknown shapes listed. New
   event/block types appearing in `latest` are filed as fixture additions,
   never silently absorbed.
6. **StopReason coverage:** a table test enumerates every `StopReason` literal
   in 1.29.0 (`endTurn`, `toolUse`, `maxTokens`, `cancelled`, `interrupt`,
   `contentFiltered`, `refusal`, `guardrailIntervened`, `pauseTurn`,
   `stopSequence`, `limitTurns`, `limitOutputTokens`, `limitTotalTokens`,
   `limitStructuredOutputAttempts`, `modelContextWindowExceeded`,
   `checkpoint`) plus an invented `'futureReason'`, asserting each maps to
   exactly one canonical finish outcome (`stop` / `length` / `content-filter` /
   `tool-calls` / `error` / `interrupted` / `other` / `run-aborted`)
   per the SPEC mapping table, as ruled: `limitStructuredOutputAttempts` →
   `finish{finishReason:'error'}`; `interrupt` → `interrupted` (there is no
   separate approval-pause terminal); `cancelled` → `run-aborted` (chunk layer:
   `abort` + `finish{interrupted}`, ADR-021). `toolUse` as a *final* stop
   reason (no following tool events) maps to `tool-calls` finish + warning
   `incomplete-tool-call-dropped`.

### 4.3 Type-level tests (L2, ES-07/ES-18) — `src/**/*.test-d.ts`

Run via `vitest run --typecheck` (`test:types`) plus `tsc -b`, on **both**
AI SDK majors: the type-test project is parameterized so consumer-facing
assertions (items 3, 6) typecheck against `ai@6.0.351` types and
`ai@7.1.16` types; the emitted-chunk subset type must be assignable to both
majors' `UIMessageChunk` (SPEC §13 Q1 fallback — adapter-owned subset type +
single boundary cast — is pre-approved if the dual leg proves it necessary,
and its use is recorded in evidence). `expectTypeOf` assertions, colocated
per module:

1. `CanonicalEventOf<'text-delta'>` resolves to exactly the text-delta variant;
   a handler map typed `CanonicalEventByType` missing a variant fails to compile
   (`@ts-expect-error` on the incomplete map).
2. Exhaustiveness probe: a `switch` over `CanonicalEvent` missing one case
   fails typecheck at the `assertNever` default (asserted via a
   `@ts-expect-error` fixture file, ES-11's compile leg).
3. Options inference: `createRouteHandler({...})` infers the consumer's
   `UIMessage` generic so `data-*` names and metadata are typed; passing an
   unknown option key is a compile error (excess property check).
4. `JsonValue` rejects `Date`, `Map`, functions, and `undefined` in tool
   input/output positions (`@ts-expect-error` cases).
5. Public signatures contain no `any`: type tests assert key exports'
   parameters/returns are not `any` (`expectTypeOf(...).not.toBeAny()`), backed
   by the ES-07 grep over `dist/**/*.d.ts` (target count 0).
6. Subpath type surfaces: each `exports` entry's types resolve under
   `moduleResolution: bundler` and `nodenext` (attw covers resolution modes;
   test-d covers that the *right* symbols are exported per subpath — e.g.
   `./core` exports no AI SDK types).
7. Strands structural types: real SDK `AgentStreamEvent` is assignable to the
   dialect input union; a deliberately wrong shape (`{type:'textDelta'}`) is not.
8. `readonly` enforcement: assigning to a canonical event field is a compile
   error (`@ts-expect-error`).

### 4.4 API surface golden (ES-36)

API Extractor (7.61.2) in report mode is **adopted** with **eight
reports** (R-INT-11 §13 ruling): root plus `./core`, `./ai-sdk`,
`./strands`, `./strands-sdk`, `./agentcore`, `./next`, `./testing`
— `etc/strands-ai-sdk-adapter.api.md` and
`etc/strands-ai-sdk-adapter.{core,ai-sdk,strands,strands-sdk,agentcore,next,testing}.api.md`,
all committed; `check:api` runs all eight (non-local) and fails CI
on any diff. A single root report is insufficient: subpath
surfaces are public API. The QA gate (§8, G19) requires: every
export in every report carries a release tag (`@public` /
`@beta` / `@internal`), `@internal` symbols absent from the public
rollups, the changeset bump agreeing with the `.api.md` diffs
(ES-39), and each golden diff reviewed against SPEC §10 (the
goldens are §10's mechanical source of truth — every golden
export listed, no listed name absent). A `.api.md` diff without a
matching changeset (and SPEC §10 update) is a kickback (§8.3).

---

## 5. Integration tests — Next.js route handler (L3)

`src/next/handler.test.ts` invokes the handler factory's `POST` with real
`Request` objects. The transport is a fake `AgentCoreTransport` returning
scripted byte streams (F-series `.sse.txt` bytes, chunked at configurable
offsets). Assertions cover status, headers, SSE body (parsed back through the
oracle), and transport interaction (payload bytes, session id, abort calls).

| ID | Scenario | Expected |
|---|---|---|
| TC-H01 | Happy path submit: body `{id:'chat-1', messages:[user "add 5+3"], trigger:'submit-message'}`; transport replays F04 bytes | `200`; five UI-stream headers exact; oracle final message = F04 message; transport received payload `{version:1, messages:[…canonical…], prompt:'add 5+3', messageId:<user msg id>, chatId:'chat-1', sessionId:<derived id>, trigger:'submit-message'}` (ADR-018 dual-write); `runtimeSessionId` = derived id for `chat-1` (TC-N01 shape); `accept:'text/event-stream'` set on the SDK transport leg |
| TC-H02 | Regenerate: `trigger:'regenerate-message'`, `messageId:'msg-old'`, history pre-truncated by client | Handler classifies turn as regenerate; payload `messages` equals the truncated history verbatim (dropped assistant message not resurrected); response streams a fresh assistant message |
| TC-H03 | Client-tool continuation: last message is assistant with a tool part in `output-available` (client executed it) | Turn classified `tool-continuation`; payload `messages` includes the tool result as canonical `tool-result` part; handler does **not** treat it as a fresh user turn; new invocation streams the model's next step |
| TC-H04 | Approval continuation (F15 pair): last assistant step has `approval-responded` (approved) | Turn classified `approval-continuation`; payload carries `interruptResponses` naming `tool:tooluse_1:approval` as approved (ADR-018); resumed stream emits `tool-output-available` for `tooluse_1` then final text (execution itself is TC-R01/R03). Denied variant: payload carries the denial; resumed stream emits `tool-output-denied` settling the part, agent continues with the denial as the tool result, no execution (TC-R04) |
| TC-H05 | Invalid JSON body (`{not json`) | `400`; body is the serialized error shape (`code:'invalid-input'`); transport never invoked |
| TC-H06 | Valid JSON, missing `messages` / `messages` not an array / empty array | `400` each; transport never invoked |
| TC-H07 | `messages` failing `validateUIMessages` (tool part with malformed state) | `400` with issue detail server-side; client body masked to the allowlisted shape |
| TC-H08 | Oversized body | Default cap asserted equal to `10_000_000` bytes (options-default probe); body over a configured cap (test sets `maxBodyBytes:1024`, sends 2 KB) → `413`, transport never invoked; a 2 MB body (over the old 1 MiB assumption, under the 10 MB default) succeeds |
| TC-H09 | Pre-first-event transport failure: fake transport throws `UpstreamTransportError` 403 (AccessDenied) before any byte | `200` (the handler commits the streaming response before the source runs — ADR-020; **there is no 502 path**); body is the SSE stream `[start, …, error]` — `start` always emitted, terminal data (usage/lifecycle) follows it, then the masked `error` chunk (`"An error occurred."`) and `[DONE]` (ADR-041.4); client-visible text contains no ARN, stack, status code, or `"403"`; server-side `onError` received the typed error with `statusCode:403` and full cause |
| TC-H10 | Pre-first-event 424 (RuntimeClientError) | Same shape as TC-H09 (200 + `[start, …, error]`); server log line includes the "check agent container logs" hint (asserted via injected logger spy); the hint never appears in client-visible text |
| TC-H11 | Mid-stream failure: F25 bytes (error frame after text) | `200` (stream already committed); body = F25 chunks (text closed, masked `error` chunk, `[DONE]`); response stream closes cleanly |
| TC-H12 | Client disconnect mid-stream: abort the `Request` signal after 2 chunks delivered | Transport's `destroy()` called exactly once; upstream iterator `return()` called; teardown only — no `abort`/`finish` chunks are deliverable to a disconnected client (ADR-021); response body ends without `error` chunk and without enqueue-after-cancel throw; handler promise settles; no unhandled rejection (asserted via process listener in test) |
| TC-H13 | Pre-aborted signal (signal already aborted before handler runs) | Transport never invoked (zero upstream pulls, ES-26); response body closes having emitted zero `UIMessageChunk` frames (at most the SSE `[DONE]` terminator); no error surfaced |
| TC-H14 | Non-streaming AgentCore JSON response (F26) via transport | `200` SSE stream with F26 chunks; `contentType:'application/json'` branch taken |
| TC-H15 | Transport returns `contentType:'text/plain'`: (a) body `"Done."`; (b) invalid-UTF-8 bytes | (a) Text-shorthand terminal (SPEC §6.6 other-content-types rule): single text part `"Done."`, full frame, warning `non-streaming-response`. (b) `run-error` → masked `error` chunk on `200`; no raw bytes forwarded as text; no crash |
| TC-H16 | Slow consumer backpressure: read response body with 10ms pauses; transport yields 100 frames | Transport pull count stays ≤ frames consumed + 2 throughout (bounded queue, ES-23); final message complete |
| TC-H17 | Concurrent requests: two `POST`s interleaved, different `chatId`s | Independent streams; session ids differ; payloads don't cross; both oracle-clean |
| TC-H18 | `prompt-only` payload mode, 3-turn history: system `"Be terse."`, user `"add 5+3"`, assistant `"8"`, user blank-text message (empty after extraction), user `"now 10+20"` | Transport payload is exactly `{"prompt":"User: add 5+3\nAssistant: 8\nUser: now 10+20"}` — byte-for-byte the ADR-013 transcript format (system skipped, empty-text skipped, text parts only, `\n`-joined); no other keys (strict-Zod agent compatibility, R3 §6.3). Single-turn leg: payload `{"prompt":"add 5+3"}` |
| TC-H19 | Custom `buildPayload` hook | Hook receives canonical messages + context; its return value is the transport payload verbatim; hook throwing → `200` with masked `error` chunk (the hook runs inside the source, after the response is committed, ADR-020), transport not invoked, wrapped error delivered to server-side `onError` |
| TC-H20 | Extra body fields (`{sessionId:'s1', …}` from transport `body` option) | Extra fields preserved into payload `metadata`; unknown top-level fields never crash parsing (R1 §2.1) |
| TC-H21 | Handler returns before upstream completes (streaming, not buffering) | Response promise resolves while transport stream is still open (asserted with a transport that blocks on a test-controlled gate); first chunk readable before gate opens |
| TC-H22 | `GET` on the route (reconnect probe) | `204` with empty body (resumable streams out of scope; `reconnectToStream` returns `null`, ES-26, RC-14) — never throws |
| TC-H23 | `runtimeUserId` plumbing: `AgentCoreSourceOptions.runtimeUserId` as a function deriving the id from `RunContext.request` (e.g. an auth header the test sets server-side); request body also carries a client-supplied `runtimeUserId:'attacker'` field | SDK transport's `InvokeAgentRuntimeCommand` receives the **server-derived** id; the client-supplied value appears nowhere in the command (identity is server-derived only, ADR-026/R3 §7); `RunContext.request` is the handler's `Request` |
| TC-H24 | Server-detected cancellation: transport replays F14 bytes (cancelled `ARE`) with the client still connected | Body contains `abort` then the interrupted `finish`, **split by major (ADR-032): `finish{finishReason:'interrupted'}` on the ai@7 leg, `finish{finishReason:'other'}` on the ai@6 leg**; handler `onFinish` receives canonical `finishReason:'interrupted'` on both legs (the canonical outcome is major-independent); no `error` chunk (ADR-021 handler leg) |
| TC-H25 | Sessionful history mode (`history:'sessionful'`): 3-turn body as TC-H18 | Payload `messages` contains **only** the new turn; `messageId` of the new turn present for agent-side dedupe; session id still derived per chat |
| TC-H26 | Canonical payload mode with `promptMirror:'transcript'`: 3-turn body as TC-H18 | Payload `messages` carries the full canonical history **and** `prompt` equals the TC-H18 transcript bytes exactly; `promptMirror:'latest'` (default) leg: `prompt` is exactly `"now 10+20"` |
| TC-H27 | Missing-translator configuration error (ADR-037): unwrapped `./agentcore` `agentCoreSource({transport})` (no `strandsTranslator`) replaying Strands frames | Run fails with a configuration error naming the missing wiring (`run-error` carrying `AdapterConfigurationError` whose message names `strandsTranslator: strandsDialectTranslator` / the pre-wired root source); the run never silently completes empty; non-Strands frames (canonical/legacy/shorthand) still normalize without a translator | Recognition is by Strands discriminator name only; no dialect logic in `agentcore` (FF-1) |
| TC-H28 | Root-import smoke (ARCH-CONSULT-INTEGRATION §16.8): `agentCoreSource({transport})` imported from the package root `strands-ai-sdk-adapter`, transport replaying Strands SSE frames | Strands frames translate end-to-end to canonical events (text delta present, completed outcome) with **no** explicit dialect wiring; the same frames through the unwrapped `./agentcore` source hit TC-H27. Asserted in the fresh-install smoke (`test:smoke`) against the packed tarball, not only in-workspace | The happy path is one import (ADR-037); subpath users wire explicitly |
| TC-H29 | Timeout provenance (ADR-050): `timeoutMs` fires mid-stream after partial text, client still connected | Partial text retained; body ends `text-end`, `abort{reason:'The run exceeded its time limit.'}`, interrupted `finish` (major-split per ADR-032); `onFinish` outcome `aborted`, never `error`; oracle `readUIMessageStream` reports no error and retains the partial message. Companion legs: client disconnect (TC-H12) emits no `abort` chunk; `AbortSignal.any` composition follows the first-firing reason (timeout wins → server provenance; disconnect wins → signal provenance) |

---

## 6. E2E gate — in-environment end-to-end (L4, ES-34)

### 6.1 Setup (all TypeScript, all local)

1. **Mock AgentCore server** (`examples/mock-agentcore/`, standalone
   package — R-INT-11 Q-E4-2; server entry
   `examples/mock-agentcore/src/server.ts`): Node HTTP server on
   `:18080` implementing `POST /invocations` + `GET /ping`. Behavior:
   - Requires `Accept: text/event-stream` (else `406`, mirroring TS
     `bedrock-agentcore@0.6.0`, R3 §3.2) and a ≥33-char session header (else `400`).
   - Records every request payload to an in-memory log the specs assert against.
   - Scenario selected by the payload `metadata.scenario` field (primary;
     keyword fallback on the latest user text when absent, RC-17). The
     example app forwards a `?scenario=` query param into payload metadata,
     and every E-scenario sets it. Scenarios: `text`, `reasoning`, `tool`,
     `parallel-tools`, `tool-error`, `mid-stream-error`, `slow` (for abort),
     `server-cancel` (emits a cancelled `ARE` after 2 deltas, E7b),
     `multi-turn`, `approval` (turn 1 emits the F15 interrupt stream; turn 2
     asserts `interruptResponses` in the payload, direct-executes the tool
     mock-side, and emits the tool result + final text — simulating the
     reference entrypoint's stateless execution, ADR-008), `legacy-tool`
     (emits F31's WireEvent SSE bytes verbatim), `pre-stream-error` (E10).
   - Emits recorded F-series SSE bytes with realistic pacing (30–80ms between
     frames) so incremental rendering is observable. The `slow` scenario emits
     one text delta every 300ms for 10s unless the socket closes; it records
     whether/when the client disconnected.
2. **Example app**: `examples/nextjs-agentcore` (Next 16.5.3, React 19.3.1)
   with the adapter installed **from the packed tarball**
   (`npm install ../../strands-ai-sdk-adapter-<version>.tgz`), never from a
   workspace path. **Primary stack (Playwright leg): `ai@^6` +
   `@ai-sdk/react@^3`** — the user's actual stack (ADR-001). **ai7 leg:**
   the same example rebuilt with `ai@7.1.16` + `@ai-sdk/react@4.0.212`;
   `next build` must pass and the §4.1 oracle suite covers stream acceptance
   (no second Playwright run). `/api/agent` route uses the handler with the
   HTTP transport pointed at the mock via env (`AGENTCORE_URL`). The
   `useChat` page renders `message.parts`: text, reasoning (in a
   `<details>`), dynamic-tool parts (name, state, input JSON, output,
   approval-requested state with an Approve button wired to
   `addToolApprovalResponse`), data parts, and an error banner; a Stop
   button wired to `stop()`; an `onFinish` probe element
   (`data-testid="finish-reason"`) recording the last `finishReason`.
3. **Run**: `next build` then `next start` on `:13000`; Playwright (Chromium)
   drives `http://localhost:13000`. No dev server (production build is the
   gate, per local-verify-delegated-build: production build, not a proxy).

### 6.2 Scenarios and pass criteria

| ID | Scenario | Pass criteria (all must hold) |
|---|---|---|
| E1 | Plain text streaming | Send "Say hello slowly". DOM text observed in ≥3 distinct intermediate states before completion (incremental render proven by observation, not code tracing); final text equals fixture text exactly; time-to-first-token recorded and < 3s; status returns to `ready`; zero console errors; screenshot `e1-final.png` |
| E2 | Reasoning + text | Reasoning `<details>` element appears and contains the fixture reasoning text; final answer text present; reasoning part not duplicated |
| E3 | Tool call | Tool card appears; during streaming the input JSON is observed in a partial state at least once (input-streaming); final card shows input `{a:5,b:3}`, state `output-available`, output `8`; final assistant text present |
| E4 | Parallel tools | Two tool cards; both reach `output-available`; outputs on correct cards (weather card shows weather output, time card shows time output — no swap) |
| E5 | Tool error | Tool card shows `output-error` with the error text; assistant recovery text follows; no page-level error banner |
| E6 | Mid-stream error | Full partial text `"Partial ans"` visible and retained (error-terminal retains partial content); error banner shows exactly `An error occurred.` (masked; the mock's raw `"boom"` string absent from DOM); status `error`; input re-enabled for a new message |

**B4 regression cases (QA triage round, ADR-039/042/043/044/045):**

- **Empty/truncated upstream → run-error:** zero-frame SSE body and
  canonical stream truncated without a terminal settle
  `run-started` + `run-error`/`upstream-protocol`, never blank
  `run-finished` (QA1-D7). Strict-envelopes two-frame stream
  (`{"bogus":1}` then shorthand) settles `run-error` without hanging
  (QA2-D4).
- **Failed-run onFinish (QA2-D5):** history `u1/a1("FIRST ANSWER")/u2`
  with a 500 transport → `onFinish.message` is an empty assistant
  under the run id and `messages` are unchanged; partial-content
  errors retain the full partial text; continuation merges keep the
  frontier assistant id.
- **Dead-URL observer detail (QA3-D2):** real HTTP transport to a
  closed port → `observers.onError` receives the live error whose
  cause chain contains `ECONNREFUSED`; the wire error chunk carries
  no URL. 406 (missing Accept) and missing-SDK-package failures are
  distinguishable server-side (statusCode / configuration code).
- **Stale interrupt replay (QA2-D31):** old resolved approval +
  new user turn → payload carries the new user turn, no approvals
  replay; stale `strands-interrupt-response` data parts in old
  turns are excluded, frontier ones included.
- **Abort hygiene (ADR-039):** pre-aborted signal → zero transport
  invokes; abort mid-shorthand closes the text block before
  `run-aborted` (no `step-finished`); hanging body/frame pulls
  settle on abort.
- **Warnings once (QA2-D28):** one handler in `context.warn`,
  `options.onWarning`, and `strands.onWarning` receives each
  warning exactly once.
- **System prompt (ADR-044):** server `systemPrompt` wins (payload
  system text is the server's, `system-prompt-overridden` reaches
  observers); mid-history system message → pre-stream 400;
  sessionful payload retains the leading system message.

| E7 | Abort (two legs) | **E7a client disconnect:** start `slow`; after ≥2 deltas observed, click Stop; UI settles (status leaves `streaming`) within 2s; no error banner; mock log shows client disconnect ≤1s after Stop; partial text retained; a subsequent message (E1 scenario) completes normally. **E7b server-detected cancellation:** `server-cancel` scenario; the `finish-reason` probe reads the leg's interrupted value — `other` on the primary ai@6 stack, `interrupted` on the ai@7 leg (the `abort` + interrupted-`finish` sequence reached `onFinish`; canonical outcome `interrupted` on both, ADR-021/ADR-032); partial text retained; no error banner |
| E8 | Multi-turn | After E3 completes, send "Now add 10+20"; mock payload log for turn 2 contains turn 1's tool call + result in `messages`; second tool card renders with output `30` |
| E9 | Regenerate | Click regenerate on the E1 answer; mock receives `trigger:'regenerate-message'` payload with truncated history; UI shows exactly one assistant answer for that turn (no duplicate) |
| E10 | Pre-stream failure | Mock returns `424` for scenario `pre-stream-error`; the route answers `200` with a masked `error` chunk (ADR-020 — no 502 reaches the browser); UI shows error state with exactly `An error occurred.`; any assistant message created holds zero content parts (no fabricated text); retry with `text` scenario succeeds |
| E11 | Approval flow | `approval` scenario: tool card renders in `approval-requested` state with the tool input visible; click Approve; mock payload log for turn 2 contains `interruptResponses` approving `tool:tooluse_1:approval`; tool card reaches `output-available` with output `8`; final assistant text renders; `finish-reason` probe reads `stop` |
| E11b | Approval deny | `approval` scenario: click Deny; tool card reaches `output-denied` (the mock's denied result carries the shared denied text, so the dialect settles the part as denied, not error); final assistant text renders the recovery line; mock payload log for turn 2 contains the denial |
| E12 | Legacy-wire agent | `legacy-tool` scenario (F31 bytes): text `"Let me check. "` renders, tool card streams input then reaches `output-available` (`8`), final text `"The answer is 8."` renders — the user's current deployed agent shape works through the adapter with zero agent-side changes (ADR-007) |

### 6.3 Evidence artifacts (mandatory)

- Playwright HTML report + traces for any failed scenario (retained on failure,
  traces on first retry).
- Screenshots: `e1-final.png`, `e3-tool-streaming.png` (mid-input-streaming),
  `e3-final.png`, `e6-error.png`, `e7-aborted.png`, `e11-approval.png`
  (approval-requested state), `e12-legacy.png`.
- `e2e-observations.json`: per scenario — intermediate DOM states count,
  time-to-first-token ms, time-to-complete ms, console error count, mock
  request log excerpt (payload keys, session id length, scenario), abort
  disconnect latency (E7a), `finish-reason` probe value (E7b/E11).
- Mock server request log dumped to `e2e-mock-log.json`.
- The exact commands (`next build`, `next start`, `playwright test`) with exit
  codes in the evidence manifest (§8.4).

A scenario with missing evidence artifacts is a **fail**, even if assertions
passed (ES-40). Live AWS is labelled not-verified in the handover with the
user's exact first real-runtime test (manager brief); E2E here proves the
adapter, not AWS.

---

## 7. Packaging gates (L5)

All run against a **clean build** (`rm -rf dist && npm run build`) in the same
job — a stale `dist/` masks broken builds (R5 §4.4).

| ID | Gate | Exact check | Pass condition |
|---|---|---|---|
| PK1 | Pack contents = RC-17 `files` array | Assert manifest `files` deep-equals `["dist","!dist/.tsbuildinfo","!dist/**/*.js.map","src","!src/**/*.test.ts","!src/**/*.test-d.ts","!src/**/fixtures/**","!src/test-utils/**","README.md","LICENSE","CHANGELOG.md"]` (tsbuildinfo + js.map exclusions per ADR-051; declaration maps ship), then `npm pack --dry-run --json` and compare the file list to that array's expansion (`package.json` auto-included by npm) | Exact match both ways; zero `.AGENTS/`, `examples/`, `e2e/`, `scripts/` entries; no test/fixture files in the tarball |
| PK2 | Tarball size budget | `stat` on the `.tgz`; unpacked size from pack JSON | Tarball ≤ 550 KB, unpacked ≤ 2.6 MB (ADR-051; budgets ratchet to actual +~15% on re-measure) |
| PK3 | publint | `npx publint --strict` | Exit 0, zero warnings |
| PK4 | attw | `npx attw --pack .` | Exit 0; ESM profile clean (no masquerading, types present for every entry) |
| PK5 | Fresh-install smoke matrix (T-1) | Four clean temp dirs: Node 22/24 × `ai@6.0.351`/`ai@7.1.16` → `npm install <tarball> ai@<cell> typescript@^7.1.2` → `node smoke.mjs` | Smoke script passes in all four cells (runtime import + scripted stream per PK10) |
| PK6 | Consumer typecheck, both majors | `tsc --noEmit` on the consumer snippet (route-handler + `useChat` typing) in the ai6 and ai7 cells | Clean on both majors (dual-major type surface, ADR-001) |
| PK7 | Subpath import smoke | `smoke.mjs` imports every `exports` entry: `.`, `./core`, `./ai-sdk`, `./strands`, `./strands-sdk`, `./agentcore`, `./next`, `./testing`, `./package.json` | Every import resolves at runtime (ESM); each entry's documented symbols exist (`typeof` assertions) |
| PK8 | Bare-core import | Clean dir with **only** the tarball installed (no `ai`, no Strands SDK): import `./core` and run a canonical transform | Succeeds — proves zero-dependency core (ES-14/ES-16) |
| PK9 | Optional-peer behavior (T-13) | Clean dir without `@strands-agents/sdk`: (a) import `./strands-sdk`; (b) call `agentSource` with a non-Agent value; (c) call `agentSource` with a structural fake agent; (d) invoke the AgentCore SDK transport without `@aws-sdk/client-bedrock-agentcore` installed | (a) import **succeeds** (type-only subpath — no runtime SDK import); (b) throws typed `AdapterConfigurationError`; (c) works (structural, no SDK needed); (d) `AdapterConfigurationError` naming the missing peer + install command — never a raw `ERR_MODULE_NOT_FOUND` stack |
| PK10 | Scripted stream through installed package | In each PK5 cell, `smoke.mjs` runs F04 events through the installed adapter into that cell's `readUIMessageStream` | Final message deep-equals F04's expected message on both majors |
| PK11 | Handler headers from installed package | `smoke.mjs` invokes the `./next` handler with a fake transport | Response headers deep-equal `UI_MESSAGE_STREAM_HEADERS`; body ends with `data: [DONE]\n\n` |
| PK12 | No Python anywhere (ES-01) | `find . -name '*.py' -not -path './node_modules/*'` → empty; `grep -ri 'python' src examples e2e scripts README.md` | Zero `.py` files; grep hits only on the allowlisted scope-disclaimer lines (listed in the check script) |
| PK13 | README example sync (ES-38) | `scripts/check-readme.mjs`: every fenced TS block in README carries a `<!-- source: examples/...#region -->` marker; script extracts the marked region from the example file and diffs. Region coverage must include the full transport file, the parts renderer (MessageParts + ToolCard), the full page, the contract AgentCore route, and the scripted-model listing — the README-alone bar (QA3): a fresh Next app assembled only from README regions builds and completes chat turns (B6 evidence; scripted consumer-build gate is B7's) | Byte-identical after whitespace normalization; unmarked TS blocks fail the gate |
| PK14 | Examples build | `npm run check:examples`: typecheck + `next build` for `examples/nextjs-agentcore`; typecheck for `examples/in-process-strands` and `examples/custom-contract-layer` | All exit 0; examples consume the adapter via the tarball or `file:` pack reference, never a source path alias |
| PK15 | Manifest hygiene | Script asserts: `type:'module'`, `sideEffects:false`, `engines.node:'>=22'`, `dependencies` absent/empty, peers exactly per ADR-001/ADR-003 (`ai: ^6.0.0 \|\| ^7.0.0`; Strands + AWS client optional via `peerDependenciesMeta`), `types` condition first in every export entry, exact-pinned lint devDependencies (ES-08) | All assertions pass |
| PK16 | `require(esm)` honesty | `node -e "require('<pkg>')"` in the smoke dir | Result recorded in evidence verbatim (success or the exact error); ESM-only is documented, so either outcome passes if documented — an undocumented outcome fails |

---

## 8. QA gate checklist

### 8.1 Gates G1–G28 (each mapped to ES items + the exact proving command)

QA runs these in order; a gate is **red** if its command exits non-zero or its
evidence is missing. `npm run verify` chains G1–G23 + G27 (ADR-046.1 chain:
format:check, lint, build, check:libcheck, typecheck, test, test:types,
test:coverage, check:warnings, check:api, check:package, check:docs,
test:smoke, check:examples); G24–G26 + G28 run in the E2E / packaging /
review jobs. A fresh clone + `npm ci` + `npm run verify` must exit 0
(`npm run clean-verify` scripts the proof; B7 evidence runs it twice).

| Gate | Proves | ES items | Command / evidence |
|---|---|---|---|
| G1 | Formatting | ES-08 | `npm run format:check` (`prettier --check .`) exit 0 |
| G2 | Lint (typed) | ES-08…ES-15 | `npm run lint` (`eslint .`) exit 0; QA also runs the two probe files (nested ternary, floating promise) and records that lint **fails** on each (ES-09/ES-10 bite-proof), then deletes them |
| G3 | Compiler identity | ES-03 | `npx tsc --version` prints `7.1.2`; `npm ls typescript` shows the alias; `npm install` completes with no invalid peers |
| G4 | Typecheck (src + tests + examples) | ES-04, ES-06, ES-07 | `npm run typecheck` (`tsc -b`) exit 0; `grep -rn 'node:' src/core` empty; QA diffs tsconfig flags against R5 §1.3 |
| G5 | Strict libcheck variant | ES-04 | `npm run check:libcheck` (`scripts/check-libcheck.mjs`, ADR-046.3): TS program over `dist` entry points with `skipLibCheck:false`; fails only on diagnostics under `dist/` or `src/`; dependency diagnostics counted and reported, not fatal. Bite-proof: a broken name injected into a `dist` declaration fails the gate |
| G6 | Type tests | ES-07, ES-11, ES-18 | `npm run test:types` (`vitest run --typecheck`) exit 0 |
| G7 | Unit + contract + integration tests | ES-19…ES-26 | `npm run test` (`vitest run`) exit 0; test count + per-module file list in evidence |
| G8 | Oracle (dual-major) | ES-02, ES-31 | Included in G7 (`oracle.test.ts` + manifest-driven `fixture-oracle.test.ts` against ai6 + ai7 installs, ADR-046.8); evidence lists fixture count oracle-checked per major (= manifest size, asserted by the test so a skipped fixture fails) and zero unexpected `onError` firings per major |
| G9 | Properties | ES-21, ES-30 | Included in G7; evidence records fast-check seed + run counts per property (P1–P11) |
| G10 | Coverage | ES-32 | `npm run test:coverage` exit 0 with thresholds enforced by config; coverage summary attached; exclusion list diffed |
| G11 | Production build | ES-05 | `rm -rf dist && npm run build` exit 0 (build = `tsc -b --force` + `dist/index.d.ts` assertion, ADR-046.4 — proven twice: once with `dist` removed, once with a pre-existing stale `dist/.tsbuildinfo`); `dist/` listing mirrors `src/`; build run **after** the final change (freshness) |
| G12 | No `any` in shipped types | ES-07 | `grep -rn ': any\|<any>' dist --include='*.d.ts'` → 0 hits (exceptions named + justified) |
| G13 | Scope (TS-only) | ES-01 | PK12 commands; output in evidence |
| G14 | Assertion-style audit | ES-28 | `grep -rn 'toMatchSnapshot\|toMatchInlineSnapshot' src` → 0 hits in stream tests (the `.api.md` golden is the only snapshot artifact) |
| G15 | Lint-disable audit | ES-12 | `grep -rn 'eslint-disable' src` → every hit listed with its reason comment; reasonless disables = red |
| G16 | File-size report | ES-13, ES-15 | G16 measure = ESLint `max-lines` counted lines (skipBlankLines + skipComments, cap 300 — ADR-046.7), already lint-gated by G2; evidence reports the five largest `src` files by raw lines for visibility; reviewer attests naming/density with file-level notes (labelled review) |
| G17 | Exhaustiveness probe | ES-11 | Scratch copy: add a temporary canonical variant → `tsc` + lint fail at unhandled sites; probe output recorded; scratch deleted |
| G18 | Package shape | ES-05, ES-35 | `npm run check:package` (`publint --strict && attw --pack .`) exit 0 |
| G19 | API surface | ES-36, ES-39 | `npm run check:api` (`api-extractor run`) exit 0; `.api.md` diff (if any) reviewed against changeset bump |
| G20 | Docs | ES-37, ES-38 | `tsdoc/syntax` clean via G2; TypeDoc validation gate exit 0; PK13 README-sync script exit 0 |
| G21 | Pack contents + size | ES-35 | PK1/PK2/PK15 script output in evidence (file list + tarball bytes + sha256) |
| G22 | Examples | ES-02, ES-38 | `npm run check:examples` exit 0 (PK14) |
| G23 | Fresh-install smoke matrix | ES-14, ES-16, ES-17, ES-33 | `npm run test:smoke` in all four Node 22/24 × ai 6/7 cells (PK5–PK11, PK16); all four outputs in evidence |
| G24 | E2E | ES-02, ES-26, ES-34 | `npm run test:e2e` (Playwright, ai6 primary stack) exit 0 with E1–E12 criteria + artifacts per §6.3; ai7 leg: example `next build` exit 0 recorded |
| G25 | Strands contract legs + drift report | ES-17 (legs) | Contract suite green on pinned 1.29.0 **and** 1.19.0; latest-1.x drift report attached (pass, or unknowns listed — a silent skip is red) |
| G26 | Evidence bundle complete | ES-40 | Manager reviews the bundle (§8.4); any missing gate output = red |
| G27 | Warning-registry completeness (FF-10) | ES-25 | `npm run check:warnings` (ADR-046.2): the tracked snapshot `etc/warning-codes.json` is the gate's source of truth — registry (31 codes: 27 per ADR-029, +3 per ADR-046.2, +`event-restamped` per ADR-048) must equal the snapshot, and every code must have ≥1 emit site (no pending entries). The SPEC cross-check survives as `check:warnings:spec` (workspace-only, not in verify). Any test asserting a non-registry code = red. Bite-proof: a registry code added without `npm run warnings:update` fails the gate |
| G28 | Fitness-function sweep (FF-1…FF-14) | ES-40 | `ff-checklist.md` in evidence: one row per FF with its command/probe and output reference (FF-1→G2 boundaries, FF-2→G23/PK8, FF-3→G8, FF-4→G17, FF-5→G2 probes, FF-6→G19, FF-7→G23, FF-8→G24, FF-9→G10, FF-10→G27, FF-11→G7/TC-H18, FF-12→G7/TC-T24, FF-13→G25, FF-14→G21 sha256); any FF without a green row = red |

**ES coverage index** (every standard has ≥1 gate; ES-02/ES-17 as amended by
ADR-001 — dual-major legs satisfy them): ES-01→G13; ES-02→G8,G22,G24;
ES-03→G3; ES-04→G4,G5; ES-05→G11,G18; ES-06→G4; ES-07→G4,G6,G12; ES-08→G1,G2;
ES-09→G2; ES-10→G2; ES-11→G2,G6,G17; ES-12→G2,G15; ES-13→G2,G16; ES-14→G2,G23;
ES-15→G2,G16; ES-16→G23; ES-17→G8,G23,G25; ES-18→G6,G7; ES-19→G7; ES-20→G7,G8;
ES-21→G7,G9; ES-22→G7; ES-23→G7; ES-24→G7; ES-25→G7,G27; ES-26→G7,G24; ES-27→G7;
ES-28→G14; ES-29→G7 (fixture inventory in evidence); ES-30→G9; ES-31→G8;
ES-32→G10; ES-33→G23; ES-34→G24; ES-35→G18,G21; ES-36→G19; ES-37→G20;
ES-38→G20,G22; ES-39→G19; ES-40→G26,G28.

**FF coverage index** (ARCHITECTURE §4; every fitness function has ≥1 gate,
swept by G28): FF-1→G2; FF-2→G23 (PK8); FF-3→G8; FF-4→G17; FF-5→G2;
FF-6→G19; FF-7→G23; FF-8→G24; FF-9→G10; FF-10→G27; FF-11→G7 (TC-H18);
FF-12→G7 (TC-T24, TC-P14, TC-H16); FF-13→G25; FF-14→G21 (tarball sha256 +
freshness rule §8.4).

### 8.2 Definition of done (QA swarm)

The adapter is done when **all** of the following hold simultaneously, on the
same commit, with the production build re-run after the final change:

1. G1–G28 all green, with evidence in the bundle (incl. the FF checklist).
2. Every fixture F01–F36 passes L1 (canonical + chunks), L2 oracle on **both**
   majors, and wire legs.
3. E1–E12 pass with artifacts present; the ai7 example build is green.
4. Research + planning re-review signs off (manager loop); open criticisms = 0.
5. The handover states plainly what was **not** verified (live AWS) and gives
   the user's exact first real-runtime test.

### 8.3 Kickback criteria (work returns to engineering)

Any one of these sends the build back; QA does not patch around them:

- Any gate G1–G28 red, skipped, or missing evidence.
- A warning code asserted in tests that is not in the 27-code registry
  (G27 red), or any `check:warnings` allowlist entry reintroduced for
  `model-retry-restream`/`input-redacted` (both are in-registry per ADR-029).
- Either oracle major leg, either Strands contract leg (1.29.0/1.19.0), or
  any smoke-matrix cell skipped or substituted.
- Oracle `onError` firing on any fixture not designated an error fixture.
- Coverage below threshold, or a threshold/exclusion changed without a changeset.
- A stream assertion weakened (snapshot substituted, `toEqual` narrowed to
  type-sequence-only, expected output edited to match buggy output without a
  SPEC citation).
- `.api.md` diff without a matching changeset, or a changeset bump disagreeing
  with the API diff.
- Fixture expected-output regeneration without a human-reviewed diff note.
- Any `eslint-disable` without a reason; any `.then` chain outside the
  allowlisted interop file; any Python file or Python-shaped fixture.
- E2E scenario passing without its §6.3 artifacts, or incremental rendering
  claimed without ≥3 observed intermediate DOM states.
- Bare "verified" language anywhere in the engineering report (ES-40).

### 8.4 Evidence bundle format

```text
.AGENTS/qa/evidence/<YYYY-MM-DD>-<short-sha>/
  manifest.md            # table: gate | command | exit code | output file | node/npm versions
  01-format.log  02-lint.log  03-tsc-version.txt  04-typecheck.log  05-libcheck.log
  06-type-tests.log  07-vitest.log  08-oracle-summary.txt  09-properties.txt
  10-coverage/           # vitest coverage report (html + json-summary)
  11-build.log  12-dist-listing.txt  13-any-grep.txt  14-scope-check.txt
  15-snapshot-grep.txt  16-eslint-disable-audit.txt  17-file-sizes.txt
  18-exhaustiveness-probe.log  19-check-package.log  20-api-extractor.log
  21-typedoc.log  22-readme-sync.log  23-pack-contents.json  24-examples.log
  25-smoke-matrix/ (node22-ai6, node22-ai7, node24-ai6, node24-ai7 logs)
  26-warning-check.log  27-e2e/ (report, traces, screenshots,
  e2e-observations.json, e2e-mock-log.json)  28-strands-legs.log (1.29.0 +
  1.19.0 + latest drift)  29-ff-checklist.md
  tarball.sha256         # sha256 + byte size of the exact .tgz that was smoke/E2E tested
  git-status.txt         # clean-tree proof + diff stat vs previous evidence run
```

Freshness rule: the tarball whose sha256 is recorded must be the tarball
installed in G23 and G24, built from the commit under test. If any source file
changes after the bundle is produced, the bundle is void and G11 onward re-runs.

---

## 9. Adversarial test list

Each case names the fixture/test id it extends. All run in `npm run test`
unless marked E2E/packaging. "Expected" is normative.

| ID | Attack / malformation | Expected |
|---|---|---|
| A01a | Canonical leg: fragments `'{"a":}'`, `'{"a":5'`, `'not json'` followed by `tool-input-available` with a valid authoritative input | Authoritative input forwarded verbatim + warning `tool-input-unparseable`; run continues; oracle-clean. `''` accumulation → input `{}` (Strands semantics, R2 §6.2), no error | Garbled advisory fragments never destroy a valid authoritative input (Q-E1-3) |
| A01b | Dialect leg: same invalid fragments at block stop with **no** assembled `ToolUseBlock.input` | `tool-input-error` with `inputText` = raw accumulation + warning `tool-input-unparseable` (source `onWarning`, emitted once); run continues; oracle-clean. `''` → input `{}`, no error | Parse failure with no authoritative fact is tool-level, never run-level |
| A02 | Tool input exactly at cap (`maxToolInputBytes`, default 1 MiB of valid JSON string content) and cap+1 byte | At-cap: parses, `tool-input-available`. Cap+1: `ToolInputTooLargeError` (code `tool-input-too-large`) → `tool-input-error` + warning `tool-input-truncated`; further deltas for the call dropped; memory bounded (assert accumulator stops growing: pull counter proves upstream still consumed or stream terminated per SPEC — never unbounded buffering) |
| A03 | Fragment split inside a `\uXXXX` escape and inside a surrogate pair escape | Verbatim forwarding; final parse equals the unsplit value (P2 covers systematically) |
| A04 | Out-of-order: `tool-output-available` before any input event (TC-T08); `text-end` before `text-start` (TC-T03); `modelMessageStop` before `modelMessageStart` | Repairs/warnings per TC-T03/T08; message-stop without start → warning `block-not-open`, step closes cleanly |
| A05 | Events after `agentResultEvent`: extra text delta + second `agentResultEvent` | All dropped + `event-after-terminal` warnings; output equals the single-terminal expectation |
| A06 | Empty stream: transport yields zero bytes, clean EOF | `run-error` (`code:'upstream-protocol'`, "stream ended without a terminal event"); UI: `start` then masked `error` chunk; never a hanging stream |
| A07 | Stream that never finishes: frames keep arriving, no terminal event; consumer aborts after 5 frames | Abort settles the stream (P7); upstream `return()` called; no timer-based adapter timeout is required or asserted (documented: liveness is the consumer's `AbortSignal` + platform limits) |
| A08 | Unicode splits: emoji `😀` (4-byte UTF-8) split at every byte offset in SSE (P3); text deltas splitting the emoji's surrogate pair across two `textDelta`s (`"\uD83D"`, `"\uDE00"`) | SSE: identical frames. Deltas: forwarded verbatim; oracle final text contains the intact emoji; no replacement characters |
| A09 | Duplicate `toolUseId`: second `toolUseStart` with an id whose call already reached `output-available` | Second call dropped entirely + warning `duplicate-block-start`; first call's part unchanged; oracle-clean (first terminal wins per id) |
| A10 | `toolUseId` values `"__proto__"`, `"constructor"`, `""` (empty string) | `__proto__`/`constructor` work as ordinary ids (TC-I04). Empty id → guard rejects the event → `raw` + warning `unknown-event`; no chunk emitted with an empty `toolCallId` |
| A11 | `contentBlockIndex` present with wrong values (0, 99, -1, `"x"`) | Ignored in all cases; output identical to F01 (extends F28) |
| A12 | `providerMetadata` / tool output containing non-JSON: `BigInt`, `Date`, `Map`, circular object, `undefined` fields | JSON round-trip normalization at the dialect edge: `Date`→ISO string, `Map`→object, `Set`→array, `BigInt`→string, `undefined` fields dropped, each lossy conversion warns `json-lossy-conversion`; circular structures → `tool-output-error` (tool-error path, D-R1-15 as modified — never `"[Circular]"` stringification); stream never throws during SSE serialization |
| A13 | Tool output is a 5 MB string | Forwarded intact (under AgentCore's 10 MB chunk cap); oracle final message contains it; memory assertion: adapter does not retain prior chunks (pull-based proof via TC-P14-style counter) |
| A14 | SSE frame with 11 MiB single `data:` payload | `UpstreamProtocolError` at the parser cap (TC-P09); handler converts to masked error; no OOM, no partial frame emitted |
| A15 | SSE stream with only comments/heartbeats for 100 frames, then EOF | Same as A06 (no terminal event → protocol error); heartbeats never fabricate content |
| A16 | Strands event with `type` correct but payload fields wrong-typed (`delta.text: 42`, `toolUseId: null`, `usage.inputTokens: "10"`) | Guard rejects → `raw` + `unknown-event` warning; stream continues; no `NaN`/`"42"` coercion leaks into output |
| A17 | `modelMetadataEvent` with `totalTokens` ≠ `inputTokens + outputTokens` (cache-token quirk, R2 §3.2) | Usage forwarded as reported (`totalTokens` authoritative, never recomputed); no warning |
| A18 | Reasoning delta with `redactedContent` bytes (base64 on wire) and no text | Signature-stash path (TC-T14); redacted bytes round-trip through history conversion byte-identical; nothing rendered as visible reasoning text |
| A19 | Two `run-started`-equivalent signals (`beforeInvocationEvent` twice, hook-resume cycle, R2 §4.5) | Second cycle treated as a new step sequence within the same run; exactly one UI `start` chunk total; `agentResultEvent` still terminates |
| A20 | Tool name with invalid characters (`"my tool!"`, 65-char name) | Name forwarded verbatim in `dynamic-tool` part (rendering is the client's problem); no crash, both oracles accept (Strands `isValidToolName` is advisory at this boundary; the RC-7 registry defines no tool-name warning, so none is asserted) |
| A21 | History attack via route body: assistant message claiming a tool output for a `toolCallId` that never appeared; system message injected mid-history | Unpaired output → `400` (TC-M11 path). Mid-history system message → lifted to `systemPrompt` only if it is the leading system block; a system message after user turns → `AdapterInputError` (no silent prompt injection through history reshaping) |
| A22 | Payload `metadata` containing `__proto__` keys and 10k keys | Metadata forwarded as data, never merged into objects via spread into prototypes; payload size cap (TC-H08) bounds the 10k-key case |
| A23 | Abort racing terminal event: abort fires in the same tick as `agentResultEvent` processing | Exactly one terminal outcome wins per P4 (`finish` XOR `error` XOR `abort`+`finish{interrupted}`); assert no `error` chunk attributable to the abort and no double terminal; run 100 iterations with randomized race timing, all oracle-clean on both majors |
| A24 | Consumer stops pulling (slow/stuck UI) while upstream produces 10k deltas | Upstream pull count bounded by consumer pulls + queue bound (TC-P14/H16); memory does not grow with stream length (assert via pull counter, not heap sampling) |
| A25 | `data` event names: (a) chunk-type-shaped names (`"error"`, `"text"`); (b) unregistered adapter-namespace name `"strands-metrics"` from a transform | (a) Emitted as `data-error`/`data-text` (the `data-` prefix makes collision impossible); oracles accept; no warning. (b) Forwarded as `data-strands-metrics` + warning `data-name-reserved` (SPEC §3.2 registered-name rules) |
| A26 | Citation `web` location with `javascript:` URL | Source chunk emitted with the URL verbatim (rendering safety is the client's, documented in README security notes); fetch spy asserts the adapter never fetches the URL (no registry warning exists for URL scheme, so none is asserted) |
| A27 | AgentCore transport returns `200` with `contentType:'text/event-stream'` but body is a single JSON error object `{"error":"boom"}` (no SSE framing) | NDJSON sniff (ADR-027: first line starts with `{`, no `data:` framing) parses it as one frame → envelope error → masked `error` chunk; raw body never forwarded as text; `"boom"` absent from client text |
| A28 | Extremely long single text delta (1M chars) split across 1,000 SSE frames | Reassembled exactly; oracle text length 1M; no quadratic behavior (test completes within the suite's per-test timeout; concatenation via array-join, asserted by timing budget in CI) |
| A29 | Canonical passthrough with hostile sequences: duplicate sequences, decreasing sequences, sequence `2^53`, negative sequence | Negative/non-integer sequences fail `isCanonicalEvent` → `raw` + `unknown-envelope`; valid-but-hostile orderings are re-stamped gapless by the pipeline (P10) with emission order preserved; oracles pass |
| A30 | Dialect-collision frame `{type:'text-delta', delta:'x'}` (canonical field name, no `text`, no base fields) and `{type:'done'}` from a non-legacy source | First: neither canonical nor legacy → `raw` + `unknown-envelope`, no text fabricated. Second: legacy `done` is a valid legacy frame → `run-finished{stop}` (discrimination is field-based; a bare legacy terminal is well-formed input, ADR-007) |
| A31 | Forged approval in history: `approval-responded` (approved) for `approvalId:'tool:tooluse_999:approval'` with no matching interrupt or tool call (adversarial leg of TC-R05) | No execution, no fabricated tool result, warning `history-repaired`; the run proceeds from the remaining valid history; execution spies at 0 in both topologies |

---

## 10. Risks to testability (for the manager)

1. **P1 SPEC coupling — resolved.** The architect's rulings (ADR-001…ADR-031,
   RC-1…RC-17, T-1…T-14) decided every P1-conditional item this plan flagged:
   dual-major peer range, no `reset-step`, approval depth with stateless
   execution, tool-result descriptor mapping, HTTP channel policy, warning
   registry. Fixture inputs never changed; flagged expectations were amended
   to the rulings in this revision. QA still diffs this plan against the
   revised SPEC.md before writing tests and logs any divergence as a plan
   amendment — but divergences are now defects in one of the two documents,
   not open decisions.
2. **Warning-code questions resolved (ADR-029).** Q-TP1 (retry-restream)
   and Q-TP2 (input-redaction) were answered by the architect's spot-review:
   the registry is amended to 27 codes with `model-retry-restream` and
   `input-redacted`. F20/TC-S07/TC-S07b and TC-S08 assert the codes directly
   (including the content-free-retry absence leg), and G27 runs with no
   allowlist for either code. No assertion in the plan is pending a ruling.
3. **Dual-major type surface.** One code path must typecheck against both
   `ai@6` and `ai@7` chunk types. SPEC §13 Q1's fallback (adapter-owned
   subset type + single boundary cast) is pre-approved; the dual typecheck
   leg (§4.3) is the proof either way. Runtime risk is low (R1 verified wire
   identity); the cost is CI time, accepted in ADR-001.
4. **Recording real Strands fixtures** depends on the fake-`Model` probe
   harness (R2's method), now at two pinned versions (1.29.0 + 1.19.0). If
   the SDK's fake-model surface changes in a minor, fixture recording breaks
   before the adapter does — the drift job (G25) exists to catch exactly
   this. Legacy fixtures (F31–F33) record from the user's `lib/wire.ts`
   shapes, which are stable by construction (her deployed contract).
5. **Playwright in the sandbox** (browser download, headless Chromium) is the
   E2E gate's single point of failure. Fallback per R5 planner decision 8:
   another headless-Chromium harness with identical §6.2 criteria. The criteria
   are harness-independent; only the driver may change. The approval E2E
   (E11) additionally depends on the mock's stateless-execution simulation
   matching the reference entrypoint's behavior; the entrypoint code itself
   is covered by TC-R01's payload/execution assertions against the mock, by
   its own unit tests (`agentcore-entrypoint/turn.test.ts`, run in
   `check:examples`: dialect-guard frame shapes, denied/unknown/abort/
   prompt-precedence legs, `strictEnvelopes` canonical legs), and by code
   review of the shipped example agent — live AWS remains labelled
   not-verified.
6. **NDJSON sniff false positives** (ADR-027): a genuine SSE body can never
   start with `{` (frames start with `data:`/`event:`/`:`), and TC-E12
   proves the SSE path is unaffected. The residual risk is a future
   AgentCore framing that is neither; it would route to `raw` +
   `unknown-envelope`, which A27/F17-style tests already cover.
7. **Timing-sensitive E2E observations** (incremental render counts) can flake
   under load. Mitigation is structural: mock pacing (30–80ms/frame) is two
   orders of magnitude above frame budget, and criteria count *states*, not
   milliseconds. A flake is investigated as a product bug first, a test bug second.
8. **`exactOptionalPropertyTypes` friction** in expected-output literals:
   test expectations must omit absent optional fields rather than set them
   `undefined` (deep-equal distinguishes them). The fixture JSON format makes
   this natural (absent key = absent field).

*End of test plan. QA executes §8; engineering builds to §2–§5 and §9; nobody
ships on a bare "verified".*
