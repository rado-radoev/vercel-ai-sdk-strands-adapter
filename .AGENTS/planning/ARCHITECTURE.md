# ARCHITECTURE — strands-ai-sdk-adapter

Software Architect (standing decision authority, user instruction
2026-12-21). This document binds the team. Design questions are routed
to the architect by the manager and answered here as ADRs or rulings.
No agent silently deviates from an ADR: deviation requires a new ADR
superseding the old one, with the new evidence recorded.

Inputs: MANAGER-BRIEF.md; research R1–R5 (incl. Engineering Standards
ES-01…ES-40); SPEC.md (P1) incl. §14 Questions Q-A1…Q-A15;
DECISIONS.md (65 items); TEST-PLAN.md (P2). Architect verification
2026-12-21: read the user's app directly —
`~/workspace/strands-nextjs-agentcore/package.json` (`ai@^6.0.289`,
`@ai-sdk/react@^3.0.292`, `@strands-agents/sdk@^1.19.0`),
`lib/wire.ts` (12-type WireEvent union), `agentcore/server.ts`
(`{prompt}` schema, yields `{data: WireEvent}`), `app/api/chat/route.ts`
(transcript flattening `User: …` / `Assistant: …`).

---

## 1. Architecture principles

**P1 — Dialects at the edges, canonical core owns semantics.**
Strands, AgentCore-wire, and AI SDK shapes exist only in their dialect
modules; the core speaks only canonical messages/events and imports no
SDK. *Why:* both SDKs churn on independent cadences (AI SDK majors
yearly, Strands minors weekly — R1 §1, R2 §1); the canonical layer is
the shock absorber and the user's pluggable contract surface.
*Evidence:* R5 §3.1–3.2; R2 §12.2.2 (flatten wrapper nesting once, at
the edge).

**P2 — One fact, one event.**
Each content fact is emitted exactly once, from one designated source
of truth per concern (deltas for streaming text/tool input; assembled
blocks for authoritative tool input and reasoning fidelity fields;
metadata events for usage). *Why:* Strands emits the same content up
to three times (R2 §3.3); naive forwarding double-renders.
*Evidence:* R2 §3.3, §4; R5 §3.4 pairing/dedup rules.

**P3 — Repair inbound, strict outbound, fail fast on programmer error.**
Wire input is untrusted and version-skewed: dialects repair pairing
violations, route unknowns to `raw`, and warn. Outbound chunks must
never violate AI SDK invariants — violations there are adapter bugs.
Bad options and invalid request bodies throw synchronously before any
stream exists. *Evidence:* R1 §5.1 (client state machine drops
content on violation); R5 §3.4 malformed-input regimes; ES-22.

**P4 — Once the first chunk is committed, nothing throws across the
stream boundary. Abort is an outcome, never an error.**
Mid-stream failures become terminal events (`run-error` → `error`
chunk) after open blocks are closed. Cancellation settles as
`run-aborted`. *Evidence:* R1 §5.4–5.5 (verified `createUIMessageStream`
behavior); R2 §8.1 (cancel resolves, does not throw); R5 §3.6.

**P5 — Pairing invariants are law.**
Start/delta/end pairing by intrinsic id, tool-call ↔ tool-result
pairing in history, step framing, first-terminal-wins. These are the
invariants whose violation silently corrupts the client (R1 §5.1) or
the model history (R2 §7.1). Every repair exists to restore them.

**P6 — Never fabricate.**
The adapter never invents field values it does not know: no invented
tool inputs, no invented media types, no synthesized tool results, no
recomputed token totals, no stringified-JSON-as-assistant-text.
Unrepresentable content degrades loudly (data part + warning) or
errors — it is never silently approximated. *Evidence:* R5 §3.4
("never fabricate field values"); R2 §3.2 usage quirk (forward
verbatim).

**P7 — The canonical layer is JSON-serializable and unknown-tolerant.**
Canonical messages/events round-trip through `JSON.stringify`
deep-equal (except `raw.payload`). Unknown upstream shapes degrade,
never crash — weekly Strands minors make this load-bearing.
*Evidence:* R2 §5.4 (`UnknownBlock` precedent), §12.1.7; ES-18.

**P8 — "Pluggable" means mechanically bounded extension points.**
Pluggability = ports (`CanonicalEventSource`/`Sink`,
`AgentCoreTransport`) + a canonical transform pipeline + pure
observers + named hooks (`buildPayload`, `parseEvent`,
`convertDataPart`, `resolveFileUrl`). Transforms see one stable
vocabulary; observers cannot mutate; run-level concerns wrap the
source port. Anything outside these points is not pluggable in v1,
by design. *Evidence:* R5 §3.5; R4 §2.6.

**P9 — Pull-based backpressure, bounded memory.**
One upstream pull per consumer pull; memory is O(open blocks +
accumulated tool input), never O(stream length). Push loops and
unbounded queues are defects. *Evidence:* R1 §9.9; R5 §3.4; ES-23.

**P10 — Mask by default; detail stays server-side.**
Client-visible error text is generic unless the consumer opts in;
serialized errors are allowlisted (no stack/cause/URL/ARN). AgentCore
credentials and identity derivation never leave the server.
*Evidence:* R1 §5.4 (SDK masking precedent, verified); R3 §7.

**P11 — Compatibility with the user's real stack beats ecosystem
fashion.**
Where a research default conflicts with verified facts about the
user's actual app (AI SDK v6, her WireEvent agent, her transcript
prompt mode), the facts win and the deviation is recorded. A library
the user cannot install fails the brief regardless of its elegance.
*Evidence:* brief ("npm install it and just use it"); R1 §11.

**P12 — Every architectural claim has a mechanical fitness check.**
Principles that cannot be checked by a command are labelled
review-enforced, honestly. §4 maps each fitness function to its ES
items. *Evidence:* ES-40; R5 §6.

## 2. Quality attributes, ranked

1. **Stream-semantics correctness.** The adapter's whole value is
   that `useChat` renders exactly what the agent did — no dropped
   deltas, no duplicated text, no corrupted tool states. Measured by
   the AI SDK oracle on every fixture (ADR-022).
2. **API ergonomics.** Ten-line route file; options objects; AI SDK
   option names mirrored. If the happy path needs the docs open, the
   design failed. (Brief: "no complicated implementations.")
3. **Testability.** Pure transition core, port-faked transports,
   deterministic ids, recorded fixtures. Correctness claims without
   executable proof are rejected (ES-40).
4. **Evolvability.** Canonical protocol versioned; new variants are
   minor; peer-range changes are deliberate semver events guarded by
   the API golden. Both SDKs will move; the adapter must move
   additively.
5. **Security.** Error masking, server-only credentials, validated
   history (client-posted history is untrusted input), bounded
   buffers on untrusted streams (tool-input cap, SSE frame cap, body
   cap).
6. **Performance / backpressure.** Pull-based, allocation-light hot
   path, no per-delta parsing in the core. Ranked last deliberately:
   correctness and ergonomics dominate; the workload is
   network-bound streaming, not compute.

**Trade-offs accepted:** dual-major AI SDK support costs a second CI
leg and forfeits v7-only chunks in v1 (ADR-001); stateless history
re-sends payloads per turn (ADR-012); tolerant inbound repair can
mask upstream bugs (mitigated by warnings + strict mode); the legacy
WireEvent dialect adds one mapper file of surface (ADR-007).

## 3. Architecture Decision Records

Format: context → decision → alternatives → consequences → evidence.
Q-A rulings are marked. "Ratified" = P1 recommendation accepted as
written; "Modified" = accepted with the stated change (see
ARCH-REVIEW-SPEC.md required changes RC-*); "Rejected" = overturned.

### ADR-001 — AI SDK peer range `^6.0.0 || ^7.0.0` (Q-A1: RATIFIED)

- **Context:** R5 ES-17 assumed `ai@^7` only. The user's app runs
  `ai@^6.0.289` / `@ai-sdk/react@^3.0.292` (architect-verified in her
  `package.json`). R1 verified the UI wire protocol and the emitted
  chunk subset are identical across v6/v7; the real cost of dual
  support is type-surface discipline, not runtime divergence.
