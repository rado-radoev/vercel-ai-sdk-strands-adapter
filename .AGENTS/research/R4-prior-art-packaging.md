# R4 — Prior Art + npm Packaging Research

**Project:** npm-installable TypeScript adapter between Vercel AI SDK `useChat` and Strands Agents SDK in Amazon Bedrock AgentCore Runtime
**Researcher:** R4 (prior art + npm packaging)
**Date:** 2026-12-21 (America/Los_Angeles) · Node v24.22.1 · npm 10.9.4
**Scope:** Evidence only. No adapter implementation code in this report.

## Executive verdict

1. **No direct, installable Strands ↔ AI SDK UI (`useChat`) adapter exists on npm as of 2026-12-21.** The gap is real. The closest prior art is (a) `@ag-ui/aws-strands` (Strands → AG-UI, not → AI SDK UI), (b) the AWS `bedrock-agentcore` TypeScript SDK (AgentCore runtime + tool integrations, not a `useChat` stream translator), and (c) a hand-written ~50-line AG-UI→AI SDK bridge described in an `agui-strands` skill doc. None gives `npm install X; import { … }` for the user's exact path (Next.js `/api/agent` route → AgentCore → `useChat`).
2. **All five candidate npm names are free (404).** Recommend **`strands-ai-sdk-adapter`** (unscoped, discoverable, descriptive without claiming official status), with a README disclaimer. Reserve a personal scope later if the maintainer wants one; do not squat `@strands-agents/*` or `@ai-sdk/*` (official scopes).
3. **Package as ESM-only TypeScript, Node ≥22, built with `tsdown`, validated with `publint` + `@arethetypeswrong/cli`, tested with `vitest`, versioned with Changesets.** Both `ai@7.1.16` and `@strands-agents/sdk@1.29.0` are `"type": "module"` ESM-only with `engines.node >=22`; dual ESM+CJS would fight the ecosystem for no user benefit. Make `ai` and `@strands-agents/sdk` (and any AWS client) **optional peers** behind subpath exports so the core translator stays dependency-light and edge-safe where possible.
4. **Next.js route must be `runtime = 'nodejs'` + `dynamic = 'force-dynamic'`** when it calls AWS SDK / AgentCore with the Node credential chain. Edge is possible only with explicit credentials + fetch-based signing and must be an opt-in subpath, never the default.

---

## 1. Prior art — Strands / AgentCore ↔ Vercel AI SDK

### 1.1 Searches run (evidence of absence)

Commands (2026-12-21):

```bash
npm view strands-ai-sdk-adapter name version time.modified description   # → E404
npm view ai-sdk-strands-adapter …                                        # → E404
npm view strands-vercel-adapter …                                        # → E404
npm view vercel-ai-strands-adapter …                                     # → E404
npm view strands-ui-stream-adapter …                                     # → E404
npm view @strands-agents/ai-sdk …                                        # → E404
npm search strands --json      # 20 results, listed in §1.2
npm search agentcore --json    # 20 results, listed in §1.2
npm search "ai-sdk adapter" --json
npm search "vercel ai adapter" --json
```

Web searches:

- `strands ai sdk adapter vercel useChat` — no adapter package; top hits are Vercel AI SDK intro, Chat SDK web adapter, MUI AI SDK adapter.
- `bedrock agentcore vercel ai sdk useChat adapter` — hits: `agui-strands` skill (hand-written bridge), `bedrock-agentcore-sdk-typescript/examples/deep-research-ui`, MUI adapter. No npm adapter.
- `github strands agents vercel ai sdk useChat bridge` — same `agui-strands` skill; no repo publishing a Strands→`useChat` npm package.
- `LangGraph JavaScript Vercel AI SDK useChat stream adapter` — official `@ai-sdk/langchain` (adjacent pattern, §2).
- `Mastra Vercel AI SDK useChat stream adapter toAISdkStream` — `@mastra/ai-sdk` (adjacent pattern, §2).
- `Pydantic AI Vercel AI adapter useChat` — `VercelAIAdapter` (adjacent pattern, §2).
- `AG-UI protocol agent user interaction Vercel AI SDK` — AG-UI spec + `@ag-ui/*` packages (§2).

### 1.2 What exists (and what it misses)

