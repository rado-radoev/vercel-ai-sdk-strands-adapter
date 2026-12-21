# R5 — Code Quality, Patterns, and Latest TypeScript Library Guidelines (Dec 2026)

**Role:** Research Engineer R5 (code quality / patterns / TS library guidelines), manager-run swarm building an npm-installable TypeScript adapter between Vercel AI SDK `useChat` and the Strands Agents SDK in AgentCore. This report is the standards source the planners and engineers must follow. No adapter implementation code was written for this report; signature sketches are types only.

**Scope (user, 2026-12-21, emphatic): TypeScript ONLY.** The adapter, examples, mock servers, fixtures, and tests are TypeScript/Node only. The target agent is the TypeScript Strands SDK (`@strands-agents/sdk`) in AgentCore. The Python Strands dialect is out of scope for v1: no Python code, no Python-shaped fixtures, no Python docs, no polyglot tooling. The pluggable translator interface may leave room for a future dialect; nothing Python ships. Where a part-report mentions Python envelope variants, this report supersedes it (an errata header was added to R5-C).

**Manager brief:** `~/workspace/strands-ai-sdk-adapter/.AGENTS/MANAGER-BRIEF.md` (re-read after the 2026-12-21 scope update, including the in-environment E2E requirement: TypeScript mock AgentCore `/invocations` SSE server + adapter installed from the packed tarball into a real Next.js example app, built and run, headless browser driving the actual `useChat` UI; live AWS is labelled not-verified and is out of scope for acceptance).

**Part-reports synthesized (read in full, cross-checked, conflicts reconciled in §7):**

- R5-A — TypeScript config + lint/format landscape: `.AGENTS/research/r5-parts/R5A-ts-lint.md` (526 lines)
- R5-B — Design patterns for stream-translation adapters: `.AGENTS/research/r5-parts/R5B-design-patterns.md` (1,064 lines)
- R5-C — Testing + documentation/API standards: `.AGENTS/research/r5-parts/R5C-testing-docs.md` (258 lines)

Sibling research cross-referenced: R1 (Vercel AI SDK), R2 (Strands TS SDK), R3 (AgentCore Runtime), R4 (prior art + packaging).

## Evidence method and version ledger

Every version below was verified live on 2026-12-21 against the npm registry (`npm view`), official documentation online, or installed package contents (`.d.ts` + shipped `.js` via `npm pack`/scratch installs) — never from memory. R5 additionally re-verified the load-bearing claims independently (registry batch + a TypeScript 7.1.2 compile probe, §9).

| Package | Verified version | Role in this report |
|---|---|---|
| `typescript` | 7.1.2 (native compiler; 2026-12-17) | Build/typecheck compiler (via alias, §1.2) |
| `@typescript/typescript6` | 6.0.2 (runs TS 6.0.3 API) | Lint/editor API side of the alias pair |
| `eslint` / `@eslint/js` | 10.17.0 / 10.0.1 | Flat-config-only linter |
| `typescript-eslint` | 8.76.0 (peers: typescript `>=4.8.4 <6.1.0`) | Type-aware rules |
| `prettier` / `eslint-config-prettier` | 3.10.3 / 10.2.0 | Formatter |
| `@biomejs/biome` | 2.6.11 | Evaluated, rejected as sole gate (§2.4) |
| `oxlint` | 1.98.0 | Evaluated challenger (§2.4) |
| `eslint-plugin-promise` / `-boundaries` / `-import-x` | 7.3.0 / 7.4.5 / 4.20.4 | `.then` ban, layer boundaries, import hygiene |
| `vitest` / `@vitest/coverage-v8` | 5.1.2 / 5.1.2 | Test runner + coverage |
| `fast-check` | 5.0.1 | Property tests |
| `@arethetypeswrong/cli` (attw) / `publint` | 0.18.6 / 0.3.25 | Package-shape gates |
| `@microsoft/api-extractor` / `@microsoft/tsdoc` | 7.61.2 / 0.17.1 | API surface golden + TSDoc spec |
| `eslint-plugin-tsdoc` / `typedoc` | 0.5.4 / 0.28.20 | TSDoc lint + docs generation |
| `@changesets/cli` | 3.2.0 | Semver + changelog |
| `ai` / `@ai-sdk/react` | 7.1.16 / 4.0.212 | Outbound dialect owner (peer) |
| `@strands-agents/sdk` | 1.29.0 | Inbound dialect source (optional peer) |
| `@ai-sdk/langchain` / `@mastra/ai-sdk` / `@ag-ui/core` | 3.0.207 / 1.12.4 / 1.0.6 | Pattern precedents studied from installed code |
| `next` / `react` | 16.5.3 / 19.3.1 | Example app + E2E target |
| `playwright` | 1.66.1 | Headless-browser E2E driver (recommended) |
| Node / npm (sandbox) | v24.22.1 / 10.9.4 | Verification environment |

**Headline decisions (detail in the sections cited):**

1. **Compiler:** TypeScript 7.1.2 for build/typecheck via the two-alias setup (`@typescript/native` + `@typescript/typescript6`), because typescript-eslint 8.76 cannot load TS 7's API. The `ai` package itself ships this exact alias pair (tarball-verified). §1.
2. **Lint/format:** ESLint 10 flat config + typescript-eslint `strictTypeChecked` + `stylisticTypeChecked` (typed linting) + Prettier owning formatting. Biome and oxlint were evaluated and rejected as the sole gate on type-aware rule coverage. §2.
3. **Architecture:** ports-and-adapters. A zero-dependency canonical core; Strands-TS, AgentCore-wire, and AI SDK dialects at the edges; a web-standard handler shell. Pure transition core + async-generator driver for stateful translation. Transform pipeline + pure observers for middleware. Typed `AdapterError` hierarchy; abort is an outcome, never an error. §3.
4. **Testing:** Vitest 5, explicit chunk-sequence assertions (snapshots banned for streams), recorded TypeScript-only golden fixtures, fast-check properties for split-invariance invariants, the AI SDK's own `readUIMessageStream` as protocol oracle on every fixture, `npm pack` fresh-install smoke test, and a browser-driven E2E gate against a TypeScript mock AgentCore server. §4.
5. **Docs/API:** TSDoc with release tags on every export, API Extractor `.api.md` golden, README snippets sourced from a CI-built example app, Changesets for semver. §5.
6. **The contract:** §6 is a numbered, mechanically verifiable Engineering Standards checklist. QA verifies each item with the named command/rule/test; anything not mechanically verifiable is labelled review-enforced, honestly.

---

## 1. TypeScript configuration for a published library

### 1.1 What changed in TS 7 that matters here

TypeScript 7.1.2 is the native (Go) compiler. Language semantics match 6.0; what changed is speed, defaults, removed options, and the programmatic API. Load-bearing facts (R5-A §1, re-verified by R5 in §9):

- `strict` is now default `true` (since 6.0); `rootDir` defaults to the tsconfig directory (must set `rootDir: "src"` explicitly or output lands in `dist/src/...`); `types` defaults to `[]` (ambient `@types` must be listed explicitly).
- Removed in 7.0 (hard errors): `moduleResolution: node10/classic`, `baseUrl`, `esModuleInterop: false`, `target: es5`, `module: amd/umd/system`, `downlevelIteration`, `outFile`. No pre-2026 template may be copied.
- TS 7 ships no stable TS-6 JS API, so tools that load the compiler API (typescript-eslint) cannot consume it directly (§1.2).

### 1.2 The TS 7 × typescript-eslint alias (adopt verbatim)

`npm view typescript-eslint@8.76.0 peerDependencies` → `{ eslint: '^8.57.0 || ^9.0.0 || ^10.0.0', typescript: '>=4.8.4 <6.1.0' }` (re-verified by R5). A plain `typescript@7.1.2` install fails with ERESOLVE, and forcing it hard-throws at lint time. The maintainer-sanctioned fix, also shipped by `ai@7.1.16` itself (tarball-verified, R5-A §1.4):

```jsonc
"devDependencies": {
  "@typescript/native": "npm:typescript@^7.1.2",   // provides the `tsc` binary (7.1.2)
  "typescript": "npm:@typescript/typescript6@^6.0.2" // provides the TS 6 API for lint/editor
}
```