- **Decision:** peer `ai: ^6.0.0 || ^7.0.0`; emit only the v6∩v7
  chunk subset (no `reset-step`, `text-end.citations`,
  `tool-approval-response`, `custom`, `reasoning-file`,
  `steering-message`, `file.filename`); raw
  `ReadableStream<UIMessageChunk>` + `createUIMessageStreamResponse`
  (no `createUIMessageStream` callbacks, avoiding the
  `onEnd`/`onFinish` split); dual-major typecheck + oracle CI legs.
  **ES-17 and ES-02 are amended accordingly** (v7-only → dual-major;
  all other ES items stand).
- **Alternatives:** v7-only (rejected: uninstallable in the user's
  app — the exact "hacky install" the brief forbids; forcing an AI
  SDK major upgrade on the user to adopt an adapter inverts the
  value proposition); Mastra-style `version` option (rejected: R1
  evidence shows one code path serves both majors on the wire).
- **Consequences:** retry/redaction cannot retract streamed text in
  v1 (ADR-024 handles the persistence half); v7-only features ship
  as a future major. SPEC §13 Q1 fallback (adapter-owned chunk
  subset type + single boundary cast) is pre-approved if the dual
  typecheck job proves it necessary.
- **Amendment (integration, ADR-032):** R1's claim that `FinishReason`
  is identical across majors (including `"interrupted"`) is
  **superseded by installed-package evidence** (2026-12-21, E-1):
  ai@6.0.351's `FinishReason` is `'stop'|'length'|'content-filter'|
  'tool-calls'|'error'|'other'` and its schema/transport reject
  `finish{interrupted}`; ai@7.1.16 accepts it. The subset discipline
  above stands with the single capability-probed exception in
  ADR-032.
- **Evidence:** R1 §10–§11; user `package.json` (verified);
  DECISIONS D-R1-1, D-R5-1.

### ADR-002 — ESM-only, Node ≥22

- **Decision:** `"type": "module"`, no CJS build, `engines.node
  >=22`. **Alternatives:** dual ESM+CJS (rejected: both SDKs are
  ESM-only; dual builds invite dual-package hazards for an audience
  that cannot use `ai@7` from CJS anyway). **Evidence:** R4 §4.1–4.2;
  R2 §1; R5 §1.4.

### ADR-003 — Zero-dependency core; structural Strands types; optional peers

- **Decision:** package `dependencies` empty. `ai` peer (required by
  `./ai-sdk`/`./next`, optional in `peerDependenciesMeta` so
  core-only consumers install cleanly); `@strands-agents/sdk`
  optional peer, types-only in `./strands-sdk`; AWS AgentCore client
  optional peer, dynamically imported by the SDK transport only.
  Strands dialect uses structural types + guards, never `instanceof`.
- **Alternatives:** hard peer on Strands SDK (rejected: ~48 MB tree +
  hard zod peer forced on remote-topology consumers who only
  translate JSON — R2 §13). **Evidence:** R2 §13; R5 §3.2; ES-16/17
  (as amended by ADR-001).

### ADR-004 — Per-file `tsc` emit (Q-A2: RATIFIED)

- **Decision:** `tsc -b` per-file emit, NodeNext, declaration maps,
  `src` shipped for map resolution. tsdown is the documented revisit
  candidate if entrypoints grow beyond ~12.
- **Alternatives:** tsdown (R4) — rejected for v1: bundler-resolution
  typechecking caveats vs `isolatedDeclarations` + Node-loadability
  proof. **Evidence:** R5 §1.4, §7.2; DECISIONS D-R4-9.

### ADR-005 — Canonical vocabulary is adapter-owned (Q-A13: RATIFIED)

- **Decision:** kebab-case discriminated union mirroring AI SDK
  lifecycle verbs (near-identity outbound mapping), shared base
  (`runId`, `sequence`), intrinsic correlation ids, `data` + `raw`
  escape hatches, `CANONICAL_PROTOCOL_VERSION = "1"`. Concepts align
  with AG-UI (run/step/tool lifecycle) without adopting its types.
- **Alternatives:** AG-UI verbatim (rejected: enum runtime objects,
  generated type surface, state-sync machinery this adapter does not
  need — R5-B §2.4; buys interoperability the brief does not ask
  for). **Consequences:** AG-UI support, if ever wanted, is an
  additive dialect mapping to/from canonical, not a rewrite.
- **Evidence:** R5 §3.3; R4 §2.4 (concepts borrowed, types not).

### ADR-006 — AG-UI dialects and client `ChatTransport` excluded from v1 (Q-A3: RATIFIED)

- **Decision:** no `./ag-ui` subpath, no browser `ChatTransport` in
  v1. `DefaultChatTransport` → `/api/agent` is the client path.
- **Alternatives:** AG-UI input dialect (deferred: additive later);
  browser-direct AgentCore transport (rejected outright: contradicts
  server-only credentials, R3 §7). **Evidence:** R3 §7; R4 §2.2
  lesson weighed and overridden by auth constraints.

### ADR-007 — Legacy WireEvent dialect supported as a compatibility shim (Q-A4: RATIFIED, with conditions)

- **Context:** architect-verified: the user's deployed agent yields
  `{data: WireEvent}` from `agentcore/server.ts`; `lib/wire.ts`
  defines the 12-type union SPEC §6.5.2 lists (exact match verified:
  text/reasoning deltas with `text` fields, tool-input-start/delta,
  tool-call, tool-output(-error), tool-progress, citation, usage,
  error, done). Her route's transcript flattening is
  `User: {text}` / `Assistant: {text}` lines (verified).
- **Decision:** support WireEvent as a recognized envelope family.
  Conditions: (a) isolated in `src/agentcore/legacy-wire.ts`, marked
  `@beta`; (b) discrimination by **fields**, not type string alone —
  legacy `text-delta` is `{text}` while canonical is
  `{blockId, delta, runId, sequence}`; the canonical guard requires
  base fields (RC-12); (c) fixtures recorded from her actual wire
  shapes; (d) README documents the migration path to raw Strands
  events / reference entrypoint; the shim is removable in a future
  major.
- **Alternatives:** drop support (rejected: forces an agent-side
  change on the only real deployment we know exists, for the sake
  of one mapper file — P11). **Evidence:** `lib/wire.ts`,
  `agentcore/server.ts:60-62` (verified); R3 §6.2 normalizer order.
- **Amendment (integration, ADR-036):** condition (a)'s single-file
  wording is amended to the `src/agentcore/legacy-*.ts` module group
  (guard/wire/output split) wired into the envelope normalizer; the
  sole-implementation, citation-registry, stop-reason-table, and
  `@beta` export rulings are in ADR-036. Conditions (b)–(d) stand.

### ADR-008 — Approvals/interrupts: full transport depth, agent-side execution authority (Q-A5: MODIFIED)

- **Decision:** canonical approval/interrupt variants, chunk
  emission, synthetic-result suppression, and resume transport ship
  in v1 (SPEC §5.2/§5.6/§5.7) — **with one required completion:**
  stateless approval resume must actually execute. A fresh agent
  seeded with an unpaired approved `toolUse` cannot run (R2 §7.1
  pairing; providers reject it), so:
  - AgentCore path: the reference entrypoint, on receiving
    `interruptResponses` for an approved call, executes the tool via
    direct invocation (`agent.tool.<name>.invoke`, R2 §6.5), appends
    the tool result, then continues the model loop.
  - In-process stateless path: `StrandsAgentLike` gains an optional
    `invokeTool(toolName, input, toolCallId)` port used only for
    stateless approval resume; `strands-sdk`'s `agentSource`
    implements it via the SDK's direct tool invocation. Without the
    port, a stateless approval-continuation turn fails fast with
    `AdapterConfigurationError` naming the remedy — never silently
    seeds unpaired history.
  - Sessionful topologies resume via native pending execution.
  - Denied approvals need no execution (denial → error result, L-3).
- **Approval integrity:** `approvalId` = Strands interrupt id; no
  HMAC in v1. This is sound **because execution authority is
  agent-side**: a forged approval id matches no pending interrupt
  (sessionful) or triggers execution only of a tool call already
  present in the submitted history with its recorded input
  (stateless direct-execution path revalidates via
  `validateUIMessages` when `tools` is provided, and executes the
  history's input, not a client-supplied substitute). The adapter
  never executes tools itself. Documented in README security notes.
- **Alternatives:** render-only v1 (rejected: ships approval UI that
  cannot complete the loop — worse than either full depth or
  absence). **Evidence:** R2 §8.2, §6.5; R1 §9.8; SPEC §5.2.

### ADR-009 — Client-executed tools: continuation supported, mid-run bridging deferred (Q-A6: MODIFIED)

- **Decision:** v1 supports the native `useChat` client-tool loop:
  history conversion, turn classification, and continuation turns
  (browser executes via `onToolCall`/`addToolOutput`, resubmits, the
  agent continues from seeded history). What defers to v1.1 is
  mid-run parking (Strands tool callback → interrupt → browser →
  resume within one HTTP stream). SPEC must state this distinction
  plainly — the continuation loop is not "deferred".
- **Required mechanism:** canonical `ToolInputAvailableEvent` gains
  `providerExecuted?: boolean` (dialect-set). The Strands dialect
  sets `true` (the agent executes its tools). Chunk layer:
  `providerExecuted = event.providerExecuted ?? (toolName ∉
  clientTools)`. This prevents the double-execution hazard of
  marking a server-executed tool `providerExecuted: false` (which
  would fire client `onToolCall`). `clientTools` remains meaningful
  for custom sources that park execution.
- **Evidence:** R1 §5.3 (`providerExecuted` gates `onToolCall`);
  R2 §6.1; SPEC §5.6 (amended per RC-3).

### ADR-010 — Citations and media degrade without fabrication (Q-A7: MODIFIED)

- **Decision:** web citations → `source-url`. Document citations →
  `source-document` **only** via the documents registry (which
  supplies a real `mediaType`); otherwise → `data` event
  `strands-citation` carrying the full citation + warning
  `citation-document-unresolved`. The SPEC's title + invented
  `text/plain` fallback is **rejected** (P6: `source-document`
  requires a mediaType; inventing one is a fabrication in a
  fidelity contract). Media: inbound (history → Strands) unsupported
  media defaults to `AdapterInputError` (fail fast — silently
  dropping a user's attachment makes the model answer without it);
  outbound (Strands → UI) degrades drop+warn / data-event. S3 files
  → `strands-file-location` data event unless `resolveFileUrl`
  supplied. 10 MB caps both directions.
- **Evidence:** R1 §4 (source-document fields), §9.7; R2 §5.2–5.3;
  TEST-PLAN F10 (already encodes this ruling).

### ADR-011 — Data emission defaults (Q-A8: RATIFIED)

- **Decision:** `sendReasoning: true`, `sendSources: true`,
  `sendUsage: false`, `sendLifecycleData: false`. Sources are
  `source-*` chunks, not `data-*` parts, so strict consumer
  `dataPartSchemas` (R1 R-8) are not endangered by sources-on;
  usage/lifecycle *are* data parts and stay opt-in. All adapter data
  names are `strands-*` namespaced and documented.
- **Evidence:** R1 §9.4, R-8; R2 §5.3 (citations are core value).

### ADR-012 — Stateless history is the default (Q-A9: RATIFIED)

- **Decision:** full canonical history in every payload; agent seeds
  fresh. `history: "sessionful"` is opt-in (new turn only,
  `messageId` dedupe is the agent's duty, recycling divergence
  documented). Session-id derivation still pins the microVM per
  chat, so AgentCore topologies get warm sessions without making
  session state authoritative.
- **Alternatives:** sessionful default (rejected: breaks silently on
  microVM recycling — 15-min idle / 8-h max, R3 §1 — and contradicts
  `useChat`'s history-owning model). **Evidence:** R3 §6.3; R2 §7.1.

### ADR-013 — Prompt mirror `"latest"`; transcript format fixed; FNV-1a session padding (Q-A10: RATIFIED with specification)

- **Decision:** `promptMirror: "latest"` default. The `"transcript"`
  format is fixed exactly as the user's current route produces it
  (verified): one line per user/assistant message with non-empty
  text, `User: {text}` / `Assistant: {text}`, joined by `\n`,
  system messages and empty-text messages skipped, text parts only.
  `prompt-only` mode sends `{prompt: <transcript>}`. Documentation
  must state plainly: prompt-only agents (including the user's
  current `server.ts`) must use `prompt-only` mode or
  `promptMirror: "transcript"`; canonical mode with `"latest"`
  gives them no multi-turn context. Session derivation: sanitize +
  `chat-` prefix + FNV-1a-64 padding (SPEC §6.3). FNV is accepted:
  the session id is a routing pin, not a security token (auth is
  IAM/JWT); SHA-256 would add a Node-crypto dependency to a
  sync, portable code path for no security gain. Collision
  resistance is property-tested (P8).
- **Evidence:** `app/api/chat/route.ts:312-328` (verified); R3 §6.3.

### ADR-014 — License MIT (Q-A11: RATIFIED)

- **Decision:** MIT. **Alternatives:** Apache-2.0 (upstream-matching,
  patent grant) — rejected as unnecessary weight for a community
  adapter; MIT is the ecosystem norm for this class of package (R4
  blueprint). Recorded as a maintainer-values call; changeable only
  before first publish.

### ADR-015 — Name `strands-ai-sdk-adapter`; no placeholder publish (Q-A12: RATIFIED)

- **Decision:** name claimed in `package.json` only. No `0.0.1`
  placeholder publish in this project: publishing is an external
  action requiring the user's go-ahead, and the brief delivers a
  local tarball. README carries the non-affiliation disclaimer
  (R4 §3.2). The name-squatting risk is accepted and recorded for
  publish time.

### ADR-016 — Transport retries are opt-in (Q-A14: RATIFIED)

- **Decision:** `retry.maxAttempts` default 1 (no adapter retry).
  Opt-in retries apply only pre-first-event, only retryable codes
  (409/429/500/402), exponential backoff, abort interrupts. AWS SDK
  internal pre-stream retries remain as-is. **Evidence:** R3 §8.9
  (retry after emission duplicates text); R5 §3.6 (classification is
  data, policy is the consumer's).

### ADR-017 — Persistence: hooks only (Q-A15: RATIFIED)

- **Decision:** `onFinish` with accumulated message + continuation
  (accumulate signature amended to the canonical-history sequence
  by ADR-030; the finish message is its §4.2 merge)
  message-id reuse; storage is a documented consumer pattern. No
  message-store helpers, no stream store in v1. **Evidence:** R1
  §5.6, R-6; storage/tenancy variance across apps.

### ADR-018 — Payload contract v1 + session derivation

- **Decision:** dual-write `{version:1, messages, prompt, messageId,
  chatId, sessionId, trigger, interruptResponses?, approvals?,
  metadata?}` (SPEC §6.3); `buildPayload` escape hatch; session id
  derived server-side per ADR-013, never client-supplied verbatim.
  **Evidence:** R3 §6.3 (messages authoritative survives recycling;
  prompt mirror keeps sample agents working).

### ADR-019 — Middleware: transform pipeline + pure observers

- **Decision:** `CanonicalEventTransform` pipeline (array order,
  factory form, `mapEvents` helper, `toTransformStream` adapter) as
  the primary extension model; observers that cannot mutate/drop/
  reorder and whose exceptions never break the stream; run-level
  wrapping at the source port. Koa-style onion rejected as primary.
  Sequence numbers are re-stamped gapless after transforms; dialects
  assign real sequences at emission (transforms never see
  placeholder zeros). **Evidence:** R5 §3.5; ES-24.

### ADR-020 — Error taxonomy and channel policy

- **Decision:** `AdapterError` hierarchy with literal `code` union,
  `cause`, `retryable`, `Symbol.for` brand (SPEC §8). Channels:
  programmer errors throw synchronously; request-validation failures
  → HTTP 400/413/415 JSON; configuration → 500; **upstream failures
  after the response is committed → masked `error` chunk (HTTP 200)**.
  There is no 502 path: `createRouteHandler` returns the `Response`
  before the source runs (streaming immediacy), so pre-first-event
  transport failures are mid-stream failures by construction. This
  matches the AI SDK's own verified behavior (throw in `execute` →
  `error` chunk, R1 §5.4). Serialized errors allowlisted; client
  text masked by default.
- **Evidence:** R1 §5.4; R5 §3.6; TEST-PLAN TC-H09/H10 amended to
  this ruling (see ARCH-REVIEW-TESTPLAN).

### ADR-021 — Abort: `abort` chunk + `finish{interrupted}` for server-detected cancellation

- **Decision:** server-detected cancellation (source emits
  `run-aborted` while the client is connected) → close open blocks,
  emit `abort` chunk, then `finish` with `finishReason:
  "interrupted"`. Client disconnect → teardown only (no chunks can
  be delivered). Rationale: a stream ending without `finish` leaves
  `finishReason` undefined for every consumer (R1 §5.3, §9.9
  "always send one"); `interrupted` is the honest terminal state.
  The error path remains asymmetric by design (`error` chunk, no
  `finish` — mirroring verified SDK behavior for failed outcomes).
  QA must oracle-prove the abort sequence on both majors.
- **Amendment (integration, ADR-032):** "`finish` with
  `finishReason: \"interrupted\"`" holds only where the installed
  AI SDK accepts it. On ai@6 (which rejects the value — R1's
  identical-`FinishReason` claim superseded by installed-package
  evidence, E-1) interrupted terminals emit `finish{other}` via the
  ADR-032 capability probe; the `abort` chunk and the canonical
  `interrupted` outcome are unchanged on both majors. See ADR-032.