| Find | Version / last publish | Downloads (last week, api.npmjs.org) | Covers | Misses for this project |
|---|---|---|---|---|
| `@ag-ui/aws-strands` — "AWS Strands Agents integration for the AG-UI protocol" | 1.0.3 · 2026-12-08 | 12,515 | Strands agent → AG-UI events; peers `@strands-agents/sdk >=1.1.0`, `@ag-ui/core >=1.0.0`, express/cors. Exports `.` + `./server` (dual `.mjs`/`.js`). | Emits **AG-UI**, not AI SDK UI message stream. A `useChat` frontend still needs AG-UI→AI SDK translation (the hand-written bridge below). No `UIMessage[]` inbound conversion, no `createUIMessageStreamResponse` helper. |
| `bedrock-agentcore` — "TypeScript SDK for AWS Bedrock AgentCore" | 0.6.0 · 2026-12-01 | 365,334 | AgentCore runtime hosting (`BedrockAgentCoreApp`), Browser/Code Interpreter tools with `./browser/vercel-ai` + `./code-interpreter/vercel-ai` tool integrations, `./memory/strands`, `./runtime/a2a`. Peers (all optional): `ai >=6.0.0-beta`, `@strands-agents/sdk >=1.5.0`, react, express. ESM-only, Node ≥20. | Tool-level Vercel AI integration ≠ chat-stream translation. No documented `useChat` UIMessage ↔ Strands stream adapter; README positions it as framework-agnostic runtime/tools ("plug in Strands Agents, Vercel AI SDK, LangChain, or your own custom logic"). The user still hand-wires the stream seam. |
| `agui-strands` skill doc (Claude Plugin Hub) | doc, crawled ~41 days before 2026-12-21 | n/a | End-to-end recipe: Strands on AgentCore emits AG-UI SSE → Next.js route `translateEvent()` → AI SDK UI parts → `useChat` renders tool cards. Explicitly "a hand-written bridge … joined by ~50 lines in your route"; bridge envelope uses `createUIMessageStream` manual writer (must write `start`/`finish` yourself) + `createUIMessageStreamResponse`. | **Not an npm package.** Python `ag_ui_strands.StrandsAgent` + FastAPI `/invocations` assumed; TypeScript Strands-in-AgentCore path differs. Proves demand and the translation-table shape, but every user copies `route_bridge.ts` by hand — exactly what this project replaces. Source: https://www.claudepluginhub.com/skills/tomaspalsson-aws-plugins-aws/agui-strands |
| `aws/bedrock-agentcore-sdk-typescript` `examples/deep-research-ui` | example in repo | n/a | Next.js + AI SDK v6 `useChat` + `createAgentUIStreamResponse` + `@ai-sdk/amazon-bedrock` (AI SDK `ToolLoopAgent`-style, model = Bedrock Claude). | Uses **AI SDK's own agent**, not a Strands agent stream. No Strands event translation. Useful only as a Next.js route-shape reference. |
| `@copilotkit/agentcore-runner` | 1.93.1 · 2026-12-20 | — | "AWS Bedrock AgentCore-compatible agent runner for CopilotKit2" (AG-UI ecosystem). Node ≥20. | CopilotKit/AG-UI frontend, not `useChat`. Confirms AgentCore+AG-UI momentum; not a substitute. |
| `@mastra/agentcore` | 0.5.5 · 2026-12-17 | — | AgentCore Runtime **sandbox provider** for Mastra workspaces. | Sandbox execution, not chat streaming. |
| `@strands-agents/sdk` `./models/vercel` subpath | part of 1.29.0 · 2026-12-15 | (sdk: 849,227/wk) | Strands model provider backed by Vercel AI SDK providers (`@ai-sdk/provider ^3.0.0` peer). Direction: **Strands agent → AI SDK model**. | Reverse direction. Does not expose a Strands run as a `useChat` UI stream. Planner must not confuse "Strands can call AI SDK models" with "AI SDK UI can render Strands runs." |
| `@temporalio/strands-agents`, `@raindrop-ai/strands`, `@welt-io/strands`, `@ryancormack/strands-acp` | various Dec 2026 | — | Temporal durability, observability, Welt wire contract, ACP bridge. | None target AI SDK UI. Listed to show `npm search strands` was fully triaged (20/20). |
| `npm search "ai-sdk adapter"` (20 results) | — | — | `@assistant-ui/react-ai-sdk@1.4.28`, `@cogitator-ai/ai-sdk`, `@agentick/ai-sdk`, etc. — all adapt *their own* framework to AI SDK. | Zero Strands/AgentCore entries. The naming pattern `@scope/ai-sdk` / `@scope/react-ai-sdk` is the community convention (§3). |

