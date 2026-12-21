# Architect Consultation Round 3 — Integration Rulings

Date: 2026-12-21. Architect (consultation round 3) to project manager (Viki)
and the integration engineer.

Inputs ruled on: `QUESTIONS-FOR-ARCHITECT.md` open items Q-E2-1,
Q-E3-1…Q-E3-5, Q-E4-1…Q-E4-4; E2 flagged items (i)–(iv); E3 additive API
deviations; merge order; root barrel; API golden approach.

Evidence gathered this round (all 2026-12-21, in the branch worktrees):

- **E-1 (finish reason):** probe run by the architect against installed
  packages in `strands-ai-sdk-adapter-e3`: ai@7.1.16 accepts
  `finish{finishReason:"interrupted"}` in `uiMessageChunkSchema` and
  `DefaultChatTransport`; ai@6.0.351 rejects it in the schema and its
  transport throws `AI_TypeValidationError`. E3's claim is **verified**.
  ai@6 `FinishReason = 'stop'|'length'|'content-filter'|'tool-calls'|
  'error'|'other'` (no `interrupted`). R1's claim that `FinishReason` is
  identical across majors is superseded by installed-package evidence.
- **E-2 (step order):** architect probe fed E2-order canonical events
  (`step-finished(tool-calls)` before `tool-output-available`) through
  E3's `canonicalToUIMessageChunks` + both majors' schema,
  `readUIMessageStream`, and `DefaultChatTransport`. Result: oracle-legal
  on both majors, but the chunk stream synthesizes a second step around
  the tool output (`… finish-step → start-step → tool-output-available →
  finish-step → start-step → text…`), producing an extra empty
  `step-start` part. Final parts: `step-start, dynamic-tool(output),
  step-start, step-start, text` — deviating from TEST-PLAN §2.3 F04.
  E3's own oracle fixture `f04Events()` hand-built the opposite canonical
  order (output before step-finish), so E3's green oracle does **not**
  cover the real E2→E3 pipeline order.
- **E-3 (branch overlap):** `git diff --name-only f675c06..branch`:
  E2 = 188 files, E3 = 60, E4 = 75; pairwise intersections are **empty**;
  only E4 touched `package.json`; no branch touched `src/index.ts`.
  Merges are textually clean; integration risk is semantic, not textual.
- **E-4 (checkpoint):** installed `@strands-agents/sdk` docs:
  `stopReason === "checkpoint"` = agent paused for durable execution;
  `AgentResult.checkpoint` populated only for checkpoint stops; resume via
  `{ checkpointResume: { checkpoint: ckpt.toJSON() } }`; checkpoint
  captures position (`afterModel`/`afterTools`) + cycle index, not
  conversation state. E2 drops the checkpoint payload today.
- **E-5 (S3 media):** E2 `locationOnlyFile` synthesizes
  `` `${kind}/${format}` `` (document→`application/${format}`), producing
  wrong media types (csv→`application/csv`, docx→`application/docx`,
  mov→`video/mov`, jpg→`image/jpg`) and discarding bucket/key/region.
  E2 already has a correct table (`mediaTypeForFormat`) that returns
  `undefined` for unknown formats.

Verdict key: **Accept** = ship as built. **Modify** = accept with the
stated changes. **Reject** = do not ship as built; follow the replacement
instruction.

---

## 1. Merge order and integration sequence

**Ruling: merge E2 → E3 → E4, verifying after each merge; root barrel
and API goldens last.** (E-3: no textual conflicts expected.)

1. Merge `feat/strands-dialect` (E2) into `feat/foundation-core`. Run
   `npm run verify`. E2 carries the ADR-030/ADR-031 core fixes every
   later step depends on.