- **Evidence:** R1 §5.5, §9.9; R5 §3.7; TEST-PLAN F14 amended.

### ADR-022 — Test oracle strategy (dual-major)

- **Decision:** every stream fixture passes
  `readUIMessageStream({terminateOnError:true})` + chunk-schema
  validation + SSE-byte assertions, on **both** `ai@6.0.351` and
  `ai@7.1.16`. Negative oracle tests prove the gate bites. Strands
  contract tests run against pinned 1.29.0 **and** 1.19.0 (the
  user's range), plus a latest-1.x drift leg reporting `raw`-routed
  unknowns. Explicit chunk-sequence assertions; snapshots banned for
  streams. **Evidence:** R1 §8; R2 §13; ES-31 (amended by ADR-001).

### ADR-023 — Tool-result content mapping (files stay inside the result)

- **Decision:** canonical tool-result content maps to the chunk
  `output` as: single text → string; single json → value; otherwise
  an array of descriptors (`{type:"text",text}` /
  `{type:"json",value}` / `{type:"file",mediaType,url|data,
  filename?}`). Tool-result media is **not** split into separate
  `file` chunks: splitting loses the tool-result association on the
  inbound round-trip (a file part in an assistant message converts
  to an assistant media block, which providers reject and which
  misattributes the content). Standalone `file` chunks are reserved
  for canonical `file` events. Inbound conversion inverts the
  descriptor array exactly.
- **Evidence:** R2 §5.2 (tool-result content carries media);
  TEST-PLAN §2.3 mapping rule (adopted over SPEC §5.6).

### ADR-024 — Redaction applies to the accumulated final message

- **Decision:** mid-stream output redaction cannot retract streamed
  text under the v6∩v7 subset (no `reset-step`). The adapter emits
  the `strands-redaction` data event + warning, **and**
  `accumulateMessage` applies `replaceContent` to the affected text
  block in the final message delivered to `onFinish`, so
  server-side persistence never retains redacted content. The
  client-held history limitation (useChat resubmits what it
  rendered) is documented in README security notes; consumers
  needing hard redaction must buffer via transform middleware
  (recipe shipped in the contract-layer example).
- **Evidence:** R2 §3.2 (redaction overwrites assembled message);
  L-8 (SPEC §4.7).

### ADR-025 — Canonical data names use dash form

- **Decision:** canonical `data` names are the exact suffix after
  `data-` (`strands-usage`, `strands-lifecycle`,
  `strands-tool-progress`, `strands-structured-output`,
  `strands-citation`, `strands-redaction`, `strands-interrupt`,
  `strands-file-location`, `strands-response`), validated against
  `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` (warning `data-name-invalid`
  otherwise, event forwarded with name sanitized by replacing
  invalid chars with `-`). No dot→dash conversion: conversion
  created round-trip name drift (canonical `strands.usage` → UI
  `data-strands-usage` → canonical `strands-usage`).

### ADR-026 — `runtimeUserId` plumbing via `RunContext.request`

- **Decision:** `RunContext` gains optional `request?: Request`
  (web-standard type; core-safe). The route handler sets it.
  `AgentCoreSourceOptions.runtimeUserId?: string | ((input,
  context) => string | undefined)` replaces the handler-level
  option; the SDK transport sets the command field from it. Identity
  is derived server-side only (R3 §7: `runtimeUserId` is an
  impersonation lever — never from client input).

### ADR-027 — NDJSON tolerance at the source layer

- **Decision:** the SSE parser stays spec-pure. The AgentCore source
  additionally tolerates NDJSON bodies (content-type
  `application/x-ndjson`, or a body whose first non-empty line
  starts with `{` and contains no `data:` framing): each line is a
  frame. The user's current route parser already handles both
  framings (verified comment, `route.ts`), so real deployments emit
  both; tolerance is cheap and fixture-tested.

### ADR-028 — Inbound strictness: corrupt history errors, frontier repairs

- **Decision:** history conversion distinguishes corruption from
  frontier incompleteness:
  - Unpaired `tool-call` in a non-final position, duplicate
    `toolCallId`, tool part in a user message, blank **latest** user
    turn → `AdapterInputError` (fail fast; the request is invalid).
  - Incomplete tool call at the live frontier (continuation turns)
    → kept; incomplete at history end without continuation →
    dropped + `history-repaired` warning.
  - Blank historical user messages → dropped + warning.
  - Unsupported inbound media → `AdapterInputError` (ADR-010).
- **Evidence:** R2 §7.1 pairing invariants; R1 §7.2 incomplete-call
  policy; TEST-PLAN TC-M11/M12/M13 (ratified with the frontier
  distinction).
- **Amendment (integration, R-INT-09 Q-E3-4):** the frontier-drop
  warning above splits by call state. An `input-streaming` frontier
  call (input never completed) dropped at history end warns
  `incomplete-tool-call-dropped`; an `input-available` or
  approval-state frontier call (complete but unpaired in submitted
  history) dropped at history end warns `history-repaired`. Both
  codes already exist in the 27-code registry (ADR-029); no new
  code. SPEC §4.3 states the split; TC-M22 stands with its
  `input-streaming` companion assertion.

### ADR-029 — Warning registry amended 25 → 27 codes (Q-TP1, Q-TP2)

- **Decision:** the `AdapterWarningCode` registry is amended from 25
  to 27 codes, adding:
  - `model-retry-restream` — a model-call retry re-streamed after
    the failed attempt had already emitted content; the draft
    content is retained and the retry's content concatenates (no
    retraction under the v6∩v7 subset). Emitted at the Strands
    dialect retry transition only when the failed attempt emitted
    at least one canonical content event that remains in the
    stream; `eventType: "step-finished"`. Reuse of
    `text-truncated` rejected (defined for abnormal terminals).
  - `input-redacted` — upstream input redaction
    (`modelRedactionEvent.inputRedaction`) was applied to input
    content; history-side concern, no stream content changed.
    Emitted once per `modelRedactionEvent` carrying
    `inputRedaction`; no data event; the warning message must not
    embed redacted or replacement content. Reuse of
    `output-redacted` rejected (misdescribes the input case).
