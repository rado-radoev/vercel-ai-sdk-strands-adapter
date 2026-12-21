# R5-C — Testing + Documentation/API Standards for TS Libraries (Dec 2026)

> **Scope errata (2026-12-21, user emphatic): TypeScript ONLY.** Target is the TypeScript Strands SDK (`@strands-agents/sdk`) in AgentCore. Python dialect support is OUT of scope for v1 — any "Python vs TS envelope" fixture/test rows in this part-report are superseded and must NOT be built. The pluggable translator interface may leave room for a future dialect; no Python code, fixtures, or docs ship. The main R5 report is authoritative where this part-report conflicts. Also added by updated manager brief: an in-environment E2E gate (TypeScript mock AgentCore `/invocations` SSE server + real Next.js example app built/run + headless browser driving the actual `useChat` UI) — see main R5 report.

**Role:** Researcher R5-C supporting R5. Evidence-backed research only; no adapter code.
**Date verified:** 2026-12-21 (America/Los_Angeles). Local runtime: Node v24.22.1, npm 10.9.4.
**Manager brief honored:** `~/workspace/strands-ai-sdk-adapter/.AGENTS/MANAGER-BRIEF.md` — strict TS, ESLint-clean, Vitest, colocated tests, no nested ternaries, async/await, short focused files, single-use types colocated; QA gates: production build, full test suite, typecheck, lint, `npm pack` + fresh-install smoke test, proof AI SDK's own stream reader accepts emitted stream.

## Evidence ledger (versions — `npm view`, 2026-12-21)

| Package | Version | `time.modified` | engines / notes |
|---|---|---|---|
| vitest | 5.1.2 | 2026-12-16 | node `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`; peer vite `^6.4 \|\| ^7 \|\| ^8` |
| @vitest/coverage-v8 / -istanbul | 5.1.2 / 5.1.2 | 2026-12-16 | pinned to runner version |
| fast-check | 5.0.1 | 2026-12-17 | node `>=22.12.0` |
| tsd | 0.33.0 | **2025-08-05** (stale ~16 mo) | node `>=14.16` — maintenance concern |
| @arethetypeswrong/cli (attw) | 0.18.6 | 2026-12-12 | node `>=20` |
| publint | 0.3.25 | 2026-10-01 | node `>=18` |
| @microsoft/api-extractor | 7.61.2 | 2026-12-21 | node `>=20.9.0` |
| @microsoft/tsdoc | 0.17.1 | 2026-09-29 | spec parser |
| eslint-plugin-tsdoc | 0.5.4 | 2026-09-29 | `tsdoc/syntax` rule |
| typedoc | 0.28.20 | 2026-07-05 | node `>=18`, pnpm `>=10` (dev only) |
| @changesets/cli | 3.2.0 | 2026-12-11 | node `^22.11 \|\| ^24 \|\| >=26`, npm `>=10.9` |
| twoslash | 0.3.10 | 2026-12-21 | active |
| ai (AI SDK core) | 7.1.16 | 2026-12-20 | node `>=22` |
| @ai-sdk/react | 4.0.212 | 2026-12-20 | node `>=22` |
| @strands-agents/sdk | 1.29.0 | 2026-12-15 | node `>=22.0.0` |
| typescript | 7.1.2 | 2026-12-17 | — |
| eslint | 10.17.0 | 2026-12-11 | — |
| @ai-sdk/langchain | 3.0.207 | 2026-12-20 | README studied |
| @mastra/ai-sdk | 1.12.4 | 2026-12-21 | README minimal (homepage mastra.ai) |
| @ag-ui/client / @ag-ui/core | 1.0.6 / 1.0.6 | 2026-12-20 | README studied |

Key doc URLs: Vitest config https://vitest.dev/config/ · AI SDK `readUIMessageStream` https://ai-sdk.dev/v5/docs/reference/ai-sdk-ui/read-ui-message-stream · Reading UIMessage Streams https://ai-sdk.dev/v5/docs/ai-sdk-ui/reading-ui-message-streams · npm trusted publishing https://docs.npmjs.com/trusted-publishers/ · API Extractor TSDoc https://api-extractor.com/pages/tsdoc/doc_comment_syntax/