2. Merge `feat/edges` (E3). Run verify. Then apply the semantic
   integration fixes in §3–§10 below (they depend on E2's core shapes).
3. Merge `feat/examples-testing` (E4). Reinstall example dependencies
   (`file:../..` now resolves the integrated package), apply example
   import fixes (§11), run verify + `check:examples`.
4. Land the root barrel (§12), regenerate API goldens (§13), run the
   full E2E (`test:e2e`), then hand to QA.

Branch discipline unchanged: feature branch + PR; never push to main.

---

## 2. R-INT-01 — Canonical step order vs UI step order (E2 item i)

**Verdict: Modify. E2's canonical order is ratified; the core translator
must defer the UI `finish-step` for tool-calls steps.**

Reasoning. Canonical steps are model calls (SPEC §5.2):
`step-finished(tool-calls)` correctly closes the model-call step before
tool execution begins. Moving the canonical finish after tool outputs
would falsify step semantics, usage attribution, and retry/lifecycle
timing. But a UI step is a message-part grouping: TEST-PLAN §2.3 F04
normatively places `tool-output-available` before `finish-step`, and E-2
shows the current pipeline is oracle-legal yet produces an extra empty
UI step and wrong final parts. The mapping layer, not the canonical
layer, owns this difference.

Integration instructions (core translator, `src/core/translator/`):

1. Add deferral state to `TranslatorState`: the set of tool-call ids
   that reached `tool-input-available` in the current step and have not
   settled, plus a stored deferred step-finish (stepId, finishReason,
   usage) — reuse existing open-tool-call tracking where it already
   records input-available calls.
2. In `trackStepFinished`: when `finishReason === "tool-calls"` and
   unsettled input-available calls from this step exist, do **not** emit
   the `step-finished` intent yet. Close blocks and incomplete inputs as
   today; store the deferred finish; keep the step logically open for
   output framing.
3. Tool events while a deferral is pending:
   - `tool-output-available`, `tool-output-error`, `tool-output-denied`
     for a pending call: emit the output intent inside the open step
     (no synthesized `step-started`), remove the id from the pending
     set; when the set empties, emit the deferred `step-finished`
     intent (original usage) immediately after that output intent.
   - `tool-progress`: emit inside the step; does not settle the call.
   - `tool-approval-requested`: emit inside the step; does not settle
     the call (the run is about to pause; see flush rule 5).
   - Outputs for unknown/already-settled ids keep today's tolerant
     handling, except they must not synthesize a step while a deferral
     is pending.
4. In `trackStepStarted`: if a deferral is pending, flush the deferred
   `step-finished` first, then process the start (this replaces the
   error-close path for the deferred case; do not double-finish).
5. Terminal flush rules:
   - `run-finished` (any reason, incl. `interrupted` approval pause):
     flush the deferred `step-finished(tool-calls)` before terminal
     intents.
   - `run-error`: flush as `step-finished{finishReason:"error"}`
     (TEST-PLAN F12 framing), then the error terminal.
   - `run-aborted`: do **not** flush; F14 framing is `abort` → `finish`
     with no `finish-step`.
6. The chunk emitter needs no structural change (it maps intents 1:1);
   lifecycle `step-finished` data therefore moves with the deferred
   finish, keeping UI step framing coherent. Canonical observers and
   transforms still see true canonical timing. `accumulateMessage` is
   unaffected (canonical-level).
7. Tests: rewrite E3's oracle `f04Events()` to E2's canonical order
   (output after `step-finished(tool-calls)`); keep one tolerant-inbound
   variant with output-before-finish. Assert on **both majors**: F04
   chunk order `… tool-output-available → finish-step → start-step →
   text…` and final parts `step-start, dynamic-tool(output),
   step-start, text`; F05 (multi-tool: finish-step after the **last**
   output); F07 (two full rounds); F15 (approval-request before
   finish-step, `finish{interrupted|other}` last); F12 (error during
   tool execution → `finish-step(error)`); F14 (abort during tool
   execution → no `finish-step`).
8. Docs: amend SPEC §5.6 step-mapping text with the deferral rule;
   TEST-PLAN §2.3 F04 stands as written (it is now achievable).

New ADR: **ADR-033** (§14).

---

## 3. R-INT-02 — Finish-reason probe (Q-E3-5)

**Verdict: Accept.** The capability probe in
`src/ai-sdk/finish-reason-probe.ts` is ratified as built.

Reasoning (E-1). Unconditional `interrupted` breaks every v6 abort and
approval pause (transport throws) — an ADR-001 violation against the
user's ai@^6 app. Never emitting it loses ADR-021's honest terminal
state on v7. Probing the installed `uiMessageChunkSchema` once per
process verifies capability against the actual peer instead of sniffing
versions; probe failure falls back to subset-safe `"other"`; the
canonical outcome keeps `"interrupted"` server-side on both majors; the
`abort` chunk is valid on both majors.

Integration instructions:

1. Keep the probe, the `interruptedFinishReason` consumer override, and
   the pre-session resolution in `canonicalToUIMessageChunks`.
2. Fix `normalizeFinishReason` (chunk-emitter): it currently returns
   `"interrupted"` for that input, which is type-unsound under ai@6
   typings. The sync helper becomes subset-safe: `interrupted →
   "other"`. The chunk pipeline is unaffected (it uses the probed
   value). Update its TSDoc and test.
3. TEST-PLAN: F14/F15 normative sequences become major-parameterized —
   v7 leg expects `finish{interrupted}`, v6 leg expects
   `finish{other}`; canonical expectations unchanged. TC-H24 wording
   records the split. §4.1 oracle legs assert per-major sequences.
4. SPEC §5.6: record the probe, the override, and the split-install
   caveat (probe reads the server-installed `ai`; if server and client
   majors differ, pin `interruptedFinishReason`).
5. ARCHITECTURE: ADR-021 is amended by **ADR-032** (§14); R1's
   identical-FinishReason claim is recorded as superseded.

Manager-verifiable via the dual-major schema + transport legs.

---

## 4. R-INT-03 — `checkpoint` stop reason (E2 item ii)

**Verdict: Modify. `checkpoint → interrupted` is ratified; the checkpoint
payload must be preserved. One adjacent E2 mapping is corrected.**

Reasoning (E-4). A checkpoint stop is a pause awaiting resume —
semantically an interrupt, not a completed `other` finish. But mapping
the reason while discarding `AgentResult.checkpoint` destroys the only
resume token, violating loud-degradation/fidelity principles.

Integration instructions:

1. `src/strands/stop-reason.ts`: keep `interrupt|checkpoint →
   interrupted`. Change `limitStructuredOutputAttempts` from `"length"`
   to `"error"` (SPEC §5.3 wins: structured-output exhaustion is a
   failure to produce valid output, not token-length exhaustion). Update
   tests.
2. Extend `StrandsAgentResultData` with `checkpoint?: JsonValue`.
   Parse `result.checkpoint` when it is a JSON object.
3. On a checkpoint stop with a valid payload, emit a canonical `data`
   event `{ name: "strands-checkpoint", data: <checkpoint JSON>,
   transient: false }` immediately before `run-finished{interrupted}`,
   so the resume token persists in accumulated UI history. Register
   `strands-checkpoint` in the SPEC data-name table (dash form,
   ADR-025). Malformed/non-object payload → `unknown-event` warning,
   still finish `interrupted`. Absent payload → finish `interrupted`,
   fabricate nothing.
4. v1 does **not** auto-resume checkpoints: payload contract v1 has no
   resume mode and the SDK feature is experimental. README/SPEC state
   the data part is an opaque agent-side resume token for manual
   `checkpointResume` use. Automatic resume plumbing returns to the
   architect (§15).
5. Docs: amend SPEC §5.3 table (`interrupt`, `checkpoint` →
   `interrupted`; `pauseTurn`, unknown → `other`;
   `limitStructuredOutputAttempts` → `error`) and TEST-PLAN stop-reason
   expectations; add a checkpoint fixture (payload preserved, data part
   present, finish `interrupted` on v7 / `other` on v6).

New ADR: **ADR-035** (§14).

---

## 5. R-INT-04 — S3 tool-result media (E2 item iii)

**Verdict: Reject `locationOnlyFile` as built. Replace with lossless
canonical file locations (ADR-034).**

Reasoning (E-5). Naive `` `${kind}/${format}` `` synthesis both invents
wrong media types and discards the S3 location — the worst of both
worlds, and a P6/ADR-010 violation in spirit. Mapping a Strands-supplied
`format` through the SDK format table is translation, not invention;
an unmapped format must yield no media type at all. Canonical form must
carry the location losslessly so the chunk edge can resolve or degrade
with full information (today E2's standalone path bypasses
`resolveFileUrl` and drops the media type; E3's edge already anticipates
`s3://` files).

Integration instructions:

1. Core: add to `CanonicalFile` an optional
   `location?: CanonicalFileLocation`, where
   `CanonicalFileLocation = { kind: "s3"; bucket: string; key: string;
   region?: string }`. Export the new type from `./core`.
2. Strands dialect (`media.ts`, `media-events.ts`, `tool-result.ts`):
   - Delete `locationOnlyFile` and its naive synthesis.
   - S3 source + known format (`mediaTypeForFormat`): canonical file
     `{ mediaType, location: { kind:"s3", bucket, key, region? },
     filename? }` (document `name` → `filename`). Standalone media
     emits a canonical `file` event (not a dialect data event) so the
     chunk edge owns resolve/degrade. Tool-result media becomes file
     content with the same shape.
   - S3 source + unknown format: no media type is invented. Standalone:
     `strands-file-location` data event carrying
     `{ bucket, key, region?, format }` + `unsupported-media-dropped`
     warning. Tool result: drop the item + `unsupported-media-dropped`.
   - Replace `history-repaired` with `unsupported-media-dropped` for
     media-representation drops in `tool-result.ts` (history repair is
     the wrong semantic for outbound media degradation).
3. Chunk edge (`chunk-emitter-handlers.ts`, `tool-output.ts`):
   - Location-only standalone file: call `resolveFileUrl(file)` (the
     file now carries `location`). Resolved → `file` chunk. Unresolved
     → persistent `data-strands-file-location` with
     `{ mediaType, uri: "s3://bucket/key", bucket, key, region?,
     filename? }` + `unsupported-media-dropped`. Keep the existing
     `s3://`-url handling for canonical files that carry an S3 URL
     instead of a location.
   - Tool-result descriptors gain an additive exact-key field:
     `{ type:"file", mediaType, location:{kind:"s3",bucket,key,
     region?}, filename? }`. `resolveFileUrl` is **not** applied to
     tool-result descriptors in v1 (round-trip fidelity outranks
     display convenience; a signed URL persisted in history would
     expire and lose the S3 identity). Document this.
   - Inbound descriptor recognition accepts the location-bearing shape
     exactly and reconstructs `CanonicalFile.location`. The exact-key
     rule otherwise stands.
4. Canonical → Strands (`media.ts` conversion): `file.location` (s3)
   reconstructs the Strands media source `{ location: { bucket, key,
   region? } }` for image/audio/video/document. Unmappable media type
   with a location → drop + `unsupported-media-dropped`.
5. Tests: round-trip Strands S3 tool result → canonical file with
   location → UI descriptor → canonical → Strands S3 block (bucket/key/
   region intact); docx → Office Open XML media type; csv → `text/csv`;
   unknown format fabricates nothing; standalone resolve-rescue and
   unresolved-degrade payloads; oracle legs on both majors.
6. Docs: amend SPEC canonical-file definition, §4.6, §5.6 descriptor
   mapping; TEST-PLAN descriptor exact-key rule and media cases.

New ADR: **ADR-034** (§14).

---

## 6. R-INT-05 — Legacy WireEvent placement and duplication (E2 item iv)

**Verdict: Modify. One legacy implementation survives, in
`src/agentcore/` (ADR-007). E2's strands-side implementation is deleted;
its citation-registry fidelity is ported into the agentcore mapper.**

Reasoning. Legacy frames arrive through the AgentCore envelope
normalizer; ADR-007 requires isolation there. Two implementations
(E2 `src/strands/legacy-*.ts`, E3 `src/agentcore/legacy-*.ts`) will
diverge. E3's mapper is the one wired into the normalizer but lacks
document-citation registry resolution (SPEC §6.5.2 → §5.3) and its
stop-reason table defaults unknown reasons to `stop` (SPEC: `other`).
E2's mapper has the fidelity but the wrong home and duplicates run
framing the normalizer already owns.

Integration instructions:

1. Delete `src/strands/legacy-wire.ts`, `legacy-translator.ts`,
   `legacy-blocks.ts` and their exports (`legacyEventsToCanonical`,
   `isLegacyWireEvent`, `LegacyWireEvent`) from `./strands`. Port
   `legacy.test.ts` cases into agentcore normalize tests (F31–F33
   coverage must not shrink).
2. Move `DocumentRegistryEntry` to core (adapter-owned config type,
   alongside canonical source types); `./strands` re-exports it for
   compatibility; `StrandsDialectOptions.documents` (core seam, §9)
   references the core type. FF-1 stands: `agentcore` still imports
   nothing from `strands`.
3. `createLegacyWireMapper` gains the documents registry: web citations
   dedupe by url+title → `source` (url); document citations resolve via
   `documentIndex` → registry → `source` (document); unresolved →
   `strands-citation` data + `citation-document-unresolved`. Thread
   `options.strands.documents` from the normalizer into the mapper.
4. Replace the legacy stop-reason table with the amended SPEC §5.3
   table: `endTurn→stop`, `maxTokens→length`, `toolUse→tool-calls`,
   `contentFiltered|refusal→content-filter`, `interrupt|checkpoint→
   interrupted`, `cancelled→aborted`, `limitStructuredOutputAttempts→
   error`, `pauseTurn`/unknown→`other`.
5. Public surface: export `isLegacyWireEvent` + `LegacyWireEvent` from
   `./agentcore`, marked `@beta`. Do not export a standalone legacy
   translator (the normalizer is the public path). Amend SPEC §10.6.
   ADR-007's isolation wording is amended to the `legacy-*.ts` module
   group in `src/agentcore/` (guard/wire/output split is acceptable).
6. Tests: F31–F34 green; legacy document citation with registry →
   `source-document` chunk; unknown legacy stop reason → `other`.

New ADR: **ADR-036** (§14).

---

## 7. R-INT-06 — Legacy block ids (Q-E3-2)

**Verdict: Accept SPEC. Canonical legacy block ids are `text-0` /
`reasoning-0`; the TEST-PLAN sketch literals change.**

Both implementations already use `text-0`/`reasoning-0` (SPEC §6.5.2);
canonical ids are internal and the core translator mints output ids, so
oracle outcomes are identical either way. Amend TEST-PLAN §2.4's F31
chunk sketch (`txt-1`/`txt-2`) to the core-minted ids observed at
integration, or assert id structure rather than literals. No code
change. Manager-verifiable via F31 canonical + chunk + oracle legs.

---

## 8. R-INT-07 — `RunOutcome.messages` (Q-E2-1)

**Verdict: Accept.** The rename `message → messages` is ratified; it is
the direct consequence of ADR-030 (accumulation returns canonical
history form `{ messages, outcome }`, which a singular `message` cannot
hold).

Integration instructions: delete E3's `AccumulateResultLike` dual-shape
shim in `src/next/chat-finish.ts`; consume `accumulated.messages` /
`outcome.messages` directly. Amend SPEC §2.1 `RunOutcome` (still shows
`message?: CanonicalMessage`). Manager-verifiable via typecheck +
finish/onFinish tests.

---

## 9. R-INT-08 — Dialect seam and root composition (Q-E3-1)

**Verdict: Accept option (a), with the seam contract moved to core.**
Root composition wires E2's translator as the `agentCoreSource` default.

Reasoning. FF-1 (agentcore ↛ strands) is preserved if the seam types
live in core: `strands` implements the port, `agentcore` consumes it,
the root composes them. This gives the user's happy path —
`agentCoreSource({ transport })` from the root import just works —
without coupling the edges.

Integration instructions:

1. Core (`src/core/ports.ts`): add `StrandsDialectPort` and
   `StrandsDialectOptions`. The port is
   `{ isEvent(value: unknown): boolean; translate(events:
   AsyncIterable<unknown>, options?: StrandsDialectOptions):
   AsyncGenerator<CanonicalEvent, RunOutcome> }`. Options mirror the
   dialect options (documents, maxToolInputBytes,
   showStructuredOutputTool, onWarning) plus optional `runId`,
   `messageId`, `signal` forwarding. (Name `StrandsDialectPort`, not
   `…Translator`, to avoid collision with E2's internal translator
   class.) `agentcore/normalize.ts` imports the seam from core; its
   local definitions are deleted.
2. Strands: export `strandsDialectTranslator: StrandsDialectPort` —
   `isEvent` is `isStrandsStreamEvent`; `translate` wraps
   `strandsEventsToCanonical`, forwards runId/messageId/signal, tracks
   the terminal canonical event, and returns the `RunOutcome`
   (`run-finished` → completed + finishReason + usage; `run-error` →
   error + serialized error; `run-aborted` → aborted). The normalizer
   pump passes its runId/signal through the seam options (it re-stamps
   runId/sequence regardless).
3. Root (`src/compose.ts`, re-exported by `src/index.ts`): export a
   wrapped `agentCoreSource` that defaults `strandsTranslator` to
   `strandsDialectTranslator` unless the consumer overrides it. The
   `./agentcore` subpath export remains unwrapped; README documents
   that subpath consumers pass `strandsTranslator:
   strandsDialectTranslator` from `./strands` explicitly.
4. Root compositions (SPEC §10.1): `translateStrandsStream(events,
   options?)` = `canonicalToUIMessageChunks(strandsEventsToCanonical(
   events, options?.strands), options)` with `observers.onWarning`
   mapped to the chunk `onWarning`; `toStrandsInput(messages, options?)`
   = `canonicalToStrandsMessages(uiMessagesToCanonical(messages,
   options).messages, options)`.
5. Rename E2's `CanonicalToStrandsResult` to `StrandsHistory` (SPEC
   §10.4 name; pre-1.0 clean rename, no alias). Amend SPEC §10.4:
   `StrandsAgentLike.stream(messages, options)` typed signature
   (ratified over the `args: unknown` sketch) and add
   `StrandsAgentRunOptions`, `InvokeToolFn`, `ClassifiedToolResult`,
   `ClassifiedToolResultContent`, `NormalizedStopReason` to the export
   list (all appear in public signatures).