- **Context:** Q-TP1/Q-TP2 (TEST-PLAN revision) exposed two real
  degradations the closed 25-code registry could not express; P6
  requires degradations to be loud. The registry is unpublished;
  architect amendment is the mechanism for additions.
- **Evidence:** ARCH-SPOTREVIEW-RC123 §3 (full reasoning, union
  insertion points, emission sites).

### ADR-030 — `accumulateMessage` returns canonical history form (Q-E1-1)

- **Decision:** `accumulateMessage` returns
  `{ messages: readonly CanonicalMessage[]; outcome: RunOutcome }`
  — a message sequence in canonical history form (§4.3), never one
  assistant message with inline `tool-result` parts. Accumulation
  applies the splitting rule (SPEC §3.6): parts fold into a current
  assistant segment, a pending `tool` message collects results and
  flushes when a non-`tool-result` part arrives with every call in
  the segment paired, or at `step-finished` / run terminal;
  unpaired calls stay in their segment; `run-started.messageId`
  goes on the first segment only. §4.2 gains the merge rule
  (consecutive assistant segments separated only by `tool`
  messages merge into one UI message), so
  `RouteFinishEvent.message` is built by merging the sequence.
  §4.4 fails fast: a `tool-result` part inside an `assistant`
  message is corrupt canonical history → `AdapterInputError`
  (ADR-028).
