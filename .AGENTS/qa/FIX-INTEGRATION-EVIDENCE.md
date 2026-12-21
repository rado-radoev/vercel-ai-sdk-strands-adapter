# Fix Integration Evidence — B1–B5 merge + architect round 4

Branch: `fix/integration` (from `fix/b0-foundations` @ `c320a03`). HEAD at evidence time: `45b4cb9`. Not merged to main (standing rule).

All commands below were run in `~/workspace/strands-ai-sdk-adapter` on 2026-12-21. Exit codes and counts are quoted from the runs, not asserted from memory.

## Merge sequence and conflict resolutions

Merge order B1 → B2 → B3 → B4 → B5, with full `npm run verify` after each merge.

### B1 `fix/b1-core` (merge `721feb7`, clean)

Post-merge integration fixes:

- `de94c65` — Prettier on `src/ai-sdk/stash.ts`.
- `ab3ea97` — B1 ran only `tsc -p tsconfig.build.json`; full `tsc -b` found 6 errors (TS4111 `circular.self` ×5, `inner.return(undefined)` arity) in `oracle.test.ts`, `accumulate.test.ts`, `tool-tracker.test.ts`. Fixed.
- `5a8f354` — translator 100% coverage closure: new `src/core/translator/sanitize-coverage.test.ts` (19 tests); three defensive branches proven unreachable carry ignore pragmas with justification; two dead-general optionals narrowed instead of ignored; `finalizeStreamingApproval` extracted to `tool-approval-finalize.ts` for the 300-line cap.
- Coverage gate flakiness root-caused here (see Residual flags): v8 provider dropped real hits for rarely-executed functions; fixed later at `e118542` (istanbul provider).

### B2 `fix/b2-strands` (merge `642e332`)

- `etc/warning-codes.json`: resolved to 30 codes, **zero pendingEmitSites** (B1 wired `step-id-mismatch` + `repair-synthesized-start`; B2 wired `system-prompt-overridden` dialect leg).
- B2 judgment calls preserved: lazy step-started emission; messages-out circular input → `null` + `json-lossy-conversion` warning. (Lazy step-started later narrowed by the E11 fix below.)

### B3 `fix/b3-aisdk` (merge `0592dcc`)

Conflicts: `chunk-builders.ts`, `chunk-emitter.ts`, `chunk-emitter-handlers.ts`, `chunk-emitter-terminal.ts`, `chunk-emitter-tools.ts`, `chunks.test.ts`, `edges.test.ts`, `handler.test.ts`, API goldens, `warning-codes.json`.