6. Align `StrandsAgentSourceOptions` to SPEC §10.4's nested shape
   `{ createAgent, history?, strands? }` (E2 flattened the dialect
   options; nesting matches `AgentCoreSourceOptions.strands`). The
   `createAgent` context `sessionId` is `input.chatId ??
   context.generateId()`; drop the top-level `sessionId` option. E4's
   in-process example uses only `createAgent`, so this is safe.

New ADR: **ADR-037** (§14).

---

## 10. R-INT-09 — Missing chatId (Q-E3-3) and frontier warnings (Q-E3-4)

**Q-E3-3 verdict: Modify — SPEC wins for stateless, with a sessionful
guard.** `chatId` is per-run input, so TC-N07's "factory-time" framing
is incoherent. Stateless history is authoritative (ADR-012); the
session id is a warm-microVM pin, so minting per run is safe there.
Sessionful mode is different: minting a fresh session every run
silently defeats session pinning and dedupe.

Instructions: in `resolvePayloadSessionId` (it already receives
`history`): stateless + missing chatId + no explicit `sessionId` →
`deriveSessionId(context.generateId())` (assert 33–256 chars + charset;
distinct across runs). Sessionful + missing chatId + no override →
throw `AdapterConfigurationError` at run start, before invoking the
transport. Explicit invalid `sessionId` remains a configuration error
(TC-N05). Amend SPEC §6.3 with the sessionful sentence; split TC-N07
into TC-N07a (stateless mint) / TC-N07b (sessionful error).