- **Context:** E1 implemented inline placement because §3.6's
  "the final `CanonicalMessage`" left no separate tool message.
  Inline placement creates a second canonical shape every consumer
  must special-case: `canonicalToStrandsMessages` (§4.4) has no
  tool-result case in its assistant mapping, so a persisted
  accumulated message re-entering history would silently lose
  results — a P5 pairing violation and P6 silent degradation. The
  spec defect was in the signature, so the fix is in the
  signature, not a documented exception. E1's finish-hook
  persistence concern dissolves under the §4.2 merge rule.
- **Evidence:** ARCH-CONSULT-E1 Q-E1-1 (full reasoning); SPEC
  §3.6/§4.2/§4.3/§4.4/§10.2 as folded; TEST-PLAN TC-D01…D04,
  AC-13. Single-message return rejected because it forced a
  second canonical shape.

### ADR-031 — Emitter warnings are values on the transition result (Q-E1-2)

- **Decision:** the intent seam stands (`TranslatorIntent` =
  repaired canonical event), and `ChunkEmitter<Output>` returns
  `ChunkEmitterResult<Output> | undefined`
  (`{ outputs, warnings }`; `undefined` = no outputs, no
  warnings). `transition` aggregates tracker warnings, then
  emitter warnings in intent order — one warning channel. The
  driver wraps the `transition` call: any throw (including an
  emitter throw) settles via the synthetic `run-error` terminal;
  nothing throws across the boundary once streaming starts (P4).
  Core owns `providerExecuted` resolution and locking; intents
  carry the locked value and the emitter forwards it verbatim,
  never re-resolving from `clientTools`. The emitter owns the
  §5.6 mapping (ADR-023 descriptors, source dedup, data-name
  validation, framing); `raw` drops silently (the ingress
  `unknown-event` warning is the recorded one, TC-T16).
  Side-channel warning callbacks are rejected.
- **Context:** as built, the emitter had no warning channel while
  §5.6 assigns it three warning-producing duties (`source-deduped`,
  `data-name-invalid`/`data-name-reserved`, ADR-023 descriptor
  mapping) and core trackers pass `source`/`data`/`raw` through
  untouched — those warnings had nowhere to go except a callback
  untestable in pure transition tests (TC-T15 asserts them at
  translator level) and a second path beside
  `TransitionResult.warnings`. Separately, an emitter throw could
  escape `driveTranslator`, violating P4.
- **Evidence:** ARCH-CONSULT-E1 Q-E1-2 (full reasoning); SPEC
  §5.5/§5.6 as folded; TEST-PLAN TC-T15/T16/T26/T27. Q-E1-3 is
  ruled in the same consult without a new ADR: authoritative tool
  input is forwarded with `tool-input-unparseable` when fragments
  fail to parse (SPEC §5.4 matrix, TC-T07a/b/c, A01a/b); the
  27-code registry (ADR-029) stays closed.

### ADR-032 — Finish-reason capability probe (amends ADR-021; ADR-001 exception) (R-INT-02, Q-E3-5)

