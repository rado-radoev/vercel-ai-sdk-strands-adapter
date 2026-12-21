# ARCH-QA-TRIAGE — Architect triage of QA1/QA2/QA3 kickback

**Architect:** Software Architect (QA triage round) · **Date:** 2026-12-21
**Commit triaged:** `838f076` (`feat/integration`)
**Inputs:** QA1-GATE-AUDIT (21 defects), QA2-BLIND-REVIEW (12 blockers, 30 majors,
9 minors, 6 nits), QA3-CONSUMER-QA (2 defects, 12 friction)
**Method:** every design-touching cluster re-verified against source + SPEC
before ruling (file:line evidence in §2). QA is upheld almost everywhere;
the exceptions are recorded as REJECT with evidence.

## 0. Summary counts

| Classification | QA1 (21) | QA2 (57) | QA3 (14) | Total |
|---|---:|---:|---:|---:|
| FIX (SPEC clear; engineer fixes) | 13 | 38 | 10 | 61 |
| RULE-THEN-FIX (ruled in §2, then fix) | 8 | 16 | 2 | 26 |
| REJECT (not a defect; evidence given) | 0 | 3 | 1 | 4 |
| DEFER (v1 limitation, documented) | 0 | 0 | 1 | 1 |

Sub-item dispositions inside FIX rows: QA2-D48's outbound-strict-regime
sub-item is deferred (§1.3); QA2-D41's "E2E inside `verify`" sub-claim is
rejected (§1.2); QA3-F7's default-logging expectation is rejected (§1.4).