**Conclusion:** the deliverable is genuinely missing. The strongest design input is the `agui-strands` translation-table idea + `@ag-ui/aws-strands` as an optional upstream (if the user's AgentCore agent already speaks AG-UI, the adapter should accept AG-UI events as one input dialect — see §2.4). The planner must decide whether v1 targets (i) raw Strands TS SDK stream events, (ii) AgentCore `InvokeAgentRuntime` SSE payloads, (iii) AG-UI events, or all three via the contract layer. R4 recommends all three behind one canonical event type (§2.5), shipped incrementally.

### 1.3 Ecosystem scale (why this matters)

`npm view` + downloads API, 2026-12-21:

- `ai` 7.1.16 (modified 2026-12-20), 51,851,101 downloads last week.
- `@ai-sdk/react` 4.0.212, `engines.node >=22`.
- `@strands-agents/sdk` 1.29.0 (2026-12-15), 849,227/wk, `engines.node >=22.0.0`, `"type": "module"`.
- `@ag-ui/core` 1.0.6, 9,991,570/wk — AG-UI is the de-facto agent↔UI protocol; ignoring it would be a design error.
- `@aws-sdk/client-bedrock-agentcore` 3.1194.0, Node ≥20.

The audience (Next.js + `useChat` frontends, Strands/AgentCore backends) is large and growing; a clean adapter has real adoption potential, which raises the bar for API stability and docs.

---

## 2. Adjacent patterns worth borrowing

### 2.1 `@mastra/ai-sdk` — the gold standard for this exact job (different backend)

- npm: `@mastra/ai-sdk@1.12.4` (modified 2026-12-21, same day as this research — actively maintained). Peers: `@mastra/core >=1.83.0-0 <2.0.0-0`, `zod ^3.25.0 || ^4.0.0`. Exports `.` + `./ui`, dual import/require (Mastra still ships CJS; see §4.2 for why we should not copy that part).
- API shape (from Mastra docs/GitHub):
  - `toAISdkStream(stream, { from: 'agent' | 'network' | 'workflow', version: 'v5' | 'v6' | 'v7' })` — pure stream→parts transform; caller wraps with `createUIMessageStream({ originalMessages, execute })` + `createUIMessageStreamResponse`.
  - `handleChatStream({ agent, messages, … })` — framework-agnostic handler returning a `ReadableStream` for Next.js/Express routes.
  - `chatRoute()` — batteries-included route factory for Mastra's own server.
  - `toAISdkMessages()` / `toAISdkV5Messages()` — stored-history → `UIMessage[]` for `useChat` initial messages.
  - Options: `sendStart`, `sendFinish`, `sendReasoning`, `lastMessageId`. Structured output → `data-*` part.
- **Lessons:** (1) Ship three layers — pure transform, handler helper, route factory — so users pick their altitude. (2) Explicit AI SDK **version option** (`v5|v6|v7`) because the UI stream contract churns per major; default to the current major (`v7`) for a new package, not Mastra's legacy `v5` default. (3) Forward `AbortSignal` from request to agent run. (4) `originalMessages` pass-through prevents duplicated assistant messages — document it loudly.
- Sources: https://github.com/mastra-ai/mastra/tree/main/client-sdks/ai-sdk · https://mastra.ai/reference/ai-sdk/to-ai-sdk-stream · https://mastra.ai/docs/guides/streaming

### 2.2 `@ai-sdk/langchain` — official Vercel-maintained bridge

- npm: `@ai-sdk/langchain@3.0.207` (2026-12-20). Peers `@langchain/core >=1.0.0`, `@langchain/langgraph >=0.2.0`. ESM-only exports (`.` with `types`/`import`/`default`, no `require`).
- API: `toBaseMessages(UIMessage[])` inbound, `toUIMessageStream(graphStream)` outbound, `streamEvents()` support, custom typed `data-{type}` events, `LangSmithDeploymentTransport` (a `ChatTransport` that lets `useChat` talk to a remote deployment directly).
- **Lessons:** (1) Symmetric naming `toX` / `toY` for both directions — mirror it (`toStrandsInput` / `toUIMessageStream` or similar; planner owns exact names). (2) A **custom `ChatTransport`** is a first-class deliverable, not an afterthought: it lets the browser skip a hand-written route entirely when a direct AgentCore endpoint + auth story exists. (3) LangGraph's stream modes (`messages`/`updates`/`values`/`custom`) map to distinct UI concerns — our canonical events need the same separation (tokens vs state vs progress).
- Sources: https://vercel.com/i/what-is-langchain · https://luismori.dev/article/how-to-stream-langchain-langgraph-into-ai-sdk/ · https://www.dreaming.press/posts/streaming-ui-on-langgraph-agent-ai-sdk-langchain-adapter.html

### 2.3 Pydantic AI `VercelAIAdapter` — cross-language proof + lifecycle hooks

- Python, but the design transfers: `VercelAIAdapter.dispatch_request(request, agent=…, on_complete=…, on_cancel=…)` one-liner for Starlette/FastAPI; advanced path exposes `build_run_input()` → `run_stream()` → `encode_stream()` as chainable stages. `sdk_version=6` flag for AI SDK v6 features (default v5 for back-compat). Server-side `conversation_store` recommended over client-held history, scoped by authenticated user id.
- **Lessons:** (1) One-liner dispatch + decomposable stages = the pluggability the user asked for ("middle layer / contract layer"). (2) `onComplete`/`onCancel` hooks are where persistence, billing, and observability live — bake them into the contract from v1. (3) Conversation ownership (client-posted history vs server store) is a security-relevant decision; the adapter must support both and document the trade-off.
- Source: https://pydantic.dev/docs/ai/integrations/ui/vercel-ai/

### 2.4 AG-UI — the canonical-event protocol to align with (not compete with)

- `@ag-ui/core@1.0.6`, `@ag-ui/client@1.0.6` (2026-12-20). Event families: lifecycle (`RUN_STARTED`/`RUN_FINISHED`/`RUN_ERROR`), text (`TEXT_MESSAGE_START/CONTENT/END`), reasoning, tool (`TOOL_CALL_START/ARGS/END/RESULT`), state (`STATE_SNAPSHOT`/`STATE_DELTA`, JSON Patch), `MESSAGES_SNAPSHOT`, `ACTIVITY_*`, `CUSTOM {name, value}`, interrupts via `RUN_FINISHED.outcome` + `resume` entries. Transport: SSE (`data: {json}\n\n`, camelCase, no `[DONE]` sentinel) or WebSocket. Input: `RunAgentInput { threadId, runId, messages, tools, context, state, forwardedProps, resume? }`.
- Strands is a listed 1st-party AG-UI adopter; `@ag-ui/aws-strands` implements it. CopilotKit, Microsoft Agent Framework, Google ADK, Mastra, Pydantic AI also adopt.
- **Lessons:** (1) Our internal canonical events should be **AG-UI-shaped** (or a documented subset) so `@ag-ui/aws-strands` output plugs in without a second translation table, and future CopilotKit/assistant-ui AG-UI frontends come almost free. (2) State sync + interrupts are the hard parts AG-UI already solved — do not invent incompatible versions. (3) `CUSTOM` events are the escape hatch for vendor-specific Strands/AgentCore data (citations, guardrail traces) without breaking the contract.
- Sources: https://github.com/ag-ui-protocol/ag-ui/tree/main/integrations/vercel-ai-sdk/typescript · https://askdare.vercel.app/docs/adr/0043-ai-sdk-and-ag-ui-adapters · https://anhtu.dev/ag-ui-protocol-when-ai-agents-render-ui-for-users-2026-2246 · https://changegamer.ai/resources/generative-ui-for-agents

### 2.5 assistant-ui + MUI — runtime/transport separation

- `@assistant-ui/react-ai-sdk@1.4.28` (peer `ai ^7.0.101`), `@assistant-ui/react-ag-ui@0.1.17`. assistant-ui treats AI SDK and AG-UI as interchangeable **runtimes** behind one UI; Mastra integrates by routing through the AI SDK runtime (`useChatRuntime`), not a Mastra-specific UI package.
- MUI `@mui/x-chat` `createAiSdkAdapter` matches AI SDK chunk types **structurally** — no runtime dependency on `ai` needed; accepts `ReadableStream<chunk | Uint8Array>`, decodes NDJSON and SSE framings automatically.
- **Lessons:** (1) Define the contract layer as structural TypeScript types + a small runtime event union; let users insert middleware (logging, redaction, tool-result shaping) as `TransformStream`-style functions between Strands events and UI parts. (2) Keep the core translator free of `ai`/`@strands-agents/sdk` runtime imports (types-only via `import type`, erased at build) so it stays tiny, testable, and usable in workers/edge. Runtime-coupled helpers (route handler, AgentCore client) go in subpaths.
- Sources: https://mui.com/x/react-chat/backend/built-in-adapters/ai-sdk-adapter/ · https://www.assistant-ui.com/docs/runtimes/mastra · https://locusagents.ai/use-cases/agent-web-ui/

### 2.6 Recommended contract-layer shape (for the planner)

```
Strands TS stream ─┐
AgentCore SSE ─────┼─▶ [input adapters] ─▶ CanonicalEvent[] ─▶ [middleware chain: user-pluggable] ─▶ [output adapters] ─▶ AI SDK UIMessage parts / Response
AG-UI events ──────┘                                                                                                   └─▶ (future) AG-UI out, plain text, tests
UIMessage[] ───────▶ toAgentInput() ─▶ Strands messages / RunAgentInput / AgentCore payload
```

- Canonical events ≈ AG-UI subset + Strands-specific `CUSTOM` passthrough. Every mapping table (Strands→canonical, canonical→UI parts) is a pure, unit-tested function.
- Middleware = `(events: AsyncIterable<CanonicalEvent>, ctx) => AsyncIterable<CanonicalEvent>` composition. Ship 2–3 built-ins (e.g. `withLogging`, `redactToolResults`) as examples, not bloat.
- This satisfies the user's "pluggable middle layer" requirement literally: the contract layer is a public, versioned API, not an internal detail.

---

## 3. npm name availability + recommendation

### 3.1 Evidence (`npm view <name>` on 2026-12-21; E404 = not in registry)

| Candidate | Result |
|---|---|
| `strands-ai-sdk-adapter` | **E404 — free** |
| `ai-sdk-strands-adapter` | E404 — free |
| `strands-vercel-adapter` | E404 — free |
| `vercel-ai-strands-adapter` | E404 — free |
| `strands-ui-stream-adapter` | E404 — free |
| `strands-ai-sdk`, `strands-agents-ai-sdk`, `agentcore-ai-sdk-adapter`, `strands-agentcore-ai-sdk`, `ai-sdk-agentcore-adapter` | all E404 — free |
| `@strands-agents/ai-sdk`, `@strands-agents/ai-sdk-adapter` | E404, but **do not use** — `@strands-agents` is AWS's official scope; publishing there requires org membership and would imply official status. Same for `@ai-sdk/*` (Vercel) and `@ag-ui/*` (AG-UI org). |

Caveat: npm also rejects names too similar to existing packages at publish time and reserves some strings; 404 is strong but not absolute proof. First publish attempt is the final check. Claim the name early with a `0.0.1` placeholder + README once the planner approves (manager decision — publishing is an external action).

### 3.2 Recommendation: `strands-ai-sdk-adapter`

- **Discoverability:** contains both search anchors (`strands`, `ai-sdk`) in the order users type them ("strands ai sdk adapter" was the natural query). `ai-sdk-strands-adapter` is equally descriptive; `strands-*` first matches the backend-first mental model and the `@ag-ui/aws-strands` precedent of leading with the agent side.
- **Trademark care:** descriptive nominative use ("adapter for Strands and the AI SDK") is standard community practice — cf. `@assistant-ui/react-ai-sdk`, `@mastra/ai-sdk`, `@cogitator-ai/ai-sdk`, `strands-exaone`, `@welt-io/strands`. Avoid `vercel` in the name (Vercel's brand is more aggressively protected and `ai-sdk` already identifies the target precisely). README must carry: "Community project. Not affiliated with or endorsed by AWS or Vercel. Strands Agents is a trademark of Amazon; Vercel AI SDK is a trademark of Vercel." No AWS/Vercel logos.
- **Scoped option:** if the maintainer later creates an npm org (e.g. `@<maintainer>/strands-ai-sdk-adapter`), publish the unscoped name first and add the scoped alias as a re-export package only if needed — dual-publishing from day one splits download stats and search ranking. Unscoped wins for a single-purpose library.
- **Keywords for search:** `strands`, `strands-agents`, `bedrock`, `agentcore`, `vercel`, `ai-sdk`, `usechat`, `ai`, `chat`, `streaming`, `ag-ui`, `nextjs`, `typescript`.

---

## 4. Packaging standards (Dec 2026, verified live)

### 4.1 What the ecosystem ships (evidence)

```text
ai@7.1.16            type=module · exports "." {types, import, default} (NO require) · sideEffects=false · engines node>=22 · peer zod ^3.25.76||^4.1.8
@ai-sdk/react@4.0.212 type=module · ESM-only exports · engines node>=22
@strands-agents/sdk@1.29.0 type=module · exports with node/types/default conditions, 30+ subpaths (./models/vercel, ./a2a, …) · engines node>=22.0.0
bedrock-agentcore@0.6.0    type=module · subpath exports per integration (./browser/vercel-ai, ./memory/strands, …) · ALL peers optional via peerDependenciesMeta · engines node>=20
@ag-ui/aws-strands@1.0.3   dual .mjs/.js (import+require) · ./server subpath
@mastra/ai-sdk@1.12.4      dual import/require with nested types · ./ui subpath
@ai-sdk/langchain@3.0.207  ESM-only
next@16.5.3                engines node>=20.9.0  (so ai/strands >=22 is the binding floor)
```

Tool versions (`npm view`, 2026-12-21):

```text
tsup@9.0.0        modified 2026-10-14 · 13,555,457 dl/wk · engines ^22.18||^24.11||>=26 · deps: rollup+esbuild+sucrase
tsdown@0.23.11    modified 2026-12-19 ·  8,357,293 dl/wk · engines ^22.18||^24.11||>=26 · deps: rolldown + rolldown-plugin-dts
vitest@5.1.2      modified 2026-12-16 · 209,302,369 dl/wk · engines ^22.12||^24||>=26
publint@0.3.25    modified 2026-10-01 · engines >=18
@arethetypeswrong/cli@0.18.6  modified 2026-12-12 · engines >=20
@changesets/cli@3.2.0         modified 2026-12-11 · engines node ^22.11||^24||>=26
typescript@7.1.2  modified 2026-12-17
```

### 4.2 Decisions

- **ESM-only.** Both peers are ESM-only; Next.js App Router consumes ESM natively. Dual CJS (Mastra/AG-UI style) doubles the test matrix, invites `ERR_REQUIRE_ESM`/dual-package hazards, and serves a shrinking CJS audience that cannot use `ai@7` anyway. State ESM-only plainly in README + `engines`.
- **Build with `tsdown`** (Rolldown-based, released 2026-12-19, first-class `.d.ts` via `rolldown-plugin-dts`, handles `exports` generation). `tsup@9` is maintained and more downloaded, but its last release is two months older and its esbuild+Rollup pipeline is the legacy path; `tsdown` is where the ecosystem is moving. Fallback if tsdown blocks: plain `tsc` emit (zero magic, slower, no bundling) — acceptable for a small library. Planner picks; R4 recommends tsdown with a tsc typecheck gate (`tsc --noEmit`) regardless of bundler.
- **Node floor `>=22`** (matches `ai` + Strands; Next 16 needs only ≥20.9, so 22 governs). CI matrix: Node 22 + 24.
- **Peers, optional, subpath-isolated.** Core (`.`) must have **zero runtime dependencies** and only `import type` from peers. Runtime-coupled code lives in subpaths that declare their peer as required-in-that-subpath (documented; npm cannot express per-subpath peers, so use `peerDependenciesMeta.optional` + runtime guard with a helpful error, the `bedrock-agentcore` pattern).
  - `ai`: peer `^7.0.0` for v1 (current major; AI SDK majors land ~yearly — v5 Jul 2025, v6 Dec 2025, v7 Jun 2026 — so plan a `version` option or a v8 fast-follow). Consider `^6.0.0 || ^7.0.0` only if the UI chunk types prove compatible; Mastra needed an explicit `version` flag, which suggests they are not fully compatible. Planner/R1 must verify chunk-type diffs.
  - `@strands-agents/sdk`: peer `>=1.0.0 <2.0.0` (types-only in core; runtime only if a subpath constructs agents).
  - `@aws-sdk/client-bedrock-agentcore`: peer `^3.0.0`, optional, only for `./agentcore` subpath.
  - `@ag-ui/core`: peer `^1.0.0`, optional, only for `./ag-ui` subpath (types + event guards).
  - Never bundle peers; never list them in `dependencies`. `zod` only if runtime validation ships — prefer no zod in core (structural guards), optional zod schemas in a `./schemas` subpath if needed.
- **`sideEffects: false`**, **`files: ["dist", "README.md", "LICENSE"]`** (plus `CHANGELOG.md` if shipped), `publishConfig: { access: "public", provenance: true }` (npm provenance via GitHub Actions OIDC — Strands itself publishes via trusted publisher OIDC, per `npm search` publisher metadata).
- **Validation gates in CI:** `publint` (exports/files hygiene), `attw --pack` (@arethetypeswrong — catches masquerading types / ESM-CJS type mismatches), `npm pack --dry-run` file-list snapshot, type tests (`vitest` typecheck or `tsd`-style assertions), and a consumer smoke test: fresh Next.js app `npm install <tarball>` + `next build` + route returns a stream (the "npm installable, no hacky installs" acceptance test).
- **Testing:** `vitest@5` — unit tests per mapping table (golden event fixtures), stream tests with `ReadableStream` readers, abort/cancel tests, backpressure sanity, error-path tests (malformed SSE, mid-stream AgentCore error, tool-call arg fragmentation). Snapshot the exact SSE bytes for at least one happy path per input dialect.
- **Versioning:** Changesets + semver. Pre-1.0: `0.x` with documented breaking-change policy (AI SDK/Strands majors may force adapter majors). Start `0.1.0` once the route example works end-to-end; `1.0.0` only after the contract layer survives one real user app. Conventional changelog via Changesets; GitHub Releases mirror npm.
- **TypeScript:** `strict`, `module: NodeNext` (or `Bundler` + explicit extensions — planner picks one and attw verifies), `declaration` + `declarationMap`, `target: ES2022` (Node 22 baseline; avoid downlevel helpers). Export types from every subpath; no `any` in public API (use `unknown` + guards at trust boundaries).

### 4.3 Blueprint the planner can adopt verbatim

```jsonc
{
  "name": "strands-ai-sdk-adapter",
  "version": "0.1.0",
  "description": "Adapter between Strands Agents (Amazon Bedrock AgentCore) streams and the Vercel AI SDK UI message stream (useChat). Community project, not affiliated with AWS or Vercel.",
  "type": "module",
  "sideEffects": false,
  "license": "MIT",
  "engines": { "node": ">=22" },
  "files": ["dist", "README.md", "LICENSE", "CHANGELOG.md"],
  "exports": {
    ".":        { "types": "./dist/index.d.ts", "import": "./dist/index.js", "default": "./dist/index.js" },
    "./next":   { "types": "./dist/next.d.ts", "import": "./dist/next.js", "default": "./dist/next.js" },
    "./agentcore": { "types": "./dist/agentcore.d.ts", "import": "./dist/agentcore.js", "default": "./dist/agentcore.js" },
    "./ag-ui":  { "types": "./dist/ag-ui.d.ts", "import": "./dist/ag-ui.js", "default": "./dist/ag-ui.js" },
    "./transport": { "types": "./dist/transport.d.ts", "import": "./dist/transport.js", "default": "./dist/transport.js" },
    "./testing": { "types": "./dist/testing.d.ts", "import": "./dist/testing.js", "default": "./dist/testing.js" },
    "./package.json": "./package.json"
  },
  "peerDependencies": {
    "ai": "^7.0.0",
    "@strands-agents/sdk": ">=1.0.0 <2.0.0",
    "@aws-sdk/client-bedrock-agentcore": "^3.0.0",
    "@ag-ui/core": "^1.0.0"
  },
  "peerDependenciesMeta": {
    "ai": { "optional": true },
    "@strands-agents/sdk": { "optional": true },
    "@aws-sdk/client-bedrock-agentcore": { "optional": true },
    "@ag-ui/core": { "optional": true }
  },
  "publishConfig": { "access": "public", "provenance": true },
  "scripts": {
    "build": "tsdown",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "lint:pack": "publint && attw --pack",
    "prepublishOnly": "npm run build && npm run typecheck && npm test && npm run lint:pack"
  }
}
```

Subpath intent: `.` = canonical events + pure transforms + middleware composition (zero deps). `./next` = App Router route-handler factory (imports `ai` helpers). `./agentcore` = `InvokeAgentRuntime` SSE client → canonical events (imports AWS SDK). `./ag-ui` = AG-UI ⇄ canonical. `./transport` = client `ChatTransport` for `useChat` (browser-safe, no Node imports). `./testing` = fixture builders + fake streams for consumers' tests. Planner may merge/split, but keep the rule: **no subpath imports a peer its consumers didn't ask for.**

Repo hygiene: `README` with 60-second quickstart (route + `useChat`), full mapping tables, migration notes per AI SDK major; `examples/nextjs-agentcore/` runnable app; `CONTRIBUTING` + Changesets; CI on Node 22/24 × `ai@7` (add `ai@6` job only if dual support is promised).

---

## 5. Next.js App Router compatibility facts

Verified against Next 16.5.3 (`engines.node >=20.9.0`) and current streaming guidance:

1. **Route handlers are Web-standard:** `export async function POST(req: Request) { … return new Response(stream, { headers }) }` where `stream` is a `ReadableStream`. AI SDK's `createUIMessageStreamResponse({ stream })` returns exactly such a `Response` (SSE framing + `x-vercel-ai-ui-message-stream: v1` header + `[DONE]` terminator handled by the SDK — adapter code must not write `[DONE]` itself). Return the `Response` immediately; run the async loop inside the stream's `start`/`execute` so nothing buffers.
2. **`export const dynamic = 'force-dynamic'`** on streaming routes. `GET` handlers that don't touch request data can be statically evaluated at build time; a `POST` chat route reading `req.json()` is dynamic by construction, but the explicit flag survives refactors and prevents cache surprises. Add `export const maxDuration = <seconds>` sized to the longest agent run (platform-dependent; document per host).
3. **`export const runtime = 'nodejs'` is the default and the requirement for AWS SDK usage.** The Node build of AWS SDK v3 uses the default credential provider chain (env → SSO/shared config files → web identity → ECS/EC2 metadata) which needs Node APIs (`fs`, `http`). Edge/worker runtimes resolve the SDK's **browser build**: no credential chain (`Credential is missing` unless credentials are passed explicitly), `fetch`-based transport, and XML parsing that needs `DOMParser` (absent in workers — JSON-protocol services like AgentCore fare better, but STS/assume-role flows break). Therefore: default `./next` + `./agentcore` = Node runtime; an edge variant, if ever shipped, must take explicit credentials + SigV4 signing and be labelled experimental. Strands TS SDK itself declares a `node` export condition (`./dist/src/index.node.js`), reinforcing Node-first.
4. **Streaming headers** (when not using AI SDK's response helper): `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, `Connection: keep-alive`. `no-transform` stops proxies gzipping (gzip buffers). Forward bytes as they arrive — never `await upstream.text()`.
5. **Abort plumbing:** pass `req.signal` (or an `AbortController` linked to it) into the AgentCore invoke + stream loop; on abort, cancel the upstream reader and emit a terminal UI error/finish part rather than hanging. `useChat`'s stop button depends on this.
6. **Client side:** `useChat({ transport: new DefaultChatTransport({ api: '/api/agent' }) })` posts `UIMessage[]` JSON; the route must parse `{ messages, … }` defensively (content-type, size cap) and never trust client-supplied system prompts, session ids, or user ids for authorization — derive identity server-side (Pydantic AI's `conversation_scope` lesson).
7. **Build constraints:** the adapter must not import `next` at runtime (peer-free; route factory returns a plain `(req: Request) => Promise<Response>`). Avoid Node-only imports in `./transport` so it bundles for the browser; mark server-only subpaths clearly and fail fast with a helpful error if imported client-side.

Sources: https://www.server-sent-events.com/backend-stream-generation-connection-management/nodejs-streaming-architecture-basics/streaming-sse-from-nextjs-route-handlers/ · https://dev.to/nainikmehta/nextjs-sse-reliable-server-sent-events-app-router-11al · https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/setting-credentials-node.html · https://rdlabo.dev/articles/workers-hono-aws-credentials

---

## 6. Risks

- **AI SDK major churn:** v5→v6→v7 in 11 months; UI chunk types and `useChat` APIs changed each time (Mastra/Pydantic both needed version flags). Mitigate: canonical-event insulation + version option + fast-follow release policy; never leak `ai` types into the canonical layer.
- **Strands TS SDK velocity:** 1.29.0 with 30+ subpaths and a large peer surface (zod, openai, express, MCP, OTel…); event shapes may shift within 1.x. Mitigate: depend on types narrowly, golden-fixture tests per Strands minor, `>=1.0.0 <2.0.0` peer range with CI on latest.
- **AgentCore SSE variability:** `InvokeAgentRuntime` payloads depend on how the user's agent is hosted (Strands TS vs Python `ag_ui_strands` vs custom). Mitigate: accept `AsyncIterable<Uint8Array | string>` + pluggable decoders (raw Strands JSON, AG-UI SSE, NDJSON); document each with a captured fixture.
- **Name/trademark:** descriptive name + disclaimer is standard, but AWS/Vercel could still object to logo-like presentation. Mitigate: text-only branding, "community project" in description/README, no official scopes.
- **Scope creep:** resumable streams, human-in-the-loop interrupts, generative UI, voice — all adjacent. Mitigate: v1 = text + tool calls + reasoning + errors + abort, done well; interrupts/state-sync via canonical events designed now, implemented next.
- **Security footguns:** client-posted history can be forged; tool results can carry PII; error parts can leak stack traces. Mitigate: server-side identity, redaction middleware example, sanitized error mapping by default.

## Planner must decide

1. **Input dialects for v1:** Strands TS stream only, or also AgentCore SSE + AG-UI (R4 recommends canonical layer now, dialects incrementally — but the v1 cut is the planner's call).
2. **AI SDK support matrix:** `ai@7` only, or `^6 || ^7` with a `version` option (needs R1's chunk-type diff evidence).
3. **Canonical events:** adopt AG-UI subset verbatim vs Strands-flavoured union with AG-UI mapping in `./ag-ui`.
4. **API surface:** exact export names (`toUIMessageStream` symmetry with `@ai-sdk/langchain`?), route factory signature, `ChatTransport` in v1 or v1.1.
5. **Conversation ownership:** client-posted `UIMessage[]` (default `useChat`) vs server store/session id — adapter must support the user's AgentCore session model; confirm which is primary.
6. **Name claim timing:** publish `0.0.1` placeholder for `strands-ai-sdk-adapter` now vs at first real release (external action; manager approval).
7. **License:** MIT (R4 blueprint) vs Apache-2.0 (matches `ai` + Strands; patent grant) — pick one, both are ecosystem-normal.
8. **Edge runtime:** explicitly out of scope for v1 (R4 recommends) vs experimental fetch-based AgentCore client.
9. **Build tool:** `tsdown` (R4 recommends) vs `tsup@9` vs plain `tsc`.
10. **Examples/QA bar:** `examples/nextjs-agentcore` in-repo + consumer smoke test in CI as release gates (R4 recommends both as hard gates).