- **Context:** ADR-021 requires `finish{finishReason:"interrupted"}`
  for server-detected cancellation and approval pauses; ADR-001
  requires emitting only the v6∩v7 chunk subset. R1 claimed
  `FinishReason` (including `"interrupted"`) is identical across
  majors. Installed-package evidence (2026-12-21, E-1) supersedes
  that claim: ai@6.0.351's `FinishReason` is `'stop'|'length'|
  'content-filter'|'tool-calls'|'error'|'other'`, its
  `uiMessageChunkSchema` rejects `finish{interrupted}`, and its
  `DefaultChatTransport` throws `AI_TypeValidationError` on the
  chunk; ai@7.1.16 accepts it. (v6 `readUIMessageStream` tolerates
  the chunk, which is why ADR-021's oracle proof passed; only
  schema-validating paths reject it.) Unconditional `"interrupted"`
  breaks every v6 abort and approval pause in the user's ai@^6 app;
  never emitting it loses ADR-021's honest terminal state on v7.
- **Decision:** the chunk pipeline probes the installed
  `uiMessageChunkSchema` once per process
  (`src/ai-sdk/finish-reason-probe.ts`, resolved before the emitter
  is created in `canonicalToUIMessageChunks`). Interrupted
  terminals (aborts, approval pauses) emit `finish{interrupted}`
  only when the installed major accepts it, else the subset-safe
  `finish{other}`. The `interruptedFinishReason` option overrides
  the probe; probe failure falls back to `"other"`. The canonical
  outcome keeps `"interrupted"` server-side on both majors; the
  `abort` chunk is unchanged and valid on both. The synchronous
  `normalizeFinishReason` helper is subset-safe
  (`interrupted → "other"`); only the chunk pipeline emits the
  probed value. Split-install caveat: the probe reads the
  server-installed `ai`; where server and client majors differ,
  consumers pin `interruptedFinishReason`.
- **Alternatives:** always `"other"` (rejected: amends ADR-021 away
  on v7 for no v7 benefit); always `"interrupted"` with v6 dropped
  from the peer range (rejected: uninstallable in the user's app,
  inverting ADR-001); a consumer `version` option (rejected:
  probing verifies capability against the actual peer instead of
  sniffing versions or trusting a declaration).
- **Consequences:** ADR-001's subset discipline gains one
  capability-probed exception; ADR-021's honest terminal state
  holds on v7 and degrades safely on v6. TEST-PLAN F14/F15
  normative sequences are major-parameterized (v7
  `finish{interrupted}`, v6 `finish{other}`); TC-H24 records the
  split. Any further dual-major subset exception, or making
  `interrupted` unconditional, returns to the architect.
- **Evidence:** ARCH-CONSULT-INTEGRATION §3 (R-INT-02), E-1 probe
  against installed ai@6.0.351 / ai@7.1.16 (2026-12-21); Q-E3-5.

### ADR-033 — UI step deferral for tool-calls steps (R-INT-01)

- **Context:** canonical steps are model calls (SPEC §5.2), so
  `step-finished(tool-calls)` correctly closes the model-call step
  before tool execution begins. UI steps are message-part
  groupings, and TEST-PLAN §2.3 F04 normatively places
  `tool-output-available` before `finish-step`. The architect's
  probe (E-2) fed E2-order canonical events through the pre-ruling
  pipeline: oracle-legal on both majors, but the chunk stream
  synthesized a second step around the tool output, producing an
  extra empty UI step and wrong final parts (`step-start,
  dynamic-tool(output), step-start, step-start, text`).
- **Decision:** canonical order is unchanged (moving the canonical
  finish after tool outputs would falsify step semantics, usage
  attribution, and retry/lifecycle timing). The core translator
  defers the UI `step-finished(tool-calls)` intent until the
  step's input-available tool calls settle: `TranslatorState`
  carries the pending input-available call ids plus a stored
  `DeferredStepFinish` (stepId, finishReason, usage). Settling
  events (`tool-output-available` non-preliminary,
  `tool-output-error`, `tool-output-denied`) emit inside the
  still-open UI step — never synthesizing a step while a deferral
  is pending, including for tolerant unknown/already-settled
  outputs — and when the pending set empties the deferred
  `step-finished` intent (original usage) emits immediately after
  the settling output. `tool-progress` and
  `tool-approval-requested` emit inside the step without settling.
  Flush rules: before the next `step-started`; at `run-finished`
  (any reason, including `interrupted` approval pauses) as
  `tool-calls`; at `run-error` as `step-finished{error}` (F12
  framing, including the fail-mode synthetic terminal); never at
  `run-aborted` (F14 framing is `abort` → `finish` with no
  `finish-step`). Blocks and incomplete inputs still close at the
  canonical finish; only the finish intent waits. The chunk
  emitter needs no structural change (it maps intents 1:1), so
  lifecycle step data moves with the deferred finish.
- **Integration judgment calls (recorded):** (1) a
  `tool-input-error` arriving after availability settles the call
  (it is a terminal call status): not settling would strand the
  deferral until a terminal flush and misplace the step boundary.
  (2) A second `step-finished` arriving while a deferral is
  pending flushes the stored finish and drops the duplicate with
  a `block-not-open` warning (one finish per step; the duplicate
  is a protocol violation, repaired loudly, never double-emitted).
- **Alternatives:** reorder canonical events (rejected above);
  synthesize the extra UI step and amend F04 (rejected: an empty
  step part is a rendering defect the mapping layer can avoid
  without touching canonical truth).
- **Consequences:** F04/F05/F07 match TEST-PLAN §2.3 on both
  majors; canonical observers and transforms still see true
  canonical timing; `accumulateMessage` (canonical-level) is
  unaffected. Any change to the flush semantics returns to the
  architect if F07/F15 oracle evidence contradicts these rules.
- **Evidence:** ARCH-CONSULT-INTEGRATION §2 (R-INT-01), E-2 probe
  (2026-12-21); `src/core/translator/step-deferral.ts`,
  `step-tracker.ts`, `route.ts`, `step-deferral.test.ts`.

### ADR-034 — Canonical file locations (S3 fidelity) (R-INT-04)

- **Context:** Strands media blocks can carry S3 locations instead
  of bytes. The pre-ruling dialect synthesized media types
  naively (`` `${kind}/${format}` `` — csv→`application/csv`,
  docx→`application/docx`, mov→`video/mov`, jpg→`image/jpg`) and
  discarded bucket/key/region (E-5): wrong media types invented
  and the durable location lost — a P6/ADR-010 violation in
  spirit. The dialect already had a correct format table
  (`mediaTypeForFormat`) returning `undefined` for unknown
  formats.
- **Decision:** `CanonicalFile` gains an optional
  `location?: CanonicalFileLocation`, where
  `CanonicalFileLocation = { kind: "s3"; bucket: string;
  key: string; region?: string }` (exported from `./core`).
  Media types derive only through the Strands format table; an
  unmapped format yields no media type at all (mapping a
  Strands-supplied `format` through the SDK table is translation,
  not invention). S3 source + known format becomes a canonical
  file `{ mediaType, location, filename? }` (document `name` →
  `filename`); standalone media emits a canonical `file` event
  so the chunk edge owns resolve/degrade, and tool-result media
  becomes file content of the same shape. S3 source + unknown
  format fabricates nothing: standalone degrades to a
  `strands-file-location` data event carrying
  `{ bucket, key, region?, format }` plus
  `unsupported-media-dropped`; a tool-result item drops with the
  same warning (media-representation drops warn
  `unsupported-media-dropped`, never `history-repaired`). At the
  chunk edge, a location-only standalone file goes through
  `resolveFileUrl(file)` (the file carries `location`): resolved
  → `file` chunk; unresolved → persistent
  `data-strands-file-location` with `{ mediaType,
  uri: "s3://bucket/key", bucket, key, region?, filename? }`
  plus `unsupported-media-dropped` (canonical files carrying an
  `s3://` URL instead of a location keep the existing handling).
  Tool-result descriptors carry the location additively —
  `{ type:"file", mediaType, location:{kind:"s3",bucket,key,
  region?}, filename? }` under the amended exact-key rule — and
  are **not** URL-resolved in v1 (round-trip fidelity outranks
  display convenience; a signed URL persisted in history would
  expire and lose the S3 identity). Inbound recognition accepts
  the location-bearing shape exactly and reconstructs
  `CanonicalFile.location`. `canonicalToUIMessages` degrades
  location-only file parts to `data-strands-file-location` data
  parts. Canonical→Strands conversion reconstructs the S3 media
  source `{ location: { bucket, key, region? } }` for
  image/audio/video/document; an unmappable media type with a
  location drops with `unsupported-media-dropped`.
- **Alternatives:** keep naive synthesis (rejected: invents media
  types and loses locations); resolve tool descriptors to signed
  URLs (rejected for v1 above); drop S3 media outright (rejected:
  silent fidelity loss where a lossless canonical form exists).
- **Consequences:** lossless S3 round-trips (bucket/key/region
  intact); no invented media types (ADR-010 upheld). If QA finds
  the location-bearing descriptor breaks real `useChat`
  rendering, the descriptor shape returns for re-ruling.
- **Evidence:** ARCH-CONSULT-INTEGRATION §5 (R-INT-04), E-5
  (2026-12-21); TEST-PLAN F36.

### ADR-035 — Checkpoint pause semantics (R-INT-03)

- **Context:** the Strands `checkpoint` stop reason means the
  agent paused for durable execution; `AgentResult.checkpoint`
  carries the resume token (position + cycle index, not
  conversation state), populated only for checkpoint stops, and
  resume takes `{ checkpointResume: { checkpoint } }` (E-4). The
  pre-ruling dialect mapped the reason while discarding the
  payload — destroying the only resume token.
- **Decision:** `interrupt|checkpoint → interrupted` (a checkpoint
  stop is a pause awaiting resume, not a completed `other`
  finish). On a checkpoint stop with a valid JSON-object payload
  (in-process checkpoint objects serialize through `toJSON()`),
  the dialect emits a persistent canonical `data` event
  `{ name: "strands-checkpoint", data: <checkpoint JSON>,
  transient: false }` immediately before
  `run-finished{interrupted}`, so the token persists in
  accumulated UI history; `StrandsAgentResultData.checkpoint?:
  JsonValue` carries the parsed payload. A malformed/non-object
  payload warns `unknown-event` and still finishes `interrupted`;
  an absent payload finishes `interrupted` and fabricates
  nothing. `strands-checkpoint` joins the registered dash-form
  data names (ADR-025). v1 does **not** auto-resume checkpoints:
  payload contract v1 has no resume mode and the SDK feature is
  experimental; the data part is an opaque agent-side resume
  token for manual `checkpointResume` use. Adjacent correction:
  `limitStructuredOutputAttempts → error` (structured-output
  exhaustion is a failure to produce valid output, not
  token-length exhaustion; SPEC §5.3 wins over the dialect's
  earlier `length` mapping).
- **Alternatives:** `checkpoint → other` (rejected: misreports a
  pause as a completion); preserve the payload only in
  `RunOutcome` (rejected: the outcome is server-side and
  transient; the data event is what survives into history);
  auto-resume in v1 (deferred: needs a payload/transport ruling).
- **Consequences:** resume tokens survive into UI history;
  automatic resume is future work requiring a new ruling.
  TEST-PLAN F35 pins the fixture (data part present, finish
  `interrupted` on v7 / `other` on v6 per ADR-032).
- **Evidence:** ARCH-CONSULT-INTEGRATION §4 (R-INT-03), E-4
  installed-SDK docs (2026-12-21).

### ADR-036 — Legacy dialect single implementation (amends ADR-007) (R-INT-05)

- **Context:** both integration branches implemented the legacy
  WireEvent dialect (E2 in `src/strands/legacy-*.ts`, E3 in
  `src/agentcore/legacy-*.ts`). Legacy frames arrive through the
  AgentCore envelope normalizer, where ADR-007 requires
  isolation; two implementations will diverge. E3's mapper was
  the one wired into the normalizer but lacked document-citation
  registry resolution and defaulted unknown stop reasons to
  `stop` (SPEC: `other`); E2's mapper had the fidelity but the
  wrong home and duplicated run framing the normalizer owns.