---

## 1. Vitest now (5.1.2) — library config

**Status:** Vitest 5 is current (5.0 Sep 2026; 5.1.2 Nov/Dec 2026). Breaking floors: Node ≥22.12, Vite ≥6.4 as peer. `clearMocks` defaults true in v5. The old `workspace`/`defineWorkspace` is gone — **`test.projects` is the mechanism** (since v4; deprecated since 3.2). Projects accept directories, globs, or config paths; inline projects inherit root plugins/aliases (`extends: true`), file-referenced projects inherit nothing. Coverage/reporters are root-only options. Browser mode is stable but **irrelevant here** — this adapter is server/Node + pure stream logic; do not add browser mode.

**Recommended config** (single package; projects only if examples get their own project):

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test-d.ts'],
    globals: false,              // explicit imports — matches strict style
    restoreMocks: true,
    typecheck: {
      enabled: true,             // or run `vitest run --typecheck` as its own gate
      checker: 'tsc',
      include: ['src/**/*.test-d.ts'],
      tsconfig: './tsconfig.test.json',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],  // v4+: required so untested files are reported
      exclude: ['src/**/*.test.ts', 'src/**/*.test-d.ts', 'src/**/index.ts'],
      reporter: ['text', 'html', 'lcov'],
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 85 },
    },
  },
});
```

- **Typecheck mode:** `vitest --typecheck` / `typecheck.enabled` runs `*.test-d.ts` files through tsc and evaluates `expectTypeOf`/`assertType`. Keep it as a **separate script** (`test:types`) so runtime failures and type failures are distinguishable in CI logs; still gate both. Note: Vitest transpiles without typechecking by default — `tsc --noEmit` over src+tests remains mandatory; typecheck mode does not replace it.
- **Coverage provider:** v8 is the default recommendation (native V8 coverage, AST-based remapping since v4 for accurate line counts, no instrumentation overhead). Istanbul remains supported (5.1.2) and is only preferable if exact branch semantics of instrumented code are needed or for non-V8 runtimes. **Choose v8.**
- **Projects:** use one root config now; add a second project only when `examples/` or a `*.integration.test.ts` tier needs different timeouts/env. Do not pre-build a workspace.

### Async generator / stream test helpers

No extra library needed — small colocated helpers in `src/test-utils/` (excluded from build + coverage):

- `collect<T>(iterable: AsyncIterable<T>): Promise<T[]>` — `const out: T[] = []; for await (const x of iterable) out.push(x); return out;`
- `collectReadable<T>(stream: ReadableStream<T>)` via `stream.getReader()` loop or `for await` (Node 22+ supports async iteration of web streams).
- `streamFrom<T>(items: T[], opts?: { delayMs?: number })` returning a `ReadableStream` that enqueues each item — for feeding the translator.
- `asyncGeneratorFrom<T>(items: T[])` — `async function*` yielding items; mock transports as `vi.fn(async function* () { yield ... })` typed against the transport port interface so mocks can't drift from the contract.
- **Exact-sequence assertions:** `expect(await collect(out)).toEqual([...expectedChunks])` — order-sensitive, full-object equality. For partial matching on long streams, assert `chunks.map(c => c.type)` equals the type sequence **and** deep-equal the payload-bearing chunks individually.
- **Abort mid-stream:** create `const controller = new AbortController()`, start consuming, abort after N chunks, assert (a) iteration ends promptly, (b) the upstream generator's `finally` ran (track with a flag), (c) no further chunks emitted, (d) terminal chunk behavior matches spec (AI SDK has an `abort` chunk type; decide and pin it). Also test pre-aborted signal (zero upstream pulls).
- **Fake timers: unnecessary — confirmed.** Stream translation is event-driven, not clock-driven; the only time-adjacent behavior (keep-alive) belongs to `createUIMessageStreamResponse({ keepAliveMs })` in the AI SDK, not our core. Avoid `vi.useFakeTimers()`; it interacts badly with async iteration. If a heartbeat is ever added to the adapter, test it with an injected clock port, not fake timers.
- **Mocking:** prefer hand-written fake transports (async generators) over `vi.mock` module mocking — the ports-and-adapters boundary makes fakes trivial and type-safe. Reserve `vi.fn` for asserting call counts/args on middleware and error callbacks.

## 2. Assertion strategy for stream translation

- **Explicit sequence assertions are the primary tool.** Chunk streams are ordered protocols; `toEqual` on the full collected array catches reordering, missing `start`/`finish`, unpaired `text-start`/`text-end`, and wrong ids — exactly the bugs that break `useChat`. Write expected arrays literally in the test (readable, reviewable).
- **Snapshots: use sparingly, never for chunk sequences.** `toMatchSnapshot` on streams hurts: reviewers rubber-stamp `-u` updates, and a snapshot diff doesn't say *which protocol rule* broke. Snapshots help only for (a) large stable message-conversion outputs where the fixture is the spec, and (b) API Extractor's `.api.md` report (a deliberate, reviewed golden). Prefer `toMatchFileSnapshot` with explicit files over inline snapshots when a golden is truly warranted — the file is diffable in PRs.
- **Golden-file fixtures for wire streams — recommended design:**
  ```
  src/<area>/fixtures/
    text-stream.sse.txt          # raw recorded AgentCore SSE bytes (verbatim)
    text-stream.expected.json    # expected UIMessageChunk[] (pretty JSON)
    text-stream.meta.json        # { source: 'agentcore-ts'|'agentcore-py', captured: date, notes }
  ```
  Test: read `.sse.txt` → feed through parser+translator → `toEqual(JSON.parse(expected))`. Rules: fixtures are **recorded, not hand-invented**, wherever possible (capture from a real AgentCore run; hand-authored ones must say so in meta). Keep fixtures small and one-behavior-per-file. A `--update-fixtures` script may regenerate `.expected.json` but CI never auto-updates; regeneration diffs get human review like snapshot diffs.
- **Property-based testing (fast-check 5.0.1, actively maintained): worth it, scoped.** Best targets are pure invariants, not stream sequencing:
  - Message round-trips: `fromCanonical(toCanonical(m)) ≡ m` for generated UI/model messages (text parts, tool parts with arbitrary JSON inputs).
  - Partial-JSON accumulator: for any JSON value and any split points, accumulating deltas yields the original value; malformed prefixes never throw uncaught.
  - SSE parser: for any byte-split of a valid SSE payload, parsed events are identical (chunk-boundary invariance — the classic streaming bug).
  - ID/key stability: parallel tool calls keyed by id never cross-contaminate.
  Use `fc.assert(fc.asyncProperty(...))` with fixed seed in CI (`seed` + `numRuns: 100` default; raise locally). Skip property tests for end-to-end chunk sequences — explicit cases communicate protocol rules better.

## 3. Type-level testing + packaging gates

| Tool | Version | What it catches | Verdict |
|---|---|---|---|
| Vitest `expectTypeOf` (`.test-d.ts`) | built into 5.1.2 | Generic inference, discriminated-union narrowing, options-object shapes, `@ts-expect-error` negative cases | **Primary type-test tool.** Colocated, same runner. |
| tsd | 0.33.0 (2025-08) | Same class as expectTypeOf | **Skip** — 16 months stale, redundant with Vitest typecheck mode. |
| publint | 0.3.25 | `package.json` manifest vs files on disk: missing files referenced by `exports`/`main`/`types`, condition-order problems, format mismatches | **Gate:** `publint --strict` after build. |
| attw (`@arethetypeswrong/cli`) | 0.18.6 | Simulates TS resolution under node10 / node16-CJS / node16-ESM / bundler against the **packed tarball** (`attw --pack .`): "Masquerading as CJS/ESM", wrong `.d.ts` flavor per condition, no-types | **Gate:** `attw --pack .`. Fix = distinct `.d.mts`/`.d.cts` per condition if dual-format; ESM-only with correct types also passes cleanly. |
| API Extractor | 7.61.2 | Public API surface report (`.api.md` golden), missing release tags (`ae-missing-release-tag`), forgotten exports, `@internal` leaking into public signatures, .d.ts rollup | **Gate (report mode):** commit `etc/<pkg>.api.md`; CI runs `api-extractor run` (non-local) and fails on diff. This is the API-change tripwire that forces a conscious semver decision. |
| `tsc --noEmit` (strict) | TS 7.1.2 | Everything else | **Gate**, separate tsconfigs for src / tests / examples. |

**Concrete gate stack (in order):** `tsc --noEmit` (src+tests) → ESLint (incl. `tsdoc/syntax`) → `vitest run` → `vitest run --typecheck` → build → `publint --strict` → `attw --pack .` → `api-extractor run` → `npm pack` fresh-install smoke (below) → examples typecheck/build. Every gate is a `package.json` script; CI runs `npm run verify` = all of them. publint+attw must run **after a clean build** in the same job (stale `dist/` masks broken builds).

## 4. Consumer-proof testing

**Fresh-install smoke test (manager-required) — design:**

```bash
# scripts/smoke-test.sh (run in CI + locally via npm run test:smoke)
npm run build
TARBALL=$(npm pack --pack-destination /tmp/smoke | tail -1)
mkdir -p /tmp/smoke/consumer && cd /tmp/smoke/consumer
npm init -y && npm pkg set type=module
npm install "/tmp/smoke/$TARBALL" ai@^7 @ai-sdk/react@^4 next@<pinned> react react-dom typescript
node smoke.mjs        # runtime: import every subpath, run scripted stream
npx tsc --noEmit smoke.ts   # types: consumer-side compile against shipped .d.ts
```

`smoke.mjs` must: (1) import **every** `exports` subpath (`.`, `./next`, `./testing` if any) in both ESM (`import`) and, if CJS is shipped, CJS (`require`) — attw checks types, smoke checks runtime; (2) run a scripted Strands-event stream through the adapter into `readUIMessageStream` from `ai` and assert the final `UIMessage` parts; (3) exercise the Next handler factory with a fake transport and assert response headers (`content-type: text/event-stream`, `x-vercel-ai-ui-message-stream: v1`) + body parses as SSE. Pin peer versions to the supported ranges; test the **floor** of each peer range at least once (e.g. lowest supported `ai@7.x`).

**The AI-SDK-acceptance proof (manager gate):** `readUIMessageStream({ stream, onError, terminateOnError })` from `ai` (verified signature: `stream: ReadableStream<UIMessageChunk>`, returns `AsyncIterableStream<UIMessage>`, each item a successive state of the same message) is the same consumption path `useChat` uses internally (`processUIMessageStream` underneath). Acceptance test = feed adapter output through `readUIMessageStream` with `terminateOnError: true`, collect states, assert final message equals expected parts **and** no `onError` fired. This catches protocol violations (unpaired starts, deltas after end, bad tool states) that chunk-array equality alone might encode wrongly — the oracle is Vercel's code, not ours. Every stream fixture (§7) gets this treatment, not just the smoke test.

**Example Next.js app as a test:** `examples/next-app/` as its own workspace package with its own `package.json` (depends on the adapter via `file:../..` or workspace protocol), `tsconfig.json`, and a minimal `app/api/agent/route.ts` + `useChat` page using a fake in-process Strands transport (no AWS). CI: `tsc --noEmit` + `next build` in the example. This is the standard library pattern (Vercel's own `@ai-sdk/langchain` ships docs-site examples typechecked in their monorepo CI; Mastra keeps `client-sdks/ai-sdk` beside examples). The example doubles as the README's source of truth (§6).

**Node matrix:** `engines: ">=22"` (matches `ai` ≥22, `@strands-agents/sdk` ≥22, Vitest 5 ≥22.12 for dev). CI matrix: **22.x (floor) + 24.x (current LTS)**. Add 26.x only when it becomes LTS. Test on the floor — `ReadableStream` async iteration, `AbortSignal` semantics, and fetch globals differ subtly across majors.

## 5. Coverage norms

- **Thresholds:** mature TS libraries commonly gate 80–90% lines. For a protocol translator, branch coverage matters more than line coverage. Recommended: **lines 90, statements 90, functions 90, branches 85** globally, plus **per-file 100% branch** on the stream state machine and SSE parser (Vitest supports per-glob thresholds). Ratchet: thresholds may only move up; lowering requires a changeset explaining why.
- **What must be covered (branch-level):** every state-machine transition incl. illegal ones (delta without start, end without start, duplicate start, events after finish), malformed/unknown event types (exhaustive `switch` + `never` default → typed error or skip-with-warning path), partial-JSON splits at every boundary class, abort before/during/after, upstream error mid-stream, empty stream, `[DONE]` handling, split SSE frames across chunks, CRLF vs LF, Python vs TS envelope variants.
- **Reporting:** v8 provider, `reporter: ['text', 'html', 'lcov']`; upload lcov to CI artifact; fail on threshold breach (`--coverage` in the verify script). Exclude only: `index.ts` barrels, type-only files, test-utils, fixtures. Never exclude a file to pass — exclusion list changes get reviewed like code.

## 6. Documentation standards

**TSDoc (spec: Microsoft, `@microsoft/tsdoc` 0.17.1; lint: `eslint-plugin-tsdoc` 0.5.4 `tsdoc/syntax`; generator: TypeDoc 0.28.20):**

- Every exported symbol gets a TSDoc comment: summary sentence first (it becomes the VS Code hover), then `@param name - description` (hyphen required, **no `{type}`** — TS carries types), `@returns`, `@throws` for each typed error a caller may catch, `@example` with a complete compilable snippet for entry-point functions, `{@link Symbol}` for cross-refs, `@remarks` for depth, `@privateRemarks` for maintainer-only notes (stripped from public docs).
- **Release tags on every export** (API Extractor enforced): `@public` (semver contract), `@beta` (may change in minor), `@alpha` (experimental), `@internal` (not API; trimmed from public rollup). Entry files carry `@packageDocumentation`. Start new surface as `@beta` until the first real consumer validates it; graduate to `@public` deliberately — the `.api.md` diff makes graduation visible.
- TypeDoc: generate API reference from entry points (`typedoc --entryPoints src/index.ts src/next.ts`) as a CI artifact / docs site later; gate = `typedoc --validation.notDocumented --treatValidationWarningsAsErrors` so undocumented exports fail CI. TypeDoc 0.28 requires pnpm ≥10 in its engines field for its own dev — irrelevant as a consumer devDep under npm; note it if install complains.

**README structure** (studied live):
- `@ai-sdk/langchain` 3.0.207: title → one-sentence pitch → **Setup** (single `npm i` line with all peers) → **Usage** (one complete route-handler snippet) → link to full docs. Minimal, copy-paste-first. Weakness: no API table, no error/abort notes.
- `@ag-ui/client` 1.0.6: pitch → Installation (npm/pnpm/yarn + peer note with versions) → Features list → Quick example → deep sections (limits, middleware) with code. Stronger: peers and constraints stated up front.
- `@mastra/ai-sdk` 1.12.4: npm README effectively empty (docs live on mastra.ai) — an anti-pattern for a standalone adapter; do not emulate.

**Recommended README skeleton for this adapter:** pitch (one sentence + "Strands in AgentCore ⇄ `useChat`") → Install (one line incl. peers + Node ≥22 note) → Quickstart (complete `/api/agent/route.ts`, ≤25 lines) → Client snippet (`useChat` unchanged) → Concepts (canonical layer, middleware hook, transport port — diagram optional) → API reference table (entry points + options) → Errors & abort semantics → Testing utilities (fake transport for consumers' tests) → Compatibility matrix (AI SDK / Strands / Node versions) → Links (CHANGELOG, examples/).

**Keeping examples honest:**
- **Primary: `examples/` typechecked + built in CI** (§4) and README snippets copied from example files (or generated from them). A snippet that lives in a compiled file cannot rot silently.
- **Twoslash (0.3.10, active):** excellent for docs-site code fences with hover types and `// ^?` assertions; overkill for a README-only launch. Adopt if/when a docs site exists; twoslash blocks fail the docs build on type errors.
- **Markdown fence extraction** (custom script running `tsc` over extracted ```ts blocks): workable but bespoke — the examples-dir approach covers the same ground with zero custom tooling. **Skip.**
- **Vitest doctest:** Vitest has no first-class doctest for TSDoc `@example` blocks (there are community plugins; not standard). Instead: `@example` snippets must be lifted from `examples/` or from a test file, and a lint rule/review checklist enforces it. TypeDoc validates links/tags, not example compilation.

**CHANGELOG / semver / publishing:**
- **Changesets 3.2.0** (`@changesets/cli`): workflow = `npx changeset` per PR (declare bump + consumer-facing summary) → `changeset version` (bumps + CHANGELOG.md) → `changeset publish`. CI: `changesets/action` maintains a "Version Packages" PR; `changeset status --since=main` gates PRs touching `src/` without a changeset. Works for single-package repos too. **Adopt.**
- **Conventional commits:** optional with Changesets (Changesets deliberately ignores commit messages — the bump is a reviewed human decision in the PR). Use conventional-commit *style* for history readability if desired, but do not wire semantic-release on top; one source of version truth.
- **Semver discipline for adapters:** peer-range widening = minor; dropping a peer major = major; chunk-shape changes that alter `useChat` behavior = major even if types don't change; new `@beta`→`@public` graduations = minor. API Extractor `.api.md` diff + changeset bump must agree — reviewer checks both.
- **npm provenance / trusted publishing (Dec 2026 status):** GA. Trusted publishing via OIDC (GitHub Actions / GitLab / CircleCI; npm CLI ≥11.5.1, Node ≥22.14) eliminates long-lived tokens and **auto-generates provenance attestations** for public packages from public repos (no `--provenance` flag needed). Legacy automation tokens were removed Nov 2025; granular-token direct publishing ends Jan 2027 — OIDC is the only durable path. Setup: register trusted publisher on npmjs.com (package must exist first — one initial manual publish), workflow needs `id-token: write`, delete `NPM_TOKEN` secret. Newer configs (post Sep 2026) default to `npm stage publish` with opt-in direct publish — prefer stage-only + manual approval for a young package. This project ships as local tarball per manager brief, so trusted publishing is a **documented future step**, not a current gate; the smoke test (§4) is its local equivalent.

## 7. Concrete test-plan skeleton for this adapter

### Layout (colocated, per user rules)

```
src/
  canonical/            # canonical event/message types + state machine
    events.ts  events.test.ts  events.test-d.ts
    stream-state.ts  stream-state.test.ts
  strands/              # Strands/AgentCore dialect (inbound)
    sse-parser.ts  sse-parser.test.ts
    envelope.ts  envelope.test.ts        # TS + Python envelope variants
    to-canonical.ts  to-canonical.test.ts
    fixtures/  *.sse.txt  *.expected.json  *.meta.json
  ai-sdk/               # AI SDK dialect (outbound)
    to-ui-chunks.ts  to-ui-chunks.test.ts
    messages.ts  messages.test.ts        # UI ⇄ canonical message conversion
    accept.test.ts                      # readUIMessageStream oracle tests
  middleware/
    pipeline.ts  pipeline.test.ts        # transform/filter ordering
  next/
    handler.ts  handler.test.ts          # route-handler integration (fake transport)
  transport/
    fake-transport.ts                    # shipped testing utility (documented)
  test-utils/
    collect.ts  streams.ts  fixtures.ts  # excluded from build/coverage
  index.ts  next.ts                       # entry points (+ @packageDocumentation)
examples/next-app/                        # typecheck + next build gate
scripts/smoke-test.sh
etc/<pkg>.api.md                          # API Extractor golden
```

### Fixture / case list → verifying gate

| # | Case | Type | Gate |
|---|---|---|---|
| 1 | Plain text stream (start→deltas→finish) | fixture + unit | vitest run; accept.test (readUIMessageStream) |
| 2 | Reasoning stream (reasoning start/delta/end + text) | fixture + unit | vitest run; accept.test |
| 3 | Single tool call, partial JSON split at many boundaries | fixture + **property** (fast-check split invariance) | vitest run |
| 4 | Parallel tool calls interleaved by id | fixture + unit | vitest run; accept.test |
| 5 | Tool output error → `tool-output-error` chunk | unit | vitest run; accept.test |
| 6 | Mid-stream upstream error → `error` chunk, stream terminates | unit | vitest run; accept.test (onError path) |
| 7 | Abort: before first chunk / mid-stream / after finish; upstream `finally` runs | unit (AbortController) | vitest run |
| 8 | AgentCore SSE frames split across network chunks (incl. split mid-UTF8, CRLF) | fixture + **property** (byte-split invariance) | vitest run |
| 9 | Envelope variants: TS SDK vs Python AgentCore payloads | fixtures (both) | vitest run |
| 10 | Malformed events: unknown type, delta-without-start, events after finish, truncated JSON | unit (state-machine branches) | vitest run + branch coverage 100% on state machine |
| 11 | Message round-trips UI ⇄ canonical ⇄ model (text, file, tool parts, data parts) | unit + **property** (round-trip invariant) | vitest run |
| 12 | Middleware: transform, filter (drop reasoning), ordering, async middleware, middleware throws | unit | vitest run |
| 13 | Next handler: happy path headers/body, invalid request body → 400, transport throws before first byte → 500 vs after → error chunk | integration (fake transport) | vitest run |
| 14 | Public API types: options inference, union exhaustiveness, negative `@ts-expect-error` cases | `.test-d.ts` | vitest --typecheck; tsc |
| 15 | Every fixture stream accepted by AI SDK's own reader, final UIMessage matches | oracle | accept.test (vitest run) |
| 16 | Fresh-install consumer: all subpaths import (ESM+CJS if dual), scripted stream end-to-end, consumer tsc | smoke | `npm run test:smoke` (npm pack) |
| 17 | Example Next app compiles + builds | example | CI: tsc + next build |
| 18 | Packaging: exports map, types per condition, API surface unchanged-or-intended | static | publint --strict; attw --pack .; api-extractor |
| 19 | Docs: TSDoc syntax, undocumented exports, README example = example file | static | eslint tsdoc/syntax; typedoc validation |

### `package.json` scripts (the verify contract)

```json
{
  "typecheck": "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.test.json",
  "lint": "eslint .",
  "test": "vitest run",
  "test:types": "vitest run --typecheck",
  "test:coverage": "vitest run --coverage",
  "build": "tsup-or-tsc-build",
  "check:package": "publint --strict && attw --pack .",
  "check:api": "api-extractor run",
  "test:smoke": "bash scripts/smoke-test.sh",
  "check:examples": "npm --prefix examples/next-app run typecheck && npm --prefix examples/next-app run build",
  "verify": "npm run typecheck && npm run lint && npm run test:coverage && npm run test:types && npm run build && npm run check:package && npm run check:api && npm run test:smoke && npm run check:examples"
}
```

## Recommended gate stack (summary)

1. **Correctness:** `tsc` strict (src+tests+examples) · ESLint incl. `tsdoc/syntax` · Vitest 5.1.2 (node env, colocated, v8 coverage 90/90/90/85 + 100% branch on state machine & SSE parser) · Vitest typecheck mode (`expectTypeOf`) · fast-check properties for round-trips, JSON-split, SSE-split invariants.
2. **Protocol truth:** explicit chunk-sequence `toEqual` + recorded golden fixtures (`.sse.txt` + `.expected.json`) + **AI SDK oracle** (`readUIMessageStream` with `terminateOnError: true`) on every fixture. Snapshots only for API report, never chunk streams.
3. **Consumer truth:** `npm pack` fresh-install smoke (all subpaths, ESM/CJS, consumer `tsc`, scripted stream) · `examples/next-app` typecheck + `next build` · Node 22 + 24 CI matrix.
4. **Packaging truth:** `publint --strict` · `attw --pack .` · API Extractor `.api.md` golden + release tags.
5. **Docs/release truth:** TSDoc on every export (`@public`/`@beta`/`@internal`, `@throws`, compilable `@example` sourced from examples/) · TypeDoc validation gate · Changesets 3.2.0 for semver+CHANGELOG · npm trusted publishing (OIDC + auto-provenance) when the package goes public.

**Explicitly rejected:** tsd (stale, redundant), fake timers (no clock-driven logic), markdown-fence extraction (examples dir covers it), semantic-release alongside Changesets (two version truths), browser-mode Vitest (no DOM surface), snapshot assertions for chunk sequences.