**Q-E3-4 verdict: Accept the split.** `input-streaming` frontier calls
never completed their input → `incomplete-tool-call-dropped`;
`input-available`/approval-state calls are complete but unpaired in
submitted history → dropping them is `history-repaired`. The split is
more precise than either SPEC §4.3 or ADR-028 alone, and both codes
exist in the 27-code registry. Amend SPEC §4.3 and ADR-028's wording to
state the split; TC-M22 stands; keep the companion `input-streaming`
assertion. No new warning code.

---

## 11. R-INT-10 — E3 additive API deviations

**Verdict: Accept all, with SPEC §10 lists amended to match. No silent
extras may remain: every subpath export is either in SPEC §10 or
trimmed at integration.**

- `createUiMessageStreamResponse` + `UiMessageStreamResponseOptions`:
  ratified (thin, correct wrapper over `createUIMessageStreamResponse`;
  `Ui` prefix is consistent with `UiToCanonicalOptions` and avoids
  shadowing the AI SDK name). Add to SPEC §10.3.
- Extra `CanonicalToChunkOptions` fields — `onProtocolViolation`,
  `maxToolInputBytes`, `signal`, `messageId`, `maxFileBytes`,
  `onIntent`, `interruptedFinishReason`: ratified. Each is required by
  the architecture (translator passthroughs because the chunk driver
  owns the translator; abort plumbing; continuation ids; §4.6 outbound
  cap; ADR-031 accumulation seam; R-INT-02 override). Amend SPEC §5.6's
  options block with defaults/semantics; mark `onIntent` advanced.