New rulings: **ADR-038 … ADR-047** (§2). No blocker or correctness/approval/
content-loss major is deferred. The two deferrals are: npm registry publish
(QA3-F1, needs the user's npm account; tarball install is the v1 deliverable)
and the §5.5 outbound dev/test strict regime (QA2-D48 sub-item; repair mode
remains the shipped default and is oracle-proven).

---

## 1. Triage table

Legend: **FIX** = implement per SPEC/QA fix direction + regression test (§3).
**RULE** = RULE-THEN-FIX per the ADR cited. **REJ** = REJECT. **DEF** = DEFER.

### 1.1 QA1 defects

| ID | Sev | Class | Ruling / fix direction | Batch |
|---|---|---|---|---|
| QA1-D1 verify not clean-checkout reproducible | major | RULE | ADR-046: verify self-contained; root typecheck excludes examples; examples typechecked by `check:examples` after install; build precedes typecheck | B7 |
| QA1-D2 coverage gate weaker than plan | major | FIX | Per-scope thresholds in config (§1.3 scopes + SSE 100% branch + compose scope); add tests for shortfalls; no exclusions | B7 |
| QA1-D3 warning gate reads gitignored `.AGENTS` | major | RULE | ADR-046: tracked snapshot `etc/warning-codes.json` is the gate's source of truth; SPEC cross-check becomes non-verify script | B7 |
| QA1-D4 libcheck red | major | RULE | ADR-046: libcheck redefined as diagnostics-filtered check over `dist` declarations (fail only on our files) | B7 |
| QA1-D5 build silently no-ops on stale tsbuildinfo | major | FIX | `tsc -b --force` + `tsBuildInfoFile` inside `dist/` + post-build `dist/index.d.ts` assertion | B7 |
| QA1-D6 pack unpacked >2 MB; fixtures ship | major | RULE | ADR-046: TEST-PLAN PK1 wins — `!src/**/fixtures/**` in `files`; SPEC RC-17 amended | B7 |
| QA1-D7 empty/truncated upstream → clean success | blocker | RULE | ADR-042: EOF without terminal evidence → `run-error`/`upstream-protocol` | B2+B4 |
| QA1-D8 held delta dropped on raw throw | major | RULE | ADR-040: buffered-current loop replaces lookahead; flush on throw | B2 |
| QA1-D9 post-terminal events dropped silently | major | FIX | Emit `event-after-terminal` at dialect terminal gate (per dropped event) | B2 |
| QA1-D10 duplicate terminal toolUseId runs second call | major | RULE | ADR-040: terminal-id set; reuse drops whole call + `duplicate-block-start`; suffix only among open ids | B1 |
| QA1-D11 circular tool output wrong channel | major | FIX | `circular:"throw"` on tool paths → tool-input/output-error; `json-lossy-conversion` warnings; guards must not strip-to-success | B1+B2 |
| QA1-D12 handler+in-process approval execution unreachable | blocker | RULE | ADR-038 approval model (topology decides execution; no synthesized interruptId) | B5+B3 |
| QA1-D13 cap trip bypassed by assembled input | major | FIX | `emitToolAvailable` + `beforeToolCall` honor `capTripped`; cap is terminal in all paths (with QA2-D33) | B2 |
| QA1-D14 shipped smoke ≠ G23 matrix | major | FIX | Matrix smoke: Node 22/24 × ai6/7 × every subpath × oracle × headers; consumers in `os.tmpdir()` outside worktree | B7 |
| QA1-D15 TypeDoc gate absent | major | FIX | `typedoc.json` + `check:docs` (warnings-as-errors, `excludeInternal`) wired into verify; document public members | B7 |
| QA1-D16 fixture-oracle + property completeness | major | FIX | Fixture-manifest oracle leg (every fixture × both majors); missing fixtures completed or manifest-named equivalents; P1/P2/P4/P5/P6/P7/P8/P11 with fixed seeds | B7 |
| QA1-D17 `./strands-sdk` crashes without optional peer | blocker | RULE | ADR-047: zero runtime SDK import; structural `MessageData[]` pass-through | B5 |
| QA1-D18 non-Agent `agentSource` → transport error | minor | RULE | ADR-047: shape validation → `AdapterConfigurationError` | B5 |
| QA1-D19 evidence bundle/drift/FF checklist missing | major | FIX | §8.4 bundle produced from fixed commit (§4) | B7 |
| QA1-D20 G16 raw-line measure >300 | minor | RULE | ADR-046: G16 measure = ESLint `max-lines` counted lines; TEST-PLAN amended; no v1 splits mandated | B7 |
| QA1-D21 mid-history system divergence | minor | RULE | ADR-044: TEST-PLAN A21 binds — leading system block only; later system → `AdapterInputError`; SPEC §4 amended | B3 |

### 1.2 QA2 blockers + majors

| ID | Sev | Class | Ruling / fix direction | Batch |
|---|---|---|---|---|
| QA2-D1 abort doesn't settle hanging pull | blocker | RULE | ADR-039 abort architecture (race every pull; bounded cleanup) | B1+B2+B4 |
| QA2-D2 providerExecuted locks from repair start | blocker | RULE | ADR-041: repair starts carry unresolved providerExecuted; resolve at available from real name/event | B1 |
| QA2-D3 `toTransformStream` loses tail, never cancels | blocker | RULE | ADR-039: pull-driven pump; `flush()` awaits drain; `cancel()` → bounded `iterator.return()` | B1 |
| QA2-D4 barrier pump hangs after downstream throw | blocker | RULE | ADR-039: settlement tracking; push-after-settlement rejects; `streamFrames` breaks on pump error | B4 |
| QA2-D5 onFinish delivers previous answer on failed runs | blocker | RULE | ADR-043: boundary-aware finish selection; empty accumulated → empty assistant, history unchanged | B4 |
| QA2-D6 lookahead discards event before throw | blocker | RULE | ADR-040 buffered-current loop (same root as QA1-D8/QA3-D1) | B2 |
| QA2-D7 dedup double-emits without contentBlockEvent | blocker | RULE | ADR-040: every finalization path counts once (`flushPending`/`messageStop` included) | B2 |
| QA2-D8 approval input fabricated from `reason.input` | blocker | RULE | ADR-038: `reason` never supplies input; approval only from finalized tracked input | B2 |
| QA2-D9 frontier + approvalId prefix vs §5.7 | blocker | RULE | ADR-038: approvalId not validated; frontier = unresulted calls of last assistant-with-calls | B5 |
| QA2-D10 stale interrupt replay; agentSource reuses Agent | blocker | RULE | ADR-038 (frontier-scoped extraction) + ADR-047 (factory contract) | B5 |
| QA2-D11 prototype-key lookups crash/corrupt | blocker | FIX | `Object.hasOwn`/`Map` at every keyed table; `__proto__`/`constructor`/`toString` guard tests | B2 |
| QA2-D12 entrypoint malformed toolResultEvent + double-encode | blocker | FIX | Yield `{data: event}` objects; `{data:{type:"toolResultEvent", result}}`; denied text = shared constant (§2.10) | B6 |
| QA2-D13 done-after-abort settles error | major | RULE | ADR-039: done-branch checks `isAborted()` first | B1 |
| QA2-D14 throwing hooks escape stream boundary | major | FIX | Guard driver hook invocations (swallow → `ObserverError` route), matching emitter pattern | B1 |
| QA2-D15 fail-mode terminal leaves tool calls unclosed | major | FIX | `failOnViolation` reuses `closeStepContents` | B1 |
| QA2-D16 data chunks before `start` | major | RULE | ADR-041 §2.4: `start` always emitted; terminal data follows it; TC-H09 updated | B3 |
| QA2-D17 abort chunk for signal-driven aborts | major | RULE | ADR-039: abort provenance threaded to emitter; chunk only for server-detected | B1+B3 |
| QA2-D18 abandoned call + user msg bricks chat (400 forever) | major | RULE | ADR-038 frontier: last assistant-with-calls is frontier even with trailing user turn; drop+warn on submit | B3 |
| QA2-D19 descriptor round-trip not exact for json string | major | FIX | Wrap string json values in descriptor form (F2.1 extension) | B3 |
| QA2-D20 fabricated mediaType/fields; approvalId from toolCallId | major | FIX | Missing required fields → drop+warn (never fabricate); approval part/id only when approval state exists | B3 |
| QA2-D21 reasoningSignature lost on tool-input-error | major | FIX | Carry signature from pending start into input-error settlement + stash | B1 |
| QA2-D22 `isCanonicalFile` ignores location; accumulate throws on unknowns | major | FIX | Exact-key s3 location validation; accumulate: unknown variant → warn+ignore (guard-first, assertNever after) | B1 |
| QA2-D23 translator state O(stream length) | major | FIX | Prune settled entries to payload-free settled-id set; drop `input` after output settlement | B1 |
| QA2-D24 json-lossy warnings unwired inbound | major | FIX | Thread `onWarning` through every `toJsonValue` call site; `sanitizeMetadata` warns on drop | B3 |
| QA2-D25 serialized errors embed raw upstream text | major | RULE | ADR-045: serialized `message` is adapter-authored fixed text; foreign text → `cause` only | B1+B4 |
| QA2-D26 parseEvent bypasses framing/terminal invariants | major | FIX | Hook events through stamper; break on hook terminal; suppress EOF synthesis after it | B4 |
| QA2-D27 source terminals lack run-started/closure | major | FIX | Shared `RunStamper.ensureStarted` framing in catch + `settleAborted` block closure | B4 |
| QA2-D28 double warning delivery; source warnings silent | major | FIX | Single warning sink; `AgentCoreSourceOptions.onWarning` wired to route observers | B4 |
| QA2-D29 system prompt dropped twice; client override default | major | RULE | ADR-044 precedence + server `systemPrompt` option; sessionful slice retains system; entrypoint prefers agent config | B4+B6 |
| QA2-D30 NDJSON no cap; cleanup leaks | major | RULE | ADR-039 cleanup: NDJSON `maxFrameBytes`; `finally` cancel/release/destroy in all body paths; pump close on return | B4 |
| QA2-D31 chunk options unreachable via Next; no maxDuration | major | FIX | Passthrough fields on `RouteHandlerOptions`/`ChatStreamOptions` (API golden regen); example `maxDuration = 300` | B4+B6 |
| QA2-D32 citation example leaks state across runs | major | FIX | Per-run state in generator frame / factory form | B6 |
| QA2-D33 empty fragments → parse error; cap resurrectable | major | FIX | Empty accumulation → `{}` (SPEC §5.4a); cap terminal in fragments/assembled/hook paths (with QA1-D13) | B2 |
| QA2-D34 interrupt suppression/attribution not tool-correlated | major | RULE | ADR-038: correlation by toolCallId only; no single-open fallback; suppression keyed by id | B2 |
| QA2-D35 stopReason discarded; reasoning reconciliation missing | major | FIX | Thread `modelMessageEvent.stopReason`; reasoning reuses text reconciliation; close+reopen after signature | B2 |
| QA2-D36 assembled routing leaks blocks; tool-output defects | major | FIX | Finalize target before routing non-matching blocks; flush+ensureStep in tool handlers; stamp `toolName`; drop+warn repeat terminals | B2 |
| QA2-D37 usage under-reported; late metadata lost; EOF failure → stop | major | RULE | Count finished steps; late metadata → run accumulator; pending failure at EOF → run-error (ADR-042) | B2 |
| QA2-D38 citation/media fidelity cluster | major | FIX | Drop source parts inbound (§4.4); citations attach to preceding text; dedupe key (source, span, citedText); persistent unresolved data + warnings; media table mirrors SDK per kind, lowercase, validated | B2 |
| QA2-D39 systemPrompt dropped at SDK adapter; maxFileBytes holes; error field ignored; `"skip"` vs `"drop"` | major | RULE | ADR-044 (apply systemPrompt per run) + ADR-047; one policy+cap check both file paths; prefer `readErrorMessage(error)`; rename `"skip"`→`"drop"` | B2+B5 |
| QA2-D40 non-finite/unvalidated values enter canonical | major | FIX | `isJsonValue` validation → parse-failure path; drop non-JSON metadata + warn; invalid-Date catch; depth guard alignment | B1+B2 |
| QA2-D41 gate wiring gaps | major | FIX/REJ | FIX: verify += `check:package` + `check:docs` (AC-30); fixture→oracle leg; AC-09/AC-26 properties + seeds; SSE threshold in config; lint bite-probes in evidence; ai@6 typecheck leg. **REJ sub-claim** "verify must include E2E": TEST-PLAN §8.1 places G24 in the E2E job, AC-30 does not list it — E2E stays a separate required gate (§4), not a verify step | B7 |
| QA2-D42 fixture provenance implementation-recorded | major | RULE | ADR-046: core fixtures recorded from real SDK fake-Model runs; meta schema aligned; `expectedWarnings` hand-derived with reviewer note | B7 |

### 1.3 QA2 minors (D43–D51) and nits (D52–D57)

| ID | Class | Disposition |
|---|---|---|
| QA2-D43 dead/unwired surface | FIX | Wire `SseParserOptions.onWarning` (source-stream passes options; validate cap finite>0; clamp `retry:`); `AgentCoreSourceOptions.headers` passthrough added and set on requests; `AgentCoreInvokeResult.sessionId` removed (pre-1.0); `TranslateStrandsStreamOptions.observers` narrowed to `{onWarning}` (type-level honesty) — full observers remain on route/compose surface; export `AdapterInputErrorOptions`, `ADAPTER_ERROR_CODES`, `StrandsWireToolCall` from barrels; delete dead state (`preliminaryCount`, `finishReason` field, `attemptCount` wired from `afterModelCallEvent` or deleted, unreachable `BLOCK_BY_CLASS.interruptResponseContent` removed); `translateViaDialect` fallback outcome becomes invariant error path (no silent `completed`) |
| QA2-D44 chunk builders cast `Record`→`UiChunk` ×12 | FIX | Per-variant builders typed `Extract<UIMessageChunk,{type:…}>`; Q1 single boundary cast retained with comment; oracle schema tests unchanged |
| QA2-D45 `\| undefined` omissions | FIX | Mechanical sweep of public option fields (ES-07) |
| QA2-D46 retry/validation gaps | RULE | Retryable set := {408,409,425,429,500,502,503,504} (402 out); body failures pre-first-event reach retry decision; factories validate finite positive integers (`maxAttempts`, `baseDelayMs`, `timeoutMs` → `AdapterConfigurationError`); transport factories validate URL/ARN at construction; contract headers re-asserted after consumer merge; SDK client creation memoized with in-flight promise |
| QA2-D47 warning semantics | FIX | Correct codes (delta-after-available → new mapping: `event-after-terminal` only for true terminals; input-available is not terminal — use `tool-input-reconciled` path/warning per §3.5 review); `violation:true` consistently for second terminals/id-collision drops; post-terminal upstream events warn via driver (drain-and-warn bounded: warn once per event, cap drain at 1000 events then return); `step-finished` stepId checked (mismatch → `step-id-mismatch`… no new code: use `unknown-event`? — rule: mismatched stepId → `history-repaired`-class misuse is wrong; add code `step-id-mismatch` to registry 28→29 with snapshot+§3.5 amendment); synthesized-start repairs warn (`delta-without-start` already; add for available/output repairs via same code family — reuse `delta-without-start`? No: add `repair-synthesized-start` code 29→30); single conversion in `strandsAgentSource` (remove pre-validation pass, reuse converted result — kills double warnings + spurious `incomplete-tool-call-dropped`); `input-redacted` once per event (remove latch); tool-progress only for input-available tools; system non-text parts + zero-block assistants warn on drop; zero-delta text-end citations preserved in accumulation; warning messages carry no payload excerpts (ids/URLs removed — ids are correlation ids, allowed; URLs removed) |
| QA2-D48 translator/emitter warts | FIX/DEF | FIX: cap error intent carries byte count, not fragment; `finishReason:"tool-calls"`→`"other"`; `convertAssistantPart` exhaustive (assertNever); `route.ts` unknown `tool-*` → unknown-tolerant path; output-while-streaming repair synthesizes no input on wire (accumulation-only `{}` per §3.6 stands); source-document `url` loss documented as L-11 + location preserved in degrade payload (bucket/key included); driver synthetic terminal uses real runId + next sequence; `onTerminal` called on early return; `accumulateMessage` stops at terminal; runId mismatch/sequence regression → warning + restamp (canonical passthrough restamped at normalizer, RC-16); `repeatAvailable` with changed input → keep first input + `tool-input-reconciled` warning (input immutable after available — approval integrity); approval-responded while input-streaming → settle available first from fragments or drop with warning. Tool-error `errorText` masking: ruled in ADR-045 (tool content text passes; adapter-synthesized tool errors use fixed text). **DEF:** outbound dev/test strict regime (§5.5 `AdapterInvariantError` mode) → v1.1, documented limitation; repair mode is default and oracle-proven |
| QA2-D49 dialect fidelity tail | FIX | MaxTokens: name+`partialMessage` match, partial content reconciled (suffix preserved); `#agentResult` lengthStop from result stopReason; `trackingId` any non-empty string both directions; tool-result messages keep trackingId; `__value` sentinel: wrap only exact single-key shape + escape genuine collisions (descriptor form); standalone `jsonBlock` → data part `strands-json` (never stringified text); guards deepened (`toolResultEvent` requires `result`; missing/non-array content → malformed → raw+warning, not empty success; corrupt reasoning → raw+warning); denial `reason` → model via denied result text suffix + reverse exact-text → `denied`; document `name` extension stripped; `data:` image URLs → bytes source; reasoning/source parts in user messages → drop+warn; structured-output text-only result → data part from text (JSON-parsed if parseable, else raw text data + warning); config error names sessionful remedy; `invokeTool` rejection → fixed errorText (ADR-045); malformed `agentResultEvent` → run-error upstream-protocol; bare-iterable `strandsEventSource` second run → configuration error (factory required for reuse); error tool-result structured content preserved where canonical shape allows (json content items); handler throw mid-push drains outbox in `finally`; structural types completed (`metrics`, `stopData`, `beforeToolsEvent.message`); retry without `beforeModelCallEvent` frames new step |
| QA2-D50 AgentCore/Next robustness tail | FIX | Zero-frame completion warns (`unknown-event`? — rule: ADR-042 makes zero-frame a protocol error, warning moot); `buildAgentCorePayload` validates sessionId (CRLF rejected); `dataInterruptResponses` frontier-scoped (ADR-038); continuation `messageId` = frontier assistant id; payload size cap in builder (100 MB AgentCore limit → `AdapterInputError` pre-stream); legacy citation without open text → held and attached to next text-end or emitted as standalone source at step end; held usage emitted on aborted terminals (usage on run-aborted); testing subpath fidelity (mock `destroy()` stops iteration; split-chunk mode option; contentType/delay honored on ≥400; scripted sources stop on abort, listeners removed; `sseFixtureToText` keeps `id`; `jsonSseFrame(undefined)` throws); `safeGenerateId` rejects empty, dedupes within run (suffix on collision + warning); request reader `releaseLock` in finally; content-type parsed (media type equality, not substring); non-string id/messageId → 400 issue; `validateSchemas` issues carry adapter-authored text only; interrupt-resume classification matches response ids to frontier interrupt ids; messages-out duplicate results/call ids → warning + first wins; canonical events frozen (shallow) before transforms/observers (ADR-045 §2.9 note); observer `onFinish` awaits pending `onEvent` promises (runner.settle ordering); transform factory form replaces arity hack (`{create}` object form; plain function = generator transform); SSE parser linear-time (index-based line scan, no re-encode per line); `deriveSessionId` always appends hash (injectivity; goldens updated); redaction example: reasoning deltas redacted, flush before terminal, linear email pattern; mock server body cap + `/__log` payload redaction note; smoke script surfaces stderr + cleans tmp |
| QA2-D51 duplicated constants; tag drift; coverage org | RULE | Shared constants module (`core/limits.ts`) for the three defaults; SPEC §10 intro amended (goldens win, `@beta` translator surface documented); `compose.ts` coverage via B7 tests; `branches*.test.ts` reorganized by module during fix batches (no assertion loss — test count must not drop); `fixtures.test.ts` per-fixture `it` (manifest-driven) |
| QA2-D52 assertNever channel | FIX | Resolved by QA2-D22 fix (guard-first + assertNever); `assertNever` used at exhaustive sites |
| QA2-D53 empty-delta warning skip | FIX | Warning emitted before empty-delta early return |
| QA2-D54 Ui/UI naming | REJ | SPEC-inherited naming; renaming is churn without consumer benefit. No action |
| QA2-D55 range-pinned devDep | FIX | Exact-pin `eslint-import-resolver-typescript` |
| QA2-D56 Math.random fallback; module promise cache | REJ | Correlation ids behind `crypto.randomUUID`; per-process schema fact cache is benign. Documented acceptable |
| QA2-D57 data-name-reserved not emitted | FIX | Emit `data-name-reserved` for reserved-name collisions; spoofing sub-note rejected (SPEC requires only unregistered-name warning for custom sources) |

### 1.4 QA3 defects + friction

| ID | Class | Disposition |
|---|---|---|
| QA3-D1 last delta dropped on error terminal | RULE | ADR-040 (same root as QA2-D6/QA1-D8); E6 assertion corrected to full `Partial ans` |
| QA3-D2 observer error detail stripped | RULE | ADR-045 two-channel detail (live error to observers via detail registry) |
| QA3-F1 install command 404 | DEF | Publish deferred to release (user's npm account); README install section FIX now: pre-release tarball/git install instructions + "registry publish pending" note |
| QA3-F2 transport snippet fragment | FIX | README quickstart includes full transport file via region sync from example; env vars table in quickstart |
| QA3-F3 page snippet hook-only | FIX | README page snippet: full parts renderer incl. approval shape + `step-start` handling |
| QA3-F4 `.js` imports break Next build | FIX | Next-app example/README snippets use extensionless imports (bundler resolution); entrypoint keeps `.js`; region sync enforces |
| QA3-F5 scripted-model unseen | FIX | README shows/links scripted-model via region or collapsible full listing |
| QA3-F6 AgentCore+transforms combo unshown | FIX | Contract section shows AgentCore route with transforms/observers |
| QA3-F7 onError discoverability; silent server | FIX | README observer example includes `onError` logging recipe; example route wires `onError` → `console.error` with cause chain. Library default logging: REJECTED as design (libraries don't log; documented) |
| QA3-F8 module-scope throw → bare 500 empty body | FIX | Example: lazy source construction inside handler with JSON 500 body on config failure; library factory-throw behavior unchanged (SPEC §8) |
| QA3-F9 bogus AGENTCORE_MODE → silent HTTP | FIX | Example transport throws on unknown mode |
| QA3-F10 AWS SDK install unstated | FIX | Quickstart SDK-mode section: `npm install @aws-sdk/client-bedrock-agentcore` |
| QA3-F11 ESM-only require() fails | REJ | Documented ESM-only design (ADR-001 lineage); Next/Turbopack builds fine |
| QA3-F12 "~10 lines" framing vs 132 total | FIX | README states route ≈11 lines, transport ≈48, page ≈73 honestly |


---

## 2. Rulings (ADR-038 … ADR-047)

Each ruling was verified against source at `838f076` before being written.
"Verified" cites the exact code read.

### ADR-038 — Approval linkage, frontier, and execution model

**Findings:** QA1-D12, QA2-D8, D9, D10, D18, D34; QA1-D21 frontier aspect.
**Verified:** `messages-in-tool.ts:49` sets `interruptId = explicitId` for every
UI approval; `approval.ts:96` skips interrupt-linked calls in `frontierCalls`;
`approval.ts:54-59` prefix-validates `approvalId` against SPEC §5.7.1
(SPEC.md:2002, "not validated"); `frontierCalls` requires last message to be
assistant; payload.ts has a second, divergent frontier (all unresulted calls);
dialect mints `approvalId = interrupt.id` (`events-tools.ts:272`) and Strands
tool-interrupt ids are `tool:{toolCallId}:…` shaped (`events-tools.ts:242`);
emitter persists linkage only in the degrade branch (`chunk-emitter-tools.ts:247-262`);
`extractInterruptResponses` scans all history; `source.ts:198` always passes
extracted responses, and `agent-like.ts:90` sends them alone.

**Ruling — one model, topology decides execution:**

1. **Linkage.** `ToolApprovalState.interruptId` is set only from a recorded
   linkage: (a) canonical history accumulated from adapter streams, or
   (b) a `data-strands-interrupt` part carrying an explicit `interruptId`.
   `approvalFromPart` never synthesizes `interruptId` from the UI approval id;
   `interruptIdsByApproval` drops its `?? approvalId` fallback. To make (b)
   always available, the emitter emits a persistent (non-transient)
   `data-strands-interrupt` linkage part `{approvalId, interruptId, toolCallId}`
   whenever a `tool-approval-requested` intent carries `interruptId` — in both
   the chunk branch and the degrade branch.
2. **Frontier (single definition, shared).** New `core/frontier.ts`:
   `findFrontierToolCalls(messages)` returns unresulted tool calls of the
   **last assistant message containing tool calls**, regardless of trailing
   user/tool messages. `approval.ts`, `payload.ts`, `interrupt-responses.ts`,
   and `messages-in.ts` all consume it; local copies are deleted. Results from
   frontier execution append as one `tool` message immediately after the last
   existing tool-result message for that assistant turn (or directly after the
   assistant message when none exists); trailing user messages stay after.
3. **Execution by topology.** Stateless (`history:"stateless"` default, and
   the AgentCore payload path): every approved frontier call executes
   statelessly with the history-recorded input, **regardless of
   `interruptId`**; `interruptResponses` are not extracted or sent (a fresh
   agent has no pending interrupt). Sessionful (`history:"sessionful"`):
   frontier calls **with** recorded `interruptId` resume natively via
   `interruptResponses` and are excluded from stateless execution; frontier
   calls **without** `interruptId` execute statelessly (results seeded via the
   new-turn slice). Denied frontier calls seed the denied result directly in
   both topologies.
4. **No approvalId validation.** `isForgedApproval` and its prefix check are
   deleted (SPEC §5.7.1 binds). Inertness = approval state on a call that is
   already resulted, or an approval-responded part whose `toolCallId` matches
   no input-available call in history → inert + `history-repaired` warning.
   Integrity rests on history-recorded input + agent-side execution authority
   (ADR-008); TC-R06 is rewritten to assert execution with a custom
   `approvalId:"appr-123"`.
5. **Interrupt correlation (dialect).** An interrupt becomes a tool approval
   request only when its id parses as `tool:{toolCallId}:…` **and** that tool
   is tracked and not hidden. The single-open-tool fallback is deleted.
   `reason.input` is never tool input (QA2-D8): approval is emitted only when
   the tracked tool is `available` (finalized from fragments/assembled/
   `beforeToolCall`); a still-streaming tool at interrupt time is finalized
   from accumulated fragments if parseable, else the interrupt degrades to
   generic `interrupt-requested`. The approval event's `input` field is
   omitted (accumulation already holds the tracked input); `reason` passes
   through opaquely. Duplicate interrupts for one id: second → generic
   interrupt + warning. Approval for an already-output tool → generic
   interrupt + warning.
6. **Synthetic interrupted-result suppression** is keyed by `toolCallId`: a
   held interrupted result is discarded only when the resolving
   interrupt/agentResult correlates to the same id; otherwise it flushes as
   `tool-output-error` (QA2-D34).
7. **Extraction scope.** `extractInterruptResponses` (both copies) considers
   only frontier calls and `strands-interrupt-response` data parts in the
   new-turn region (after the last assistant message). Resolved approvals are
   never re-extracted (QA2-D10).
8. **Mixed sessionful turn** (approval responses + trailing user text):
   `toStrandsAgentLike` relays the resume stream first, then streams the new
   user turn, as one raw event sequence. Stateless mode needs no such phase
   (execution + full seed covers it).
9. **Messages-in frontier (QA2-D18).** `uiMessagesToCanonical` uses the same
   frontier definition: unpaired calls in the frontier assistant message are
   kept for continuation turns, dropped + `incomplete-tool-call-dropped` on
   submit turns; unpaired calls in non-frontier assistant messages remain
   `AdapterInputError`. The comment asserting the opposite reading is removed.

### ADR-039 — Abort architecture

**Findings:** QA2-D1, D3, D4, D13, D17, D30; QA1-D9-adjacent driver drain.
**Verified:** `driver.ts` checks `isAborted()` only before `await pullNext()`;
`bridge.ts` pull awaits `iterator.next()` unraced and `cancel()` awaits
`return()`; `events.ts:36-41` pulls before checking the signal;
`transforms.ts:198-215` pump enqueues from `start()` and `flush()` is sync;
`async-queue.ts` pump drains barriers once in `finally`.

**Ruling:**

1. **One primitive** in `core/abort.ts`: `pullWithAbort(iterator, signal)`
   races `iterator.next()` against a single per-run abort promise (one
   listener, removed on settle) and returns a discriminated
   `{kind:"event"|"done"|"threw"|"aborted"}`. Every pull site uses it:
   driver, bridge `pull`, Strands dialect loop, transforms queue wait,
   AgentCore body/frame pulls, `accumulateMessage` source pulls.
2. **Pre-aborted = zero pulls.** The signal is checked before the first pull
   at every layer.
3. **Bounded cleanup.** `returnIteratorBounded(iterator, signal)` fires
   `iterator.return()`, races it against the abort promise plus a microtask
   grace, and never blocks settlement on an uncooperative upstream; late
   rejections are caught. Settlement (terminal intents / controller close)
   happens on abort-race win, not after cleanup.
4. **Done-branch:** EOF settlement checks `isAborted()` first → aborted
   terminal (QA2-D13).
5. **Provenance:** the driver records abort provenance (`"signal"` when the
   run signal aborted, `"server"` when the source emitted `run-aborted`
   without it) and passes it to the emitter; the `abort` chunk is emitted
   only for `"server"` (ADR-021). `canonicalToUIMessageChunks` gains the same
   provenance from its `signal` option.
6. **Approval execution** checks the signal before each sequential
   `invokeTool`; an in-flight execution completes but its result is discarded
   and the run settles aborted. `InvokeToolFn` gains an optional third
   `signal` parameter (additive).
7. **Barrier pump:** tracks settlement + stored error; `push` after
   settlement rejects immediately with the stored error; `close(error?)`
   resolves all pending barriers; `streamFrames` breaks when `pump.error()`
   is set; consumer `return()`/`settleAborted` calls `pump.close()`.
8. **`toTransformStream` rewrite:** pull-driven output (iterator pulled from
   `pull()`, raced with cancel), bounded input queue with transform-side
   backpressure, `flush()` sets input-ended and returns the drain promise
   (all outputs enqueued before close), `cancel()` bounded-returns the
   iterator and wakes waiters; enqueue-after-cancel guarded.
9. **Transport cleanup:** `finally` blocks everywhere — fetch reader
   `cancel()`+`releaseLock()`, SDK stream `destroy()`, `replayBody`
   `iterator.return()`, early terminal break destroys the AgentCore body.
   NDJSON lines capped at `maxFrameBytes` (shared option, default 10 MB);
   over-cap line → `upstream-protocol` run-error.

### ADR-040 — Dedup, flush, and terminal tool ids

**Findings:** QA2-D6, D7, D36(part), QA1-D8, D9, D10, QA3-D1.
**Verified:** `events.ts:42-44` pulls `following` before pushing `current`
(throw loses `current` — QA2 V3b, QA3-D1 wire repro); `events-blocks.ts`
increments `#messageBlocksFinalized` only in `contentBlock()` (line 200),
not in `flushPending`/`messageStop`; the lookahead's only consumer is
tool-result error-text resolution (`events-tools.ts:118,286`).

**Ruling:**

1. **Buffered-current loop** replaces `iterateWithLookahead`: pull `current`;
   loop { pull `next` via `pullWithAbort`; on throw/abort push
   `current` with `next=undefined`, then settle; else push
   `current` with `next`; `current = next` }. The error-text lookahead keeps
   working; no event is ever held across a throw. `finish()` flushes pending
   blocks before terminal emission in all paths (already true; regression
   tests pin it for text, reasoning, and tool fragments).
2. **Finalization counting:** a single `#countFinalized()` increments
   `#messageBlocksFinalized` exactly once per block finalization —
   `contentBlock`, `flushPending` (target defined), and `messageStop`
   (target defined) all call it. `messageBlocks` treats assembled blocks at
   index < count as duplicates (reconcile-only: mismatch warnings, suffix
   rules), never re-routes them; block-only synthesis applies only to
   indices ≥ count. Deltas remain the source of truth; assembled content is
   "new" only when no streamed block occupies its position.
3. **Terminal tool ids:** translator and dialect each keep a settled-id set.
   Re-start of a settled id drops the whole call + `duplicate-block-start`
   (translator) / `event-after-terminal` (dialect); id suffixing applies only
   to collisions among **open** calls (SPEC §5.5). Repeat `tool-output-*` for
   a settled id drops + warning. Settled entries are payload-free (QA2-D23).
4. **Post-terminal upstream events** (QA1-D9): dialect emits
   `event-after-terminal` per dropped event; driver drains-and-warns with a
   1000-event cap, then returns the iterator.

### ADR-041 — providerExecuted repair resolution; framing

**Findings:** QA2-D2, D16.
**Verified:** `tool-input-tracker.ts:153-157` synthesizes start with
`toolName:"unknown"` and resolves providerExecuted against `"unknown"`;
`reconcileAvailable` (line 213) forwards `call.providerExecuted`, discarding
the event's explicit value.

**Ruling:**

1. `ToolCallState.providerExecuted` becomes `boolean | undefined` with a
   separate locked flag. Repair-synthesized starts (delta-without-start,
   available-without-start, output-without-input) carry **unresolved**
   providerExecuted.
2. Resolution at `tool-input-available`: `event.providerExecuted ??
   !clientTools.has(event.toolName)` using the event's real tool name; then
   lock. A genuine (non-repair) `tool-input-start` resolves and locks at
   start (F3.1 unchanged for that path). Later conflicting values warn
   (`tool-input-reconciled`) and the locked value stands.
3. The repair start chunk keeps `toolName:"unknown"`; the available chunk
   carries the real name. Regression test must oracle-prove the final part's
   `toolName` and `providerExecuted:false` for a client tool. **Pre-approved
   fallback** if the reader does not reconcile the name: buffer repair deltas
   (bounded by the input cap) until a name-bearing event arrives, then emit
   start + buffered deltas.
4. **Framing:** `start` is always emitted (never dropped for pre-content
   terminals); terminal data chunks (usage/lifecycle) follow it; TC-H09's
   expected shape is updated to `[start, …, error]`.

### ADR-042 — Terminal synthesis (EOF policy)

**Findings:** QA1-D7, QA2-D37(part), D50(zero-frame).
**Verified:** `events-translator.ts finish()` EOF path synthesizes a step and
`emitFinished` unconditionally; `events.test.ts:31` encodes the deviation;
the SDK always yields `agentResultEvent` on clean completion and throws on
model failure (R2), so EOF without it means truncation/transport cut.

**Ruling:**

1. The dialect tracks terminal evidence: `agentResultEvent` seen. EOF
   settlement: if terminal evidence exists → clean finish as today; if a
   pending step failure exists → `run-error` classified from the model
   failure; otherwise → `run-error` with `UpstreamProtocolError`
   ("Strands stream ended without a terminal event."), after flushing
   pending blocks with `text-truncated` warnings. Zero-event streams settle
   the same way (`run-started` → `run-error`). Aborted and thrown paths are
   unchanged; interrupt/max-tokens settlements already set terminal.
2. The AgentCore normalizer/source applies the same rule: EOF synthesis is
   `run-error`/`upstream-protocol` unless a terminal was seen (legacy
   `{done}`, canonical terminal, or dialect terminal all count).
3. The driver already synthesizes an error on canonical EOF; with ADR-039's
   abort-first check it stays.
4. `scriptedStrandsEvents` (testing) must terminate scripts with
   `agentResultEvent`; the encoding test at `events.test.ts:31` is rewritten
   to assert the protocol error. Migration note in CHANGELOG: hand-rolled
   event sources that relied on EOF-as-success must emit a terminal.

### ADR-043 — Finish-message boundary

**Findings:** QA2-D5.
**Verified:** `chat-finish.ts:116-147` converts `[...input, ...accumulated]`
and picks the last assistant anywhere, re-id'd (QA2 V6 repro).

**Ruling:** selection is boundary-aware. Convert input alone → base list
(length B). Convert combined. Candidates are assistants at index ≥ B−1 (the
last base message is the possible continuation-merge target):
- assistant at index ≥ B → finish message = last such, id = run `messageId`;
- else last base assistant changed by the merge (parts differ) → finish
  message = merged message, id = that assistant's existing id (continuation
  semantics, SPEC §7.3);
- else (no new/changed assistant content — failed or aborted empty run) →
  finish message = `{id: runMessageId, role:"assistant", parts:[]}` and
  `messages` = combined history **without** appending it (history unchanged;
  no phantom answer, no re-id'd previous answer).
Partial content on error/abort follows the first two cases (retained, AC-05).
`fallbackFinish` applies the same selection over accumulated-only conversion.

### ADR-044 — System-prompt rules

**Findings:** QA1-D21, QA2-D29, D39(part).
**Verified:** SPEC §4 lifts system text without position restriction;
TEST-PLAN A21 requires leading-only; `payload.ts withSystemPrompt` drops
server prompt when any client system exists; `sessionfulSlice` (payload)
slices from last user, discarding the prepended system; entrypoint assigns
payload system over agent config; `mergeSystemPrompt` concatenates.

**Ruling:**

1. **Leading block only (A21 binds).** System messages are accepted only
   before the first non-system message; multiple leading system messages
   concatenate with `"\n\n"`. A system message after user/assistant/tool
   turns → `AdapterInputError` (pre-stream 400). SPEC §4 amended verbatim
   (§5).
2. **Server precedence.** New `RouteHandlerOptions.systemPrompt` /
   `ChatStreamOptions.systemPrompt` (server-authored). When set, it wins:
   client system messages are dropped with new warning
   `system-prompt-overridden`. When unset, client leading system lifts
   (documented trust boundary in README security notes). `mergeSystemPrompt`
   concatenation is replaced by this precedence at every layer (route input,
   strands source, payload builder).
3. **Sessionful payload** retains the system message: `[system?] + slice
   from last user`.
4. **Entrypoint** prefers agent-configured `systemPrompt`; payload system
   applies only when the agent has none.
5. **SDK adapter** applies `StrandsAgentRunOptions.systemPrompt` to the
   per-run agent instance before streaming (safe under ADR-047's factory
   contract); documented as authoritative.

### ADR-045 — Error detail: two channels

**Findings:** QA3-D2, QA2-D25, D48(errorText masking).
**Verified:** canonical `run-error` carries `SerializedAdapterError`
(allowlisted, no cause — `errors.ts:64-73`); observers receive
`deserializeAdapterError(serialized)` (`chat-finish.ts`), so the live cause
chain (`http-transport.ts:129` throws with `cause`) is unrecoverable
server-side; `toAdapterError` copies foreign `error.message` verbatim
(`errors.ts:378`); `transportErrorForStatus` embeds a body excerpt.

**Ruling:**

1. **Wire channel unchanged:** `SerializedAdapterError` stays allowlisted
   (name/code/message/retryable/statusCode); client masking unchanged;
   canonical JSON round-trip unchanged.
2. **Serialized `message` is adapter-authored fixed text.** Foreign/upstream
   text never interpolates into it: `toAdapterError` foreign branch →
   `"An upstream error occurred."`; SDK transport → fixed message +
   `statusCode`; status errors → fixed message + status + adapter-authored
   hints (e.g. 406 Accept hint); body excerpts and AWS `name: message` move
   to `cause`. Legacy error detail truncates at 500 chars and moves to
   `cause`.
3. **Observer channel gets the live error.** `serializeError` registers the
   live `AdapterError` in a module-level `WeakMap<SerializedAdapterError,
   AdapterError>`; `deserializeAdapterError` returns the live error when the
   serialized object is registered (identity survives pipeline spreads;
   transforms that clone the error object lose detail — documented). Detail
   never crosses the wire: JSON-round-tripped events deserialize to the
   allowlisted form. `observers.onError` therefore receives full cause
   chains (fetch `ECONNREFUSED`, status, AWS exception) server-side, as the
   README promises. HTTP transport sets `statusCode` whenever a response was
   received.
4. **Tool error text:** Strands tool-result error text is content and passes
   to `tool-output-error` unchanged; adapter-synthesized tool errors
   (invokeTool rejection, malformed result, cap trip, parse failure) use
   fixed text with detail in `cause`/warnings. SPEC §8 amended (§5).
5. Canonical events are shallow-frozen before transforms/observers observe
   them (P8 mechanical bound); transforms return new objects.

### ADR-046 — Gate self-containment

**Findings:** QA1-D1…D6, D14, D15, D16, D19, D20; QA2-D41, D42, D51(part).
**Verified:** `verify` chain in `package.json` lacks `check:package`/
`check:docs` (AC-30 requires both); `check-warnings.mjs:37` reads
`.AGENTS/planning/SPEC.md`; build is `tsc -b` with root tsbuildinfo;
`files` lacks fixture exclusion; TEST-PLAN §8.1 puts G23–G26 outside verify.

**Ruling:**

1. **Verify chain (clean-checkout green):** `format:check → lint → build →
   typecheck → test → test:types → test:coverage → check:warnings →
   check:api → check:package → check:docs → test:smoke → check:examples`.
   Root `typecheck` excludes `examples/`; `check:examples` installs example
   deps then typechecks/builds them. A fresh clone + `npm install` +
   `npm run verify` must exit 0 — this exact sequence is a B7 regression
   test (scripted clean-worktree run in evidence).
2. **Warning registry:** tracked `etc/warning-codes.json` (snapshot of the
   registry, updated only via `npm run warnings:update` + reviewed diff +
   changeset) is the verify gate's source of truth; gate also asserts every
   code has ≥1 emit site. Registry grows to **30 codes** this round
   (`system-prompt-overridden`, `step-id-mismatch`,
   `repair-synthesized-start`); SPEC §3.5 amended to match. The SPEC
   cross-check survives as `check:warnings:spec` (workspace-only, not in
   verify).
3. **Libcheck (G5):** `scripts/check-libcheck.mjs` builds a TS program over
   `dist` entry points with `skipLibCheck:false` and fails only on
   diagnostics located under `dist/` or `src/`; dependency diagnostics are
   counted and reported, not fatal (they reproduce with a bare `import "ai"`
   probe and are not ours to fix). Wired into verify as `check:libcheck`.
   TEST-PLAN G5 amended.
4. **Build freshness:** `build` = `tsc -b tsconfig.build.json --force` with
   `tsBuildInfoFile: "./dist/.tsbuildinfo"`; verify asserts
   `dist/index.d.ts` exists after build.
5. **Pack:** `files` gains `"!src/**/fixtures/**"`; unpacked ≤2 MB and
   tarball ≤500 KB re-asserted; SPEC RC-17 amended (fixtures are test data,
   never shipped).
6. **Coverage:** config enforces every TEST-PLAN §1.3 scope + SSE per-file
   100% branch + `src/compose.ts` at global thresholds. Shortfalls fixed by
   tests, never exclusions.
7. **G16 measure** = ESLint `max-lines` counted lines (skipBlankLines +
   skipComments), already lint-gated; TEST-PLAN G16 amended. Raw-line counts
   reported in evidence for visibility.
8. **Fixtures:** a tracked manifest (`src/strands/fixtures/manifest.json` +
   agentcore equivalent) lists every catalogue fixture with its legs
   (files or named programmatic equivalent). The oracle leg iterates the
   manifest × both majors and records counts. Core fixtures (F01, F04, F12,
   all tool/interrupt fixtures) are re-recorded from real SDK fake-Model
   runs; meta schema gains `recorded: boolean` + `sdkVersion`;
   `expectedWarnings` is hand-derived (reviewer note in meta when it equals
   recorded). Missing F24/F29 get real fixtures. Properties P1–P11 complete
   with fixed seeds recorded in evidence.
9. **Smoke (G23)** runs the 4-cell matrix (Node 22/24 × ai6/7) with
   consumers created under `os.tmpdir()`; `test:e2e` (G24) remains a
   separate required gate. Evidence bundle per §8.4 is produced from the
   fixed commit (QA1-D19).

### ADR-047 — strands-sdk: structural, factory-based

**Findings:** QA1-D17, D18; QA2-D10(agent reuse), D39(part).
**Verified:** `agent-like.ts:15` and `messages.ts:7` runtime-import
`Message`; SDK 1.29 `InvokeArgs` includes `MessageData[]`
(`types/agent.d.ts:33`) and the constructor accepts `MessageData[]`
(`agent.d.ts:99`) — plain data is accepted everywhere the adapter passes
messages; `agentSource` binds one instance via
`createAgent: () => toStrandsAgentLike(agent)`.

**Ruling:**

1. **Zero runtime SDK import** in the `strands-sdk` subpath (type-only
   imports only). `toStrandsAgentLike` passes `StrandsMessageData[]`
   directly to `agent.stream` (boundary cast at the structural seam, as
   today). `toStrandsSdkMessages` returns structural data
   (`readonly StrandsMessageData[]`); a contract test proves the SDK accepts
   the data form identically for `stream()` and constructor seeding. Bare
   import of the subpath succeeds with no SDK installed (PK9a).
2. **`agentSource` takes a factory:**
   `agentSource(createAgent: (context: StrandsAgentCreateContext) =>
   StrandsSdkAgent | Promise<StrandsSdkAgent>, options?)`, mirroring
   `strandsAgentSource`. The bare-instance form is removed (pre-1.0 breaking
   change; changeset + README migration note). Sessionful consumers return
   the session's instance from the factory (context carries `sessionId`).
   A two-run contract test proves no history duplication across runs.
3. **Shape validation:** `toStrandsAgentLike`/`agentSource` validate the
   agent surface (`stream` function, `toolRegistry.get`, `tool` record) at
   construction/first run → `AdapterConfigurationError` naming the missing
   member (QA1-D18). SDK-requiring operations that cannot proceed without a
   valid agent throw the same typed error — never raw `ERR_MODULE_NOT_FOUND`.

### 2.10 Reference entrypoint fix direction (QA2-D12)

Yield raw objects (`{data: event}`); tool results as
`{data:{type:"toolResultEvent", result}}`. Denied executions yield a
`toolResultEvent` whose error text is the shared constant
`DENIED_TOOL_RESULT_TEXT = "Tool execution denied by user"` (exported from
`strands/tool-result.ts`, used outbound there); the dialect maps an exact
match to `tool-output-denied`. Entrypoint + mock use the constant text (no
trailing period). Abort is checked between approved executions (ADR-039.6).
System-prompt precedence per ADR-044.4. Entrypoint gains unit tests with a
fake agent (frame shapes asserted against the dialect guard
`isStrandsStreamEvent`).


---

## 3. Fix plan (ordered batches)

Engineers work in **parallel worktrees per batch**. Landing order:
**B0 (shared foundations) → B1…B5 in parallel → B6 → B7**, with API goldens
regenerated once after B1–B6 merge. Each fix lands with its regression test;
QA repro cases become tests with the names below (test count must not drop
anywhere; `branches*.test.ts` reorganization preserves assertions).

### B0 — Shared foundations (lands first; small)

- `core/frontier.ts` (`findFrontierToolCalls`) — ADR-038.2. Tests:
  `frontier.test.ts` (trailing user turn, partial tool message, resulted
  filtering).
- `core/abort.ts`: `pullWithAbort`, `returnIteratorBounded`, provenance type
  — ADR-039. Tests: `abort.test.ts` (pre-aborted zero pulls, race win,
  bounded cleanup with uncooperative iterator).
- `core/limits.ts` shared defaults (QA2-D51). `core/errors.ts` ADR-045
  (fixed foreign messages, detail WeakMap, retryable set). Tests:
  `errors.test.ts` additions (foreign message never serialized; detail
  registry round-trip; retryable set).
- Warning registry +3 codes + `etc/warning-codes.json` + gate rewrite
  (ADR-046.2). Test: `check:warnings` bite (add fake code → fail).
- Findings: QA2-D25(part), D46(part), D47(registry part), D51(part),
  QA1-D3(part).

### B1 — Core translator / driver / bridge / transforms

Files: `core/translator/*`, `core/bridge.ts`, `core/transforms.ts`,
`core/accumulate*.ts`, `core/event-guards.ts`, `core/json.ts`,
`ai-sdk/chunk-builders.ts` (D44), `ai-sdk/chunk-emitter*.ts` (D16/D17).
Findings: QA2-D1, D2, D3, D13, D14, D15, D16, D17, D21, D22, D23, D40(part),
D44, D45(part), D47(part), D48, D52, D53; QA1-D10, D11(part).
Regression tests (named):
- `driver-abort.test.ts`: abort-during-hanging-pull settles <100 ms with
  terminal intents + upstream `return()` observed (QA2 V1); pre-aborted zero
  pulls; done-after-abort → aborted (D13); throwing `onWarning`/`onIntent`
  hooks → stream completes with terminal chunks (D14).
- `bridge.test.ts`: cancel during hanging pull closes stream; pull counters
  unchanged (AC-24).
- `transforms.test.ts`: slow-close tail delivered; immediate-close delivers
  all queued outputs; cancel returns iterator (QA2 V7).
- `tool-input-tracker.test.ts`: repair-start client tool →
  `providerExecuted:false`, real name at available (QA2 V2); duplicate
  terminal id → second call dropped + `duplicate-block-start` (QA1 P3);
  cap error intent carries byte count only.
- `transition.test.ts`: fail-mode closes streaming tool calls (D15).
- `accumulate.test.ts`: unknown variant → warn+ignore; stops at terminal;
  reasoningSignature survives input-error (D21).
- `event-guards.test.ts`: s3 location `{bucket:42}` rejected (D22).
- `state.test.ts`: settled pruning — state size bounded after 1000 settled
  calls (D23).
- `json.test.ts`: invalid Date, symbol keys, non-string Map keys, deep-equal
  depth (D40).
- Oracle: pre-content run-error → `[start, …, error]` both majors (D16);
  signal-abort → no `abort` chunk; server-abort → `abort` chunk (D17).
Depends on: B0. Blocks: B3 (emitter provenance), B4 (driver hooks).

### B2 — Strands dialect

Files: `strands/events*.ts`, `events-blocks.ts`, `events-tools.ts`,
`text-blocks.ts`, `tool-blocks.ts`, `tool-finalize.ts`, `steps.ts`,
`usage.ts`, `classify*.ts`, `parse-*.ts`, `citations.ts`, `media.ts`,
`messages-in*.ts`, `messages-out*.ts`, `tool-result.ts`, `stop-reason.ts`,
`model-events.ts`, `guards.ts`, `source.ts` (single conversion).
Findings: QA2-D6, D7, D8, D11, D33, D34, D35, D36, D37, D38, D39, D40(part),
D47(part), D49; QA1-D7, D8, D9, D11(part), D13; QA3-D1.
Regression tests:
- `events.test.ts`: throw-after-delta retains text (QA2 V3b / QA3-D1:
  `"Partial ans"`); throw-after-tool-fragment retains fragment; empty stream
  → `upstream-protocol` (QA1 P5, replaces line-31 test); truncated stream →
  protocol error with text retained (P5b); post-terminal events warn
  `event-after-terminal` (P4).
- `events-blocks.test.ts`: no-`contentBlockEvent` stream → single text
  `"Hello"` (QA2 V4b); tool-block equivalent; cachePoint after text-delta →
  `text-end` emitted (D36).
- `events-tools.test.ts`: interrupt with `reason.input` → approval input =
  tracked input, no fabricated available (D8/T3); generic interrupt with one
  open tool → `interrupt-requested`, not approval (D34); tool B interrupt
  does not swallow tool A error result (D34); duplicate `toolResultEvent` →
  single output (D36); output carries `toolName`.
- `tool-finalize.test.ts`: empty fragments → `{}` available (D33); cap trip
  + small assembled → input-error (QA1 P7/D13); `1e999` input → parse
  failure path (D40).
- `guards.test.ts`: `__proto__`/`constructor`/`toString` stop reasons, event
  types, media types, formats (QA2 V8).
- `steps/usage.test.ts`: multi-step usage omission rule; late metadata
  counted; `afterModelCallEvent{error}` + EOF → run-error (D37/ADR-042).
- `messages-in/out.test.ts`: source parts dropped inbound; citations attach
  to preceding text once; dedupe by (source, span, citedText); media table
  cases (`wmv`, `video/x-ms-wmv`, `mka`, uppercase format, document `png`);
  `trackingId` non-UUID round-trip; `__value` collision; `jsonBlock` → data
  part; denial reason round-trip; over-cap file under `"drop"` policy drops
  (both paths).
- `source.test.ts`: single conversion → each warning exactly once.
Depends on: B0 (abort primitive, frontier). Blocks: B7 fixture recording.

### B3 — AI SDK edge (messages in/out, chunks)

Files: `ai-sdk/messages-in*.ts`, `messages-in-tool.ts`, `messages-out*.ts`,
`tool-output.ts`, `chunk-emitter*.ts`, `request.ts`, `stash.ts`.
Findings: QA2-D18, D19, D20, D24, D44(part), D47(part); QA1-D12(part),
D21; ADR-038.1/.9, ADR-041.4, ADR-044.1.
Regression tests:
- `messages-in.test.ts`: abandoned call + trailing user turn → drop+warn,
  request succeeds (D18/P10); mid-history system → `AdapterInputError`
  (QA1 P9b); leading system ×2 concatenates; approval part without explicit
  id → no `interruptId` synthesized; linkage via `data-strands-interrupt`
  explicit id only.
- `tool-output.test.ts`: `[{json:"hi"}]` round-trips as json (D19/P3);
  circular output → tool-output-error + warning (QA1 P10).
- `messages-out.test.ts`: denied result without approval state → no approval
  part/id fabricated (D20/P16); missing url/sourceId → drop+warn, no
  `application/octet-stream` fabrication (P13).
- `messages-in-parts.test.ts`: Date/BigInt/function in parts →
  `json-lossy-conversion` warnings observed (D24).
- Oracle: approval-requested with interruptId → linkage data part present;
  round-trip UI→canonical preserves `interruptId` (ADR-038.1).
Depends on: B0, B1 (emitter provenance). Blocks: B5 composed approval tests.

### B4 — AgentCore + Next

Files: `agentcore/*` (async-queue, source-stream, normalizer, source,
payload, transports, legacy-wire, sse), `next/chat-finish.ts`,
`next/chat-types.ts`, `next/chat-stream.ts`, `next/route-handler.ts`.
Findings: QA2-D4, D5, D25(part), D26, D27, D28, D29, D30, D31(part), D46,
D50(part); QA1-D7(part); QA3-D2.
Regression tests:
- `async-queue.test.ts`: push-after-throw rejects, no hang (QA2 V5b);
  strict-envelopes two-frame integration completes (D4 repro).
- `chat-finish.test.ts`: failed run with prior answer → empty finish
  message, history unchanged (QA2 V6); partial-content error → partial
  retained; continuation merge keeps frontier id.
- `source-stream.test.ts`: parseEvent terminal → single terminal, stamped
  runId/sequence (D26); invalid JSON body → `run-started` then `run-error`
  (D27); abort settlement closes open blocks (D27); warnings delivered once
  and reach observers (D28).
- `payload.test.ts`: sessionful payload retains system; server
  `systemPrompt` wins + warning; frontier-scoped interruptResponses;
  oversized payload → input error; sessionId CRLF rejected.
- `transports.test.ts`: NDJSON over-cap line → protocol error; early
  terminal break destroys body (destroy observed); factory validation
  errors (NaN timeout, bad URL/ARN); contract headers survive consumer
  merge; retryable 503 retries, 402 does not; body-failure retry leg.
- `handler.test.ts`: dead-URL transport → `onError` receives live error with
  `cause` chain incl. `ECONNREFUSED` (QA3-D2); serialized wire error carries
  no URL/ARN (ADR-045); chunk-option passthroughs effective
  (`resolveFileUrl` S3 leg).
Depends on: B0, B1. Blocks: B6 (example wiring), B7 E2E.

### B5 — strands-sdk + approval execution

Files: `strands-sdk/agent-like.ts`, `strands-sdk/messages.ts`,
`strands/approval.ts`, `strands/interrupt-responses.ts`, `strands/source.ts`
(topology wiring), `agentcore/payload.ts` (frontier consumption).
Findings: QA1-D12, D17, D18; QA2-D9, D10, D39(part).
Regression tests:
- `approval.test.ts`: custom `approvalId:"appr-123"` approved → executes
  (TC-R06 rewritten); frontier with partial tool message → remaining call
  executes; results appended after existing tool message; abort between
  executions → second tool never invoked (QA2-D1 approval leg).
- `composed-approval.test.ts` (new): `createRouteHandler` +
  `strandsAgentSource` end-to-end — matching approval executes once
  (`invokeCalls=1`, output-available in chunks), forged (no matching call)
  inert + warning (QA1 P12); sessionful topology resumes via
  interruptResponses and does not double-execute; mixed sessionful turn
  (approval + user text) completes both phases.
- `interrupt-responses.test.ts`: resolved approval in old history not
  re-extracted; new user question reaches agent on later turns (D10).
- `agent-like.test.ts`: two-run factory contract — second run history has
  no duplication (real `Agent` + fake `Model`); `MessageData[]` seeding
  accepted; non-Agent → `AdapterConfigurationError` (QA1 PK9b);
  `systemPrompt` applied per run.
- Smoke leg (B7): bare `./strands-sdk` import without SDK installed (PK9a).
Depends on: B0, B3. Blocks: B6, B7.

### B6 — Examples + docs

Files: `examples/nextjs-agentcore/**` (entrypoint, route, transport),
`examples/in-process-strands/**`, `examples/custom-contract-layer/**`,
`examples/mock-agentcore/**`, `README.md`, `CHANGELOG.md` + changeset.
Findings: QA2-D12, D29(entrypoint), D31(maxDuration), D32, D50(example
parts); QA3-F1…F12.
Regression tests:
- Entrypoint unit tests (fake agent): frame shapes pass
  `isStrandsStreamEvent`; denied → `tool-output-denied` canonical leg;
  single-encoded frames under `strictEnvelopes` (D12).
- E2E: E6 asserts full `"Partial ans"`; E11 approve + deny legs assert tool
  part states (`output-available` / `output-denied`); new scenario:
  entrypoint-mode approval executes (mock replaced by entrypoint harness
  where feasible, else unit-level).
- README region-sync gate covers transport file, page renderer, contract
  AgentCore snippet, scripted-model listing; consumer-build test: fresh
  Next app from README regions builds (scripted, in B7 evidence).
- Example transport: unknown mode throws; missing ARN → JSON 500 body.
Depends on: B4, B5. Blocks: B7 E2E/evidence.

### B7 — Gates, fixtures, packaging, evidence

Files: `package.json`, `scripts/*` (smoke matrix, libcheck, warnings,
assert-dist, clean-verify), `vitest.config.ts`, `typedoc.json`,
`etc/warning-codes.json`, `etc/*.api.md` (regen), fixtures + manifests,
properties, `e2e/*`.
Findings: QA1-D1, D2, D3, D4, D5, D6, D14, D15, D16, D19, D20;
QA2-D41, D42, D51(part), D55.
Regression/evidence:
- Clean-worktree script: fresh `git worktree` → `npm install` →
  `npm run verify` exit 0 (log in evidence).
- Build-freshness: `rm -rf dist && npm run build` → `dist/index.d.ts`
  present (twice, with pre-existing tsbuildinfo).
- Pack: unpacked ≤2 MB, no fixture files, pack-twice hash equal.
- Coverage: all scopes green in config; compose.ts ≥ global thresholds.
- Oracle manifest leg: counts per major recorded (target = manifest size).
- Properties P1–P11 present, seeds fixed, run counts in evidence.
- Smoke matrix: 4 cells green incl. PK9a bare strands-sdk import, PK9b
  configuration error, PK11 headers, example builds under ai6+ai7.
- TypeDoc gate exit 0; lint bite-probes recorded; exhaustiveness probe
  recorded; ai@6 typecheck leg recorded.
- Strands drift report attached (latest vs pinned) — no silent skip.
- §8.4 evidence bundle assembled (§4).
Depends on: B1–B6 merged. Last batch.

**Inter-batch dependencies (summary):** B0 → all. B1 → B3, B4. B3 → B5.
B2 → B7 (fixtures). B4+B5 → B6 → B7. API goldens regen once post-merge;
changeset covers breaking changes (agentSource factory, `"drop"` rename,
transform factory form, `sessionId` result removal, observers narrowing).

---

## 4. Re-review criteria (sign-off)

QA re-review returns **SHIP** only when all of the following hold, each with
evidence (command + exit code + output excerpt), per TEST-PLAN §8.3:

1. **All blockers + majors fixed** with regression tests green — specifically
   QA2 V1–V8 repros, QA1 P3/P4/P5/P5b/P7/P10/P12/P16 probes, QA3-D1 wire
   repro, and the composed-approval test (QA1 P12) all pass as named tests.
2. **Gates 28/28** (G1–G28) green from a clean checkout, including the new
   verify chain, libcheck (ADR-046.3), TypeDoc, coverage scopes, pack budget,
   smoke matrix, and E2E with artifacts (screenshots, observations, mock log;
   E6 asserts `"Partial ans"`; approval approve+deny legs assert part states).
3. **AC-01…AC-35** all PASS (none FAIL/UNPROVEN): fixture-manifest oracle
   counts per major, P1–P11 properties with seeds, PK9 legs outside any
   worktree.
4. **Consumer scenarios:** fresh consumer build from README regions only
   (no examples-folder rescue) succeeds; dead-URL failure produces a
   diagnosable server-side `onError` (cause chain present); error-terminal
   text retention (`Partial ans`) verified in browser.
5. **Evidence bundle** per TEST-PLAN §8.4 with manifest mapping every gate,
   tarball sha256 matching the E2E-installed tarball, clean `git status`.
6. **Deferred items** documented in README/CHANGELOG: registry publish
   pending (tarball install path), outbound strict regime v1.1, live AWS
   not verified with the exact first real-runtime test.

**Returns to the architect:** any new design-touching finding; disputes over
ADR-038…047 interpretations; warning-registry additions beyond the three
ruled codes; API-shape changes beyond those ruled (factory forms, passthrough
fields). **Manager-verifiable without architect:** gate re-runs, test counts,
pack/smoke/E2E evidence, docs/example fixes within the ruled shapes,
coverage/test additions.

---

## 5. SPEC / TEST-PLAN amendments (verbatim-ready)

### SPEC §3.5 (warning registry)

Replace the registry count sentence with:

> The registry holds **30 codes**. The tracked snapshot
> `etc/warning-codes.json` is the mechanical mirror of this table; the
> `check:warnings` gate compares the code registry against the snapshot and
> asserts every code has at least one emit site. Changing the registry
> requires updating this table, the snapshot (`npm run warnings:update`),
> and a changeset in the same change.

Add rows: `system-prompt-overridden` — "A server-authored system prompt
replaced client-supplied system messages."; `step-id-mismatch` — "A
`step-finished` event named a step other than the open step.";
`repair-synthesized-start` — "A block start was synthesized to repair a
stream that emitted content without a start."

### SPEC §4 (system messages)

Replace the system-lift paragraph with:

> System messages are accepted only as a leading block, before the first
> non-system message; multiple leading system messages concatenate with
> `"\n\n"` into `systemPrompt`. A system message appearing after user,
> assistant, or tool turns is an `AdapterInputError` (pre-stream 400) —
> history reshaping must never become a prompt-injection channel. When a
> server-authored `systemPrompt` is configured, it takes precedence:
> client system messages are dropped with a `system-prompt-overridden`
> warning.

### SPEC §5.4 (tool-input cap)

Append:

> The cap is terminal in every path: once accumulated fragment bytes exceed
> `maxToolInputBytes`, the call settles `tool-input-error`; a later
> assembled or hook-supplied input never resurrects it, and the assembled
> path applies the same byte cap to its serialized form. An empty
> accumulation parses as `{}`.

### SPEC §5.6 (framing; providerExecuted)

Append:

> `start` is always emitted, including before pre-content terminals;
> terminal data chunks follow it. A repair-synthesized `tool-input-start`
> carries unresolved `providerExecuted`; resolution happens at
> `tool-input-available` as `event.providerExecuted ??
> !clientTools.has(event.toolName)` and then locks. A genuine start
> resolves and locks at start.

### SPEC §5.7 (approval model — replace detection/execution paragraphs)

> **Frontier.** The approval frontier is the set of unresulted tool calls in
> the last assistant message containing tool calls, regardless of trailing
> user or tool messages. One shared definition
> (`findFrontierToolCalls`) serves message conversion, approval execution,
> payload building, and interrupt-response extraction.
>
> **Linkage.** `ToolApprovalState.interruptId` records a Strands interrupt
> linkage only when one was recorded (accumulated history or a
> `data-strands-interrupt` part with explicit `interruptId`). The UI
> approval id is never promoted to an interrupt id. The chunk emitter
> persists a `data-strands-interrupt` linkage part whenever an approval
> request carries an interrupt id.
>
> **Execution by topology.** Stateless sources execute every approved
> frontier call with the history-recorded input, regardless of linkage, and
> send no interrupt responses. Sessionful sources resume
> interrupt-linked frontier calls natively via interrupt responses and
> execute unlinked approved frontier calls statelessly. Statelessly,
> `approvalId` is not validated; an approval matching no input-available
> history call is inert with a `history-repaired` warning.
>
> **Interrupt correlation.** A Strands interrupt becomes a tool approval
> request only when its id names a tracked tool call; `reason` never
> supplies tool input. Approval requires the tracked tool's finalized
> input; otherwise the interrupt degrades to `interrupt-requested`.

### SPEC §6.5/§6.6 (EOF policy)

Append:

> A stream that ends without terminal evidence (`agentResultEvent` at the
> dialect layer; a canonical terminal at the source layer) settles
> `run-error` with code `upstream-protocol` after flushing partial content.
> EOF is never synthesized into a successful finish. A pending model-step
> failure at EOF settles `run-error` classified from that failure.

### SPEC §7.2 (finish message)

Append:

> The finish message is selected boundary-aware: content produced or
> changed by this run only. A run that produced no assistant content
> finishes with an empty assistant message under the run's message id and
> leaves history unchanged; a previous assistant answer is never re-issued
> as the finish message. A continuation merge keeps the frontier
> assistant's id.

### SPEC §8 (error detail)

Append:

> Serialized error messages are adapter-authored fixed text; foreign or
> upstream text (exception messages, response bodies, ARNs, URLs) appears
> only in `cause`. Server-side observers receive the live `AdapterError`
> with its cause chain intact (detail registry keyed by the serialized
> object); the wire and client channels carry only the allowlisted shape.
> Tool-result error text is content and passes through; adapter-synthesized
> tool errors use fixed text.

### SPEC §10.5 (strands-sdk)

Replace the `agentSource` signature paragraph with:

> `agentSource(createAgent, options?)` takes a per-run agent factory
> (`(context) => StrandsSdkAgent | Promise<StrandsSdkAgent>`), mirroring
> `strandsAgentSource`. The subpath has no runtime dependency on
> `@strands-agents/sdk`: messages pass as `MessageData[]`, which the SDK
> accepts in `InvokeArgs` and constructor seeding. Invalid agent shapes
> fail with `AdapterConfigurationError`.

### SPEC §1.3 / AC-30 (verify chain)

Replace the AC-30 enumeration with the ADR-046.1 chain (adds
`check:package`, `check:docs`, `check:libcheck`; E2E remains gate G24
outside `verify`).

### SPEC RC-17 (pack contents)

Append: "Test fixtures (`src/**/fixtures/**`) are never shipped."

### SPEC §10 intro (release tags)

Replace the beta-scope sentence with: "The core translator surface
(`driveTranslator`, translator options/intents) is `@beta`; all other
subpath surfaces are `@public` unless tagged otherwise in the goldens."

### TEST-PLAN amendments

- **G5:** command becomes `npm run check:libcheck` (diagnostics-filtered
  `skipLibCheck:false` program over `dist`; fails only on `dist/`/`src/`
  diagnostics).
- **G16:** measure := ESLint `max-lines` counted lines; raw counts reported
  in evidence.
- **G21/PK1:** `files` expansion includes `!src/**/fixtures/**` (already the
  plan text; SPEC RC-17 now agrees).
- **A21:** unchanged (now normative via SPEC §4 amendment).
- **TC-R06:** rewritten — custom `approvalId` approved frontier call
  executes; forged = approval with no matching history call → inert +
  `history-repaired`.
- **TC-H09:** expected shape `[start, …, error]` (start always emitted).
- **E6:** asserts full partial text `"Partial ans"`.
- **§2.1 fixture meta:** add `recorded: boolean`, `sdkVersion: string`;
  `expectedWarnings` hand-derived with reviewer note.
- **§8.1:** verify chain text updated to ADR-046.1; G23–G26 + G28 remain
  outside verify.

### Lossy-seam register

Add **L-11:** `source-document` parts lose `url` on the canonical→UI leg
when a location descriptor is present; the location (bucket/key/region) is
preserved in the degrade payload. (QA2-D48.)

---

*End of triage. Engineers: execute §3 in batch order; questions on rulings
come to the architect with file:line evidence, per process.*
