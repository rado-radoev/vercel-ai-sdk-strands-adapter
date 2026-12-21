# QA2 — Blind Code Review: `strands-ai-sdk-adapter` (feat/integration)

**Reviewer:** QA2 (blind review; SPEC + code only — no engineer handovers or QA logs read)
**Date:** 2026-12-21
**Scope:** full `src/` (core, strands, strands-sdk, agentcore, ai-sdk, next, testing, compose, index), `scripts/`, `examples/` (usage skim)
**Method:** four layer reviewers read every non-test file in their scope against SPEC.md, ARCHITECTURE.md (P1–P12, ADR-001…037, FF-1…14), R5 §6 (ES-01…ES-40), and MANAGER-BRIEF.md. Suspected defects were verified with probe tests/repro scripts against a freshly built `dist/`. QA2 then independently re-verified the top claims (see Verification Appendix). Existing suites are green (366 core/ai-sdk tests, 172 strands tests, 259 agentcore/next tests) — every finding below is a coverage gap, not a regression.

## Verdict: **DO NOT SHIP**

The codebase is disciplined and much of the architecture is faithfully implemented (see "What's genuinely good"). But the review found **12 blockers** — defects that hang streams, lose or duplicate streamed content, fabricate approval inputs, brick conversations, or break the flagship example's approval flow — plus a long tail of majors in repair paths, approval integrity, and gate wiring. Several blockers sit on the most common paths (abort during a slow tool call; mid-stream model error; client tools after a repair). Ship only after blockers + majors are fixed and the probe cases in this report are added as regression tests.

**Counts:** 12 blockers (QA2-D1…D12) · 30 majors (QA2-D13…D42) · 9 minor findings (QA2-D43…D51, grouped by theme, ~35 sub-items) · 6 nits (QA2-D52…D57).

---

## BLOCKERS

### QA2-D1 (blocker) — Abort does not settle a hanging upstream pull; streams hang forever
**Sites:** `src/core/translator/driver.ts:206-210`; same pattern `src/core/bridge.ts` pull loop; `src/strands/events.ts:36-41`; approval execution loop `src/strands/approval.ts` (no signal check between sequential `invokeTool` executions).
**Citation:** ES-26 (abort settles the stream); SPEC §5.5/§7.2; P4.
**Evidence:** the driver checks `session.isAborted()` only *before* `await session.pullNext()`; there is no abort listener and no `Promise.race`. QA2 repro V1: canonical source yields start/step/text then hangs; abort after 100 ms → generator never settles (800 ms timeout), no terminal intents, no `iterator.return()`. Strands leg: pre-aborted signal still pulls once (ES-26 wants zero pulls); abort during first approved tool still executes the second approved tool — a side effect after user cancellation.
**Failure scenario:** user clicks stop / disconnects while the agent is in a long tool call — the common abort case. HTTP response never ends, upstream run never torn down.
**Fix direction:** race each pull against an abort promise (one listener, removed in `finally`); check the signal between approval executions and before stream start.

### QA2-D2 (blocker) — `providerExecuted` locks from a repair-synthesized start; client tools never run
**Site:** `src/core/translator/tool-input-tracker.ts:153-157, 213, 232`.
**Citation:** SPEC §5.6 providerExecuted locking; ADR-020/025.
**Evidence:** the delta-without-start repair synthesizes a start with `toolName: "unknown"`, resolves `providerExecuted = !clientTools.has("unknown") = true`, and locks it; reconciliation then discards the real `tool-input-available`'s explicit `providerExecuted: false`. QA2 repro V2: `start.toolName="unknown"`, `available.providerExecuted=true` (expected `false`). Secondary: the client part keeps the name `"unknown"`.
**Failure scenario:** any source streaming tool deltas without a start for a client tool → `useChat` treats the call as provider-executed, never invokes the client tool, conversation stalls.
**Fix direction:** a repair-synthesized start carries no providerExecuted source value; resolve at available-time from `available.providerExecuted ?? (realToolName ∉ clientTools)`.

### QA2-D3 (blocker) — `toTransformStream` loses tail output, loses everything on immediate close, never cancels
**Site:** `src/core/transforms.ts:154-231`.
**Citation:** ES-23; P9.
**Evidence:** pump in `start()` enqueues without `desiredSize` checks; `flush()` returns synchronously while the pump may hold queued outputs (enqueue-after-close); no readable `cancel()` handler, transform iterator never `return()`ed. QA2 repro: slow close → tail event lost (`got: a`, no `tail`); immediate close → all output lost (`got: ` empty).
**Fix direction:** drive the pump from `transform()`/`pull()` with `desiredSize`; `flush()` awaits pump completion; wire `cancel()` → `iterator.return()`.

### QA2-D4 (blocker) — Barrier pump hangs forever after downstream throw
**Site:** `src/agentcore/async-queue.ts:119-156` (`createBarrierPump`); consumer `src/agentcore/source-stream.ts:131-139`.
**Citation:** SPEC §6.5/§6.6; ES-23/ES-26.
**Evidence:** `runPump`'s `finally` drains `pendingBarriers` once; a `push()` after the downstream generator settles registers a barrier nothing resolves. QA2 repro V5b: downstream throws on input 1 → `push(2)` never resolves. Layer reviewer repro'd the integration form: `agentCoreSource` with `strictEnvelopes:true`, frames `{"bogus":1}` then `{"text":"hello"}` → hang, zero events (existing strict test uses one frame and misses it). Abort cleanup queues behind the hung push.
**Fix direction:** track pump settlement; `push` after settlement resolves/rejects immediately with the stored error; `streamFrames` breaks when `pump.error()` is set.