- `SseFrame.retry`: ratified (spec-faithful SSE completeness; SPEC text
  already says `retry:` is parsed). Amend SPEC §6.4's type.
- Warnings sink location: ratified as built. `RouteHandlerOptions`
  matches SPEC §7.1 field-for-field (verified); warnings flow to
  `observers.onWarning` at route level and `onWarning` at chunk level.
  Do **not** add a duplicate top-level route `onWarning` — one observer
  surface, no split channels.
- Also ratified (found in review): `RouteFinishEvent.messages` (ADR-030
  persistence consumers need the full converted sequence),
  `ChatStreamOptions.messageId` (continuation plumbing),
  `ChatStreamOptions.initialWarnings` (pre-stream history-conversion
  warnings must reach observers — dropping them would violate loud
  degradation; document as advanced). Supporting types in public
  signatures (`UiDataPartLike`, `DataPartSchemas`, `StandardSchemaV1`,
  `SseParserOptions`, transport/payload option types,
  `NormalizeAgentCoreFramesOptions`, `StrandsSdkMessagesResult`) are
  ratified; list them in SPEC §10.3/§10.5/§10.6.

---

## 12. R-INT-11 — E4 questions (Q-E4-1…Q-E4-4)

- **Q-E4-1 (`./testing` exports): Accept the superset.** The extras
  (canonical/wire factories, fixture parsers, deterministic ids, SSE
  fixture helpers, oracle helpers, recording source, `MOCK_SCENARIOS`)
  are consumer-test infrastructure that examples and E2E already
  consume from the built package; moving them to `src/test-utils/`
  would break that. Amend SPEC §10.8 to the full surface; every export
  gets TSDoc + release tag and appears in the `./testing` API golden.
  Oracle helpers keep lazy `ai` import (importing `./testing` must not
  require the peer; calling oracle helpers does — document).