- `chunk-builders.ts`: B1 wholesale — stash `providerMetadata` carriage on tool-input-start/error chunks is the architect-verified D21 main leg; B3's builders lacked it.
- `chunk-emitter.ts`: B1 base (D45 `| undefined` optionals, `signal` in context for D17 provenance, Map dispatch QA2-D52) + B3 grafts (`ensureStarted` with start synthesis + `repair-synthesized-start` warning + lifecycle data; unknown intent → `unknown-event` warning + drop before framing synthesis, QA2-D11).
- `chunk-emitter-handlers.ts`: B1 base + B3's reasoning-end `repair-synthesized-start` warning.
- `chunk-emitter-terminal.ts`: B1 base (abort provenance via `resolveAbortProvenance`, D17) + B3's `Object.fromEntries` prototype-safe usage record (D11).
- `chunk-emitter-tools.ts`: B1 base (`sanitizeChunkPayload` QA1-D11 emitter leg, `settleTool` clearing signature D23, stash carriage) + B3 grafts (ADR-038.1 linkage persistence: `linkageDataChunk` after approval-request chunk when `interruptId` defined; `contentToUiOutput` onWarning threading QA2-D24). Kept B1's fixed error text `"Tool output could not be serialized as JSON."`; B3's test updated to match.
- Test conflicts: B1's stricter exact `[start, error]` assertions kept (subsume B3's); B3's new circular-output test kept (text updated); `handler.test.ts` 7 conflicts all same assertion-style pattern → B1 side. All three intents survive: [start, error] shape, linkage fixtures, finish boundary.
- `e41576a` — approval handlers extracted to `src/ai-sdk/chunk-emitter-approval.ts` (316 > 300-line cap); `emitToolOutputAvailable` extracted for the 80-line function cap.
- `1dcc15c` — API goldens regen (B3's additive `ParseChatRequestOptions.onWarning`).

### B4 `fix/b4-agentcore-next` (merge `a058bf5`)

- Only conflict `etc/warning-codes.json` → HEAD (zero pending). `handler.test.ts` auto-merged.
- `b016d0f` — `check:api` failed with `ae-unresolved-link`: B4's `maxFrameBytes` doc links `DEFAULT_MAX_FRAME_BYTES`, which was `@internal`/unexported. Promoted to `@beta` in `src/core/limits.ts`, exported from `./core`, `./agentcore`, and root (link resolves per entry point). Goldens regen'd.
- `e118542` — coverage provider switch to istanbul (see Residual flags).

### B5 `fix/b5-strands-sdk` (merge `1dd04dc`)

Conflicts: `etc/*.api.md` ×3 (regen'd), `warning-codes.json` (→ HEAD), `src/agentcore/payload.ts`, `src/ai-sdk/messages-in.ts`, `src/ai-sdk/messages-in.test.ts`, `src/strands/branches5.test.ts`, `src/strands/source.ts`.

- `payload.ts`: B4 wholesale — strict superset (payload-session split with always-hash ids, ADR-044.3 leading-system retention, server-prompt precedence, `findFrontier` + moved-on gate QA2-D31, interrupt-response dedupe, frontier continuation messageId, 100 MB cap). B5's `findFrontierToolCalls` consumption subsumed by ADR-038 frontier semantics.
- `messages-in.ts`: B3 wholesale — superset (canonical `findFrontier`, ADR-044 mid-history system rejection, warning threading via `context.warn`, `InterruptLinkage` maps, `convertToolPart` with context). B3's TC-M11 frontier semantics hold; B5's mixed-turn classification lives in `turn.ts`, which auto-merged.
- `messages-in.test.ts`: B3 sides (TC-M11 + QA2-D18 abandoned-call + continuation-keep subsume B5's TC-M11b with stricter assertions); B5's auto-merged additions elsewhere preserved.
- `source.ts`: B5 structure as base (`streamByTopology`, topology-aware `executeFrontierApprovals`, `validateAgentLike`, `configurationError`/`aborted` handling, `AdapterConfigurationError` start-failure mapping) + B2 grafts: (1) single-conversion discipline — removed B5's discarded pre-validation conversion; flow order: prepareAgent → configurationError check → aborted check → convert → yield runStarted → approvalDrafts → streamByTopology; (2) `resolveSystemPrompt` with B2's warn-only-when-text-differs condition, message `"Server system prompt overrides client system messages."`; (3) B2's bare-iterable reuse guard restored in `strandsEventSource`.
- `branches5.test.ts`: test-name conflict → B2 side.
- `7f637ac` — composed-approval fixture: ADR-038.1 records linkage only from persisted `data-strands-interrupt` parts; B5's fixture modeled a linkage-less history. Fixture now carries the linkage part the emitter persists. Composed tests pass 7/7.
- B5 interpretation preserved: sessionful denied interrupt-linked calls resume natively with `approved:false`; unlinked denied seed directly. Handler-level inert+warning limitation stands (duplicate toolCallId → 400; canonical TC-R06b covers the warning).

### Changesets

Kept all: `b0-foundations`, `b1-core`, `b3-aisdk-edge`, `b4-agentcore-next`, `b5-strands-sdk-factory` (breaking factory migration note), plus round-4 `adr048-event-restamped`. No duplicates describe the same change.

## Architect round 4 (ADR-048/049/050 + Flags 1–2)

- **ADR-048** (`12e9689`, `6045abb`): `event-restamped` added as 31st code; both `restampEvent` sites emit it (message text unchanged). `check:warnings` green: 31 codes, zero pending, SPEC §3.5 cross-check passed. Grep-verified no emission from AgentCore normalizer or `restampSequences` paths (`grep -rn "event-restamped" src/agentcore/ src/core/transforms.ts` → no matches). Regression: the two transition tests assert `event-restamped` and absence of `unknown-event`; unrecognized-event-type test keeps `unknown-event`. Changeset + SPEC §3.5 entry added.
- **ADR-049** (`ba5867d`): B1's one-macrotask grace ratified and extracted as `cleanupGrace()` in `src/core/abort.ts` — the single shared mechanism. B4's `closePump` 100-microtask loop replaced by `Promise.race([pumpPromise, cleanupGrace()])` (close-input-first ordering kept). New `abort.test.ts` cases: 3-level nested generator teardown completes innermost-first under `returnIteratorBounded` with aborted signal; timer-parked cleanup abandoned (settlement order asserted, not wall-clock).
- **Flag 1 pump fix** (`ba5867d`): `streamFrames` and `normalizeAgentCoreFrames` settle inside their try blocks with a `settled` flag, so a return completion queued behind a pending await cannot skip teardown; unsettled unwinds close the barrier pump and tear down the translator pump (`Normalizer.teardown()`). Root cause found during regression work: `streamAttemptResult` drove the inner stream manually and never returned it on unwind — consumer return never reached the stream layer at all. It now returns the inner stream in a finally, raced against `cleanupGrace()`. Regression: source-level consumer-cancel test (`src/agentcore/source.test.ts`) drives one frame, calls `iterator.return()`, and after one macrotask flush asserts transport destroy called once AND downstream translator teardown ran (finally-spy on the dialect port generator). The handler cancel test now flushes one macrotask before asserting destroy (ADR-049 settlement semantics).
- **ADR-050** (`5172cde`): `resolveAbortProvenance` splits on the abort reason name (`TimeoutError` → `"server"`; new `isTimeoutAbort` helper); driver-synthesized `run-aborted` carries fixed reason `"The run exceeded its time limit."` on timeout, none on plain signal aborts; source-emitted reasons pass through. B4's handler timeout test flipped back: chunks `[start, start-step, text-start, text-delta, text-end, abort{reason}, finish]`, partial text retained, outcome aborted. Provenance units cover TimeoutError/AbortError/unaborted plus both `AbortSignal.any` composition races. Dual-major oracle legs assert abort chunk + fixed reason + interrupted/other finish + oracle partial-text retention on timeout, and no abort chunk on disconnect. SPEC §5.5 wording and TEST-PLAN TC-H29 added.
- **Flag 2 D21 second leg** (`ad78420`): inbound stash read (`readToolStash`) falls back to `resultProviderMetadata` when call-side carries no signature; call-side wins when both present. Regressions (dual-major): repair-path round-trip (delta-first, signature on available, oracle → `uiMessagesToCanonical` preserves `reasoningSignature`); direct inbound legs (result-side only → preserved; both sides → call-side wins).
- API goldens regen'd once after round 4 (`fe42e88`): only the `event-restamped` union member changed.

## Defects found by E2E after integration (fixed)

First full E2E run: 11 passed, 2 failed. Both were real defects in merged fix-batch code, invisible to unit tests:

- **E2 reasoning split into two parts** (`5290554`): `appendReasoning` applied the delta's fidelity (signature) before the QA2-D35 split check, so a signature on the final delta closed the block and moved that delta's text into a new block. Fix: split check reads pre-delta signature state; this delta's fidelity applies after any split. Regressions in `b2-regressions.test.ts` (signature-on-final-delta = one block; text after signature-only delta still splits).
- **E11 approval continuation never fired** (`5290554`): B2's lazy step-started framed tool-phase content (outputs, approval requests) in a new step-2. ai@6's `lastAssistantMessageIsCompleteWithApprovalResponses` scans only tool parts after the last `step-start`, so it saw none and `useChat` never auto-sent. Fix: `toolResultEvent`/`beforeToolCallEvent` no longer create steps; canonical `step-finished(tool-calls)` now precedes outputs/approvals directly (TEST-PLAN F04/F15 shape) and the translator's ADR-033 deferral frames them into the tool-call step. Fixtures F04–F08b, F15, F19, F36 re-recorded (diffs are exactly the tool-phase step removal + renumbering); TC-S10 contract expectation updated. Regressions: output directly follows `step-finished`; approval request stays in the tool-call step.

## Final gates (exact commands, exit codes)

| Command | Exit | Evidence |
| --- | --- | --- |
| `npm run verify` | 0 | format:check, lint, typecheck (`tsc -b`), test, test:types, test:coverage, build, check:warnings, check:api, test:smoke, check:examples all pass |
| `npm run test:e2e` | 0 | 13 passed (E1–E12, E7a/b), 29.1s; screenshots + `e2e-observations.json` in `e2e/artifacts/` |
| `npm run check:package` | 0 | publint + attw green (node16 ESM 🟢, bundler 🟢) |
| `npm run check:warnings` | 0 | `check:warnings OK: 31 codes, registry == etc/warning-codes.json, every code has an emit site, SPEC §3.5 cross-check passed` |

Test counts from final verify: **1090 passed** (unit+integration), 1097 in the coverage run, plus 12 + 7 example tests. Translator coverage 100/100/100/100 under istanbul.

Tarball: `e2e/artifacts/strands-ai-sdk-adapter-0.1.0.tgz`, **609,946 bytes**, sha256 `9ff9d6340bb46201a6afde505aa5b525a8653c2af6ddd1cedf1b141eb315f18e` (also printed by verify's smoke step).

Fresh-install smoke (beyond verify's built-in smoke):

- Clean consumer with `ai@6.0.351` + `@strands-agents/sdk@1.29.0` + `@aws-sdk/client-bedrock-agentcore@3.1194.0`: all 8 subpaths import (root 35, core 43, ai-sdk 7, strands 12, strands-sdk 3, agentcore 11, next 2, testing 23 exports).
- Bare consumer (tarball only): `strands-ai-sdk-adapter/strands-sdk` imports without the SDK installed (QA1-D17 fixed). Root import requires the `ai` peer (expected — root re-exports the ai-sdk edge); with `ai@6.0.351` alone, root imports 35 exports.
- README-shaped quickstart (`createRouteHandler` + `agentCoreSource({transport: createAgentCoreSdkTransport(...)})`) typechecks under `tsc --strict` (exit 0). README snippets are snippet-synced from the examples (`readme snippet sync` PASS in verify).

## Residual flags

- **Coverage provider switch** (`e118542`): v8 → istanbul. Root cause: v8's per-file range→istanbul conversion misaligned statement maps for rarely-executed functions and the cross-file merge dropped real hits (`tool-output-tracker.ts:65` intermittently uncovered despite a deterministic covering test; ~1 in 4–6 runs, `--maxWorkers=1` reduced but did not eliminate). Istanbul static instrumentation merges counters deterministically; 4 consecutive coverage runs green at switch time, final verify green. Numbers are honest; istanbul counts branches slightly differently (initially exposed three ignore sites, now covered/justified). B7 should re-verify.
- **`DEFAULT_MAX_FRAME_BYTES` export promotion** (`b016d0f`): B4's doc link required it public; now `@beta` from `./core`, `./agentcore`, root. Additive API, in goldens.
- **Composed-fixture linkage change** (`7f637ac`): test fixture now models the linkage part the emitter persists (ADR-038.1); behavior under test unchanged.
- **B2 judgment calls preserved**: lazy step-started (narrowed by E11 fix: tool phase no longer creates steps); messages-out circular input → `null` + `json-lossy-conversion` warning. Known limitation stands: malformed-citation warnings wired on delta path only; classify path drops silently.
- **B5 interpretations preserved**: sessionful denied interrupt-linked resume natively `approved:false`, unlinked denied seed directly; handler-level inert+warning not constructible via UI history (canonical TC-R06b covers it).
- **B1's macrotask `abortGrace`**: ratified by ADR-049, now the shared `cleanupGrace()`.
- **E6 expectation**: B4 corrected E6's expected partial text to `"Partial ans"`; E2E harness passes as-is (E6 green).
- **Not verified**: live AWS AgentCore (out of scope per user instruction); Node 22 runtime (sandbox has Node 24.22.1 only); npm publish (deferred to user's account — tarball install is v1).

## QA re-review bar status

- Five round-4 regression groups pass (transition `event-restamped` ×2, abort grace ×2, consumer-cancel teardown, ADR-050 provenance/oracle/handler legs, D21 second-leg round-trip + precedence).
- `check:warnings` green at 31 codes, zero pending.
- No `event-restamped` emission from AgentCore normalizer or `restampSequences` paths (grep-verified).
- Full verify exit 0; E2E 13/13; check:package exit 0; fresh-install smoke green.