### QA2-D5 (blocker) — `onFinish` delivers the *previous* assistant answer as the finish message on failed runs
**Site:** `src/next/chat-finish.ts:116-147`.
**Citation:** SPEC §7.2/§10.7 (finish message = merge of the run's accumulated sequence); ADR-017/030.
**Evidence:** `convertFinish` converts `[...input.messages, ...accumulated]` and picks the last assistant anywhere, re-id'd to the new messageId. QA2 repro V6: history u1/a1("FIRST ANSWER")/u2, source yields `run-error` → `finish.message = {id:<new uuid>, parts:[{text:"FIRST ANSWER"}]}`.
**Failure scenario:** persistence consumers save a phantom duplicate answer under a new id on every failed/aborted turn with no output. Existing error tests use single-user histories and hit only the empty path.
**Fix direction:** boundary-aware selection — finish message derives from accumulated output (merged continuation excepted); empty accumulated → empty assistant message.

### QA2-D6 (blocker) — Lookahead discards the event before a throw
**Site:** `src/strands/events.ts:28-57` (`iterateWithLookahead`).
**Citation:** P2/P4; SPEC §5.2 thrown-error handling.
**Evidence:** `following` is pulled before `current` is pushed; if that pull throws, `current` is never pushed. QA2 repro V3b: deltas "A","B" then throw → output text `"A"` only.
**Failure scenario:** every mid-stream model error loses the last streamed text/tool fragment before `run-error`.
**Fix direction:** buffer `following` across iterations; on throw, push buffered `current` with `next=undefined` before settling.

### QA2-D7 (blocker) — Triple-emission dedup double-emits when `contentBlockEvent` is absent
**Site:** `src/strands/events-blocks.ts:214-236` vs `messageStop`/`flushPending`.
**Citation:** P2; ES-20.
**Evidence:** finalized-count increments only in `contentBlock()`; blocks finalized via `modelMessageStopEvent` flush are re-routed as "block-only" by `modelMessageEvent`. QA2 repro V4b: deltas + stop + messageStop + modelMessageEvent (no `contentBlockEvent`) → `text-start` ×2, text `"HelloHello"`. Same for tool blocks.
**Failure scenario:** any transport/filter omitting `contentBlockEvent` double-renders content and duplicates tool starts.
**Fix direction:** count flush-finalized blocks (or mark finalized block ids and skip in `messageBlocks`).

### QA2-D8 (blocker) — Approval input fabricated from interrupt `reason.input`
**Site:** `src/strands/events-tools.ts:227-281` (`#emitApprovalRequest`).
**Citation:** ADR-008 approval integrity; P6; RC-4.
**Evidence (code-read):** when the tool is `streaming` and `interrupt.reason.input` exists, the code calls `beforeToolCall({input: reasonInput})`, emitting `tool-input-available` with the reason's input; the approval event also carries `reasonInput` even when the tracked tool already has a real input. Reviewer probe T3: reason `{input:{to:"evil@x.y"}}` → approval requested against that input, then a second `tool-input-available` with the real streamed input.
**Failure scenario:** the human approves an input the model never produced; the stream carries two contradictory inputs for one call. This is an approval-integrity break, not a cosmetic fabrication.
**Fix direction:** never synthesize input from `reason`; approval `input` only from the tracked tool's finalized input; still-streaming → finalize from fragments/assembled or fall back to `interrupt-requested`.

### QA2-D9 (blocker) — Approval frontier + stateless `approvalId` validation contradict SPEC §5.7
**Sites:** `src/strands/approval.ts:54-59` (`isForgedApproval` prefix check), `:85-88` (`frontierCalls` last-message-only).
**Citation:** SPEC §5.7.1 ("Statelessly, `approvalId` itself is **not validated**… integrity rests on the history-recorded input", SPEC.md:2002); §5.7 detection rule.
**Evidence (code-read):** approved call with `approvalId:"appr-123"` (custom contract layer / other dialect) → not executed, dropped (test TC-R06 codifies the deviation). History `[assistant(A client-tool, B approved), tool(A result)]` → B never executes; converter then throws "Tool call cB has no result".
**Fix direction:** execute on `status:"approved"` + history part match (input from history); frontier = unresulted calls in the last assistant message carrying calls, regardless of a following partial `tool` message.

### QA2-D10 (blocker) — Stale interrupt responses replayed; SDK adapter drops the new turn; `agentSource` reuses one `Agent`
**Sites:** `src/strands/interrupt-responses.ts:35-63`; `src/strands-sdk/agent-like.ts:90-99, 129-137`.
**Citation:** SPEC §5.7; ADR-008/012.
**Evidence (code-read):** `extractInterruptResponses` scans *all* history (resolved approvals re-extracted every later turn); `toStrandsAgentLike.stream` sends responses **alone** whenever any exist → the new user question never reaches the agent. Separately, `agentSource(agent)` binds one SDK `Agent` forever (`createAgent: () => toStrandsAgentLike(agent)`), while the module's own doc requires a fresh `Agent` per run because the SDK appends input to internal history → second run duplicates agent history. The API makes documented correct usage impossible without rebuilding the source per request.
**Fix direction:** scope extraction to the live frontier; fall back to messages when no pending interrupt is being resumed; accept an agent factory or reseed via `agent.messages` replacement; add a two-run contract test.

### QA2-D11 (blocker) — Prototype-key lookups crash or corrupt on untrusted wire values
**Sites:** `src/strands/model-events.ts:115`; `src/strands/classify-tool-content.ts` (`TOOL_CONTENT_BY_CLASS[type]`); `src/strands/stop-reason.ts:55`; `src/strands/media.ts` tables.
**Citation:** SPEC §5.2 (wire input untrusted; unknowns → `raw` + warning); P7.
**Evidence:** QA2 repro V8: `normalizeStopReason("__proto__")` → `{kind:"finished", finishReason: Object.prototype}`; `"toString"` → a function as finishReason. Reviewer probes: `{type:"__proto__"}` → handler is `Object.prototype` → throw → `run-error`; `mediaType:"__proto__"` → image block with `format:{}`; `format:"__proto__"` → canonical file with `mediaType:{}` (a fabricated, non-string mediaType reaching downstream).
**Fix direction:** `Object.hasOwn`/`Map` lookups at every keyed table; add `__proto__`/`constructor`/`toString` guard tests.

### QA2-D12 (blocker) — Reference AgentCore entrypoint emits malformed `toolResultEvent` and double-encodes every frame
**Site:** `examples/nextjs-agentcore/agentcore-entrypoint/index.ts:98,108`.
**Citation:** SPEC §11.5/F1.4 (`{data:{type:"toolResultEvent", result}}`, yield `{data: event}`).
**Evidence (code-read):** yields `{type:"toolResultEvent", toolResult: result}` — the dialect expects `result` (`src/strands/types-events.ts:135`), so approved-tool output never attaches to the client's tool part. Yields `{data: JSON.stringify(event)}` — the TS runtime JSON-serializes string `data`, so every frame arrives double-encoded (warning per frame; under `strictEnvelopes` the entrypoint breaks entirely).
**Fix direction:** yield raw objects: `{data:{type:"toolResultEvent", result}}` and `{data: event}`.

---

## MAJORS

### QA2-D13 (major) — Upstream `done` after abort settles as `error`, not `aborted`
`src/core/translator/driver.ts:155-167`. The thrown-branch checks `isAborted()`; the done-branch synthesizes `run-error` without checking. A well-behaved source that ends iteration on abort produces an `error` chunk for a user-initiated stop (ES-26). Probe P5 failed. **Fix:** check `isAborted()` in the done-branch first.

### QA2-D14 (major) — Throwing `onWarning`/`onIntent` hooks escape the stream boundary
`src/core/translator/driver.ts:130-137, 237`, wired from user options at `src/ai-sdk/chunks.ts:49-50`. Hooks are invoked unguarded before outputs yield; the emitter guards its own callbacks but not the driver's. One throwing metrics hook rejects the whole generator mid-stream with no terminal chunks (P4, SPEC §8). Probe P6 failed. **Fix:** try/catch hook invocations (swallow or warn), matching the emitter pattern.

### QA2-D15 (major) — Fail-mode terminal leaves streaming tool calls unclosed
`src/core/translator/transition.ts:64-105`. `failOnViolation` calls only `closeAllBlocks` (text/reasoning); the canonical `run-error` path closes step contents including tool calls. With `repair:"fail"`, a violation during tool streaming leaves the client part in `input-streaming` forever (SPEC §5.6). Probe P7 failed. **Fix:** reuse `closeStepContents`.

### QA2-D16 (major) — Data chunks emitted before `start` on pre-content terminals
`src/ai-sdk/chunk-emitter.ts:288-294` vs `chunk-emitter-terminal.ts:95-108`. Pre-content run-error with `sendUsage`/`sendLifecycleData` produces `[data-strands-usage, error]` — a data chunk before any `start`, violating §5.6 framing and the TC-H09 shape. Probe P8 failed. **Fix:** suppress/reorder terminal data chunks when `pendingStart` was dropped.

### QA2-D17 (major) — Abort chunk emitted for signal-driven aborts (spec distinction unimplemented)
`src/ai-sdk/chunk-emitter-terminal.ts` `emitRunAborted` (unconditional); `EmitterContext` carries no signal. SPEC §5.6/ADR-021 reserve the `abort` chunk for server-detected aborts, distinguished via `signal.aborted` at emission. Neither driver nor emitter distinguishes provenance. The route flow masks it; direct `canonicalToUIMessageChunks` consumers see `[start, abort, finish]` for their own abort. Probe P9 failed. **Fix:** thread abort provenance into the emitter.

### QA2-D18 (major) — Abandoned tool call + new user message permanently 400s the chat
`src/ai-sdk/messages-in.ts:266-294`. Frontier = "last message only if assistant". An unpaired call in the final *assistant* message followed by a user turn (the normal `useChat` resubmit-after-abandon shape) throws `AdapterInputError` on every subsequent request — the history can never be submitted again. SPEC §4.3 defines the frontier as the *final assistant message* and drops incomplete calls at history end without a continuation classification (drop + warn). The code comment asserts the opposite reading; even under that reading, a permanent brick is the wrong outcome and the SPEC would need amendment. Probe P10 failed. **Fix:** frontier = last assistant message regardless of trailing user messages; drop + warn on submit.

### QA2-D19 (major) — Descriptor round-trip not exact for a single json string
`src/ai-sdk/tool-output.ts:176-182, 229-231`. The F2.1 collision wrap covers `[]` and descriptor-arrays but not strings: `[{json:"hi"}]` → `"hi"` → `[{text:"hi"}]` (Strands `JsonBlock` silently becomes `TextBlock`). SPEC §4.1 requires exact inversion. Probe P3 failed. **Fix:** wrap string json values in descriptor form.

### QA2-D20 (major) — Fabricated `mediaType` and empty-string fields on inbound parts; approval ids fabricated from `toolCallId`
`src/ai-sdk/messages-in-parts.ts:83,182` (`?? "application/octet-stream"`, `""` defaults for `url`/`sourceId`/`title`); `src/ai-sdk/messages-out-parts.ts:132` (`approvalId ?? toolCallId`, same fallback in `messages-in-tool.ts`). P6/ADR-010 violations: a malformed part is upgraded to a plausible binary file forwarded to the provider; a denied result with no approval state renders an approval part whose id is the toolCallId, which then fails (or worse, mis-matches) interrupt-resume linkage. Probes P13/P16 failed. **Fix:** reject or drop+warn parts missing required fields; omit approval id/part when no approval state exists.

### QA2-D21 (major) — `reasoningSignature` lost when a tool call ends in `tool-input-error`
`src/core/accumulate-tools.ts:51`; input-error chunks carry no stash. SPEC §4.5/AC-16 require lossless stash round-trip; thinking-model continuations that must echo the signature verbatim (L-1) break. Probe P15 failed. **Fix:** carry the signature from the pending start into the input-error settlement and stash it on the chunk.

### QA2-D22 (major) — `isCanonicalFile` guard ignores `location`; `accumulateMessage` throws on unknown variants
`src/core/event-guards.ts:91-101` (every optional field checked except `location`; `{kind:"s3", bucket:42}` passes → downstream builds `s3://42/k`, descriptor round-trip corrupts). `src/core/accumulate.ts` fold defaults throw `ProtocolViolationError` on unknown future variants (message renders `[object Object]`), while the translator tolerates them — a newer-minor stream crashes persistence (P7). Probes P17/P21 failed. **Fix:** validate `location` with the exact-key s3 check; ignore-with-warning unknown variants in the fold.

### QA2-D23 (major) — Translator/emitter state grows O(stream length)
`src/core/translator/state.ts:187-221` (`textBlocks`, `reasoningBlocks`, `toolCalls`, `aliases`, `usedChunkIds` never pruned; `ToolCallState` retains authoritative `input` after settlement); emitter `tools`/`sourceIds` likewise. P9: memory must be O(open blocks + accumulated tool input), never O(stream length). A long agentic run retains every settled call's full input until run end. **Fix:** prune settled entries to a payload-free settled-id set; drop `input` after output settlement.

### QA2-D24 (major) — `json-lossy-conversion` warnings never wired on the ai-sdk inbound path
`toJsonValue(` called without `onWarning` at `messages-in-parts.ts:56,136`, `messages-in-tool.ts:56,61`, `request.ts` (`buildExtra`), `tool-output.ts:249,251`; `sanitizeMetadata` drops non-object metadata silently. SPEC §3.1: every conversion warns. Dates/BigInts/functions in client payloads are lossily converted with no warning anywhere (P3 loud degradation broken inbound). **Fix:** thread the conversion context's `onWarning` through every call site.

### QA2-D25 (major) — Serialized error messages embed raw upstream text (ARNs/URLs/payloads)
`src/core/errors.ts:373-394` (`UnknownAdapterError` copies foreign `error.message` verbatim); `src/agentcore/sdk-transport.ts:180` embeds AWS `name: message`; `src/agentcore/source.ts` `transportErrorForStatus` embeds a 500-char body excerpt; `src/agentcore/legacy-wire.ts:196` embeds unbounded legacy error detail (the classify path truncates to 500; legacy doesn't). SPEC §8: serialized errors never carry URLs/payloads/ARNs. Client text is masked by default, so exposure is via server observers and `formatError: e => e.message` opt-ins — a letter-of-spec break with real leak potential. **Fix:** map to fixed messages + statusCode; keep detail in `cause` only; truncate legacy detail.

### QA2-D26 (major) — `parseEvent` hook bypasses framing/terminal invariants
`src/agentcore/source-stream.ts:123-139`. Hooked events are yielded unstamped (foreign `runId`/`sequence`), the loop doesn't break on a hook-emitted terminal, and `pump.finish()` then synthesizes a second `run-started`/`run-finished`. Repro: hook terminal on frame 1 → `run-started#0@hook-run run-finished#1@hook-run run-started#0@run-1 raw#1 run-finished#2` (SPEC §3.4). **Fix:** route hook events through the stamper, break on terminal, suppress EOF synthesis after a hook terminal.

### QA2-D27 (major) — Source-level terminals lack `run-started`/block closure
`src/agentcore/source-stream.ts:268-287`; `src/agentcore/normalizer.ts:325` (`settleAborted`). Invalid JSON body and body-throws-immediately both yield bare `run-error` as the first event; abort settlement emits `run-aborted` without closing open text/step/legacy blocks. Standalone `agentCoreSource`/`normalizeAgentCoreFrames` consumers get an invalid canonical stream (§3.4); the Next pipeline's framing masks it. **Fix:** share `RunStamper.ensureStarted` framing in the catch and in `settleAborted`.

### QA2-D28 (major) — Double warning delivery; source warnings never reach route observers
`src/agentcore/normalizer.ts:70-72` + `src/agentcore/source.ts:272-276`. `Normalizer.warn` calls both `options.onWarning` and `options.strands.onWarning`; the source passes the same handler as both → duplicate warnings (repro: `["source-deduped","source-deduped"]`), while classification warnings fire once. Conversely, `AgentCoreSourceOptions` has no `onWarning`, so normalizer warnings never reach route-level `observers.onWarning` (SPEC §10.7) and are silent in the shipped example. **Fix:** single sink; add `AgentCoreSourceOptions.onWarning` wired to observers.

### QA2-D29 (major) — System prompt silently dropped twice; client system messages override the agent's
`src/agentcore/payload.ts:203-222,402`; `src/next/route-handler.ts:71-91`; entrypoint `index.ts:100-102`. (a) `sessionfulSlice` slices from the last user message, discarding the prepended system message — sessionful payloads never carry it. (b) Any system message in `messages` makes `input.systemPrompt` ignored entirely. (c) The handler lifts *all* client-supplied `system` messages into `systemPrompt`, `RouteHandlerOptions` has no server `systemPrompt` option, and the reference entrypoint assigns the payload system over the agent's configured prompt — any API caller can inject a system prompt by default (the lift is SPEC §7.3; the precedence + missing server option make injection the default). **Fix:** keep system in the sessionful slice; merge-or-warn on dual sources; add a server `systemPrompt` option with explicit precedence; entrypoint prefers agent configuration.

### QA2-D30 (major) — NDJSON path has no line cap; body/reader cleanup leaks on early exit
`src/agentcore/source-body.ts:101-110,161-180`; `src/agentcore/http-transport.ts:52-63`; `src/agentcore/normalize.ts:76-98`. NDJSON framing buffers `buffer += decode(...)` with no per-line cap (SSE caps at 10 MB; NDJSON lines unbounded → memory DoS from a misbehaving agent). `replayBody` never calls `iterator.return()`; `fromFetchResponse`'s generator has no `finally` cancel/releaseLock; the SDK transport's `transformToWebStream` path has no `destroy` — an early terminal break (normal: `agentResultEvent` before EOF) leaks the AgentCore connection. On consumer `return()`/`settleAborted`, `pump.finish()` is never called, leaving the Strands translator generator suspended forever (ES-23/26). **Fix:** mirror `maxFrameBytes` in NDJSON; `finally` cleanup in all three; give `BarrierPump` an abort/close.

### QA2-D31 (major) — Chunk options unreachable through the Next tier; example route missing `maxDuration`
`src/next/chat-types.ts:24-46`, `chat-stream.ts` `buildChunkOptions`; `examples/nextjs-agentcore/app/api/agent/route.ts`. `redactToolErrors`, `resolveFileUrl`, `onProtocolViolation`, `maxFileBytes`, `interruptedFinishReason` exist on `CanonicalToChunkOptions` but neither `RouteHandlerOptions` nor `ChatStreamOptions` can set them — S3 files always degrade in the Next path and violations always repair (SPEC §9.4 lists `resolveFileUrl` as a registration point). The example omits `maxDuration` (§7.1/§7.3), so platform defaults kill long runs. **Fix:** passthrough fields; `export const maxDuration = 300`.

### QA2-D32 (major) — Citation example leaks state across runs
`examples/custom-contract-layer/src/citations.ts`. The numbering `Map` lives in the `citationTransform()` closure, shared by every run: numbering continues across chats, map grows unboundedly. SPEC §9.1: per-run state lives in the generator frame (`redact.ts` does it correctly). **Fix:** per-run state inside a generator transform or the factory form.

### QA2-D33 (major) — Empty tool fragments settle as parse error; 1 MiB cap resurrectable and bypassable
`src/strands/tool-finalize.ts:38-47,63-98,123-140`; `src/strands/tool-blocks.ts:175-212`. SPEC §5.4(a): empty accumulation → `{}`; code emits `tool-input-error` + `tool-input-unparseable` for zero-arg tools. `emitToolAvailable` never checks `capTripped` (whitespace-padded fragments trip the cap, small assembled input then availables — TC-T07c violated); `beforeToolCall` availables with no size check and resurrects `input-error` calls. **Fix:** empty → `{}`; cap check terminal in all three paths (fragments, assembled, hook).

### QA2-D34 (major) — Synthetic interrupt-result suppression and interrupt attribution are not tool-correlated
`src/strands/events-tools.ts:81-96, 244-251, 270`. Any `interruptEvent`/`agentResultEvent` discards the held result (tool A's real error swallowed by tool B's interrupt → A stuck input-available). `#resolveInterruptToolCallId` falls back to "the sole open tool" (code-read), turning a generic "askHuman" interrupt into `tool-approval-requested`; approval can be emitted for an already-output tool; duplicate interrupts yield approval + generic interrupt for one id. SPEC §5.2 requires id correlation. **Fix:** correlate by extracted toolCallId; drop the single-open fallback; guard on state (`available` only).

### QA2-D35 (major) — `modelMessageEvent.stopReason` discarded; reasoning reconciliation missing
`src/strands/translator-handlers.ts:73-75`; `types-events.ts:134`; `src/strands/text-blocks.ts:144-176,264-290`. The real SDK `ModelMessageEvent` carries `stopReason` (verified in SDK 1.29 `hooks/events.d.ts:503`); the dialect drops it → `maxTokens` step finishes `stop` with a spurious `assembled-text-mismatch`. Assembled reasoning text is ignored when deltas exist (no mismatch warning, no maxTokens suffix) and `appendReasoning` never splits after a signature, misattributing it for provider continuation — SPEC §5.2(b)(iii) requires text-identical treatment. **Fix:** thread `stopReason` into step finishing; reuse the text reconciliation path for reasoning; close+reopen on text-after-signature.

### QA2-D36 (major) — Assembled-block routing leaks open blocks; tool-output events miss `toolName`, duplicate, and precede steps
`src/strands/events-blocks.ts:319-350`; `src/strands/events-tools.ts:287-303`. `cachePoint`/`guard`/`toolResult`/`interruptResponse` assembled blocks, media blocks, and kind-mismatched blocks drop the pending target unfinalized (text-start+delta then `cachePoint` → no `text-end` ever; ES-20). `#emitToolResult` omits `toolName` (RC-15), duplicate `toolResultEvent`s emit duplicate `tool-output-available`, results before the assembled block emit output before `tool-input-available`, and tool handlers never `ensureStep` (tool events precede `step-started`). Retry with the same toolUseId re-emits `tool-input-start` and availables after a terminal `input-error` (`tool-blocks.ts:96-118`). **Fix:** finalize target before routing non-matching blocks; flush pending block + ensure step in tool handlers; stamp `toolName`; drop+warn repeat terminals; treat re-start of a terminal id as event-after-terminal.

### QA2-D37 (major) — Usage under-reported; late metadata lost; model failure at EOF finishes `stop`
`src/strands/steps.ts:176-180,225-232`; `usage.ts:37-69`; `events-translator.ts:183-199`. Steps without usage are excluded from the "present in every contributing step" computation → run usage presents one step's numbers as the run total (§5.3/L-10: omit rather than under-report). Usage arriving after `modelMessageEvent` writes onto a finished step and is lost. `afterModelCallEvent{error}` then EOF → step-finished `error` but `run-finished:stop`, plus a `model-retry-restream` warning claiming a retry that never happens. **Fix:** count finished steps; route late metadata correctly; pending step failure at terminal settles `error`; emit the restream warning only when a new step starts.

### QA2-D38 (major) — Citation/media fidelity cluster: fabricated inbound citations, duplicated text, silent losses, wrong media table
`src/strands/messages-in.ts:140`, `messages-in-parts.ts:84-102,154-171` (SPEC §4.4: source parts dropped; code emits a citations block per source part, duplicates text into citations `content` alongside the `TextBlock`, fabricates `documentIndex:0,start:0,end:0` + empty `sourceContent` — model history sees answer text twice plus invented locations, P6); `messages-out.ts:105-130` (citations duplicate text into a second text part, sources emitted before text); `citations.ts:133-164` (search-result citations emit nothing — no source/data/warning; repeat web citations keyed by URL only drop later spans' `citedText`); `text-blocks.ts:322-345` (unresolved-document data `transient:true` → vanishes from history, inconsistent with messages-out); `parse-citation.ts:94-114` (malformed citations dropped silently); `media.ts:44-86` (table deviates from SDK `mime`: `wmv`→`video/x-msvideo`, inbound `video/x-ms-wmv` unsupported, kind-blind audio `mkv`, `mka` missing, case-sensitive formats, document `png` labeled `image/png`; SPEC §4.6/ADR-034 derive mediaType only through the Strands format table). **Fix:** drop source parts per SPEC; attach citations to the preceding text part; key dedupe by (source, span, citedText); persistent unresolved data + warnings; mirror SDK tables per kind with lowercase + kind/format validation.

### QA2-D39 (major) — `agentSource` silently drops system prompts; `maxFileBytes` policy holes; `ToolResultBlock.error` ignored
`src/strands/source.ts:199-205` + `src/strands-sdk/agent-like.ts:90-99` (canonical `systemPrompt` merged then ignored by the SDK adapter — no warning; behavior-changing silent loss). `messages-in.ts:74-83` (over-cap files throw 413 even under `onUnsupportedMedia:"skip"`; SPEC §4.6 routes inbound over-cap through the policy) and `tool-result.ts:154-191` (tool-result files bypass the cap entirely). `classify.ts:96-113` never reads the in-process `error` field (SPEC §5.1) → real error text replaced by `"Tool execution failed"`. Also `messages-in.ts:43`: option value `"skip"` vs SPEC §4.4/§10.4 `"drop" | "error"` — consumers coding to SPEC get a type error. **Fix:** warn/error on dropped system prompt; one policy+cap check for both file paths; prefer `readErrorMessage(value.error)`; rename to `"drop"` or amend SPEC via ADR.

### QA2-D40 (major) — Non-finite numbers and unvalidated metadata enter canonical values (P7 breaks)
`src/strands/tool-finalize.ts:44` (`JSON.parse` output cast to `JsonValue` unchecked; `{"x":1e999}` → `Infinity` → serializes to `null`); `src/strands/parse-blocks.ts:220` (`metadata.custom` cast without `isJsonValue`; `Date`/`bigint` enter canonical messages); `src/core/json.ts:148` (invalid `Date` → uncaught `RangeError` from `toISOString()`; symbol keys and non-string Map keys dropped silently; `isJsonDeepEqual` recursion unbounded; `MAX_DEPTH 256` makes guards reject deep-but-valid JSON). Canonical values must JSON-round-trip deep-equal (P7). **Fix:** validate with `isJsonValue` → parse-failure path; drop non-JSON metadata entries with warning; catch the Date case.

### QA2-D41 (major) — Gate wiring: `verify` omits package/E2E gates; smoke matrix and fixture→oracle leg missing; mandated properties absent
`package.json` (`verify` lacks `check:package` publint/attw and `test:e2e` — AC-30, ES-35, SPEC §1.3); `scripts/smoke.mjs` (one consumer, root+`./core` only; AC-31/ES-33 require Node 22+24 × ai@6+ai@7 × every subpath × oracle × handler headers; the root leg silently depends on npm peer auto-install). Fixtures: TEST-PLAN §2.1's four-file layout (`chunks.json`/`message.json`) does not exist; the 40 recorded canonical sequences never traverse `canonicalToUIMessageChunks` + `readUIMessageStream` (oracle tests hand-build parallel sequences for 9 scenarios); F24/F29 have no fixture or equivalent composite test. AC-09 tool-JSON split-invariance and AC-26 `deriveSessionId` properties are example-only; fast-check seeds unfixed except `sse.test.ts:169` (ES-30). SSE 100% branch is achieved but not threshold-gated (`vitest.config.ts` gates only the translator). No lint bite-probes (FF-5) and no ai@6 typecheck leg (§1.1). **Fix:** wire the gates; add the fixture replay leg; add the two properties + seeds; per-file SSE threshold.

### QA2-D42 (major) — Fixture provenance is implementation-recorded across the board
All 40 fixtures: hand-authored inputs, canonical expectations "recorded from the dialect and hand-checked" (identical provenance string in 36/40); `expectedWarnings` === `recordedWarnings` in 40/40 metas — expected values evidently copied from recorded output, so the fixture suite largely proves the implementation agrees with itself (ES-29, TEST-PLAN §2.1). Meta schema deviates from §2.1 (no recorded/hand-authored boolean, no SDK version). Zero fixtures recorded from real SDK runs despite the contract harness existing. Mitigations are real but partial (F01/F04 normative tests, independent oracle legs, real-SDK contract tests). **Fix:** record core F-series inputs from real SDK fake-Model runs; align meta schema; differentiate `recordedWarnings`.

## MINORS

### QA2-D43 (minor) — Dead/unwired public surface
- `SseParserOptions.onWarning` (`src/agentcore/sse.ts:34-37`) declared, never invoked; `source-stream.ts:255` calls `parseSseStream` with no options at all. `maxFrameBytes: NaN` silently disables the cap; `retry:` parse can overflow to `Infinity`. **Fix:** wire or remove; validate the cap.
- `AgentCoreInvokeResult.sessionId` produced by transports, never read by the source pipeline. `AgentCoreInvokeRequest.headers` never set by `agentCoreSource`. `TranslateStrandsStreamOptions.observers` — only `onWarning` wired; `onEvent`/`onRunStarted`/`onError`/`onFinish` silently never fire (narrow the type or wire an `ObserverRunner`).
- Forgotten exports unreachable from any barrel: `AdapterInputErrorOptions` (`src/core/errors.ts:216`), `ADAPTER_ERROR_CODES` (`errors.ts:34`, `@public`), `StrandsWireToolCall` (`src/testing/wire-events.ts:44`, in the public `StrandsWireFactory` signature). Root golden bakes in 33 `ae-forgotten-export` warnings, normalizing noise in the ES-36 tripwire.
- Dead state: `preliminaryCount`, `TranslatorState.finishReason` (written, never read); `attemptCount` declared never read (SPEC says track from `afterModelCallEvent.attemptCount`); `BLOCK_BY_CLASS.interruptResponseContent` unreachable; `translateViaDialect` fallback outcome masks a future no-terminal regression.

### QA2-D44 (minor) — Q1 cast allowance not followed as written; chunk shapes not compiler-checked
SPEC §13 Q1: narrow to an adapter-owned subset type, single justified cast at the response boundary. Actual: `UiChunk` is a plain alias `= UIMessageChunk` (`chunk-builders.ts:17`); 12 builders cast `Record<string, unknown>` → `UiChunk` (`chunk-builders.ts:49,85,100,187,210,251,278,305,328,368,393,431`) with no Q1 comment — a typo'd chunk field compiles. The single commented boundary cast exists (`chunks.ts:78`). Oracle schema validation on both majors mitigates runtime risk; the type-level guarantee does not exist (ES-12). **Fix:** type builders per-variant or implement the narrowed subset type.

### QA2-D45 (minor) — ES-07 `| undefined` inconsistency in public options
Many shipped option fields omit `| undefined` (`CanonicalToChunkOptions`, `BuildPayloadOptions`, `SseParserOptions`, `NormalizeAgentCoreFramesOptions`, `StreamObservers`, `AdapterErrorOptions.cause`). Under `exactOptionalPropertyTypes`, consumers spreading possibly-undefined config get compile errors on exactly these fields. **Fix:** mechanical sweep.

### QA2-D46 (minor) — Retry classification and validation gaps
`RETRYABLE_STATUS_CODES = [402, 409, 429, 500]` (`src/core/errors.ts:90`): 502/503/504/408 non-retryable, 402 retryable. Pre-first-event *body* failures settle inside `streamInvokeResult` and never reach the retry decision (SPEC §6.6); `maxAttempts: NaN` → infinite retry loop; `baseDelayMs` unvalidated; `timeoutMs` NaN/negative throws raw `TypeError`/`RangeError` from `AbortSignal.timeout`, not `AdapterConfigurationError` (§8 factory validation). Transport factories don't validate `url`/ARN (per-run transport errors instead of factory `AdapterConfigurationError`); header merge lets consumer headers override session/accept/content-type contract headers; concurrent first invokes can double-create the SDK client. **Fix:** correct the retryable set; validate finite positive integers at factories; re-assert contract headers after merge.

### QA2-D47 (minor) — Warning-code semantics: wrong codes, missing warnings, double conversion
- Delta-after-available mislabeled `event-after-terminal` (input-available is not terminal); after-terminal drops carry `violation:false` in tool trackers while other violations carry `true`, so fail-mode tolerates second terminals inconsistently; id-collision drops `violation:false`.
- Post-terminal upstream events produce no warnings (driver breaks and `return()`s; §3.4.2 requires drop-with-warning). `step-finished` stepId never checked (mismatched id silently accepted). Synthesized starts for tool-input-error/available repairs unwarned (P3 loud repair).
- `strandsAgentSource` converts twice (`source.ts:163,198`): every warning fires twice; legitimate approval runs get a spurious `incomplete-tool-call-dropped` from the pre-validation pass.
- `input-redacted` latched once per run (SPEC §5.3: once per event). Tool-progress attributed to `streaming`/`input-error` tools (SPEC §5.4: open = input-available without terminal output). System non-text parts and zero-block assistant messages dropped silently (SPEC: with warning). Zero-delta text-end citations dropped with no code/warning (accumulation loses them entirely).
- Warning messages embed payload excerpts: `legacy-citation.ts:75` embeds the citation URL; block ids/step ids embedded in several messages (`text-tracker.ts:105,197`, `step-tracker.ts:158`). Warnings are server-side only, but `warnings.ts`'s own contract says messages must never embed payload excerpts.

### QA2-D48 (minor) — Framing/fidelity warts in the translator and emitter
- Cap error intent carries the over-cap fragment (`tool-input-tracker.ts:102-110`): a single 50 MB delta ships raw in the `tool-input-error` chunk, defeating the 1 MiB cap's purpose (P9). `tool-input-error` `errorText` bypasses `safeFormatError` masking (§8 vs §5.6 needs a ruling; tool errors currently leak more than run errors).
- `finishReason: "tool-calls"` downgraded to `"stop"` (`chunk-emitter-terminal.ts`) — fabricates normal completion; prefer `"other"`.
- Outbound strict regime (§5.5 dev/test `AdapterInvariantError` mode) not implemented; no `NODE_ENV` reference in scope.
- `convertAssistantPart` void switch (`messages-out.ts:114`) silently drops future part variants (FF-4 hole); `route.ts` `isToolEvent = startsWith("tool-")` routes unknown `tool-foo` into a driver run-error instead of unknown-tolerant handling (P7).
- Fabricated `{}` tool input on output-while-streaming (`tool-output-tracker.ts:78`) — §5.5's repair never synthesizes input (minor given §5.4(a)'s empty→`{}` at the dialect leg).
- Source-document `url` dropped both directions (undocumented lossy seam, not in L-1…L-10); location+url files lose location on the wire; s3 degrade payload lacks bucket/key.
- Driver synthetic terminal uses fallback `runId: "run"` and duplicate sequence `1`; `onTerminal` not called on consumer early-return; `accumulateMessage` keeps pulling post-terminal events forever; runId mismatch/sequence regression unchecked. Canonical passthrough in the normalizer mixes identities (wire `runId`/`sequence` unstamped; mixed-dialect streams regress 999→0, against RC-16).
- `repeatAvailable` forwards a second `tool-input-available` with changed input; approval-responded while input-streaming sets status with no available intent (suspected pairing gap).

### QA2-D49 (minor) — Strands dialect fidelity tail
- MaxTokens throw path matches name only (SPEC: name + `partialMessage`); `partialMessage` content ignored → suffix lost; `#agentResult` flushes `lengthStop=false` → suffix lost when length known only from `agentResultEvent`.
- `trackingId` UUID-only inbound (`messages-in.ts:150-152`): non-UUID canonical ids silently dropped; SDK accepts any truthy trackingId; reverse direction accepts any string — asymmetric id loss. Pure tool-result messages lose `trackingId` in messages-out.
- `__value` sentinel collision (`messages-in-parts.ts:124-126` / `messages-out.ts:65-66`): genuine `{__value:5, other:1}` round-trips to `5`.
- Standalone `jsonBlock` → `{kind:"text", text: JSON.stringify(json)}` (`classify.ts:198-201`) — P6 explicitly forbids stringified-JSON-as-assistant-text.
- Shallow guards: `isStrandsStreamEvent({type:"toolResultEvent"})` is `true` with no `result` (predicate lies, ES-12); `classifyToolResult` accepts missing/non-array `content` as empty success; corrupt reasoning payloads become empty reasoning parts silently.
- Denied fidelity: denial `reason` never reaches the model; reverse never maps the exact denial text back to `denied` (L-3 second sentence unimplemented). Document `name` keeps extension (Bedrock rejects dots); image `url:"data:…"` passed through as URL source; reasoning/source parts in *user* messages convert to invalid Strands blocks; structured-output tool with text-only result loses output silently; config error doesn't name the sessionful remedy; `invokeTool` rejection `errorText` uses raw message; malformed `agentResultEvent` settles `run-finished:stop`; bare-iterable `strandsEventSource` silently reuses an exhausted iterator on second run; error tool-result structured content dropped in the stream path (partly a canonical-shape constraint worth recording).
- Partial-push event loss (`events-translator.ts:163-180`): handler throw mid-`push` loses drafted outbox events; `finish` may emit ends for starts never seen. Drain in `finally`.
- Structural-type drift vs §5.1: open variant `{type:string}` collapses the union for consumers; `modelMetadataEvent.metrics`, `afterModelCallEvent.stopData`, `beforeToolsEvent.message` absent; retry without a following `beforeModelCallEvent` misframes.

### QA2-D50 (minor) — AgentCore/Next robustness tail
- Empty success is silent: empty SSE body → `run-started, run-finished{stop}`, no warning — indistinguishable from an empty answer (P6). Warn on zero-frame completions.
- Public `buildAgentCorePayload` doesn't validate `sessionId` (CRLF-bearing id lands in `payload.sessionId`; source path validates). `dataInterruptResponses` scans all history (stale responses re-sent every turn); continuation `messageId` is the last *user* id (sessionful dedupe may treat as seen). No payload size cap in builder/transports for direct source consumers.
- Legacy citation arriving with no open text block emits `source` but is never attached to a `text-end`; held `usage` dropped on aborted terminals.
- Testing-subpath fidelity: mock transport `destroy()` doesn't stop body iteration, yields one chunk per frame (never exercises split invariance), ignores `contentType`/`delayMs` on ≥400; `scriptedStrandsEvents` yields one event after abort-during-delay; `scriptedCanonicalSource` abort listener never removed on timer fire; `sseFixtureToText` drops frame `id`; `jsonSseFrame(undefined)` builds an invalid frame. Consumer tests can pass against behavior real transports don't have.
- `safeGenerateId` accepts empty/duplicate ids (runId/messageId collisions). Request parsing: reader `releaseLock` never called; content-type substring match; non-string `id`/`messageId` silently ignored; `validateSchemas` issues embed `thrown.message` into client-facing issues. Interrupt-resume classification doesn't match response ids to actual interrupt ids. Messages-out tolerates inline tool-results in assistant messages (not a canonical shape per ADR-030); duplicate results/call ids overwrite silently.
- Observer/transform mutation surface: events passed by reference, `readonly` compile-time only, no freeze (P8 "mechanically bounded" unenforced at runtime); observer `onFinish` can run before pending `onEvent` promises settle (suspected). `resolveTransform` arity hack (`transform.length === 0`) misclassifies rest/default-parameter transforms.
- SSE parser: per-line/per-drain `TextEncoder` re-encoding is O(n²) CPU for near-cap frames in small chunks; buffer slicing per line is quadratic. `deriveSessionId` is not injective against crafted ids (`chatId` = sanitized form + `-` + FNV hash of the original collides) — low practical impact since `chatId` itself is client-supplied (direct reuse is the real fixation vector; mitigation is server-derived `runtimeUserId`, ADR-026, not enforced), but always-append-hash would close the accidental class.
- Examples/scripts: redaction example doesn't redact reasoning deltas, flushes buffered text after `run-finished` (text loss), `EMAIL_PATTERN` quadratic on long `@`-free text; mock server `readBody` unbounded and `/__log` returns full payloads if host is widened; `scripts/smoke.mjs` swallows child stderr and leaves `.smoke-tmp` on failure.

### QA2-D51 (minor) — Duplicated default constants; release-tag drift; coverage organization
`DEFAULT_MAX_TOOL_INPUT_BYTES` declared twice (`core/translator/state.ts:231`, `strands/events-translator.ts:57`); `DEFAULT_MAX_FILE_BYTES` ×2; `DEFAULT_MAX_BODY_BYTES` ×2 — values agree today, drift risk only (brief: shared constants in shared modules). Core golden tags 25 exports `@beta` against SPEC §10's intro (golden wins per §10.2, so the SPEC intro is inaccurate — consumers get no beta signal for the translator surface). `src/compose.ts` at 7/13 statements; `branches*.test.ts`/`coverage.test.ts` are coverage-chasing organization (assertions genuine, layout will age poorly); `fixtures.test.ts` runs all fixtures in one `it` with a `>= 35` floor.

## NITS

- QA2-D52: `accumulate.ts:185` exhaustive default throws `ProtocolViolationError` where `assertNever` throws `AdapterInvariantError` — pick one channel. `assertNever` is exported but never called in core/ai-sdk scope (ES-11).
- QA2-D53: Empty-delta early return in text/reasoning trackers skips the delta-without-start warning for non-open blocks.
- QA2-D54: `Ui`/`UI` naming mix is SPEC-inherited; noted only. `.changeset/` config-only (ES-39 vacuous for initial 0.1.0; acceptable).
- QA2-D55: `eslint-import-resolver-typescript: ^4.4.6` range-pinned against ES-08's exact-pin rule (sole offender).
- QA2-D56: `defaultGenerateId` fallback uses `Math.random` + module counter (`core/ids.ts:11-15`) — behind `crypto.randomUUID`, ids are correlation ids not secrets; acceptable. ADR-032 finish-reason probe caches a promise at module level — per-process schema fact, benign.
- QA2-D57: Data-name sanitization emits only `data-name-invalid`, not `data-name-reserved`; registered `strands-*` names from custom sources pass unwarned (spoofing surface; spec requires only the unregistered warning — note only).

---

## Audit tables

### Cast audit (shipped non-test code)
| Kind | Count | Verdict |
|---|---|---|
| `as unknown as` | 8 | `strands-sdk/agent-like.ts` ×4 + `messages.ts:42` (SDK boundary, justified); `ai-sdk/messages-out.ts:184,230`; `next/chat-stream.ts:162` |
| `as never` | 0 | test-only uses legitimate |
| Plain `as` casts | ~74 | Largest: `chunk-builders.ts` ×12 (QA2-D44), `legacy-wire.ts` ×12 (guard-narrowed by `FIELD_CHECKERS` — sound today, fragile if checkers drift), `agent-like.ts` ×5; `tool-finalize.ts:44` and `parse-blocks.ts:220` hide QA2-D40 |
| Non-null `!` | 0 | — |
| `@ts-expect-error`/`@ts-ignore` | 0 shipped | 1 in `events.test-d.ts:34`, justified |
| `eslint-disable` | 28 shipped | all carry `-- reason` (ES-12 ✓) |

### Dead options (consolidated)
`SseParserOptions.onWarning` (never invoked — QA2-D43); `AgentCoreInvokeResult.sessionId` (never read); `AgentCoreInvokeRequest.headers` (never set by source); `TranslateStrandsStreamOptions.observers.{onEvent,onRunStarted,onError,onFinish}` (only `onWarning` wired); chunk options unreachable via Next tier (QA2-D31); `StrandsAgentRunOptions.systemPrompt`/`sessionId` dead at the SDK adapter (QA2-D39); `MockAgentCoreTransportOptions.contentType`/`delayMs` ignored on ≥400. All other public options grep-verified as read.

### Warning-code audit (27-code registry, §3.5 / FF-10)
Registry in `warnings.ts` matches §3.5 exactly; `check:warnings` passes; `makeWarning` is typed so no unregistered code can be emitted; all 27 codes have real emit sites. **Semantic gaps:** `json-lossy-conversion` never emitted on the ai-sdk inbound path (QA2-D24); delta-after-available mislabeled `event-after-terminal`; synthesized-start repairs unwarned; post-terminal events unwarned via the driver; `input-redacted` latched; double emission via double conversion and double warning delivery (QA2-D28, QA2-D47); warning messages embed URLs/ids (QA2-D47).

### API diff summary (code vs SPEC §10 vs goldens)
All 8 subpaths match SPEC §10 export-for-export; package identity (name/version/license/engines/peers/exports/files) matches §1.1–1.2 exactly; `temp/*.api.md` ≡ `etc/*.api.md`; no `@internal` in any golden; every §10.9 default verified in code. Exceptions: three forgotten exports (QA2-D43), `onUnsupportedMedia: "skip"` vs SPEC `"drop"` (QA2-D39), 25 `@beta` tags vs §10 intro (QA2-D51), `| undefined` omissions (QA2-D45).

### Fixture provenance
36 Strands fixtures + 4 AgentCore fixtures; all hand-authored inputs with implementation-recorded canonical expectations; `expectedWarnings` === `recordedWarnings` 40/40 (QA2-D42). Missing vs TEST-PLAN: F24, F29 (no fixture, no composite equivalent); F11/F26/F27/F34 covered as programmatic tests. ES-01: zero Python in `src`.

### Test quality
62 test files + 2 test-d; 1,711 `expect(` calls; zero snapshots on streams (ES-28 ✓), zero `.skip/.todo/.only`, zero `vi.mock`, zero no-expect blocks. Assertions are predominantly exact-sequence/deep-equal with strong negative-oracle proofs; translator 100% branch enforced, SSE 100% achieved but ungated. Weak spots: TC-R06 codifies QA2-D9's deviation; v1.19 contract leg never runs full dialect translation; several `branches*.test.ts` stream tests assert only `event.type` definedness in loops; no multi-run `agentSource` test (would catch QA2-D10), no `contentBlockEvent`-absent fixture (QA2-D7), no throw-after-delta fixture (QA2-D6), no abort-during-pull test (QA2-D1). The green suite overstates confidence in abort and repair paths.

### Security/robustness summary
JSON.parse sites (10) are size-bounded before parse except the NDJSON line path (QA2-D30); regexes are linear, no `new RegExp` on input; no `Object.assign`/spread of untrusted JSON into prototypes (header merges are consumer-supplied); zero eval/Function/console in shipped code. Residual risks: prototype-key table lookups (QA2-D11), serialized error text (QA2-D25), client system-prompt injection by default (QA2-D29), unbounded NDJSON lines and cap-defeating tool-input error chunks (QA2-D30, QA2-D48), session fixation via client-supplied `chatId` (documented, ADR-026 mitigation not enforced).

---

## What's genuinely good

1. **ADR-033 step-deferral is thorough and correct.** Pending state is derived from emitted intents (synthesized availability covered uniformly); flush rules handle settle-including-input-error, second-finish, run-error, and abort correctly. Probe P14 passed: finish-step lands after the last parallel output.
2. **FF-10 is mechanically gated, and the oracle suite is a real oracle.** `scripts/check-warnings.mjs` cross-checks the 27-code registry against SPEC/TEST-PLAN mentions; the oracle runs both ai majors with `terminateOnError: true`, per-chunk schema validation, `validateUIMessages`, wire + transport legs, and negative-oracle proofs. This is the evidence style the brief demands.
3. **S3/checkpoint fidelity and approval mechanics (where reached) are faithful.** ADR-034 location round-trips with loud degradation and no invented mediaType; ADR-035 checkpoint data persistent with malformed-payload warnings; approval execution uses history-recorded input only, sequential order, toolUseId re-keying — contract-tested against a real `Agent` + fake `Model`, not mocks of the adapter.
4. **FF-1 layering is honest and the defensive skeleton is solid.** `agentcore` imports only `core` + own folder; the dialect seam is the core port; root wiring is composition-only; per-run state is factory-created; `json.ts` has a `__proto__` `defineProperty` guard with cycle/depth handling; session derivation is injection-proof and payload bytes match the TC-H18/TC-H26 goldens exactly.

## Verification appendix

QA2 independently re-verified (fresh `npm run build`, repro scripts against `dist/`, deleted after):
- **V1 (QA2-D1):** abort during hanging pull → generator never settles (timeout). CONFIRMED.
- **V2 (QA2-D2):** delta-without-start client tool → `toolName="unknown"`, `providerExecuted=true`. CONFIRMED.
- **V3b (QA2-D6):** deltas A,B then throw → output `"A"`. CONFIRMED.
- **V4b (QA2-D7):** no `contentBlockEvent` → `text-start` ×2, `"HelloHello"`. CONFIRMED.
- **V5b (QA2-D4):** barrier pump `push` after downstream throw → never resolves. CONFIRMED (integration hang repro'd by layer reviewer).
- **V6 (QA2-D5):** failed run → `finish.message` = previous answer under new id. CONFIRMED.
- **V7 (QA2-D3):** `toTransformStream` slow close → tail lost; immediate close → all output lost. CONFIRMED.
- **V8 (QA2-D11):** `normalizeStopReason("__proto__")` → `finishReason: Object.prototype`. CONFIRMED.
- Code-read confirmations: QA2-D8 (reasonInput → `beforeToolCall`), QA2-D9 (`isForgedApproval` + `frontierCalls` vs SPEC.md:2002), QA2-D10 (`extractInterruptResponses` all-history + responses-alone + single-Agent binding), QA2-D12 (entrypoint `toolResult` field + `JSON.stringify`), QA2-D18 (frontier computation vs §4.3).
- Layer reviewers additionally ran 22 probe tests (19 failed = findings), scope suites (366/172/259 tests green), and throwaway repros for QA2-D26/D28/D29 and the strands H-series.

## Recommended fix order

1. **Abort/hang cluster:** QA2-D1, D3, D4, D30 (cleanup) — one abort-race pattern applied at driver, bridge, strands loop, pump, and transports.
2. **Content integrity:** QA2-D6, D7, D2, D5 — lookahead buffering, dedup counting, providerExecuted resolution, finish-message boundary.
3. **Approval integrity:** QA2-D8, D9, D10, D34 — reason-input ban, frontier/prefix per §5.7, interrupt-response scoping, agent factory.
4. **Example correctness:** QA2-D12, D29 (entrypoint precedence), D31 (`maxDuration`), D32.
5. **Robustness:** QA2-D11 (hasOwn/Map sweep), D40, D33, D25.
6. **Repair-path majors:** QA2-D13–D24, D26–D28, D35–D39.
7. **Gates:** QA2-D41, D42 — wire verify, fixture replay leg, properties + seeds, recorded fixtures.
8. Add every probe/repro case cited here as a regression test before re-review.

*Tree left clean: `git status` empty at review end (build outputs gitignored; probe files removed).*