- **Q-E4-2 (mock location): Accept `examples/mock-agentcore/`.** It is
  both user-facing local-dev infrastructure and E2E infrastructure; the
  standalone package keeps mock tests runnable without the browser
  harness. Amend SPEC §11.1's tree and TEST-PLAN §6 paths
  (`e2e/mock-agentcore.ts` → `examples/mock-agentcore`). Scenarios keep
  importing shared builders from `strands-ai-sdk-adapter/testing`.
- **Q-E4-3 (verify wiring): Accept with one change — add
  `check:examples` to `verify`.** Examples are formal deliverables;
  README/example drift must fail the main gate. `test:e2e` stays
  separate (browser download, multi-minute runtime). Verify order:
  `… build && check:api && test:smoke && check:examples`.
- **Q-E4-4 (Prettier `*.md` override): Accept.**
  `embeddedLanguageFormatting: "off"` for markdown; fenced code blocks
  are governed by the stricter README↔example byte-sync check (E4
  evidence: with embedded formatting on, 2 of 11 README blocks diverge
  after Prettier write). Prose stays formatted; do not exclude README
  from Prettier entirely.

Example import fixes at integration (E4 wrote against guessed APIs):

- `agentCoreHttpTransport` → `createAgentCoreHttpTransport`;
  `agentCoreSdkTransport` → `createAgentCoreSdkTransport`.
- Next.js example: import the pre-wired `agentCoreSource` and transports
  from the root `strands-ai-sdk-adapter` (one coherent happy path).
- `CanonicalEventSource` imports from root/`./core`, not `./agentcore`.
- In-process example names (`strandsAgentSource`, `toStrandsAgentLike`)
  already match E2; contract-layer example imports canonical types from
  root/`./core`.
