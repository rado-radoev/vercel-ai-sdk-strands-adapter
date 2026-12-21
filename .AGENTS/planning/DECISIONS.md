# DECISIONS — strands-ai-sdk-adapter v0.1.0

Lead Architect P1 (planning swarm), 2026-12-21. Every "Planner must
decide" item from R1–R5 is resolved below: decision, rationale,
supporting research section, and ratification status.

**Status (updated 2026-12-21, architect rulings folded in):** the
Software Architect ruled on every item. **No item remains
"proposed".** Each row's status is **architect-ruled** with its ADR
reference in `ARCHITECTURE.md` (ADR-001…ADR-031); items confirmed
without a dedicated ADR cite the ratification record in
ARCHITECTURE §3 ("Ratification of DECISIONS.md architect-ratified
items"). Two ratified items were **modified** by the architect:
D-R1-15 (circular JSON → tool-error path) and D-R5-3 (route handler
answers `GET` with `204`). SPEC changes implementing the rulings
are RC-1…RC-17 in `ARCH-REVIEW-SPEC.md`. The RC-1/RC-2/RC-3
spot-review (`ARCH-SPOTREVIEW-RC123.md`) then cleared engineering
after fixes F1.1–F1.6, F2.1–F2.3, F3.1–F3.3 and the completion-(b)
reasoning fixes; its Q-TP1/Q-TP2 rulings are **ADR-029**, amending
the warning registry to 27 codes (`input-redacted`,
`model-retry-restream`). Decision texts below reflect those fixes
where they touch a row (D-R1-7, D-R1-8, D-R1-14, D-R2-9).
Consultation round 2 (`ARCH-CONSULT-E1.md`, Q-E1-1/2/3) then ruled:
ADR-030 (`accumulateMessage` returns canonical history form),
ADR-031 (emitter warnings as values; core owns `providerExecuted`
locking), and Q-E1-3 (authoritative tool input forwarded +
`tool-input-unparseable`; no registry amendment). Rows D-R1-7,
D-R1-16, D-R2-9 reflect those rulings. Consultation round 3
(`ARCH-CONSULT-INTEGRATION.md`, R-INT-01…R-INT-11, 2026-12-21)
then ruled the integration questions Q-E2-1, Q-E3-1…Q-E3-5,
Q-E4-1…Q-E4-4 as ADR-032…ADR-037 plus amendment notes on
ADR-001/007/021/028; affected rows below carry integration
amendment markers, and the dated summary at the end of this file
records each ruling's outcome.

Evidence gathered by the planner beyond the five reports: the user's
existing app `~/workspace/strands-nextjs-agentcore/package.json` runs
`ai@^6.0.289`, `@ai-sdk/react@^3.0.292`, `next@16.3.6`,
`@strands-agents/sdk@^1.19.0`, `bedrock-agentcore@^0.4.6`; her
`lib/wire.ts` defines a hand-rolled WireEvent contract and her
`agentcore/server.ts` accepts `{prompt}` only. Several decisions below
rest on that evidence.

---

## R1 — Vercel AI SDK (17 items)

| ID | Item | Decision | Rationale / support | Status |
|---|---|---|---|---|
| D-R1-1 | User's ai version; peer range; ESM; engines | **Peer `ai: ^6.0.0 \|\| ^7.0.0`**; ESM-only; `engines.node >=22`. User version confirmed: ai ^6.0.289 / react ^3.0.292 in her app. | R1 §11 recommended exactly this range conditional on her version; a v7-only peer fails her install. R5 ES-17 (^7-only) is overridden by direct evidence. Node ≥22 from ai@7 + Strands floors (R4 §4.2). | architect-ruled — ADR-001 |
| D-R1-2 | Emission architecture; framing | Raw `ReadableStream<UIMessageChunk>` core + `createUIMessageStreamResponse` at the edge; adapter synthesizes the full frame (`start` → steps → `finish`) and message-id injection itself. | R1 §5.3, §5.6, §11 mitigation 2: avoids the v6/v7 `onEnd`/`onFinish` split; full frame satisfies every consumer. | architect-ruled — ADR-001 |
| D-R1-3 | Public API shape | Three tiers: pure translators → `createChatStream` → `createRouteHandler`; request-parsing helper shipped (`parseChatRequest`). | R1 §12.4 writer/stream duality; R5-B §3.4 tiers; Mastra three-layer precedent (R4 §2.1). | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R1-4 | Request-body contract | Support both: `parseChatRequest` for the default transport body; core functions take `UIMessage[]`/`CanonicalRunInput` directly. Extra body fields preserved. | R1 §2.1 `prepareSendMessagesRequest` can reshape the body. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R1-5 | Turn classification & history handling | Adapter classifies turns (`classifyTurn`: submit/regenerate/tool-continuation/approval-continuation/interrupt-resume) and handles each; history authority per D-R3-3. Regenerate: fresh generation over truncated history; persistence overwrite is the consumer's `onFinish` job (documented). | R1 §7.3; classification is cheap and prevents consumer re-derivation. | architect-ruled — ADR-028 (frontier distinction; warning split amended R-INT-09 Q-E3-4: `input-streaming` → `incomplete-tool-call-dropped`, `input-available`/approval-state → `history-repaired`) |
| D-R1-6 | Abort & resumable policy | v1: client stop cancels the run (AbortSignal threaded end-to-end, outcome aborted). Resumable streams deferred, not precluded (chunk production is connection-independent; stable `start.messageId`). Server-detected cancellation emits `abort` + an interrupted `finish` whose value is capability-probed per installed major (`interrupted` on ai@7, `other` on ai@6; canonical outcome `interrupted` on both). | R1 §5.5, §9.6 recommendation; R5 ES-26. | architect-ruled — ADR-021, amended by ADR-032 (R-INT-02: R1's identical-`FinishReason` claim superseded by installed-package evidence) |
| D-R1-7 | Tool rendering mode | Dynamic tools by default (`dynamic: true`); static `tool-{name}` when consumer declares `staticTools`. Chunk `providerExecuted` is resolved once per tool call **in the core translator** and **locked at start**: `start.providerExecuted ?? available.providerExecuted ?? (toolName ∉ clientTools)`, carried on the intents and forwarded verbatim by the chunk edge, which never re-resolves from `clientTools` (a disagreeing available value is ignored — F3.1; ownership per ADR-031); the Strands dialect sets `true` at start (RC-3). | R1 §5.3, §9.2: Strands tool sets are server-defined and unknown to the frontend bundle. | architect-ruled — ADR-009 (modified: canonical `providerExecuted`, RC-3; locking precedence per spot-review F3.1; core-translator ownership per ADR-031) |
| D-R1-8 | Client tools & approvals in v1 | Server-executed tools first-class. Approvals: canonical variants + chunk emission + resume transport in v1, **with stateless execution completion** (direct tool execution agent-side with `recordDirectToolCall: false`, exact-name guard, re-keyed results emitted to the client stream; `invokeTool` port in-process with rejection→error-result conversion; missing port → `run-error` carrying `AdapterConfigurationError` before any canonical content, never an unpaired seed and never HTTP 500 — RC-1 as fixed by spot-review F1.1–F1.6). Client-tool *continuation loop* v1-supported; *mid-run* execution bridging deferred to v1.1. | R1 §14.8 recommendation; R2 §6.1 (Strands executes its own tools; no host execution channel). | architect-ruled — ADR-008 + ADR-009 (modified: stateless execution completion RC-1; continuation loop v1-supported) |
| D-R1-9 | Error policy | Masked by default (`"An error occurred."`), `formatError` opt-in. Channel table in SPEC §8. Close-open-parts-before-error is an invariant. | R1 §5.4 mirrors SDK default; R5-B §7.2 channel policy agrees. | architect-ruled — ADR-020 |
| D-R1-10 | Reverse-direction implementation | Direct `UIMessage[] → canonical` conversion; `convertToModelMessages` behavior is the spec reference and a test oracle, never a runtime dependency. | R1 §7.2/§11: delegation needs a ToolSet, bakes in model semantics, and its type differs per major. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R1-11 | Lifecycle/data parts | Lifecycle data parts **opt-in** (`sendLifecycleData: false`); usage data part opt-in (`sendUsage: false`); sources **on** by default (`sendSources: true`, diverging from SDK converter default). All adapter data names namespaced `strands-*`. | R1 R-8 (strict `dataPartSchemas` throw on unknown parts) argues opt-in; citations are core adapter value (R2 §5.3) arguing sources-on. | architect-ruled — ADR-011 |
| D-R1-12 | Reasoning handling | Sent by default (`sendReasoning: true`); signatures/redacted/providerData round-trip losslessly via `providerMetadata["strands-ai-sdk-adapter"]` stash (SPEC §4.5). | R1 §9.5 + R2 §6.2: signature loss breaks thinking-model multi-turn; stash is the only UI-protocol carrier. | architect-ruled — confirmed (ARCH-REVIEW-SPEC: §4.5 confirmed sound) |
| D-R1-13 | Files | Data-URL + hosted-URL passthrough; S3 locations are canonical (`CanonicalFile.location`, ADR-034): media types only via the Strands format table (unknown format fabricates nothing), standalone files resolve via `resolveFileUrl` or degrade to `strands-file-location` data with uri + bucket/key/region, tool-result descriptors carry `location` additively and are not URL-resolved in v1; `maxFileBytes` default 10 MB both directions; over-cap/unsupported **inbound** media errors by default (`onUnsupportedMedia: "error"`); outbound degrades to data event + warning (RC-10). | R1 §9.7/R-9; R3 §1 (10 MB AgentCore chunk cap); R2 §5.2 media source rules. | architect-ruled — ADR-010 (modified: inbound media errors by default, RC-10); S3 fidelity per ADR-034 (R-INT-04) |
| D-R1-14 | Approval mapping | Strands tool-scoped interrupts → `tool-approval-requested` → `tool-approval-request` chunk; `approvalId` = Strands interrupt id (stable, unforgeable-enough as a correlation id; no HMAC in v1). Approved inputs are revalidated on resubmission via `validateUIMessages` when `tools` provided; the agent (not the adapter) executes. Statelessly, `approvalId` itself is not validated (nothing exists to validate against); integrity rests on history-recorded input + agent-side execution authority (F1.5). | R2 §8.2 interrupt ids (`tool:<toolUseId>:<name>`); R1 §9.8 tamper concern handled by revalidation + agent-side authority. | architect-ruled — ADR-008 |
| D-R1-15 | JSON-safety normalization | At the Strands/AgentCore edges (`toJsonValue` in core, applied by dialects); canonical layer only ever holds `JsonValue`. Coerce mode default (bigint→string, Date→ISO, Map→object, Set→array, each warned `json-lossy-conversion`); **circular structures take the tool-error path** (never `"[Circular]"` stringification — architect modification); strict mode → tool-level error. | R1 §9.9 JSON traps; R5 ES-12 boundary discipline. | architect-ruled — **modified**: circular JSON takes the tool-error path (ARCHITECTURE §3 ratification) |
| D-R1-16 | Persistence helpers | Ship `onFinish` with the accumulated message sequence in canonical history form (`accumulateMessage` → `{messages, outcome}`, ADR-030), merged by `canonicalToUIMessages` into the single finish message (§4.2 merge rule) + continuation message-id reuse; storage itself stays the consumer's (documented pattern). No stream-store/resume helpers in v1. `RunOutcome` carries the sequence as `messages` (plural; no singular `message`), and `RouteFinishEvent` exposes both the merged `message` and the full `messages` sequence. | R1 R-6; storage is app-specific (DB choice); `onFinish` + id continuity is the reusable 90%. | architect-ruled — ADR-017 (accumulate signature per ADR-030; `RunOutcome.messages` ratified R-INT-07/Q-E2-1; `RouteFinishEvent.messages` R-INT-10) |
| D-R1-17 | Test matrix | Oracle bar adopted in full (`readUIMessageStream` terminateOnError + schema + SSE bytes + transport round-trip); cross-major matrix **v6 + v7** (not v5); `./testing` subpath shipped with the full ratified superset (factories, fixture parsers, deterministic ids, SSE helpers, oracle helpers with lazy `ai` import, recording source, `MOCK_SCENARIOS` — SPEC §10.8). Interrupted-terminal expectations are major-parameterized (ADR-032). | R1 §8; v5 excluded per D-R1-1 (support window closing, type cost). | architect-ruled — ADR-022; testing superset R-INT-11 (Q-E4-1) |

## R2 — Strands TS SDK (12 items)

| ID | Item | Decision | Rationale / support | Status |
|---|---|---|---|---|
| D-R2-1 | Topology matrix | First-class: (a) in-process TS Agent, (b) remote TS AgentCore agent. Python AgentCore agent: **out of scope** (user directive, TypeScript ONLY) — R2's all-three recommendation is overridden by the brief. | Brief scope; R2 §14.1 otherwise adopted for (a)+(b). | architect-ruled — confirmed (user-directed; ARCHITECTURE §3 ratification) |
| D-R2-2 | History ownership | Default **stateless**: UI history → canonical → fresh agent/payload `messages` authoritative. `history: "sessionful"` opt-in sends new turn only. API forces the choice via the `history` option with stateless default. | R2 §7.1 duplication trap; R3 §6.3 (microVM recycling); `useChat` is history-owning by design. | architect-ruled — ADR-012 |
| D-R2-3 | Canonical contract design | Adapter-owned neutral union (R5-B §4.2 vocabulary + approval/interrupt/tool-progress variants); usage aggregated in the Strands dialect (per-step harvest, run sum); hooks = transform pipeline + pure observers (no shared-object mutation). | R2 §12.3; R5-B §4–§6; AG-UI-verbatim rejected in D-R4-3. | architect-ruled — ADR-005 + ADR-019 |
| D-R2-4 | Tool model scope | Server-executed tools only for execution; client tools = history conversion + classification + **continuation loop** (D-R1-8 as modified). Resume protocol = interrupt responses + stateless direct execution (SPEC §5.7). | R2 §6.1. | architect-ruled — ADR-009 (modified: continuation loop v1-supported) |
| D-R2-5 | Interrupt/approval mapping | Tool-scoped interrupts → approval chunks; non-tool interrupts → persistent `data-strands-interrupt` part + `interrupted` finish; pending tool call stays input-available (synthetic result suppressed). | R2 §8.2; R1 §9.8. | architect-ruled — ADR-008 |
| D-R2-6 | Citations | Stream incrementally as `source` events; web → source-url; document → source-document **only** via registry; otherwise `strands-citation` data event + `citation-document-unresolved` (no invented mediaType — RC-9); dedupe by sourceId. | R2 §5.3; R1 §9.7 append-only sources. | architect-ruled — ADR-010 (modified: registry-or-data-part, no invented mediaType, RC-9) |
| D-R2-7 | Media policy | Mapping table SPEC §4.6; bytes→base64 data URLs, image URLs passthrough, document URLs unsupported inbound (no Strands URL source), S3 → canonical `location` (ADR-034: format-table media types only, standalone resolve-or-degrade, tool descriptors carry location un-resolved in v1); 10 MB cap; **inbound unsupported media errors by default**, outbound drop+warn (RC-10). Python bytes degradation: N/A (TS-only scope). | R2 §5.2, §9; R3 §1. | architect-ruled — ADR-010 (modified: inbound unsupported media errors by default, RC-10); S3 per ADR-034 (R-INT-04) |
| D-R2-8 | Reasoning fidelity | Lossless preservation required in v1 (signature/redacted/providerData/reasoningSignature) via canonical fields + UI stash. | R2 §5, §6.2; R5 §8.6 recommendation adopted. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R2-9 | Error/finish mapping | Full StopReason table (SPEC §5.3 as amended: `interrupt`/`checkpoint` → `interrupted` with the checkpoint payload preserved as a `strands-checkpoint` data event, no auto-resume in v1; `pauseTurn`/unknown → `other`; `limitStructuredOutputAttempts` → `error`); UI step order via ADR-033 deferral (canonical `step-finished(tool-calls)` precedes tool outputs; the UI `finish-step` follows them); MaxTokensError → `length` finish; retry = close blocks + new step (no text retraction under v6 subset; documented) with a `model-retry-restream` warning only when the failed attempt emitted canonical content (ADR-029); input redaction warns `input-redacted` once per event, no data event (ADR-029). Tool-input reconciliation (Q-E1-3): fragments are advisory, the assembled input authoritative — unparseable fragments with an authoritative input forward it + `tool-input-unparseable`; with none, `tool-input-error` (SPEC §5.4 matrix; TC-T07a/b/c). | R2 §2.3, §8.3, §4 retry facts; R1 §10.1 (reset-step is v7-only). | architect-ruled — confirmed (ARCH-REVIEW-SPEC: StopReason table confirmed sound); ADR-029 (Q-TP1/Q-TP2 warning codes); Q-E1-3 reconciliation (ARCH-CONSULT-E1, no new ADR); checkpoint/step-order per ADR-035/ADR-033 (R-INT-03/R-INT-01) |
| D-R2-10 | Dependency posture | Zero-dep core + structural Strands types; optional peer for `./strands-sdk`; dev-pin 1.29.0 + contract tests vs 1.19.0; documented verified range `>=1.0.0 <2.0.0` wire shapes. | R2 §13 (48 MB SDK, hard zod peer — forcing it breaks "just use it" for remote topology). | architect-ruled — ADR-003 |
| D-R2-11 | Dialect detection | TS-only scope: no Python detection. Within TS: envelope auto-recognition (Strands events / canonical / legacy WireEvent / text shorthand) with **field-based discrimination** (canonical guard requires `runId`+`sequence`; RC-12) and NDJSON tolerance (ADR-027); `strictEnvelopes` opt-in; explicit `parseEvent` hook overrides. The legacy dialect has exactly one implementation, in `src/agentcore/legacy-*.ts` wired into the normalizer (`isLegacyWireEvent`/`LegacyWireEvent` from `./agentcore` at `@beta`; no `./strands` legacy exports); Strands frames reach the normalizer through the core seam port (`StrandsDialectPort`, root pre-wired; unwrapped subpath without a translator fails with a configuration error). | Brief scope overrides R2 §10.5 dialect-detection requirement; R3 §6.2 normalizer order adapted to TS. | architect-ruled — ADR-007 + ADR-027 (field-based discrimination RC-12; NDJSON tolerance); legacy single-implementation ADR-036 (R-INT-05); seam ADR-037 (R-INT-08) |
| D-R2-12 | Multi-agent scope | Graph/Swarm streams out of v1; unknown events degrade to `raw` so they cannot crash the adapter. | R2 §10.4/§14.12; scope discipline (R4 §6). | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |

## R3 — AgentCore Runtime (12 items)

| ID | Item | Decision | Rationale / support | Status |
|---|---|---|---|---|
| D-R3-1 | Canonical wire vocabulary | Adapter-owned neutral canonical events on the wire for agents that adopt the reference entrypoint; normalizer also accepts raw Strands TS events (primary), legacy WireEvents, and text shorthand. | R3 §6.2/§6.3 recommendation, narrowed to TS by brief scope. | architect-ruled — ADR-005 + ADR-018 |
| D-R3-2 | Payload contract | Dual-write v1 `{version, messages, prompt, messageId, chatId, sessionId, trigger, interruptResponses?, approvals?, metadata?}`; `prompt-only` legacy mode; canonical part types per SPEC §3.2; non-text parts degrade out of `prompt` (text extraction only). | R3 §6.3; user's current `{prompt}` agent keeps working (Zod strips unknowns). | architect-ruled — ADR-018 |
| D-R3-3 | History authority; reference entrypoints | Stateless default (messages authoritative). Reference entrypoint ships in `examples/nextjs-agentcore/agentcore-entrypoint/` (typechecked example code), not in the package. | R3 §6.3; package stays Next-side; entrypoint is agent-side code with its own deps (`bedrock-agentcore`). | architect-ruled — ADR-012 |
| D-R3-4 | Session-id derivation | Deterministic from chatId: sanitize + `chat-` prefix + FNV-1a-64 padding to ≥33, cap 256 (SPEC §6.3); explicit override; server-derived only. No server-generated-id return channel in v1. Absent chatId: stateless runs mint per run (documented cold-start consequence); **sessionful runs without a chatId or explicit override fail with `AdapterConfigurationError` at run start** (a per-run mint would defeat session pinning/dedupe). | R3 §2.1 (33–256 chars), §8.3 (per-conversation derivation, cross-user bleed warning). | architect-ruled — ADR-013; sessionful guard R-INT-09 (Q-E3-3, TC-N07a/b) |
| D-R3-5 | Abort semantics | Silent close for client disconnect; `abort` chunk + interrupted `finish` for server-detected cancellation (value capability-probed: `interrupted` on ai@7, `other` on ai@6); **no** `StopRuntimeSession` hard-stop option in v1. | R3 §4 (StopRuntimeSession nukes session state); R5 ES-26. | architect-ruled — ADR-021, amended by ADR-032 (R-INT-02) |
| D-R3-6 | Error surfacing | Browser sees masked text only (default); ErrorType/status/container detail goes to server logs via `onError` + serialized error (allowlisted, no ARN/stack). `formatError` opts into detail. | R3 §6.4; R1 §5.4 masking precedent. | architect-ruled — ADR-020 |
| D-R3-7 | Retry policy | Opt-in only (`retry.maxAttempts`, default 1); pre-first-event retryable codes only (409/429/500/402); exponential backoff; abort interrupts. SDK-internal pre-stream retries remain as-is. | R3 §8.9 (retry after emission duplicates text). | architect-ruled — ADR-016 |
| D-R3-8 | Non-streaming JSON responses | First-class path: single-result mapping through the normalizer (§6.6), then `run-finished`; unknown JSON → `strands-response` data event + `non-streaming-response` warning, never fabricated text (RC-13). | R3 §2.2 content-type branching; agents returning values are legitimate. | architect-ruled — ADR-020 + RC-13 (unknown JSON → `strands-response` data event) |
| D-R3-9 | Keepalive | Delegate to `createUIMessageStreamResponse({keepAliveMs})` passthrough (option on route handler); adapter emits no pings of its own. TS agents' `@fastify/sse` heartbeats are consumed by the SSE parser as comments. | R3 §8.8; R1 §2.2 keepAliveMs exists for exactly this. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R3-10 | OAuth/HTTP transport | Production-supported in v1 (JWT runtimes cannot use the AWS SDK); `getHeaders` per-request callback for token refresh. | R3 §7 (docs explicit: SDK cannot call CUSTOM_JWT runtimes). | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R3-11 | Package structure | Single package, subpath exports per SPEC §1.2; AWS client = optional peer, dynamically imported by the SDK transport only. | R3 §6.1/§9.11 recommendation; R5 §3.1 layout. | architect-ruled — ADR-003 |
| D-R3-12 | Tool-call round-tripping | Payload `messages` carries canonical tool-call/tool-result parts; each resume is a new invocation; `messages` authoritative makes microVM recycling safe. Approvals/interrupt responses ride dedicated payload fields. | R3 §9.12; R2 §7.1 pairing invariants. | architect-ruled — ADR-018 |

## R4 — Prior art + packaging (10 items)

| ID | Item | Decision | Rationale / support | Status |
|---|---|---|---|---|
| D-R4-1 | Input dialects v1 | Strands TS events (in-process + AgentCore wire) + canonical passthrough + legacy WireEvent + text shorthand. **AG-UI input dialect out of v1** (deviation from R4's all-three recommendation). | Brief TypeScript-only scope + v1 focus; canonical layer leaves AG-UI as an additive future dialect. | architect-ruled — ADR-006 |
| D-R4-2 | AI SDK support matrix | `^6.0.0 \|\| ^7.0.0`, single code path, **no `version` option** (deviation from R4/Mastra pattern). One capability-probed exception: interrupted terminals emit `finish{interrupted}` only where the installed major accepts it (ADR-032). | R1 §10–§11 evidence: the emitted subset is shared across v6/v7 **except** `finish{interrupted}`, which ai@6 rejects (R1's identical-`FinishReason` claim superseded by installed-package evidence, E-1); Mastra needed the flag for v5-era divergences that do not apply to the v6∩v7 subset. | architect-ruled — ADR-001, exception ADR-032 (R-INT-02) |
| D-R4-3 | Canonical events | Adapter-owned union (R5-B vocabulary), AG-UI-*shaped* concepts but not AG-UI verbatim; no `./ag-ui` subpath in v1. | R5-B §4 design (kebab verbs mirror AI SDK side, near-identity outbound mapping); AG-UI enum/generated-types anti-patterns (R5-B §2.4). | architect-ruled — ADR-005 |
| D-R4-4 | API surface | Names per SPEC §10 (`createRouteHandler`, `createChatStream`, `strandsEventsToCanonical`, `canonicalToUIMessageChunks`, `agentCoreSource`, symmetric `uiMessagesToCanonical`/`canonicalToUIMessages`). **No client `ChatTransport` in v1** (deviation from R4 §2.2 lesson): browser-direct AgentCore access contradicts server-only credentials (R3 §7); `DefaultChatTransport` to `/api/agent` is the path. | R4 §2.1/§2.2 naming symmetry; R3 §7 auth constraints win over the transport precedent. | architect-ruled — ADR-006 |
| D-R4-5 | Conversation ownership | Client-posted history is primary (stateless default); server-session ownership supported via `history: "sessionful"` + session-id derivation. Identity always derived server-side; `runtimeUserId` via `AgentCoreSourceOptions` (string or `(input, context)` callback reading `RunContext.request`), set on the SDK command by the transport (RC-14). | R4 §2.3 security lesson; R3 §7. | architect-ruled — ADR-012 + ADR-026 (`runtimeUserId` plumbing, RC-14) |
| D-R4-6 | Name claim timing | **No placeholder publish.** This project delivers a local tarball (brief); publishing is an external action for the user/manager later. Name is claimed in `package.json` only. | Brief process rules (local package + tarball); R4 §3.1 caveat noted for publish time. | architect-ruled — ADR-015 |
| D-R4-7 | License | **MIT.** | R4 blueprint; ecosystem-normal for community adapters; Apache-2.0 (upstream-matching) is the alternative — genuine judgment. | architect-ruled — ADR-014 |
| D-R4-8 | Edge runtime | Out of scope for v1; Node runtime required and documented. Core is web-standard, but the supported/tested runtime is Node ≥22. | R4 §5.3 (AWS credential chain needs Node); R3 §2.2. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R4-9 | Build tool | **Per-file `tsc` emit** (deviation from R4's tsdown recommendation), adopting R5's reconciliation. tsdown is the documented revisit candidate. | R5 §1.4/§7.2: isolatedDeclarations, per-file `.d.ts`, NodeNext loadability, no bundler magic; matches Strands posture. | architect-ruled — ADR-004 |
| D-R4-10 | Examples/QA bar | `examples/nextjs-agentcore` + consumer smoke test + E2E are hard release gates (AC-31/33/34). The mock AgentCore is the standalone package `examples/mock-agentcore/` (user-facing local-dev + E2E infra; scenarios import shared builders from `./testing`). `check:examples` (incl. README snippet sync) runs inside `verify`; `test:e2e` stays separate. Prettier keeps `embeddedLanguageFormatting: "off"` for `*.md` so prose formatting and the README↔example byte-sync gate agree. | R4 §4.2; brief E2E mandate. | architect-ruled — confirmed (ARCHITECTURE §3 ratification); mock/verify/Prettier per R-INT-11 (Q-E4-2/3/4) |

## R5 — Code quality (14 items)

| ID | Item | Decision | Rationale / support | Status |
|---|---|---|---|---|
| D-R5-1 | Confirm `ai@^7`-only | **Rejected.** Peer is `^6.0.0 \|\| ^7.0.0` (D-R1-1). ES-17 is amended accordingly: dual-major typecheck + oracle matrix replaces the v7-only assumption; all other ES items stand. | Direct evidence: user's app runs ai ^6.0.289. R5 §8.1 asked for confirmation; confirmation failed. | architect-ruled — ADR-001 (ES-17/ES-02 amended) |
| D-R5-2 | Tool-approval variants in v1 | Yes — `tool-approval-requested`/`tool-approval-responded` + `interrupt-requested` canonical variants in v1. | R5 §3.3 (handler-shell round-trip makes later addition costlier); v6 chunk support exists (R1 §10.1). | architect-ruled — ADR-008 |
| D-R5-3 | Resumable streams | Out of scope v1; no `reconnectToStream` surface ships (no client transport in v1, D-R4-4); **the route handler answers `GET` with `204`** so reconnect semantics hold at HTTP level (architect modification, RC-14); abort semantics per ES-26. | R5 §8.3; R1 §9.6. | architect-ruled — **modified**: handler answers `GET` with `204` (RC-14) |
| D-R5-4 | `interface` exceptions | `interface` permitted for `CanonicalEventSource`, `CanonicalEventSink`, `AgentCoreTransport`, `CanonicalEventBase`; `type` everywhere else; lint rule configured with these named exceptions. | R5 §7.7 decision adopted as recommended. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-5 | Chunk-builder helpers | Per-variant builders in `src/ai-sdk/chunk-builders.ts` (named intermediates, conditional assignment). | R5 §1.3 exactOptionalPropertyTypes friction pattern. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-6 | Reasoning-signature fidelity | Lossless history conversion is a v1 requirement (AC-16). | R5 §8.6; R2 §6.2. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-7 | Consumer lib guidance | README compatibility matrix states required lib settings (`DOM` lib or `@types/node` for `ReadableStream`/`AbortSignal` types); core uses structural `ReadableStreamLike` so consumer lib config cannot break core signatures. | R5 §3.7. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-8 | E2E driver | Playwright 1.66.1 exact-pinned in the example package; sandbox-Chromium fallback pre-approved (SPEC Q5) with identical observations required. | R5 §4.6; ES-34. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-9 | Boundaries plugin spelling | Verify `eslint-plugin-boundaries@7.4.5` options at install; `import-x/no-restricted-paths` fallback pre-approved, policy unchanged. | R5 §7.8. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-10 | `.then` allowlist file | Created empty-but-present on day one (`src/core/promise-interop.ts` with policy comment). | R5 §8.10 recommendation. | architect-ruled — confirmed (ARCHITECTURE §3 ratification) |
| D-R5-11 | Tarball `src` shipping | Ship `src` (tests excluded) for declaration-map resolution; record tarball size in QA evidence. | R5 §1.4 (matches `ai` posture); ES-35. | architect-ruled — confirmed; exact `files` array per RC-17 |
| D-R5-12 | Strands drift CI | Yes: contract tests vs pinned 1.29.0 + 1.19.0 in the build definition, plus a latest-1.x leg reporting `raw`-routed unknown shapes. | R5 §8.12; R2 §1 weekly minors. | architect-ruled — ADR-022 |
| D-R5-13 | Package name + license | `strands-ai-sdk-adapter` + MIT (D-R4-6/7). | R4 §3 evidence (name free, discoverable, no official-scope implication). | architect-ruled — ADR-014 + ADR-015 |
| D-R5-14 | API Extractor adoption | Adopted: report-mode gate over **eight** committed reports (`etc/*.api.md`: root + 7 subpaths; `check:api` runs all eight), release tags on every export (ES-36/37); goldens are SPEC §10's mechanical source of truth. | R5 §4.4/§5.1; API-change tripwire forces conscious semver. | architect-ruled — confirmed (ARCHITECTURE §3 ratification); eight-report ruling R-INT-11 §13 |

---

## Conflicts resolved (summary)

1. **ai peer range** — R4/R5 (^7-only) vs R1 (^6||^7 conditional):
   R1 wins on direct evidence (user's app is v6). → ADR-001.
2. **Build tool** — R4 (tsdown) vs R5 (per-file tsc): R5 wins
   (isolatedDeclarations + NodeNext loadability). → ADR-004.
3. **AG-UI** — R4 (align + dialect + subpath) vs R5 layout (no AG-UI):
   R5 wins for v1 scope; canonical concepts stay AG-UI-adjacent. → ADR-005/006.
4. **Client ChatTransport** — R4 (first-class deliverable) vs R3
   (server-only credentials): R3 wins; no browser-direct transport. → ADR-006.
5. **Python dialect** — R2/R3 (normalize both dialects) vs brief
   (TypeScript ONLY): brief wins; Python research retained as
   excluded-scope record only.
6. **Transport port shape** — R5-B sketch (frame iterable) vs R3
   (status/contentType/body result): R3 wins (content-type branching
   is load-bearing).
7. **Sources default** — AI SDK converter (`sendSources: false`) vs
   adapter value: adapter defaults sources on. → ADR-011.
8. **Subpath set** — R4 (`./next`, `./agentcore`, `./ag-ui`,
   `./transport`, `./testing`) vs R5 (`.`, `./core`, `./ai-sdk`,
   `./strands`, `./strands-sdk`, `./agentcore`, `./next`, `./testing`):
   R5 wins (layer-mirroring; AG-UI/transport dropped per 3/4).

---

## Integration rulings (2026-12-21, ARCH-CONSULT-INTEGRATION)

Consultation round 3 ruled Q-E2-1, Q-E3-1…Q-E3-5, Q-E4-1…Q-E4-4
and the E2/E3 integration items. Outcomes (full text:
`ARCH-CONSULT-INTEGRATION.md`; ADRs in `ARCHITECTURE.md`):

| Ruling | Outcome |
|---|---|
| R-INT-01 (step order) | **Modify → ADR-033.** Canonical `step-finished(tool-calls)` order ratified; core translator defers the UI `finish-step` until the step's input-available calls settle (flush: next step start / `run-finished` as tool-calls / `run-error` as error / never on abort). F04/F05/F07/F12/F14/F15 deferral cases pin it. |
| R-INT-02 (finish reason, Q-E3-5) | **Accept → ADR-032** (amends ADR-021; ADR-001 exception). Installed-schema capability probe: `finish{interrupted}` on ai@7, `finish{other}` on ai@6; `interruptedFinishReason` override; `normalizeFinishReason` subset-safe; F14/F15/TC-H24 major-parameterized. R1's identical-`FinishReason` claim superseded (E-1). |
| R-INT-03 (checkpoint) | **Modify → ADR-035.** `checkpoint → interrupted`; payload preserved as persistent `strands-checkpoint` data event (malformed → `unknown-event`, still interrupted); no auto-resume in v1; `limitStructuredOutputAttempts → error`. Fixture F35. |
| R-INT-04 (S3 media) | **Reject as built → ADR-034.** `CanonicalFile.location` (s3 bucket/key/region); media types only via the format table; standalone resolve-or-degrade; tool descriptors carry `location`, not URL-resolved in v1; lossless round-trips. Fixture F36. |
| R-INT-05 (legacy placement) | **Modify → ADR-036** (amends ADR-007). Sole legacy implementation in `src/agentcore/legacy-*.ts`; strands-side copy + exports deleted; `DocumentRegistryEntry` in core; §5.3 stop table + citation registry ported; `@beta` exports from `./agentcore`. |
| R-INT-06 (legacy ids, Q-E3-2) | **Accept SPEC.** Canonical legacy block ids `text-0`/`reasoning-0`; F31 asserts core-minted chunk ids structurally, not sketch literals. No code change. |
| R-INT-07 (`RunOutcome.messages`, Q-E2-1) | **Accept.** `message → messages` ratified (ADR-030 consequence); dual-shape shim deleted; SPEC §2.1 amended. |
| R-INT-08 (seam, Q-E3-1) | **Accept (a) → ADR-037.** `StrandsDialectPort`/`StrandsDialectOptions` in core; `strandsDialectTranslator` from `./strands`; root `agentCoreSource` pre-wired, `./agentcore` unwrapped (missing translator → configuration error); `translateStrandsStream`/`toStrandsInput` root compositions; `StrandsHistory` rename; typed `StrandsAgentLike.stream(messages, options)`; nested `StrandsAgentSourceOptions`. |
| R-INT-09 (chatId + frontier, Q-E3-3/4) | **Modify/Accept.** Stateless missing chatId mints (TC-N07a); sessionful missing chatId + no override → `AdapterConfigurationError` at run start (TC-N07b). Frontier warning split ratified (ADR-028 amendment; TC-M22 + TC-M10 companion). |
| R-INT-10 (E3 additive API) | **Accept all.** `createUiMessageStreamResponse`, extra `CanonicalToChunkOptions` fields (`onIntent` advanced), `SseFrame.retry`, warnings-sink location (no duplicate route `onWarning`), `RouteFinishEvent.messages`, `ChatStreamOptions.messageId`/`initialWarnings`, supporting signature types — all listed in SPEC §10; no silent extras. |
| R-INT-11 (E4, Q-E4-1…4) | **Accept.** `./testing` superset ratified (oracle helpers lazy-import `ai`); mock at `examples/mock-agentcore/`; `check:examples` added to `verify` (`test:e2e` stays separate); Prettier `*.md` `embeddedLanguageFormatting: "off"` ratified. Root barrel: curated re-exports + compositions, no `export *`. API goldens: eight reports under `etc/*.api.md`. |

Items that must return to the architect are listed in
`ARCH-CONSULT-INTEGRATION.md` §17 (automatic checkpoint resume,
flush-semantics changes, root-barrel collisions, further
vocabulary/registry/subset changes).

*End of DECISIONS.*