Rules: keep the `@typescript/native` name exactly (npm links `tsc` by alias name; renaming silently runs 6.0.3). `tsc -b` (7.1.2) is the type gate of record; typed lint is advisory on top. Escape hatch: if the alias causes a concrete failure in this repo, fall back to plain `typescript ^6.0.3` (the Strands SDK's posture) — a one-line devDependency change. Migration trigger: when typescript-eslint's peer range includes 7.x (tracked in typescript-eslint#10940), collapse to a single `typescript` dependency.

### 1.3 Flag-by-flag decisions

| Flag | Decision | Why / caveat |
|---|---|---|
| `strict` | `true` (explicit, though TS7-default) | Floor per brief; explicit protects TS 5.x tooling users. |
| `exactOptionalPropertyTypes` | `true` | "Absent" ≠ "present and `undefined`" — critical for chunk building. Friction: SDK option forwarding via spread errors (TS2375 family). Fix is a pattern, not a flag retreat: build option/chunk objects conditionally with named intermediates; the adapter's own public options that accept explicit `undefined` declare `prop?: T \| undefined`. Outbound dialect uses small per-variant chunk-builder helpers (R5-B §11.5). |
| `noUncheckedIndexedAccess` | `true` | Highest-value non-default flag here: per-block state lives in maps keyed by block/tool id; every lookup can miss. Pairs with `no-unnecessary-condition` (map-lookup guards stay necessary). |
| `verbatimModuleSyntax` | `true` | Type-only imports must say `import type`; emit correctness for ESM. Lint rule `consistent-type-imports` (inline style) is kept only for autofix ergonomics; if duplicate diagnostics annoy, drop the lint rule, never the flag. |
| `isolatedDeclarations` | `true` (build config only) | Every export carries an explicit type, so `.d.ts` can be produced per-file. Mechanically enforces the brief's "explicit public contracts" bar. Off in the test config (tests export nothing). |
| `erasableSyntaxOnly` | `true` (exists since TS 5.8) | Bans `enum`, runtime namespaces, parameter properties, `import = require`. Aligns with discriminated-unions-over-enums; keeps source runnable by Node ≥22 type-stripping and single-file transpilers. Error classes declare fields explicitly. |
| `noImplicitOverride` | `true` | `override` keyword required; protects the error-class hierarchy and state-machine classes. |
| `noPropertyAccessFromIndexSignature` | `true` | Header/metadata access uses bracket notation, making "may not exist" visible. Pairs with `noUncheckedIndexedAccess`. |
| `noFallthroughCasesInSwitch`, `noImplicitReturns` | `true` | Companions to exhaustive-switch discipline; a `never`-typed default satisfies both. |
| `noUnusedLocals`, `noUnusedParameters` | `true` (build + tests, `_`-prefix convention) | Build gate; lint rule configured consistently. |
| `noUncheckedSideEffectImports`, `forceConsistentCasingInFileNames` | `true` explicit | Catches typo'd side-effect imports and macOS/Linux casing divergence. |
| `skipLibCheck` | `true` day-to-day, plus a CI variant with `false` | SDK `.d.ts` files are large; the periodic strict-libcheck job + attw cover the hidden-breakage gap. |

Do not `extends` `@tsconfig/strictest` blindly: write the flags explicitly in this repo (the brief wants every non-obvious choice citable; the explicit file is the citation). The strictest preset matching this set is a sanity check, not a dependency.

### 1.4 Module, target, emit (ESM-only library, Node ≥22 + Next.js/bundlers)

Both SDKs are ESM-only, Node ≥22, `types`-first exports, source + declaration maps shipped (tarball-verified, R5-A §1.4). The adapter matches:

- `module`/`moduleResolution`: `NodeNext`/`NodeNext` — forces `.js` extensions on relative imports, so per-file `tsc` emit is directly Node-loadable; Next.js/Turbopack/webpack resolve NodeNext output fine.
- `target`: `ES2022` (Node 22 supports it fully; emitted JS stays close to source for review; no `ESNext` target for a published library).
- `lib`: `["ES2022", "DOM", "DOM.Iterable"]`, `types: []` for the portable core (web-standard stream types come from DOM lib; `@types/node` would drag Node globals into scope and invite Node-only code in the core). Test config adds `types: ["node"]`. Public signatures that accept consumer-supplied streams use structural `ReadableStreamLike` types so consumer lib configurations cannot break them (§3.7).
- Emit: `declaration`, `declarationMap`, `sourceMap` all `true`; `outDir: "dist"`, `rootDir: "src"`, `composite: true`. Ship `src` in the tarball (excluding tests) so declaration maps resolve to real sources, as `ai` does; record tarball size in QA evidence (asset-cost discipline).
- **Per-file `tsc` emit over bundling** (Strands-style): `dist/` mirrors `src/`, one-job-per-file stays visible, no bundler config. tsdown 0.23.11 (the `ai` package's bundler) is the revisit candidate only if entrypoint count grows. This resolves R5-C's placeholder build script.
- `sideEffects: false`; modules must be side-effect-free at import time (no top-level work beyond const definitions).

### 1.5 Recommended tsconfigs (adopt verbatim; full JSON in R5-A §1.6)

Solution-style root (`files: []` + references) + `tsconfig.build.json` (library emit; `include: src/**/*.ts`, excluding `*.test.ts`/`*.test-d.ts` so colocated tests coexist with clean published output) + `tsconfig.test.json` (extends build; `noEmit`, `isolatedDeclarations: false`, `types: ["node"]`, includes tests + examples + `vitest.config.ts`). Same strictness in tests — relaxations live in lint config, not weaker types. The Next.js example app keeps its own Next-generated tsconfig; the app consuming the packed tarball cleanly *is* the compatibility test. Scripts: `"build": "tsc -b tsconfig.build.json"`, `"typecheck": "tsc -b"`, plus a `skipLibCheck: false` CI variant config.

---

## 2. Lint and format toolchain

### 2.1 The one toolchain (adopt)

**ESLint 10.17.0 (flat config only — eslintrc is removed) + typescript-eslint 8.76.0 (`strictTypeChecked` + `stylisticTypeChecked`, typed linting via `projectService: true`) + Prettier 3.10.3 (+ `eslint-config-prettier` last).** Supporting plugins, exact-pinned (the `strict*` presets are explicitly not semver-stable): `eslint-plugin-promise` 7.3.0, `eslint-plugin-boundaries` 7.4.5, `eslint-plugin-import-x` 4.20.4, `globals` 17.15.0, `eslint-plugin-tsdoc` 0.5.4. Full flat-config snippet in R5-A §3.2; the load-bearing rules are in §2.2.

Why: the adapter's failure modes are unhandled promises, `any` leaking across SDK boundaries, and non-exhaustive switches over stream-event unions. Only typescript-eslint covers 100% of the type-aware rule set (~64 rules backed by the real checker). Typed lint costs seconds at this project's size (tens of files), so the faster tools' speed buys nothing the user can feel while costing rule coverage she explicitly asked for.

### 2.2 User-rule → mechanical-enforcement mapping

| Standing rule | Mechanism (all `error` in `src` unless noted) |
|---|---|
| NEVER nest ternaries | `no-nested-ternary` + `no-restricted-syntax` selector `ConditionalExpression > ConditionalExpression` (catches nesting in test position) + `no-unneeded-ternary`. Single non-nested ternaries remain legal. |
| async/await over `.then()` | Honest answer: ESLint core has no "prefer await" rule. Stack: `promise/prefer-await-to-then` + `promise/prefer-await-to-callbacks`; `no-restricted-syntax` ban on `.then/.catch/.finally` member calls in `src` with one named allowlisted interop file (entries require a comment stating why `await` does not fit); type-aware safety net `no-floating-promises`, `no-misused-promises`, `await-thenable`, `return-await: in-try-catch`, `prefer-promise-reject-errors`. `no-floating-promises` is the highest-value rule here: an un-awaited adapter call is a silently dropped stream. |
| Exhaustive switch over unions | `@typescript-eslint/switch-exhaustiveness-check` with `{ considerDefaultExhaustiveForUnions: false, allowDefaultCaseForExhaustiveSwitch: true, requireDefaultForNonUnion: true }` (a `default` does not excuse missing cases; the redundant `default` with a `never` guard stays legal as a runtime guard against wire data) + shared `assertNever` helper in code. |
| Consistent type imports/exports | `verbatimModuleSyntax` (compiler gate) + `consistent-type-imports` (`inline-type-imports`, autofix) + `consistent-type-exports`. |
| No `any` leakage in public API | `no-explicit-any` + full `no-unsafe-*` family (`assignment/call/member-access/return/argument`) + `no-unsafe-type-assertion`. Untrusted wire JSON enters as `unknown` and is narrowed by type guards — the `no-unsafe-*` family makes the alternative painful, which is the enforcement. Package backstops: `attw --pack` + `publint --strict` (§4.5). |
| Short files, one job per file | `max-lines: 300` (tripwire, not target — most files land well under; a file hitting it is split, not exempted), `max-lines-per-function: 80`, `complexity: 12`, `max-depth: 4`, `max-params: 4` (forces options-object APIs), `max-classes-per-file: 1`. |
| Module boundaries (hexagonal core) | `eslint-plugin-boundaries` elements matching the reconciled layout (§3.1): `core` imports only `core`; each dialect imports `core` + itself; `next` (composition shell) imports `core` + dialects; dialects never import each other. Plus `import-x/no-cycle`, `import-x/no-duplicates`, `import-x/no-extraneous-dependencies`. Verify boundaries v7 option spellings at install time — the policy is the invariant, the plugin spelling is not. |
| Descriptive naming | Scoped `naming-convention` (typeLike PascalCase; variable camelCase/UPPER_CASE; parameter camelCase with leading `_` allowed; wire-format snake_case filtered in dialect modules only). Start minimal, grow by exception; if config cost bites, fall back to review-enforced naming and say so plainly. |
| Strict equality | `eqeqeq: always` with `null: ignore` (the idiomatic `== null` check stream code uses constantly). |
| Explicit intermediates over dense expressions | Approximated by `no-nested-ternary`, `complexity`, `max-depth`, `no-sequences`, `no-multi-assign`, `no-confusing-void-expression`, Prettier width 100. **Review-enforced, lint-assisted** — stated honestly. |
| Shared types in shared modules; single-use types colocated | Boundaries enforce direction; duplication itself is review-enforced. Supporting: `consistent-type-definitions: type` (unions/options read better as `type`; interfaces only where declaration merging is intended — nowhere here; note R5-B's sketches use `interface` for extensible port/base shapes: the planner decides per-type, defaulting to `type` for unions and options, `interface` only for the port contracts consumers implement), `consistent-type-assertions` with `objectLiteralTypeAssertions: never` (use `satisfies` or a typed const). |
| Catch dead conditions / type lies | `no-unnecessary-condition: error` in `src` (`warn` in tests). Defensive checks against wire data must type the input as `unknown`/loose wire type and narrow — not disable the rule. Keep `no-unnecessary-type-assertion`, `no-unnecessary-type-arguments`, `no-redundant-type-constituents` from strictTypeChecked. |
| Typed errors only | `only-throw-error`, `prefer-promise-reject-errors`; `*Error` suffix naming. |
| No console in library code | `no-console: error` (log through an injected logger or not at all); examples may use console via scoped override. |
| TSDoc validity | `tsdoc/syntax` (§5). |

Tests get a scoped block: same types, `no-unnecessary-condition: warn`, `max-lines*`/`no-console` off; `no-unsafe-*` stays `error` (relax per-line with a reason comment when a mock truly needs it). Prettier config: `{ printWidth: 100, singleQuote: false, trailingComma: "all", semi: true }`. Formatting is Prettier's job alone — never add `@stylistic` formatting rules alongside it (double-formatter trap).

### 2.3 Presets, stated plainly

typescript-eslint's recommended starting points: `recommended`/`strict` (syntax-only) and `recommendedTypeChecked`/`strictTypeChecked` (type-aware), each optionally + `stylistic`/`stylisticTypeChecked`. This project takes `strictTypeChecked` + `stylisticTypeChecked` because the team is comfortable with TypeScript and the adapter's risks are exactly the type-aware rules' targets. Typed linting requires `parserOptions.projectService: true` + `tsconfigRootDir`; it incurs a TypeScript build before linting (seconds here; editor uses the ESLint server cache). Rule additions/removals in `strict*` presets are not semver-stable — exact-pin `typescript-eslint@8.76.0` and list the load-bearing rules explicitly in config so preset drift cannot silently weaken the gate.

### 2.4 Alternatives evaluated and rejected (with revisit triggers)

- **Biome 2.6.11:** formatter is ~97% Prettier-compatible and fast, but only ~26 type-aware rules with ~22 in nursery; `no-unsafe-*` coverage is not at parity. Cannot be the sole gate for this library. Revisit only if its `types` domain exits nursery for the `no-unsafe-*` family and `no-misused-promises`.
- **Oxlint 1.98.0 + tsgolint:** credible challenger (59/61 type-aware rules, stable since July 2026, built on TS7 so no peer conflict), but boundary-plugin support rides on alpha JS plugins and `naming-convention`/`no-restricted-syntax` parity is unverified. Adopt as primary only when tsgolint reaches 61/61 *and* boundaries/import-x equivalents run natively *and* parity is verified rule-by-rule against §2.2. May run locally as a non-blocking pre-check, never as a second CI gate with divergent verdicts.
- **Prettier 3.10.3** remains the reference formatter (4.0 is alpha); it formats every file type in this repo with zero plugin risk.

CI gate order: `prettier --check .` → `eslint .` (typed) → `tsc -b` → `vitest run` → build → `attw --pack` + `publint` → smoke/E2E (§4). `npm run verify` runs all of it.

---

## 3. Design patterns for the stream-translation adapter

Precedents studied from installed code (R5-B §2): `ai@7.1.16` (outbound dialect owner), `@ai-sdk/langchain@3.0.207` (closest single-purpose translator), `@mastra/ai-sdk@1.12.4` (layered handler precedent), `@ag-ui/core@1.0.6` + `@ag-ui/client@1.0.6` (canonical-protocol precedent). Each recommendation below names its precedent and its rejected anti-pattern.

### 3.1 Ports-and-adapters layering (reconciled layout)

One canonical core, dialect adapters at the edges, a thin web-standard HTTP shell. Dependencies point inward only; the core imports nothing from any SDK. This layout reconciles R5-B §3.1 with R5-C's test layout (R5-C's `canonical/` = `core/`; `middleware/` lives inside `core/`; `transport/` lives inside `agentcore/`; shipped `testing/` is distinct from internal `test-utils/`):

```text
src/
  core/            # canonical contract layer — ZERO runtime dependencies
    events.ts  messages.ts  ports.ts  errors.ts  abort.ts  bridge.ts
    translator/    # pure transition core, split per concern (§3.3)
    transforms.ts  observers.ts  compose.ts
  strands/         # Strands TS inbound dialect: structural types + guards, NO SDK import
  agentcore/       # AgentCore wire dialect: transport port, SSE/envelope parsing, transports
  ai-sdk/          # AI SDK dialects: UIMessage[] → canonical (in), canonical → UIMessageChunk (out)
  next/            # handler shell: (Request) => Promise<Response>, web-standard only, no `next` import
  strands-sdk/     # optional-peer helpers typed against @strands-agents/sdk (thin)
  testing/         # shipped test utilities for consumers (fake sources, assertions)
  test-utils/      # internal only; excluded from build + coverage
  index.ts         # thin root barrel (one-import convenience; no logic)
```

Dependency rules (enforced by `boundaries`, §2.2): `core` → `core` only. `strands`, `agentcore`, `ai-sdk` → `core` + own folder (+ their peer's types where §3.2 allows). `next` → `core` + dialects (it is the composition shell). `testing` → `core` (+ `ai-sdk` types for oracle helpers). Dialects never import each other. Public subpath exports mirror the layers (R5-B §3.3): `.`, `./core`, `./ai-sdk`, `./strands`, `./strands-sdk`, `./agentcore`, `./next`, `./testing`, `./package.json`; `sideEffects: false`; `types` condition first in every export entry.

Ports are single-method interfaces with options objects everywhere else (AG-UI lesson: "implementing `run(input)` is the entire surface area"): `CanonicalEventSource.run(input, context): AsyncIterable<CanonicalEvent>`, `CanonicalEventSink.consume(events, context): Promise<RunOutcome>`, `AgentCoreTransport.invoke(request): AsyncIterable<WireFrame>`. Request path: `UIMessage[] → canonical input → Strands invocation`. Response path: `Strands events → canonical events → user transforms → UIMessageChunk stream`. History conversion (both directions) is pure functions separate from stream translation, so round-trip fidelity is testable without streams.

### 3.2 Keeping SDK types at the edges

- **AI SDK edge: import types, peer the package.** The outbound contract must match `UIMessageChunk` exactly (including `InferUIMessageChunk` generics); structural copies drift silently. `peerDependencies: { "ai": "^7.0.0" }`, v7 only — Mastra's 12-overload v5/v6/v7 matrix + three bundled type copies is the measured cost of multi-major support, and it buys a new v1 adapter nothing. Rejected anti-pattern: LangChain's pinned regular dependency on `ai` (duplicate copies break `instanceof`; use a peer).
- **Strands edge: structural types + runtime guards, optional peer.** Everything needed is data shapes; the SDK is ~48 MB installed with a hard zod peer (R2 §13), and forcing it on Next.js consumers whose agent is remote contradicts "npm install and just use it". The dialect defines its own union types mirroring the SDK's `toJSON()` shapes plus guards (`isStrandsStreamEvent(value: unknown): value is …`); in-process `agent.stream()` output satisfies them structurally; never `instanceof` SDK classes. `@strands-agents/sdk` is an optional peer used only by `./strands-sdk` types, and a pinned devDependency for contract/drift tests (zero consumer cost).
- **AgentCore edge: injected transport port, no AWS types in core.** The default transport may use `@aws-sdk/client-bedrock-agentcore` types inside `src/agentcore/` only, as an optional peer for that subpath. Local-dev fetch and remote AgentCore share the dialect; only the transport adapter differs (R3 §6.1).
- **Core: standard-library types only**, with minimal structural stream interfaces (`ReadableStreamLike`) so it compiles without DOM-lib assumptions (§3.7).

### 3.3 Canonical event union

- **Discriminator:** plain string-literal `type`, kebab-case `<family>-<verb>` (`text-start`, `tool-input-delta`, `run-finished`). No TS `enum` (AG-UI's `EventType` enum is a runtime object that leaks into JSON typing). Lifecycle verbs match the AI SDK side (`start`/`delta`/`end`, `start-step`/`finish-step` semantics) so the outbound mapping is near-identity.
- **Base fields written once:** `CanonicalEventBase { runId, sequence, traceId? }` (Mastra `BaseChunkType` precedent). `sequence` is a monotonic per-run cursor for debugging/replay. AG-UI's generated per-variant repetition is rejected for source readability.
- **Correlation ids are intrinsic, never positional:** `blockId` (text/reasoning), `toolCallId` (tools), `stepId` (steps). No event relies on "the currently open block"; inbound shorthand is normalized to explicit start/delta/end at the dialect edge, once.
- **Immutability:** every field `readonly`; JSON payloads typed as recursive readonly `JsonValue`. Events are facts; translators create new objects, never mutate inputs (tests assert input non-mutation; no runtime deep-freeze on the hot path).
- **Escape hatches from day 1:** `data` (namespaced name, template-literal type `` `${string}.${string}` ``, maps to AI SDK `data-*` parts) and `raw` (unrecognized dialect payload, `payload: unknown`, dropped outbound by default with an observer warning). No `metadata: Record<string, any>` catch-all (AG-UI anti-pattern). Open-but-guarded enums: `CanonicalFinishReason` ends with `(string & {})` plus a runtime normalizer at the AI SDK edge.
- **Usage on terminal events:** `usage?: TokenUsage` on `run-finished`/`run-error`/`step-finished`; absent counts stay `undefined`, never zero-filled.
- **Exhaustiveness:** internal consumers `switch (event.type)` + `assertNever` default, so adding a variant is a compile error at every unhandled site. Runtime boundaries never trust the type: parsers validate `unknown` and route unrecognized shapes to `raw` + warning (forward compatibility with weekly Strands minors). Compile-time discipline inside the hexagon; runtime tolerance at its edges. Export `CanonicalEventOf<T>` / `CanonicalEventByType` mapped types for consumer handler maps.
- **Versioning:** `CANONICAL_PROTOCOL_VERSION = '1'` carried on `run-started`. Minor: new variants/optional fields/`data` names (changelog calls them out; tolerant consumers keep working). Major: removing/renaming variants or fields, changing field meaning or ordering guarantees. The `type` strings are the wire format when serialized and follow the same policy.
- **Tool approvals:** AI SDK v7 has `tool-approval-request/response` chunks and Strands interrupts map to approvals. Recommendation: include `tool-approval-requested`/`tool-approval-responded` canonical variants in v1 (adding later is minor for the union but the approval round-trip touches the handler shell, so v1 inclusion is cheaper). Planner decision (§8).

Full proposed vocabulary (run/step/text/reasoning/tool/source/file/data/raw variants with fields) is in R5-B §4.2 — the planner lifts it into the spec.

### 3.4 Stateful translator engine

**Pure transition core, generator driver, factory-created per-run instances** (R5-B §5.1). `transition(state, event, options) → { state, outputs, warnings }` is a pure function split into per-concern tracker modules (`text-block-tracker`, `tool-call-tracker`, `step-tracker`, each with its colocated test); an async-generator driver owns I/O, abort, and cleanup; a `TransformStream` driver wraps the same transition. State is one readonly `TranslatorState` value (phase + per-kind maps/sets), and block/tool states are themselves discriminated unions (`open | closed`; `input-streaming | input-available | input-error | output-*`), so illegal transitions are explicit cases with explicit policy, not scattered `undefined` checks. Per-run isolation by construction: state lives in the generator frame / transition values, never on a shared instance (the AG-UI per-run-state bug class cannot occur). Rejected: LangChain's ~20-field state bag in a 1,989-line file (untestable in isolation, every concern entangled); class-with-mutable-state as the primary shape.

Pairing and accumulation rules (R5-B §5.2, precedents LangChain + AI SDK client reducer):

- `text-start` opens a block by `blockId`; duplicate start → warn + ignore. Delta for unknown id → repair by synthesizing the start first (the AI SDK client reducer *throws* on delta-without-start, so repair must happen before the outbound edge). End reuses the start's id; end for unknown id → warn + ignore (an unmatched end corrupts the client reducer). At any terminal event, close every open block before the terminal event. Dedup terminal tool events per `toolCallId` (Strands emits at multiple granularities).
- Partial tool JSON: accumulate raw fragments keyed by `toolCallId`, forward deltas unchanged, parse **once** at input completion. Parse failure → `tool-input-error` (tool-level channel; the run continues). Byte cap `maxToolInputBytes` (default 1 MiB) → `ToolInputTooLargeError`; unbounded accumulation of untrusted stream data is a memory DoS. Never partial-parse per delta in the core (the AI SDK client already partial-parses for rendering). Identity recovery for id-less fragments (by index within the message) is dialect knowledge and stays in the dialect. Never fabricate field values (no invented tool input for output-without-input; synthesize the start, emit the output).
- Empty deltas: legal at the wire (keep-alives); dropped silently in the canonical layer. Ids are untrusted input — key state with `Map`, never plain objects (`"__proto__"` hygiene, LangChain precedent).

Malformed-input regimes by layer (R5-B §5.3): inbound dialects tolerant-repair by default (synthesize, close, recover, route unknown to `raw`, warn); core transitions repair by default with `onProtocolViolation: 'repair' | 'fail'` (default `'repair'`); canonical→AI SDK outbound strict (invariant violations are adapter bugs — throw `AdapterInvariantError` in dev/test, repair defensively + report in production; the client must never see an invalid chunk); programmer errors (bad options, invalid `UIMessage[]`) fail fast synchronously before any stream exists (Mastra `RangeError` precedent). Events after a terminal event: drop + warn; first terminal wins.

Backpressure: the generator driver is pull-based (one upstream pull per consumer pull, bounded output queue for 1-to-many transitions); the `ReadableStream` bridge drives via `pull`, never a push-style `start()` loop (LangChain anti-pattern: unbounded `enqueue`, no `cancel` handler). Memory is O(open blocks + accumulated tool input), never O(stream length). RxJS-style push observables are rejected (no backpressure protocol, hard dependency).

### 3.5 Middleware: transform pipeline + pure observers

**Primary: canonical transform pipeline.** `CanonicalEventTransform = (events: AsyncIterable<CanonicalEvent>, context: TransformContext) => AsyncIterable<CanonicalEvent>`, with factory form (`() => CanonicalEventTransform`) for construction-time configuration and a `toTransformStream` adapter for stream-native composition. Transforms apply in array order (`transforms[0]` sees inbound events first) — one direction only, documented in one sentence. A transform may drop, synthesize, buffer (e.g. coalesce deltas; Mastra `smoothStream` precedent), or fail the stream by throwing a typed `AdapterError` (driver converts to `run-error`). Per-run state lives in the generator frame. Ship a `mapEvents` helper for the common 1-to-many synchronous case. Precedent: Mastra `MastraStreamTransform` factories (factories because `TransformStream` instances are single-use), applied at the canonical layer before AI SDK conversion — exactly where this adapter's middleware sits, so users write against one stable vocabulary regardless of dialect.

**Secondary: observer hooks that cannot mutate.** `StreamObservers { onRunStarted?, onEvent?, onWarning?, onError?, onFinish? }`: return values ignored; observer exceptions are caught, wrapped as `ObserverError`, routed to `onError`, and never break the stream (a logging hook must not kill a user's chat); outstanding observer promises are awaited at stream end so persistence hooks complete before `onFinish` returns. Precedents: LangChain `StreamCallbacks`, `createUIMessageStream` `onEnd`. Contrast: AG-UI subscribers that mutate state and stop propagation — the observer/transform line must not blur.

**Onion escape hatch:** run-level wrapping (retry a whole run, fan out) wraps the `CanonicalEventSource` port at run granularity — documented explicitly so nobody builds a Koa clone on top of transforms. The Koa-style `next()` onion is rejected as the primary model (unit of composition is a run, not an event; per-run state is error-prone; ordering semantics confuse).

### 3.6 Error taxonomy and channel policy

Typed hierarchy following the `AISDKError` pattern (marker symbol + `isInstance` + `cause`): abstract `AdapterError` with string-literal `code` union (`configuration | invalid-input | upstream-transport | upstream-protocol | protocol-violation | tool-input-parse | tool-input-too-large | observer | invariant | unknown`), `retryable: boolean` as data (the adapter classifies; it does not silently retry mid-stream — a retried stream cannot un-emit chunks), `cause` chaining on every wrap, `Symbol.for('strands-ai-sdk-adapter.AdapterError')` brand so duplicate package copies still classify. Subclasses: `AdapterConfigurationError`, `AdapterInputError` (with `issues`), `UpstreamTransportError` (with `statusCode`), `UpstreamProtocolError`, `ProtocolViolationError`, `ToolInputParseError`, `ToolInputTooLargeError`, `ObserverError`, `AdapterInvariantError`. **Abort is not an `AdapterError`** — cancellation is a normal outcome.

Channel policy (the load-bearing rule: **once the first chunk is committed to the wire, nothing throws across the stream boundary**):

| Failure | Channel |
|---|---|
| Bad options/config | Throw synchronously from the factory |
| Invalid request input (pre-stream) | Throw → HTTP error (400 input / 500 unexpected) with serialized error body |
| Upstream transport/protocol failure mid-stream | Emit canonical `run-error` → AI SDK `error` chunk; close open blocks first; stream ends without `finish` |
| Tool input parse / oversized input | Emit tool-level `tool-input-error`; run continues |
| Tool execution failure | Emit tool-level `tool-output-error`; never promoted to run error |
| Protocol violation in `'fail'` mode | Emit `run-error` (stream already committed) |
| Adapter invariant violation (our bug) | Throw in dev/test; emit masked `run-error` + report full error to `onError` in production |
| Observer throws | Swallow + report as `ObserverError`; stream unaffected |
| Abort | Abort outcome, no error (§3.7) |

Serialization: one allowlisted shape (`name`, `code`, `message`, `retryable`, `statusCode`) — never `stack`, `cause` chains, URLs, or payloads (Mastra allowlist precedent). Client-visible `errorText` defaults to masked generic text (AI SDK `"An error occurred."` precedent); consumers opt into richer text via `onError: (error) => string` receiving the full typed error server-side. Non-`Error` throws are wrapped (`new Error(String(value))`) then classified. Inbound AgentCore error payloads keep the raw body only in `cause` (server-side), never forwarded verbatim.

### 3.7 AbortSignal and stream surfaces

**Abort:** one composed signal per run (`AbortSignal.any` of request signal + optional timeout + internal controller; `composeSignals` mirrors the AI SDK's `mergeAbortSignals`: single signal unwrapped, numbers → `AbortSignal.timeout`), threaded explicitly through handler → transport → translator → transforms → bridge; never read from ambient state. `throwIfAborted()` at loop tops and after racing awaits; abort listeners registered `{ once: true }` and always removed in `finally` (write the pattern once as an `onAbort(signal, handler): () => void` dispose helper). Generator `finally` order: remove listeners → `iterator.return()` upstream → release reader locks. `isCausedByAbort` walks the `cause` chain (providers wrap aborts; top-error name checks are insufficient). Emission: canonical layer closes open blocks and emits `run-aborted`; outbound emits the AI SDK `abort` chunk **only** for server-detected cancellation while the client is still connected — client disconnect needs upstream teardown only, and abort-as-error-chunk (LangChain) is rejected. Resumable streams are out of scope for v1 (`reconnectToStream` returns `null`, never throws — LangChain's throwing transport is an anti-pattern); the options type reserves the flag so enabling it later is additive. The handler shell threads `request.signal` automatically (Mastra's opt-in `params.abortSignal` is not copied).

**Stream surfaces:** core speaks `AsyncIterable<CanonicalEvent>` (async generators; pull backpressure, `finally` cleanup, matches Strands' `AsyncGenerator` primitive); the AI SDK edge returns `ReadableStream<UIMessageChunk>` (required by `ChatTransport` / `createUIMessageStreamResponse`); the handler returns `Promise<Response>`. Ship a pull-based `toReadableStream` bridge (~40 lines: one `iterator.next()` per `pull`, `cancel` → `iterator.return()`, abort-shaped throws close silently) and its inverse `fromReadableStream`. **Verified platform fact, refined by R5:** Node 24 supports `ReadableStream.from` and stream async iteration at runtime, and TypeScript 7.1.2's DOM lib types async iteration — but **not** `ReadableStream.from` (compile probe, §9; TS 5.9.3 typed neither). Consumer lib configurations vary, so the adapter must not depend on `ReadableStream.from` typing and ships its own bridge with structural types. Generators yield the terminal event always (return values are invisible to `for await` consumers) and may also return `RunOutcome` as a convenience for manual drivers.

**Public API shape:** options objects everywhere; three tiers — pure translators → `createChatStream` (returns `ReadableStream`) → `createRouteHandler` (`Request → Promise<Response>`); one-import convenience at the root; framing delegated to `createUIMessageStreamResponse` rather than hand-rolled SSE. AI SDK option names are mirrored where semantics match (`sendStart`, `sendFinish`, `sendReasoning`, `sendSources`, `onError`, `messageMetadata`) so AI SDK users need no new vocabulary. Pick one name per concept in v1 and version it (the AI SDK's deprecated-alias accumulation is the anti-pattern). Modern-TS practices: `as const` objects over enums, `satisfies` for defaults objects, discriminated options unions for mutually exclusive configuration, `NoInfer` where inference must not widen, template-literal types for namespaced extensions.

---

## 4. Testing patterns

### 4.1 Vitest 5.1.2 library configuration

Vitest 5 is current (Node `^22.12 || ^24 || >=26`; Vite peer `^6.4 || ^7 || ^8`; `clearMocks` defaults true; `test.projects` replaces the old workspace file). Recommended single-package config (full snippet in R5-C §1): `environment: 'node'`, `include: ['src/**/*.test.ts', 'src/**/*.test-d.ts']` (colocated per user rules), `globals: false` (explicit imports match strict style), `restoreMocks: true`, typecheck mode with `checker: 'tsc'` over `*.test-d.ts`, coverage provider **v8** (AST-based remapping since v4; Istanbul only if instrumented branch semantics are ever needed). Typecheck mode runs as its own script (`test:types`) so runtime and type failures are distinguishable; it does not replace `tsc -b` (Vitest transpiles without checking). Browser mode is stable but irrelevant — this adapter is server/Node + pure stream logic; do not add it. Add a second project only when an integration tier needs different timeouts/env; do not pre-build a workspace.

Stream test helpers are small colocated utilities in `src/test-utils/` (excluded from build + coverage): `collect(iterable)`, `collectReadable(stream)`, `streamFrom(items)`, `asyncGeneratorFrom(items)`. Mock transports are hand-written fake async generators typed against the transport port (so mocks cannot drift from the contract), preferred over `vi.mock` module mocking; `vi.fn` is reserved for asserting call counts/args on middleware and error callbacks. **Fake timers are unnecessary — confirmed:** translation is event-driven; the only time-adjacent behavior (keep-alive) belongs to the AI SDK. If a heartbeat is ever added, test it with an injected clock port.

### 4.2 Assertion strategy for stream translation

- **Explicit sequence assertions are primary:** `expect(await collect(out)).toEqual([...expectedChunks])` — order-sensitive full-object equality catches reordering, missing `start`/`finish`, unpaired `text-start`/`text-end`, and wrong ids, which are exactly the bugs that break `useChat`. For long streams, assert the type sequence *and* deep-equal payload-bearing chunks individually. Expected arrays are written literally (readable, reviewable).
- **Snapshots: banned for chunk sequences** (reviewers rubber-stamp `-u` updates; a snapshot diff doesn't say which protocol rule broke). Snapshots are allowed only for the API Extractor `.api.md` golden (a deliberate, reviewed artifact) and, sparingly, large stable message-conversion outputs via `toMatchFileSnapshot`.
- **Golden-file fixtures (TypeScript only):** one behavior per file under `src/strands/fixtures/` (and dialect-appropriate fixture folders): `<case>.sse.txt` (raw recorded AgentCore SSE bytes, verbatim) + `<case>.expected.json` (expected `UIMessageChunk[]`) + `<case>.meta.json` (`{ source: 'agentcore-ts', captured, notes }`). Fixtures are recorded, not hand-invented, wherever possible; hand-authored ones say so in meta. A regeneration script may rewrite `.expected.json`; CI never auto-updates, and regeneration diffs get human review. **No Python-shaped fixtures ship** (scope, report header): envelope variants in scope are the TypeScript AgentCore shapes only (raw Strands TS events, `{data: …}` unwrapping, raw/quoted string frames, `event: error` framing as emitted by the TS runtime — R3 §6).
- **Property tests (fast-check 5.0.1), scoped to pure invariants:** message round-trips (`fromCanonical(toCanonical(m)) ≡ m`), partial-JSON accumulator split-invariance (any split points → same parsed value; malformed prefixes never throw uncaught), SSE parser byte-split invariance (any byte-split of a valid payload → identical events, including splits mid-UTF8 and CRLF/LF), parallel tool-call id non-contamination. Fixed seed in CI. Skip property tests for end-to-end chunk sequences — explicit cases communicate protocol rules better.

### 4.3 The AI SDK oracle (protocol truth)

`readUIMessageStream({ stream, onError, terminateOnError: true })` from `ai` is the same consumption path `useChat` uses internally (`processUIMessageStream` underneath). **Every stream fixture** is fed through it: collect message states, assert the final `UIMessage` equals the expected parts **and** no `onError` fired. This catches protocol violations (unpaired starts, deltas after end, bad tool states) that chunk-array equality alone might encode wrongly — the oracle is Vercel's code, not ours. This is the manager-required proof that the AI SDK's own stream reader accepts the emitted stream; the E2E gate (§4.6) additionally proves the real `useChat` UI accepts it.

### 4.4 Type-level and packaging gates

| Tool | Verdict |
|---|---|
| Vitest `expectTypeOf` in `*.test-d.ts` | **Primary type-test tool:** generic inference, union narrowing, options shapes, `@ts-expect-error` negative cases. Colocated, same runner. |
| `tsd` 0.33.0 | **Skip** — ~16 months stale (2025-08), redundant with Vitest typecheck mode. |
| `publint --strict` 0.3.25 | **Gate:** manifest vs files on disk, `exports` condition order (`types` first), format mismatches. Runs after a clean build in the same job (stale `dist/` masks broken builds). |
| `attw --pack .` 0.18.6 | **Gate:** simulates TS resolution (node10 / node16-CJS / node16-ESM / bundler) against the packed tarball — masquerading formats, wrong `.d.ts` flavor, missing types. ESM-only with correct types passes cleanly. |
| API Extractor 7.61.2 (report mode) | **Gate:** commit `etc/<pkg>.api.md`; CI runs `api-extractor run` (non-local) and fails on diff. The API-change tripwire that forces a conscious semver decision; also enforces release tags and catches `@internal` leaking into public signatures. |
| `tsc -b` (TS 7.1.2) | **Gate** over src + tests + examples, plus the `skipLibCheck: false` variant job. |

### 4.5 Consumer-proof testing (fresh install)

`npm pack` fresh-install smoke test (manager-required): build → pack tarball → clean temp project → `npm install <tarball> ai@^7 @ai-sdk/react@^4 next@16.5.3 react react-dom typescript` → `node smoke.mjs` + consumer `tsc --noEmit`. The smoke script must: (1) import **every** `exports` subpath at runtime (ESM; attw checks types, smoke checks runtime — the package is ESM-only, so no CJS `require` leg is required; if Node's `require(esm)` path is exercised, record the result honestly); (2) run a scripted TypeScript Strands-event stream through the adapter into `readUIMessageStream` and assert final parts; (3) exercise the Next handler factory with a fake transport and assert response headers (`content-type: text/event-stream`, `x-vercel-ai-ui-message-stream: v1`) and SSE-parseable body. Pin peers to supported ranges and test the **floor** of each peer range at least once. Node matrix: **22.x (floor) + 24.x (current LTS)**; `engines: ">=22"`.

### 4.6 In-environment E2E gate (manager brief, 2026-12-21)

Before delivery, the whole chain runs in this sandbox — this is a hard gate, not a nice-to-have:

1. A **TypeScript mock AgentCore server** (`POST /invocations` + `GET /ping`, session header honored) emitting realistic TypeScript Strands stream events over SSE: text deltas, reasoning, a tool call with partial-JSON fragments, a tool result, a mid-stream error case, and a slow stream for abort.
2. The adapter **installed from the packed tarball** into a real Next.js example app (`examples/next-app/`, `next@16.5.3`, `react@19.3.1`, `@ai-sdk/react@4.0.212`): `/api/agent` route using `createRouteHandler`, a `useChat` page rendering `message.parts`.
3. The app is **built (`next build`) and run**, and a **headless browser drives the actual UI** (Playwright 1.66.1 recommended, exact-pinned as a devDependency of the example or a dedicated `e2e/` package): send a message, watch text stream in incrementally, watch the tool call + tool result render, exercise abort (stop button / disconnect) and assert the UI settles without error state.
4. Evidence: DOM assertions with counts/durations (e.g. number of incremental text updates observed, time-to-first-token, tool part states seen) plus screenshots. Report what was observed, never what code tracing predicts (local-verify-delegated-build rule: animated/interactive behavior is verified by watching a real run).
5. **Not verified, labelled plainly:** a live AWS AgentCore Runtime / Bedrock call (needs the user's AWS account). The handover gives her the exact first test to run against her real runtime. The user confirmed local testing suffices for acceptance.

The example app doubles as the README's source of truth (§5.2) and is typechecked + built in CI (`check:examples`).

### 4.7 Coverage norms

Global thresholds: **lines 90, statements 90, functions 90, branches 85** (v8 provider; `include: ['src/**/*.ts']` so untested files are reported), plus **per-file 100% branch** on the translator state machine and the SSE parser (Vitest per-glob thresholds). Ratchet: thresholds only move up; lowering requires a changeset explaining why. Branch-level must-cover list: every state-machine transition including illegal ones (delta without start, end without start, duplicate start, events after terminal), malformed/unknown event types, partial-JSON splits at every boundary class, abort before/during/after (including upstream `finally` execution and pre-aborted signal = zero upstream pulls), upstream error mid-stream, empty stream, `[DONE]` handling, split SSE frames, CRLF vs LF, TypeScript envelope variants. Exclusions only: `index.ts` barrels, type-only files, `test-utils/`, fixtures — and exclusion-list changes are reviewed like code. Never exclude a file to pass.

### 4.8 Test-plan skeleton (case → gate)

Colocated layout per §3.1; each module's tests sit beside it (`events.test.ts`, `events.test-d.ts`, `stream-state.test.ts`, …). Case list (TS-only; supersedes R5-C row 9):

| # | Case | Gate |
|---|---|---|
| 1 | Plain text stream (start→deltas→finish) | vitest run + AI SDK oracle |
| 2 | Reasoning stream + text | vitest run + oracle |
| 3 | Single tool call, partial JSON split at many boundaries | vitest run + fast-check split invariance |
| 4 | Parallel tool calls interleaved by id | vitest run + oracle |
| 5 | Tool output error → `tool-output-error` | vitest run + oracle |
| 6 | Mid-stream upstream error → `error` chunk, stream terminates | vitest run + oracle (`onError` path) |
| 7 | Abort before first chunk / mid-stream / after finish; upstream `finally` runs; pre-aborted = zero pulls | vitest run |
| 8 | AgentCore SSE frames split across chunks (incl. mid-UTF8, CRLF) | vitest run + fast-check byte-split invariance |
| 9 | TypeScript envelope variants (raw event, `{data:…}`, string frames, error framing) | vitest run (fixtures) |
| 10 | Malformed events: unknown type, delta-without-start, events after terminal, truncated JSON | vitest run + 100% branch on state machine |
| 11 | Message round-trips UI ⇄ canonical ⇄ Strands (text, file, tool, data parts; reasoning signature fidelity) | vitest run + fast-check round-trip |
| 12 | Middleware: transform, filter, ordering, async transform, transform throws, observer throws | vitest run |
| 13 | Next handler: happy-path headers/body, invalid body → 400, pre-first-byte failure → 500 vs post-commit → error chunk | vitest run (integration, fake transport) |
| 14 | Public API types: options inference, union exhaustiveness, negative `@ts-expect-error` cases | `vitest run --typecheck` + `tsc -b` |
| 15 | Every fixture accepted by the AI SDK's own reader; final `UIMessage` matches | oracle (vitest run) |
| 16 | Fresh-install consumer: all subpaths import, scripted stream end-to-end, consumer `tsc` | `npm run test:smoke` |
| 17 | Example Next app typechecks + builds | CI `check:examples` |
| 18 | Full chain in a real browser: mock AgentCore → tarball-installed adapter → `useChat` UI (streaming text, tool render, abort) | E2E gate (§4.6) |
| 19 | Packaging: exports map, types per condition, API surface golden | `publint --strict`, `attw --pack .`, API Extractor |
| 20 | Docs: TSDoc syntax, undocumented exports, README example = example file | ESLint `tsdoc/syntax`, TypeDoc validation |

`package.json` scripts (the verify contract): `typecheck` (`tsc -b`), `lint` (`eslint .`), `format:check` (`prettier --check .`), `test` (`vitest run`), `test:types` (`vitest run --typecheck`), `test:coverage` (`vitest run --coverage`), `build` (`tsc -b tsconfig.build.json`), `check:package` (`publint --strict && attw --pack .`), `check:api` (`api-extractor run`), `test:smoke`, `check:examples`, `test:e2e`, and `verify` chaining all of them. Every gate is a script; CI runs `npm run verify`.

---

## 5. Documentation and API-surface standards

### 5.1 TSDoc conventions

Spec: `@microsoft/tsdoc` 0.17.1; lint: `eslint-plugin-tsdoc` 0.5.4 (`tsdoc/syntax`); generator: TypeDoc 0.28.20. Every exported symbol gets a TSDoc comment: summary sentence first (it becomes the editor hover), `@param name - description` (hyphen required, no `{type}` — TypeScript carries types), `@returns`, `@throws` for each typed error a caller may catch, `@example` with a complete compilable snippet for entry-point functions, `{@link Symbol}` cross-references, `@remarks` for depth, `@privateRemarks` for maintainer-only notes. **Release tags on every export** (API Extractor enforced): `@public` (semver contract), `@beta` (may change in minor), `@alpha` (experimental), `@internal` (not API; trimmed from the public rollup). Entry files carry `@packageDocumentation`. New surface starts `@beta` until a real consumer validates it; graduation to `@public` is deliberate and visible in the `.api.md` diff. TypeDoc gate: `typedoc --validation.notDocumented --treatValidationWarningsAsErrors` so undocumented exports fail CI (TypeDoc's own pnpm engine note is irrelevant as an npm consumer devDependency).

### 5.2 README structure and honest examples

Studied live: `@ai-sdk/langchain` 3.0.207 (title → pitch → Setup with one `npm i` line → one complete route-handler snippet → docs link; weakness: no API table, no error/abort notes), `@ag-ui/client` 1.0.6 (pitch → Installation with peer versions → Features → Quick example → deep sections; peers and constraints up front), `@mastra/ai-sdk` 1.12.4 (npm README effectively empty — anti-pattern for a standalone adapter; do not emulate).

Recommended README skeleton: pitch (one sentence + "Strands in AgentCore ⇄ `useChat`") → Install (one line including peers + Node ≥22 note + TypeScript-Strands-only scope line) → Quickstart (complete `/api/agent/route.ts`, ≤25 lines) → Client snippet (`useChat` unchanged) → Concepts (canonical layer, middleware, transport port) → API reference table (entry points + options) → Errors & abort semantics → Testing utilities → Compatibility matrix (AI SDK / Strands / Node versions, required lib settings) → Links (CHANGELOG, examples). Include a non-affiliation disclaimer (community package; not an official AWS or Vercel product — per R4 naming guidance).

Keeping examples honest: **primary mechanism is `examples/` typechecked + built + E2E-run in CI**, with README snippets copied from (or generated from) example files — a snippet living in a compiled file cannot rot silently. `@example` TSDoc snippets must be lifted from `examples/` or a test file (TypeDoc validates links/tags, not example compilation; Vitest has no first-class doctest). Twoslash 0.3.10 is adopted only if a docs site appears. Markdown-fence extraction is skipped (bespoke; the examples dir covers the same ground).

### 5.3 Semver, changelog, publishing

**Changesets 3.2.0:** `npx changeset` per PR (declare bump + consumer-facing summary) → `changeset version` → `changeset publish`; `changeset status --since=main` gates PRs touching `src/` without a changeset. Conventional-commit style is optional readability; semantic-release is not wired alongside (one source of version truth). Semver discipline for adapters: peer-range widening = minor; dropping a peer major = major; chunk-shape changes that alter `useChat` behavior = major even if types don't change; new canonical variants = minor (with changelog callout, §3.3); renaming error codes or canonical `type` strings = major. The API Extractor `.api.md` diff and the changeset bump must agree — the reviewer checks both.

Publishing posture (Dec 2026): npm trusted publishing via OIDC is GA and auto-generates provenance for public packages from public repos; legacy automation tokens were removed Nov 2025 and granular-token direct publishing ends Jan 2027. This project ships as a local tarball per the manager brief, so trusted publishing is a **documented future step** (register trusted publisher after a first manual publish; prefer `npm stage publish` + manual approval for a young package), not a current gate. The fresh-install smoke test is its local equivalent.

---

## 6. Engineering Standards checklist (the contract)

Numbered, testable rules. Each rule names how QA verifies it mechanically. "Review" means a human/agent reviewer checks it and the QA report says so — never dressed up as a mechanical pass. QA runs `npm run verify` plus the E2E gate and reports the evidence bundle (commands + outputs); bare "verified" claims are rejected by the manager.

### Scope

- **ES-01 TypeScript only.** No Python code, fixtures, docs, or tooling anywhere in the repo; the only Strands dialect is the TypeScript SDK's. *Verified by:* repo file listing + `grep -ri "python\|\.py\b" src examples` returning no hits outside scope-disclaimer lines; fixture meta `source` values are TypeScript-only.
- **ES-02 Target contract.** The adapter translates `useChat` (AI SDK v7 UI Message Stream) ⇄ TypeScript Strands events via a canonical layer, and ships a Next.js `/api/agent` route handler. *Verified by:* E2E gate (§4.6) + oracle tests (§4.3).

### TypeScript configuration

- **ES-03 Compiler setup.** Build/typecheck runs TypeScript 7.1.2 via `@typescript/native`; `typescript` resolves to `@typescript/typescript6@^6.0.2` for lint/editor. *Verified by:* `npx tsc --version` prints 7.1.2; `npm ls typescript` shows the alias; plain `npm install` completes with zero invalid peers.
- **ES-04 Strictness flags.** Build config sets explicitly: `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedDeclarations`, `erasableSyntaxOnly`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noFallthroughCasesInSwitch`, `noImplicitReturns`, `noUnusedLocals`, `noUnusedParameters`, `noUncheckedSideEffectImports`, `forceConsistentCasingInFileNames` — all `true`. *Verified by:* `tsc -b` passes; QA diffs tsconfig against §1.3.
- **ES-05 Module/emit shape.** ESM-only; `module`/`moduleResolution: NodeNext`; `target: ES2022`; relative imports carry `.js` extensions; per-file `tsc` emit with `declaration` + `declarationMap` + `sourceMap`; `rootDir: src`; `sideEffects: false`; `src` shipped for map resolution. *Verified by:* build output listing mirrors `src/`; `attw --pack .` + `publint --strict` pass; tarball size recorded in QA evidence.
- **ES-06 Lib discipline.** Core config uses `lib: [ES2022, DOM, DOM.Iterable]` + `types: []`; no Node globals (`process`, `Buffer`) in `src/core/**`. *Verified by:* `tsc -b` (core fails to compile if Node globals leak) + grep for `node:` imports under `src/core`.
- **ES-07 Public types are explicit.** Every export carries an explicit type (isolatedDeclarations); no `any` in any shipped `.d.ts`; public options that accept explicit `undefined` declare `prop?: T | undefined`. *Verified by:* build passes with `isolatedDeclarations`; QA greps `dist/**/*.d.ts` for `: any` / `<any>` and reports the count (target 0; any exception is named and justified).

### Lint and format

- **ES-08 Toolchain.** ESLint 10.17 flat config + typescript-eslint 8.76 `strictTypeChecked` + `stylisticTypeChecked` with `projectService`; Prettier 3.10.3 owns formatting; all lint devDependencies exact-pinned. *Verified by:* `eslint .` exits 0; `prettier --check .` exits 0; QA checks pinning in `package.json`.
- **ES-09 No nested ternaries.** *Verified by:* `no-nested-ternary` + restricted-syntax selector at `error`; a deliberate nested-ternary probe file fails lint (QA runs the probe once to prove the gate bites).
- **ES-10 async/await discipline.** No `.then/.catch/.finally` chains in `src` outside the single allowlisted interop file (each entry commented); no floating/misused promises. *Verified by:* `promise/prefer-await-to-then` + restricted-syntax ban + `no-floating-promises`/`no-misused-promises`/`await-thenable` at `error`; probe file with a floating promise fails lint.
- **ES-11 Exhaustive switches.** Every `switch` over a discriminated union ends with an `assertNever` default; `switch-exhaustiveness-check` configured per §2.2. *Verified by:* lint passes; QA adds a temporary union variant in a scratch copy and confirms compile/lint failures at unhandled sites (probe, not shipped).
- **ES-12 Type honesty at boundaries.** Untrusted input enters as `unknown` and is narrowed by guards; `no-unsafe-*` + `no-explicit-any` + `no-unnecessary-condition` at `error` in `src`. *Verified by:* lint passes with zero `eslint-disable` comments lacking a reason (QA greps `eslint-disable` and lists each with its justification).
- **ES-13 File and function size.** `max-lines 300`, `max-lines-per-function 80`, `complexity 12`, `max-depth 4`, `max-params 4`, `max-classes-per-file 1`. A file hitting a limit is split, not exempted. *Verified by:* lint passes; QA reports the five largest source files with line counts (target: all well under 300).
- **ES-14 Layer boundaries.** `core` imports only `core`; dialects import `core` + own folder; `next` composes; dialects never import each other; no import cycles; no extraneous dependencies. *Verified by:* `boundaries/element-types` + `import-x/no-cycle` + `import-x/no-extraneous-dependencies` at `error`; bare-Node import test of the built `./core` entry succeeds with no SDKs installed (smoke leg).
- **ES-15 Naming and density.** Naming convention per §2.2; dense-expression rule (explicit intermediates) is review-enforced. *Verified by:* `naming-convention` lint; reviewer attests density/naming in the QA report with file-level notes (labelled review, not mechanical).

### Architecture and patterns

- **ES-16 Zero-dependency core.** `src/core/**` has no runtime imports from `ai`, `@strands-agents/sdk`, `@aws-sdk/*`, or `next`; package `dependencies` is empty. *Verified by:* boundaries lint + `package.json` inspection + bare-Node core import test (ES-14).
- **ES-17 Peer model.** `ai: ^7.0.0` peer (required for `ai-sdk`/`next` subpaths); `@strands-agents/sdk` and the AWS AgentCore client are optional peers scoped to their subpaths; no SDK is a regular dependency. *Verified by:* `package.json` inspection + fresh-install smoke with only `ai` present succeeds for the core/strands paths.
- **ES-18 Canonical union discipline.** String-literal kebab-case `type` discriminator; no `enum`; shared base (`runId`, `sequence`); intrinsic correlation ids; `readonly` payloads; `data` + `raw` escape hatches present; `CANONICAL_PROTOCOL_VERSION` exported and carried on `run-started`. *Verified by:* type tests (`*.test-d.ts`) + code inspection against §3.3; `erasableSyntaxOnly` makes `enum` a compile error.
- **ES-19 Translator engine shape.** Pure `transition(state, event) → {state, outputs, warnings}` split into per-concern trackers; generator driver owns I/O; fresh state per run via factory; block/tool states are discriminated unions. *Verified by:* transition table tests per tracker; concurrent-runs test (two interleaved streams produce independent outputs).
- **ES-20 Pairing and dedup invariants.** Start/delta/end pairing, id reuse on end, open blocks closed before terminal events, terminal tool events emitted at most once per `toolCallId`, events after terminal dropped + warned. *Verified by:* fixture tests + oracle (§4.3); illegal-transition unit tests with 100% branch coverage on the state machine.
- **ES-21 Tool-input handling.** Fragments accumulated by `toolCallId`, forwarded raw, parsed once at completion; parse failure → `tool-input-error`; 1 MiB default cap → `ToolInputTooLargeError`; no partial parsing in core; no fabricated field values. *Verified by:* fast-check split-invariance property + oversized-input unit test + oracle.
- **ES-22 Repair/strict regimes.** Inbound tolerant-repair with warnings; core `onProtocolViolation` defaults to `'repair'`; outbound never emits an invalid chunk; programmer errors throw synchronously from factories. *Verified by:* malformed-input tests in both modes; factory-validation tests assert synchronous throws; oracle passes on every repaired fixture.
- **ES-23 Backpressure and cancellation plumbing.** Pull-based drivers only (no push `start()` loops); bridge `cancel` → `iterator.return()`; downstream cancel aborts upstream work. *Verified by:* bridge tests (slow consumer does not pull ahead; cancel stops upstream pulls within one event); code inspection for `pull`-based bridge.
- **ES-24 Middleware semantics.** Transforms apply in array order on the canonical layer; observers cannot mutate/drop/reorder; observer exceptions never break the stream; per-run transform state lives in the generator frame. *Verified by:* middleware tests (transform, filter, ordering, async transform, transform throws → `run-error`, observer throws → stream completes, concurrent runs isolated).
- **ES-25 Error taxonomy and channels.** `AdapterError` hierarchy with literal `code` union, `cause` chaining, `retryable`, marker-symbol `isInstance`; channel policy per §3.6 (nothing throws after first commit); serialized errors allowlisted; client error text masked by default. *Verified by:* error-path tests per channel row; serialization test asserts `stack`/`cause`/URL absence; `isInstance` test with a duplicated-module error shape.
- **ES-26 Abort behavior.** One composed signal threaded everywhere; listeners removed in `finally`; abort closes blocks and yields `run-aborted`; AI SDK `abort` chunk only for server-detected cancellation; abort never surfaces as an `error` chunk; `reconnectToStream` returns `null`. *Verified by:* abort tests (before/mid/after, upstream `finally` ran, pre-aborted = zero pulls) + E2E abort leg.

### Testing

- **ES-27 Runner and layout.** Vitest 5.1.2, node environment, colocated `src/**/*.test.ts` + `*.test-d.ts`, explicit imports, v8 coverage. *Verified by:* `vitest run` + `vitest run --typecheck` pass; QA lists test files per module (every non-barrel module has a colocated test or a named exception).
- **ES-28 Assertion style.** Chunk streams asserted by explicit `toEqual` sequences; no snapshot assertions on chunk streams. *Verified by:* QA greps `toMatchSnapshot`/`toMatchInlineSnapshot` in stream tests (target 0).
- **ES-29 Fixtures.** Golden fixtures are TypeScript-only, one behavior per file, recorded where possible, meta-labelled; CI never auto-regenerates. *Verified by:* fixture inventory in QA report (case, source, recorded vs hand-authored).
- **ES-30 Properties.** fast-check properties cover message round-trips, JSON split-invariance, SSE byte-split invariance, tool-id non-contamination; fixed seed in CI. *Verified by:* property tests pass; QA reports seed + run counts.
- **ES-31 Oracle.** Every stream fixture passes `readUIMessageStream` with `terminateOnError: true`, final `UIMessage` asserted, zero `onError` firings. *Verified by:* oracle test suite output.
- **ES-32 Coverage.** Global 90/90/90 lines/statements/functions, 85 branches; 100% branch on the translator state machine and SSE parser; thresholds only ratchet up. *Verified by:* `vitest run --coverage` report attached to QA evidence; exclusion list diffed against §4.7.
- **ES-33 Fresh-install smoke.** `npm pack` tarball installs into a clean project; every subpath imports; scripted stream reaches the AI SDK oracle; consumer `tsc` passes; handler headers asserted. *Verified by:* `npm run test:smoke` output on Node 22 and 24.
- **ES-34 E2E gate.** TypeScript mock AgentCore server + tarball-installed adapter in a real Next.js app, built and run; headless browser drives `useChat`: incremental text streaming observed, tool call + result rendered, abort settles cleanly. *Verified by:* E2E report with DOM assertions (counts/durations) + screenshots; live AWS labelled not-verified with the exact first real-runtime test documented for the user.

### Packaging and docs

- **ES-35 Package shape.** `exports` map with `types` first per entry; subpaths per §3.1; `files` limited to `dist`, `src` (tests excluded), README, LICENSE; `engines.node >= 22`. *Verified by:* `publint --strict` + `attw --pack .` pass; `npm pack --dry-run` file listing in QA evidence.
- **ES-36 API surface control.** API Extractor `.api.md` committed; CI fails on unreviewed diff; every export carries a release tag; `@internal` never leaks into public signatures. *Verified by:* `api-extractor run` (non-local) exits 0.
- **ES-37 TSDoc completeness.** Every export documented (summary, `@param`, `@returns`, `@throws` where applicable, compilable `@example` for entry points). *Verified by:* `tsdoc/syntax` lint + TypeDoc validation gate exit 0.
- **ES-38 README honesty.** README follows §5.2 skeleton; every code snippet is copied from a CI-built example/test file; compatibility matrix and non-affiliation disclaimer present. *Verified by:* `check:examples` passes; reviewer diffs README snippets against example sources.
- **ES-39 Semver discipline.** Changesets gate PRs touching `src/`; changeset bump agrees with the `.api.md` diff; canonical-variant additions and peer-range changes follow §5.3. *Verified by:* `changeset status` in CI; reviewer checks bump vs API diff.
- **ES-40 No bare verification claims.** Every "done/verified" statement in handover carries its command + output (build, tests, coverage, smoke, E2E observations, tarball size, freshness proof via the packed tarball actually installed). *Verified by:* manager review of the evidence bundle; missing gates are stated as not verified, plainly.

---

## 7. Reconciliations between part-reports

Where the three part-reports (and sibling research) conflicted, this report decides as follows; the planner treats these as settled unless new evidence appears:

1. **Module layout:** R5-B's layer names win (`core`, `strands`, `agentcore`, `ai-sdk`, `next`, `strands-sdk`, `testing`). R5-C's `canonical/` = `core/`; its `middleware/` folds into `core/`; its `transport/` folds into `agentcore/`; shipped `testing/` stays distinct from internal `test-utils/`. R5-A's boundaries elements are remapped to this layout (§2.2, ES-14).
2. **Build tool:** per-file `tsc` emit (R5-A), resolving R5-C's placeholder and R4's tsdown suggestion. tsdown 0.23.11 is the documented revisit candidate if entrypoints grow; if adopted, the build config switches to bundler resolution and a NodeNext typecheck job is kept to prove Node-loadability.
3. **ESM vs dual format:** ESM-only (R5-A + R5-B + tarball evidence from both SDKs). R5-C's CJS smoke leg is dropped; attw's ESM profile + runtime ESM imports are the gate.
4. **AI SDK majors:** `ai@^7` only (R5-B), rejecting Mastra-style version matrices and R4's `version: 'v5'|'v6'|'v7'` option for v1. A versioned subpath is the additive path if a second major is ever required.
5. **Python envelopes:** removed everywhere (scope update). R5-C rows mentioning Python variants are superseded; TS envelope variants (R3) take their place (§4.2, ES-01).
6. **`ReadableStream.from` typing:** R5-B verified TS 5.9.3 types neither `.from` nor async iteration. R5's TS 7.1.2 probe (§9) refines this: TS 7.1.2 DOM lib types async iteration but still not `.from`. The recommendation is unchanged — ship the structural bridge, depend on neither.
7. **`interface` vs `type`:** R5-A's `consistent-type-definitions: type` is the default; R5-B's port/base sketches use `interface` for consumer-implemented contracts. Decision: `type` for unions and options objects; `interface` permitted for the three port contracts (`CanonicalEventSource`, `CanonicalEventSink`, `AgentCoreTransport`) and `CanonicalEventBase`, with the lint rule configured to allow those named cases — or all-`type` if the planner prefers zero exceptions. Planner decision (§8).
8. **Naming convention cost:** R5-A flags `naming-convention` + `boundaries` as the two maintenance-heaviest configs, with honest fallbacks. Adopt both in minimal starting form; if either proves brittle at install time, the fallback (review-enforced naming; `import-x/no-restricted-paths` zones for boundaries) is pre-approved by this report, with the policy unchanged.
9. **Coverage thresholds:** R5-C's 90/90/90/85 + 100% branch on state machine/SSE parser adopted as the v1 gate (ES-32), ratcheting up only.

## 8. Planner must decide

1. **Confirm `ai@^7`-only** (no v5/v6 consumer requirement). Recommendation: yes (ES-17).
2. **Tool-approval canonical variants in v1** (`tool-approval-requested`/`tool-approval-responded`, mapping Strands interrupts)? Recommendation: yes (§3.3); deferral via `data` events is the fallback.
3. **Resumable streams:** confirm out of scope for v1, with `reconnectToStream` returning `null` and abort semantics per ES-26.
4. **`interface` exceptions** to `consistent-type-definitions: type` for port contracts (§7.7), or all-`type`.
5. **Chunk-builder helpers** for `exactOptionalPropertyTypes` in the outbound dialect: per-variant builders (recommended) vs one generic omit-undefined helper.
6. **Reasoning-signature round-trip fidelity:** confirm lossless history conversion is a v1 requirement (tests in §4.8 row 11 assume yes).
7. **Consumer lib guidance:** README must state required lib settings (`DOM` lib or `@types/node` globals) for `ReadableStream`/`AbortSignal` types (§3.7); planner confirms wording placement in the compatibility matrix.
8. **E2E driver:** Playwright 1.66.1 pinned in the example/e2e package (recommended) vs another headless-Chromium harness available in the sandbox; either way the gate's observations (ES-34) are unchanged.
9. **Boundaries plugin spelling:** verify `eslint-plugin-boundaries@7.4.5` option names at install time; fallback to `import-x/no-restricted-paths` pre-approved (§7.8).
10. **`.then` allowlist file:** needed on day one (genuine thenable interop at the AWS/fetch boundary) or added on first justified use? Recommendation: create it empty-but-present with the policy comment, so the ban has a visible escape hatch from the start.
11. **Tarball `src` shipping:** confirm shipping `src` for declaration-map resolution (recommended; record size in QA evidence) vs dist-only.
12. **Strands drift CI:** schedule a recurring job that runs contract tests against the latest `@strands-agents/sdk` (weekly minors) and reports `raw`-routed unknown shapes. Recommendation: yes, as part of the build definition, not an afterthought.
13. **Package name and license:** `strands-ai-sdk-adapter` (R4: name free, discoverable, avoids official-scope implication) + MIT license assumed; planner confirms both before the first `npm pack`.
14. **API Extractor adoption cost:** report-mode gate adopted in this report (ES-36); planner confirms the team accepts the `.api.md` review step per API change (alternative: attw + publint only, with weaker API-change tripwire — not recommended).

## 9. Sources and verification log

**Official documentation consulted (2026-12-21):** TypeScript TSConfig reference (typescriptlang.org/tsconfig — `strict`, `exactOptionalPropertyTypes`, `isolatedDeclarations`, `verbatimModuleSyntax`, `erasableSyntaxOnly` pages) and TS 7.0 release notes; typescript-eslint shared-configs + typed-linting + rule pages (typescript-eslint.io — presets, `switch-exhaustiveness-check`, `consistent-type-imports`, `projectService`); ESLint 10 flat-config docs; Biome docs (type-aware `types` domain status); oxc/oxlint docs (tsgolint); Vitest config/typecheck/coverage docs (vitest.dev); WHATWG Streams Standard (streams.spec.whatwg.org) and Node Web Streams docs (nodejs.org/api/webstreams.html); AI SDK `readUIMessageStream` reference (ai-sdk.dev); Mastra `handleChatStream` reference (mastra.ai/reference/ai-sdk/handle-chat-stream); AG-UI `AbstractAgent` docs (docs.ag-ui.com/sdk/js/client/abstract-agent); API Extractor TSDoc syntax (api-extractor.com/pages/tsdoc/doc_comment_syntax/); npm trusted publishers (docs.npmjs.com/trusted-publishers/). Per-part-report source lists: R5-A §6, R5-B §12, R5-C evidence ledger.

**Installed-code evidence:** scratch installs retained at `.AGENTS/research/r5-parts/scratch-b/` (`ai@7.1.16`, `@ai-sdk/langchain@3.0.207`, `@mastra/ai-sdk@1.12.4`, `@ag-ui/core@1.0.6`, `@ag-ui/client@1.0.6`, `typescript@5.9.3`, `@types/node@24`) and R5-A's `npm pack` tarball inspection of `ai@7.1.16` + `@strands-agents/sdk@1.29.0` (file-level citations in R5-B §12 and R5-A §7).

**R5 independent re-verification (2026-12-21, Node v24.22.1, npm 10.9.4):**

```bash
npm view typescript version          # 7.1.2
npm view typescript-eslint@8.76.0 peerDependencies
# { eslint: '^8.57.0 || ^9.0.0 || ^10.0.0', typescript: '>=4.8.4 <6.1.0' }
npm view eslint version              # 10.17.0
npm view @biomejs/biome version      # 2.6.11
npm view vitest version              # 5.1.2
npm view ai version                  # 7.1.16
npm view @strands-agents/sdk version # 1.29.0
npm view playwright version          # 1.66.1
npm view next version                # 16.5.3
# (+ full batch: prettier 3.10.3, oxlint 1.98.0, tsdown 0.23.11, publint 0.3.25,
#  attw 0.18.6, fast-check 5.0.1, typedoc 0.28.20, @changesets/cli 3.2.0,
#  eslint-plugin-boundaries 7.4.5, -promise 7.3.0, -import-x 4.20.4,
#  @typescript/typescript6 6.0.2, @microsoft/api-extractor 7.61.2 — all match part-reports)

# TS 7.1.2 lib probe (scratch-r5-ts7):
./node_modules/.bin/tsc --version    # Version 7.1.2
tsc --noEmit --lib es2022,dom,dom.iterable check.ts
# check.ts(1,50): error TS2339: Property 'from' does not exist on type ... ReadableStream
tsc --noEmit --lib es2022,dom,dom.iterable check2.ts   # for-await over ReadableStream + AbortSignal.any
# exit 0 — async iteration IS typed in TS 7.1.2 DOM lib; ReadableStream.from is NOT
```

**What was not verified:** live AWS AgentCore/Bedrock behavior (out of scope for acceptance; E2E uses a TypeScript mock per the manager brief); `eslint-plugin-boundaries@7.4.5` option spellings at install time (planner decision 9; policy is invariant); TypeDoc generation against the real entry points (no code exists yet — the gate is specified, not run). No adapter implementation code was written or tested by R5; all pattern claims rest on the installed-code evidence above.