- After fixes: reinstall example deps, `check:examples` green, README
  snippets re-synced.

---

## 13. Root barrel and API golden approach

**Root barrel ruling.** `src/index.ts` is re-exports + compositions
only — no logic beyond wiring. It re-exports the SPEC §10.1 list
(route handler/chat stream, pre-wired `agentCoreSource`, transports,
Strands sources, canonical types + `CANONICAL_PROTOCOL_VERSION`, error
classes, transforms, converters) plus the root-only compositions from
`src/compose.ts` (`agentCoreSource` wrapped, `translateStrandsStream`,
`toStrandsInput`). No blanket `export *` from subpaths (name-collision
and surface-control reasons; the wrapped/unwrapped `agentCoreSource`
distinction must stay explicit). Root import must not hard-require
optional peers at module load: the AWS SDK stays lazily imported
(E3's transport already does this — verified); `ai` is a type-level +
edge-level dependency of the root's Next surface, which root consumers
have by construction.

**API golden ruling.** A single root report is insufficient — subpath
surfaces are public API. Use **8 API Extractor configs/reports**: root
plus `./core`, `./ai-sdk`, `./strands`, `./strands-sdk`, `./agentcore`,
`./next`, `./testing`, reports under `etc/*.api.md`. `check:api` runs
all eight. Regenerate at integration after the root barrel lands;
manager reviews each golden diff against the amended SPEC §10 lists.
Gates (TEST-PLAN §4.4): every export carries a release tag; no
`@internal` leakage into public rollups; changeset bump agrees with
golden diffs.

---

## 14. ADR stubs (ADR-032+)

Full ADR text is written into `ARCHITECTURE.md` at integration from
these stubs. ADR-001…ADR-031 are not renumbered.

### ADR-032 — Finish-reason capability probe (amends ADR-021, ADR-001 exception)

Context: ai@6.0.351 rejects `finish{interrupted}` in
`uiMessageChunkSchema` and its chat transport throws (verified
2026-12-21, E-1); ai@7.1.16 accepts it. R1's identical-FinishReason
claim is superseded. Decision: the chunk pipeline probes the installed
`uiMessageChunkSchema` once per process; interrupted terminals emit
`finish{interrupted}` only when the installed major accepts it, else
`finish{other}`; `interruptedFinishReason` overrides; canonical
outcomes keep `interrupted` on both majors; `abort` chunk unchanged;
sync `normalizeFinishReason` is subset-safe (`interrupted → other`).
F14/F15 normative sequences are major-parameterized. Split-install
caveat documented. Consequences: ADR-001's subset discipline gains one
capability-probed exception; ADR-021's honest terminal state holds on
v7 and degrades loudly-but-safely on v6.

### ADR-033 — UI step deferral for tool-calls steps

Context: canonical steps are model calls; UI steps are part groupings.
E2-order canonical events through the pre-ruling pipeline produced an
extra empty UI step (E-2). Decision: canonical order unchanged; the
core translator defers the `step-finished(tool-calls)` intent until
the step's input-available tool calls settle (output-available / error
/ denied), emitting outputs inside the still-open UI step. Flush rules:
before next `step-started`; at `run-finished` as tool-calls; at
`run-error` as error; never at `run-aborted` (F14 framing).
Consequences: F04/F05/F07 match TEST-PLAN §2.3 on both majors;
canonical observers see true timing; lifecycle step data moves with
the deferred finish.

### ADR-034 — Canonical file locations (S3 fidelity)

Context: E2 synthesized media types naively and discarded S3 locations
(E-5). Decision: `CanonicalFile.location?: { kind:"s3", bucket, key,
region? }`; media types derive only via the Strands format table
(unknown format → no media type, degrade loudly); standalone location
files go through chunk-edge `resolveFileUrl` or degrade to
`strands-file-location` data with uri + bucket/key/region; tool-result
descriptors carry the location additively (exact-key recognition
amended) and are not URL-resolved in v1; canonical→Strands reconstructs
S3 sources. Consequences: lossless S3 round-trips; no invented media
types (ADR-010 upheld).

### ADR-035 — Checkpoint pause semantics

Context: Strands `checkpoint` stop = durable-execution pause with a
resume token in `AgentResult.checkpoint` (E-4). Decision:
`checkpoint → interrupted`; the payload is preserved as a persistent
`strands-checkpoint` canonical data event before `run-finished`;
malformed payload warns (`unknown-event`) and still finishes
interrupted; v1 does not auto-resume (manual `checkpointResume` only).
Adjacent correction: `limitStructuredOutputAttempts → error`.
Consequences: resume tokens survive into UI history; automatic resume
is future work requiring a new ruling.

### ADR-036 — Legacy dialect single implementation (amends ADR-007)