- **Decision:** the sole legacy implementation lives in the
  `src/agentcore/legacy-*.ts` module group (guard/wire/output
  split), wired into the envelope normalizer; ADR-007's
  single-file wording is amended accordingly. E2's strands-side
  implementation and its `./strands` exports
  (`legacyEventsToCanonical`, `isLegacyWireEvent`,
  `LegacyWireEvent`) are deleted; its citation-registry fidelity
  is ported into the agentcore mapper and its tests ported into
  the agentcore normalize tests (F31–F34 coverage must not
  shrink). `DocumentRegistryEntry` moves to core (adapter-owned
  config type alongside the canonical source types; `./strands`
  re-exports it for compatibility) so the legacy mapper resolves
  document citations with §5.3 fidelity — web citations dedupe
  by url+title → `source` (url); document citations resolve via
  `documentIndex` → registry → `source` (document); unresolved →
  `strands-citation` data + `citation-document-unresolved` —
  without breaking FF-1 (`agentcore` still imports nothing from
  `strands`; `options.strands.documents` threads through the
  normalizer). Legacy stop-reason mapping uses the amended SPEC
  §5.3 table (`endTurn→stop`, `maxTokens→length`,
  `toolUse→tool-calls`, `contentFiltered|refusal→content-filter`,
  `interrupt|checkpoint→interrupted`, `cancelled→aborted`,
  `limitStructuredOutputAttempts→error`, `pauseTurn`/unknown→
  `other`). Public surface: `isLegacyWireEvent` +
  `LegacyWireEvent` export from `./agentcore` at `@beta`; no
  standalone legacy translator is exported (the normalizer is
  the public path).
- **Alternatives:** keep the strands-side mapper and have the
  normalizer import it (rejected: breaks FF-1 and ADR-007's
  isolation); keep both behind a shared helper (rejected: two
  surfaces to remove in a future major, divergence risk remains).
- **Consequences:** one legacy surface to remove in a future
  major; F31–F34 pin parity, including legacy document-citation
  registry resolution and unknown-stop-reason → `other`.
- **Evidence:** ARCH-CONSULT-INTEGRATION §6 (R-INT-05)
  (2026-12-21); ADR-007 conditions (b)–(d) stand.

### ADR-037 — Dialect seam port in core; root pre-wired composition (R-INT-08, Q-E3-1)

- **Context:** FF-1 forbids `agentcore → strands`, yet consumers
  need `agentCoreSource({ transport })` to work from the root
  import (SPEC §6.5/§6.6 assume Strands frames translate by
  default). The pre-ruling seam types lived in `agentcore`, and
  Strands-shaped frames without a translator degraded to `raw` +
  `unknown-envelope` — a silent empty run hiding a wiring
  mistake.
- **Decision:** the seam contract lives in core
  (`src/core/ports.ts`): `StrandsDialectPort` —
  `{ isEvent(value: unknown): boolean; translate(events:
  AsyncIterable<unknown>, options?: StrandsDialectOptions):
  AsyncGenerator<CanonicalEvent, RunOutcome> }` — and
  `StrandsDialectOptions` (documents, maxToolInputBytes,
  showStructuredOutputTool, onWarning, plus `runId`/`messageId`/
  `signal` forwarding; no `onUnknownEvent`). The port is named
  `StrandsDialectPort`, not `…Translator`, to avoid collision
  with the dialect's internal translator class. `./strands`
  exports `strandsDialectTranslator: StrandsDialectPort`
  (`isEvent` is `isStrandsStreamEvent`; `translate` wraps
  `strandsEventsToCanonical`, forwards run identity, and derives
  the `RunOutcome` from the terminal canonical event). The
  normalizer consumes the port from core and passes its
  runId/signal through the seam options (re-stamping
  runId/sequence regardless). Root composition (`src/compose.ts`,
  re-exported by `src/index.ts`) exports a wrapped
  `agentCoreSource` defaulting `strandsTranslator` to
  `strandsDialectTranslator` (consumer-overridable); the
  `./agentcore` subpath export remains unwrapped, and subpath
  consumers pass `strandsTranslator: strandsDialectTranslator`
  from `./strands` explicitly (documented). Root compositions
  `translateStrandsStream` / `toStrandsInput` live in
  `src/compose.ts` (wiring only). **Missing-translator behavior:**
  Strands frames reaching the unwrapped `./agentcore` normalizer
  without a translator fail the run with a configuration error
  (`AdapterConfigurationError` surfaced as `run-error`) naming
  the missing wiring — recognition is by Strands discriminator
  name only (a fixed set of wire `type` strings); no dialect
  translation logic lives in `agentcore` (FF-1 preserved).
- **Alternatives:** let `agentcore` import Strands guards only
  (rejected: erodes FF-1 for a wiring convenience the root
  composition provides cleanly); require explicit injection from
  every consumer (rejected: the happy path must work from one
  import); degrade unwired Strands frames to `raw` (rejected:
  silently completing an empty run hides the wiring mistake —
  P6 loud degradation).
- **Consequences:** the happy path is one import; edge isolation
  is preserved; subpath users wire explicitly. Root-import smoke
  (TEST-PLAN §16.8 case) proves Strands frames translate
  end-to-end from the root and fail loudly from the unwrapped
  subpath.
- **Evidence:** ARCH-CONSULT-INTEGRATION §9 (R-INT-08),
  §13 root-barrel ruling (2026-12-21); Q-E3-1 option (a).

### Ratification of DECISIONS.md "architect-ratified" items

All 35 items marked architect-ratified are **confirmed**, with two
recorded modifications: D-R1-15 (JSON coerce: circular structures
take the tool-error path, not `"[Circular]"` stringification — P6;
BigInt→string, Date→ISO, Map→object, Set→array coercions stand,
each warned) and D-R5-3 (resumable streams out, but the route
handler answers `GET` with `204` so `reconnectToStream` semantics
hold at HTTP level). All 30 "proposed" items are ruled by
ADR-001…ADR-031 above; P1 updates DECISIONS.md statuses to
architect-ratified with ADR references. Integration rulings
R-INT-01…R-INT-11 (ARCH-CONSULT-INTEGRATION, 2026-12-21) are
recorded as ADR-032…ADR-037 above plus the amendment notes on
ADR-001, ADR-007, ADR-021, and ADR-028; DECISIONS.md carries the
dated integration-rulings summary.

### QA triage rulings (ADR-038 … ADR-047)

Recorded 2026-12-21 from ARCH-QA-TRIAGE (architect triage of
QA1/QA2/QA3 at commit `838f076`). These rulings bind the B0–B7 fix
batches; each was verified against source before being written.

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

### ADR-048 — `event-restamped` warning code (31st)