Context: E2 and E3 both implemented the legacy WireEvent dialect.
Decision: the sole implementation lives in `src/agentcore/legacy-*.ts`
(wired into the envelope normalizer); E2's strands-side implementation
and exports are deleted; `DocumentRegistryEntry` moves to core so the
legacy mapper resolves document citations with §5.3 fidelity without
breaking FF-1; legacy stop-reason mapping uses the amended §5.3 table;
`isLegacyWireEvent`/`LegacyWireEvent` export from `./agentcore` at
`@beta`. Consequences: one legacy surface to remove in a future major;
F31–F34 pin parity.

### ADR-037 — Dialect seam port in core; root pre-wired composition

Context: FF-1 forbids `agentcore → strands`; consumers need
`agentCoreSource({ transport })` to work from the root import.
Decision: seam types (`StrandsDialectPort`, `StrandsDialectOptions`)
live in `src/core/ports.ts`; `./strands` exports
`strandsDialectTranslator` implementing the port (deriving `RunOutcome`
from the terminal canonical event); root `agentCoreSource` defaults the
translator (overridable); `./agentcore` stays unwrapped; root
compositions `translateStrandsStream`/`toStrandsInput` live in
`src/compose.ts`. Consequences: happy path is one import; edge
isolation preserved; subpath users wire explicitly (documented).

---

## 15. Documentation amendments (integration checklist)

- **SPEC**: §2.1 `RunOutcome.messages`; §4.3 frontier warning split;
  §4.6 + canonical-file definition + §5.6 descriptor mapping
  (`location`); §5.3 stop-reason table (checkpoint, structured-output);
  §5.6 step deferral + probe + full `CanonicalToChunkOptions` block;
  §6.3 sessionful chatId guard; §6.4 `SseFrame.retry`; data-name table
  (`strands-checkpoint`); §10.1 root list as built; §10.3 additions
  (`createUiMessageStreamResponse`, supporting types); §10.4 typed
  `StrandsAgentLike`, `StrandsHistory`, added signature types, nested
  source options; §10.6 legacy `@beta` exports + supporting types;
  §10.7 `RouteFinishEvent.messages` note; §10.8 full testing surface;
  §11.1 mock location.
- **TEST-PLAN**: F14/F15 major-parameterized; TC-H24 split wording;
  TC-N07a/b; F31 chunk-id sketch; §4.4 eight-report golden gate; §6
  mock path; checkpoint + S3 round-trip + deferral cases added.
- **ARCHITECTURE**: ADR-032…ADR-037 written from §14 stubs; ADR-021,
  ADR-007, ADR-028 amendment notes; R1 FinishReason correction noted.
- **README**: root-import happy path; subpath wiring note;
  `strands-checkpoint` manual-resume note; tool-descriptor location
  note; testing-oracle peer note. Snippets re-synced via
  `check:examples`.

---

## 16. Verification checklist (manager-verifiable)

Each item is verified from evidence, not bare claims:

1. F04/F05/F07 chunk sequences + final parts match TEST-PLAN §2.3 on
   ai@6.0.351 and ai@7.1.16 (schema, `readUIMessageStream`,
   `DefaultChatTransport` legs).
2. F14/F15: v7 `finish{interrupted}`, v6 `finish{other}`; probe +
   override tests; `normalizeFinishReason("interrupted") === "other"`.
3. Checkpoint fixture: `strands-checkpoint` data part present,
   `run-finished{interrupted}`; `limitStructuredOutputAttempts → error`
   test.
4. S3 round-trip test (bucket/key/region intact); docx/csv media types
   correct; unknown format fabricates nothing.
5. F31–F34 green incl. legacy document-citation registry resolution and
   unknown-stop-reason → `other`.
6. Typecheck with no `AccumulateResultLike` shim; finish/onFinish tests.
7. TC-N07a/b session-id tests; frontier warning-split tests.
8. Root import smoke: `agentCoreSource({ transport })` from
   `strands-ai-sdk-adapter` translates Strands frames end-to-end;
   subpath `./agentcore` without translator errors loudly on Strands
   frames.
9. Eight API goldens committed; diffs reviewed against SPEC §10;
   publint/attw green; fresh-install smoke green.
10. `verify` (incl. `check:examples`) green; `test:e2e` green against
    mock AgentCore + Next.js example; README sync green.

## 17. Items that must return to the architect

- Automatic checkpoint resume (payload/transport mode) if wanted in v1.
- Any change to the step-deferral flush semantics if F07/F15 oracle
  evidence contradicts §2's rules.
- Root-barrel name collisions that would force renames.
- Any canonical-vocabulary change beyond `CanonicalFile.location`,
  `strands-checkpoint`, and the core seam types; any warning-registry
  change beyond the 27 codes; any further dual-major subset exception;
  dropping v6 support or making `interrupted` unconditional.
- If QA finds the location-bearing tool descriptor breaks real
  `useChat` rendering (not expected — additive JSON), the descriptor
  shape returns for re-ruling.

Everything else in this document is manager-verifiable against §16.