**Source:** ARCH-CONSULT-ROUND4 Q-B1-1 (amends ADR-046.2's count).
**Ruling:** the registry grows to **31 codes** with
`event-restamped` — a canonical event arrived with a foreign
`runId` or a non-advancing `sequence` and was restamped onto the
run's cursor (§5.5). The translator's `restampEvent` repair sites
emit it; `unknown-event` retains its meaning (unrecognized event or
block shape). Only contract-violation repairs emit the new code:
by-design re-stamping (AgentCore normalizer passthrough adoption
per SPEC §6.5, post-transform `restampSequences`) never warns.
Registry change mechanics per ADR-046.2 (`warnings:update` +
reviewed snapshot diff + changeset + SPEC §3.5). Rationale: QA2-D47
established that mislabeled warning codes are a defect class; a
recognized-and-repaired event is not unknown.

### ADR-049 — Cleanup grace is one macrotask turn (amends ADR-039.3)

**Source:** ARCH-CONSULT-ROUND4 Q-B1-2.
**Ruling:** ADR-039.3's "microtask grace" is replaced: the grace is
defined by progress class, not by count. `returnIteratorBounded`
races `iterator.return()` against the abort promise plus a
**one-macrotask grace** — a cleanup already settling through
microtasks (nested generator returns, transport teardown) always
wins within one macrotask turn at any nesting depth, while a
cleanup parked on timers or I/O is abandoned. Fixed
microtask-count graces are prohibited (depth-dependent; B1's
handler repro failed at `destroys() === 0` under two microtasks).
`returnIteratorBounded` is the only bounded-cleanup mechanism; no
module hand-rolls its own grace (B4's `closePump` 100-microtask
loop is replaced with the shared primitive). Settlement still
happens on abort-race win, not after cleanup.

### ADR-050 — Timeout is server provenance (amends ADR-039.5)

**Source:** ARCH-CONSULT-ROUND4 Q-B1-3.
**Ruling:** provenance `"signal"` means the run signal aborted for
a client-side cause (disconnect, consumer cancellation).
`"server"` means the source emitted `run-aborted` without the
signal firing, **or the signal aborted because a deadline fired**
(`TimeoutError` reason from `AbortSignal.timeout` / `timeoutMs`) —
the client is still connected and must be told via the `abort`
chunk. A deadline-aborted run's synthetic `run-aborted` carries the
fixed reason `"The run exceeded its time limit."` A timeout is an
aborted outcome, never an error. Verified: `AbortSignal.any`
propagates the first-firing input's reason, so the reason split is
correct under both disconnect/timeout races; without the abort
chunk a v6 client sees finish{other} + `isAborted: false` for a
timed-out run (ADR-032 probe), indistinguishable from completion.

### ADR-051 — Declaration fidelity ships; PK2 budgets re-set (amends ADR-046.5, ES-05)

**Source:** ARCH-FINAL-REVIEW Q-B7-1.
**Ruling:** `.d.ts` ships with full TSDoc prose and `.d.ts.map`
ships; JS comments stay stripped and `.js.map` stays excluded.
PK2 budgets: tarball ≤ 550,000 B, unpacked ≤ 2,600,000 B.
Measured (2026-12-21, full emit vs stripped dist): prose delta
+268,278 B, declaration maps +193,952 B → projected unpacked
2,325,575 B, tarball ≈470–475 KB. PK2's original numbers were a
ratchet (TEST-PLAN: "actual +20%"), never an external constraint;
tag-only declarations make editor hover — the primary docs
surface for an unpublished library — blank, and leave G19
enforcing tags instead of documentation. `src` ships (declaration
maps resolve into it; contract-layer consumers read it); `.js.map`
(618 KB) does not. Gate additions: shipped `.d.ts` prose asserted
present, entrypoint declaration-map sources asserted resolvable
to shipped `src`, both bite-proven. SPEC §1.2/TEST-PLAN PK2
amended in the B8 batch.

### ADR-052 — Hook `beforeToolCall` interrupts correlate to tool approvals (extends ADR-038.5)

**Source:** ARCH-FINAL-REVIEW Q-B7-2.
**Ruling:** `hook:beforeToolCall:<toolUseId>:<name>` interrupts
correlate to their tool call and emit `tool-approval-requested`
under the full ADR-038.5 discipline (tracked tool, finalized
input, no `reason` fabrication). Verified in
`@strands-agents/sdk@1.29.0`: `BeforeToolCallEvent.interrupt()`
mints `hook:beforeToolCall:${toolUseId}:${name}`
(`hooks/events.js:265`); interventions `confirm()` — the SDK's
flagship approval pattern, beforeToolCall-only — raises through
it and evaluates resumes with `defaultEvaluate`, which accepts
only bare `true`/`'y'`/`'yes'`. Resume response shape therefore
splits by id grammar: `tool:*` → `{ approved, reason? }`
(unchanged); `hook:beforeToolCall:*` → bare boolean (denial
reasons not forwarded to hooks). Topology unchanged (ADR-038.3):
stateless executes approved calls via `invokeTool` (hook does
not re-run — documented), sessionful resumes natively.
Entrypoint/mock accept `response === true ||
response.approved === true`. `beforeModelCall`, `beforeTools`,
and multi-agent hook interrupts carry no single tool call and
remain generic `interrupt-requested`. Fixture F15c recorded from
the real SDK; tests TC-S-HOOK1…5.

### ADR-053 — Single public `InferUIMessageMetadata` (API surface integrity)

**Source:** ARCH-FINAL-REVIEW §6.5.
**Ruling:** one `@public` definition (`ai-sdk/chunk-emitter.ts`);
`next/chat-types.ts` imports and re-exports it; root exports it.
The `@internal` duplicate referenced by public signatures
(`ae-incompatible-release-tags`) and the root
`ae-forgotten-export` warnings are defects. Goldens must contain
no `ae-` warnings; a gate assertion enforces it. General rule:
a public signature never references a type that is internal or
unexported from its entry point.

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

## 4. Architectural fitness functions

Each function is a command or probe in CI/QA. A red fitness function
blocks delivery; it is never waived by argument.

| # | Fitness function | Proves | ES |
|---|---|---|---|
| FF-1 | `boundaries` + `import-x/no-cycle` lint at error | Layering P1 (core imports core only; dialects never import each other) | ES-14 |
| FF-2 | Bare-Node import of built `./core` with no SDKs installed | Zero-dep core (P1, ADR-003) | ES-16 |
| FF-3 | Oracle suite on ai@6 + ai@7 (every fixture, terminateOnError) | Stream correctness P5 (ADR-022) | ES-31* |
| FF-4 | Exhaustiveness probe (add union variant → compile/lint must fail) | Union discipline P5 | ES-11 |
| FF-5 | Lint bite-probes (nested ternary, floating promise files must fail) | Code bar is mechanical, not aspirational | ES-09/10 |
| FF-6 | API Extractor golden diff + changeset agreement | Evolvability (attribute 4) | ES-36/39 |
| FF-7 | Fresh-install matrix (Node 22/24 × ai 6/7) + subpath imports | "npm install and just use it" (P11) | ES-33* |
| FF-8 | E2E observations (≥3 incremental DOM states, tool render, abort latency, screenshots) | Whole-chain truth (P12) | ES-34 |
| FF-9 | Coverage ratchet (90/90/90/85; 100% branch state machine + SSE parser) | Testability (attribute 3) | ES-32 |
| FF-10 | Warning-code completeness: every warning named in SPEC/TEST-PLAN exists in `AdapterWarningCode` (grep cross-check in QA) | Loud degradation (P6) | ES-25 |
| FF-11 | Transcript golden test (payload `prompt-only` bytes vs fixed format, ADR-013) | Legacy compat (P11) | ES-02* |
| FF-12 | Backpressure pull-counter tests (consumer pulls bound upstream pulls) | P9 | ES-23 |
| FF-13 | Strands contract legs (1.29.0 + 1.19.0 + latest drift report) | Dialect fidelity | ES-17* |
| FF-14 | Tarball sha256 freshness (evidence bundle void on source change) | Honest verification | ES-40 |

(* = ES item as amended by ADR-001.)

## 5. "Questions for the Architect" protocol

1. **How to ask.** Route through the manager with: (a) the question
   in one sentence; (b) context (which module/decision it blocks);
   (c) options considered (≥2, or "no viable option found" with
   evidence); (d) evidence (research section, doc URL, installed
   type, or probe output — never memory); (e) your recommendation;
   (f) blocking scope (which files/modules wait on the answer).
2. **How I answer.** As an ADR in this file (new number) or a
   ruling appended to the relevant ADR, with reasoning and evidence.
   The manager folds the ruling into SPEC/DECISIONS and updates
   statuses. Answers bind the team from the moment they are
   recorded here.
3. **No silent deviation.** Implementing against an ADR without a
   superseding ADR is a defect, even if the code is better.
   Superseding requires new evidence, recorded in the new ADR.
4. **Blocking discipline.** A blocking question halts only the
   modules in its stated scope; the rest of the team continues.
   Non-blocking questions are answered in batch at the next review
   loop.
5. **Engineering fallbacks.** SPEC §13 Q1–Q7 fallbacks are
   pre-approved: engineers may take them without re-asking,
   recording the choice in the PR description and QA evidence.
   Anything outside those fallbacks is a question, not a judgment
   call.
6. **Review loops.** At each loop (post-implementation, post-QA),
   the architect re-reviews against this document's principles and
   fitness functions. Criticisms return as required changes with
   section-level precision, as in ARCH-REVIEW-SPEC.md.

*End of ARCHITECTURE.*
