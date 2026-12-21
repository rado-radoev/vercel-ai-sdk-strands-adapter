# R5-A — TypeScript Config + Lint/Format Landscape (Dec 2026)

Researcher: R5-A, supporting R5. Date of verification: 2026-12-21 (UTC 08:04–08:10).
Scope: TypeScript only, per manager brief. The non-TypeScript Strands dialect is out of scope for v1 (one line, per brief; no further treatment here).

Evidence method: every version below came from `npm view` against the live registry on 2026-12-21; every flag/rule claim was checked against official docs (typescriptlang.org, typescripteslint.io, eslint.org, biomejs.dev, oxc) fetched the same day; the two SDK reference points (`ai`, `@strands-agents/sdk`) were verified by `npm pack` + tarball inspection in `/tmp/r5a`, not by memory. Commands and key outputs are recorded in §7.

---

## 1. TypeScript: version reality in Dec 2026

### 1.1 Versions (npm registry, 2026-12-21)

| Package | `latest` | Notes |
|---|---|---|
| `typescript` | **7.1.2** (published 2026-12-17T21:07:07.951Z) | dist-tags: `beta 7.1.0-beta`, `rc 7.1.1-rc`, `next 7.2.0-dev.20261217.1`. 7.0.2 published 2026-07-08; 6.0.3 published 2026-04-16. |
| `@typescript/typescript6` | 6.0.2 (runs TS 6.0.3) | Microsoft's compatibility package carrying the TS 6 JS API. |
| `@typescript/native-preview` | 7.0.0-dev.20260707.2 | Frozen the day before TS 7 GA; do not use. The Go compiler now ships as `tsc` in `typescript` itself. |
| `ai` (Vercel AI SDK) | 7.1.16 | `type: module`, `engines.node >=22`. |
| `@strands-agents/sdk` | 1.29.0 | `type: module`, `engines.node >=22.0.0`, devDep `typescript ^6.0.3`. |
| `vitest` | 5.1.2 | For reference (test runner per brief). |
| `tsdown` | 0.23.11 | Bundler used by `ai` (see §1.4). |

TypeScript 7 is the native Go port of the compiler. The language semantics are intended to match 6.0 (same test suite); what changed is speed (Microsoft claims roughly 8–12× full builds), defaults, removed options, and — critically for linting — the programmatic API. TS 7.0 shipped without a stable JS API; 7.1 adds a new, different API that tools have only begun to adopt. Sources: TS 7.0 release notes summary at https://github.com/chan27-2/typescriptdocs/blob/HEAD/docs/release-notes/TypeScript%207.0.md ; migration analysis at https://www.javascripthacker.com/blog/typescript-7-native-compiler-migration and https://codingdunia.com/blog/typescript-eslint-typescript-7-peer-range/ (both re-verified Dec 2026 against 7.1.2 / typescript-eslint 8.76.0).

### 1.2 The TS 7 × typescript-eslint blocker (load-bearing for §4)

`npm view typescript-eslint@8.76.0 peerDependencies` (2026-12-21):

```json
{ "eslint": "^8.57.0 || ^9.0.0 || ^10.0.0", "typescript": ">=4.8.4 <6.1.0" }
```

`@typescript-eslint/parser@8.76.0` declares the same range. Consequences, reproduced by multiple independent Dec 2026 reports and consistent with the peer range:

- `npm install -D typescript@7.1.2 typescript-eslint@8.76.0` fails with `ERESOLVE`.
- Forcing the install (`--force`/`--legacy-peer-deps`) then fails at lint time: typescript-eslint hard-throws ("does not support TS 7.0") because it loads the TS 6 compiler API, which TS 7 does not provide (`require("typescript")` in 7.x returns only version info plus `unstable/*` entry points).
- The maintainer-sanctioned fix is the two-alias side-by-side setup from Microsoft's TS 7.0 announcement: the name `typescript` resolves to the TS 6 API package (so lint/editor tooling works), while the native compiler is installed as `@typescript/native` and provides the `tsc` binary:

```jsonc
"devDependencies": {
  "@typescript/native": "npm:typescript@^7.1.2",
  "typescript": "npm:@typescript/typescript6@^6.0.2"
}
```

With this, `npx tsc --version` prints 7.1.2 and `npx tsc6 --version` prints 6.0.3; plain `npm install` finishes with zero invalid peers. Keep the `@typescript/native` name exactly: under npm the alias name decides which package's `tsc` binary is linked, and renaming it makes `tsc` silently run 6.0.3. One extra wrinkle: typescript-eslint 8.74+ declares an *optional* peer on `@typescript/native` accepting only 7.1 prerelease ranges, so npm may install nested nightly copies or warn; one Dec 2026 guide adds an `overrides` entry to prevent duplicate TS copies (https://www.thanush.co.in/blog/typescript-eslint-typescript-7-1). typescript-eslint also has an experimental TS 7.1 backend (needs 7.1 beta/nightly + `projectService`), tracked in typescript-eslint issue #10940; it is not yet the stable path.

**This is not hypothetical for this project:** the `ai` package itself ships exactly this setup in its published `package.json` devDependencies (verified in tarball, §1.4): `"@typescript/native": "npm:typescript@7.0.2"` and `"typescript": "npm:@typescript/typescript6@6.0.2"`. `@strands-agents/sdk` instead pins plain `typescript ^6.0.3` and builds with `tsc --project src/tsconfig.json`. Both are valid Dec-2026 postures; §4 picks one and says why.

### 1.3 Flag-by-flag assessment

Official reference: TSConfig reference at https://www.typescriptlang.org/tsconfig/force.html (index) and per-flag pages, e.g. https://www.typescriptlang.org/tsconfig/strict.html , https://www.typescriptlang.org/tsconfig/exactOptionalPropertyTypes.html . Cross-checked against the TS 7 defaults/removed-options list in the 7.0 release notes (above).

| Flag | Status in TS 7.1.2 | Recommendation for this library | Caveats |
|---|---|---|---|
| `strict` | **Default `true` since TS 6.0** (official strict page: "Since TypeScript 6.0, `strict` is enabled by default"). Turns on the strict family: `noImplicitAny`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `noImplicitThis`, `useUnknownInCatchVariables`, `alwaysStrict` (now always on; `alwaysStrict: false` removed in 7.0). Future TS versions may add stricter checks under this flag. | `true`, written explicitly anyway (self-documenting; protects anyone typechecking with TS 5.x tooling). | None. Non-negotiable floor, per brief ("strict TypeScript"). |
| `exactOptionalPropertyTypes` | Released 4.4; marked "Recommended" in the TSConfig reference; default `false`. Not part of `strict`. Distinguishes "absent" from "present and `undefined`" for `prop?: T`. | **`true`** for build and tests. | **Real friction with SDK option types.** Both SDKs declare many `foo?: T` options; adapter code that forwards options via spread (`{ ...options, temperature: maybeUndefined }`) or assigns `undefined` into an optional slot will error (TS2375 family). The fix is a coding pattern, not a flag retreat: build option objects conditionally (`...(value === undefined ? {} : { temperature: value })` — note: single ternary, allowed; or an explicit intermediate variable, which the user's style rules prefer anyway), and where the adapter's *own* public options intentionally accept explicit `undefined`, declare them `temperature?: number \| undefined` so consumers with the flag on/off both work. Decide this per-option in the public API; do not disable the flag to paper over it. |
| `noUncheckedIndexedAccess` | Default `false`; not in `strict`. Indexing arrays/records yields `T \| undefined`. | **`true`**. Highest-value non-default flag for this codebase: stream translation keeps per-block state in maps keyed by block/tool id, and every lookup genuinely can miss. | Adds `\| undefined` handling at lookup sites — which is the point. Interacts with `@typescript-eslint/no-unnecessary-condition`: with this flag on, `if (block !== undefined)` after a map lookup is *necessary* and the rule agrees; without the flag the same check would be flagged as unnecessary. Keep both on together. |
| `verbatimModuleSyntax` | Since 5.0 (replaces `importsNotUsedAsValues`/`preserveValueImports`, removed in 5.5). Implies `isolatedModules`. Emits import/export statements exactly as written; type-only imports must say `import type` (error TS1484 otherwise). | **`true`**. | Overlaps `@typescript-eslint/consistent-type-imports`: the typescript-eslint docs explicitly recommend using one *or* the other, never both, because duplicate/conflicting reports occur (https://typescripteslint.io/rules/consistent-type-imports/). Resolution in §3: keep `verbatimModuleSyntax` (fails the build, protects emit correctness) **and** keep the lint rule for its autofix — but configure the rule so it does not double-report what `tsc` already errors on in practice: the rule's fixer is the ergonomic win (it rewrites imports automatically; `tsc` cannot). Many Dec-2026 strict setups run both and accept that `eslint --fix` cleans up before `tsc` ever sees TS1484. That is the recommendation here, with eyes open: if duplicate diagnostics annoy in CI, drop the lint rule, never the compiler flag. Use `fixStyle: "inline-type-imports"` (see §3). |
| `isolatedDeclarations` | Since 5.5. Requires `declaration: true` (or `composite`). Forces every exported declaration to carry an explicit type so a `.d.ts` can be produced per-file without the checker (errors TS9007/TS9010/TS9013 family: exported functions need return-type annotations; exported variables need annotations unless the initializer is a trivial literal/`as const`; public class members need annotations). | **`true`** in the build config. It is a style gate the user already wants (explicit public contracts, descriptive naming, no inference leaking into the API) enforced mechanically, and it future-proofs a move to parallel/third-party declaration emit. | Friction points to expect: (1) re-export barrels are fine, but exported `const` derived from a call needs an annotation — annotate, do not work around; (2) exported arrow-function consts need return types; (3) a function whose return type is an SDK type must name it — which forces the canonical-contract types to be named and exported deliberately (good for the pluggable middle layer). Internal (non-exported) helpers stay fully inferred. Off in the test config (tests export nothing). |
| `noImplicitOverride` | Default `false`. Overriding a base-class member requires the `override` keyword (TS4114). | **`true`**. Typed error classes extending `Error` and any class hierarchy in the state machines benefit; a renamed base member stops silently orphaning an override. | Near-zero cost in a greenfield library. |
| `noPropertyAccessFromIndexSignature` | Default `false`. Index-signature properties must use bracket access (`env["PORT"]`, `headers["x-..."]`), making "may not exist" visually explicit. | **`true`**. Stream/SSE header and metadata handling is exactly index-signature territory; pairs with `noUncheckedIndexedAccess`. | Slight verbosity at call sites; that verbosity is the user's "explicit intermediate results" rule made visible. Part of `@tsconfig/strictest` (see below). |
| `erasableSyntaxOnly` | **Exists** (since TS 5.8). Rejects syntax that generates runtime code and therefore cannot be erased by type-stripping: `enum`, namespaces with runtime members, constructor parameter properties, `import x = require()`. | **`true`**. Aligns with the discriminated-union-over-enum design in the brief, keeps source runnable by Node ≥22 type-stripping and single-file transpilers, and bans parameter properties (which hide field declarations — contrary to explicit style). Typed error classes must declare fields explicitly; that is fine and clearer. | Conflicts with `experimentalDecorators` — irrelevant here (no decorators). If a future dependency's types force an `enum` *declaration* in adapter code, use a union + `as const` object instead. |
| `noUncheckedSideEffectImports` | Default `true` since 6.0. Side-effect imports must resolve. | `true` (explicit). | Catches typo'd side-effect imports; library has few/none. |
| `noFallthroughCasesInSwitch`, `noImplicitReturns` | Defaults `false`. | Both `true`. Direct companions to exhaustive-switch discipline. | `noImplicitReturns` can annoy in switch-heavy translators that `throw` in `default`; a `never`-typed default satisfies it cleanly. |
| `noUnusedLocals`, `noUnusedParameters` | Defaults `false`. | `true` in build; `true` in tests with `_`-prefix convention for intentionally unused parameters (Vitest callbacks). | Overlaps `@typescript-eslint/no-unused-vars`; keep compiler flags (build gate) and configure the lint rule with `argsIgnorePattern: "^_"` etc. (§3) so messages are consistent. |
| `forceConsistentCasingInFileNames` | Default `true` in modern TS (was platform-dependent historically). | `true` explicit. | Prevents macOS/Linux casing divergence. |
| `skipLibCheck` | Default `false` historically; most library templates set `true`. | `true` for day-to-day build/lint (SDK `.d.ts` files are large; checking them on every run buys little), **plus** a scheduled/CI job with `skipLibCheck: false` to catch SDK type regressions on upgrade. | Honest tradeoff: `skipLibCheck: true` can hide a broken upstream `.d.ts`. The periodic strict-libcheck job + `attw` (§3) covers the gap. |

Removed in TS 7.0 (hard errors, `ignoreDeprecations` no longer suppresses): `target: es5`, `downlevelIteration`, `moduleResolution: node/node10/classic`, `module: amd/umd/systemjs/none`, `baseUrl`, `esModuleInterop: false`, `allowSyntheticDefaultImports: false`, `alwaysStrict: false`, `outFile`. None of these belong in a new ESM library config; listed so nobody copies a pre-2026 template. TS 7 defaults that bite if unstated: `strict: true`, `module: esnext`, `target:` current stable ES, `noUncheckedSideEffectImports: true`, `rootDir:` the tsconfig directory (**must** set `rootDir: "src"` explicitly or output lands in `dist/src/...`), `types: []` (**must** list ambient `@types` packages explicitly or Node/Vitest globals vanish).

Base configs worth knowing: `@tsconfig/strictest` (2.0.9) bundles `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` + `noImplicitReturns` + `noUnusedLocals/Parameters` + `noPropertyAccessFromIndexSignature` + more; `@tsconfig/node22` (22.0.8) sets NodeNext module settings. Recommendation: **do not `extends` them blindly** — write the flags explicitly in this repo's tsconfig (the brief wants every non-obvious choice citable; an explicit file is the citation). The strictest set above matches the recommendation in this report, which is a useful sanity check, not a dependency.

### 1.4 What the two SDKs actually ship (tarball-verified)

`npm pack ai@7.1.16` + `npm pack @strands-agents/sdk@1.29.0`, unpacked and inspected 2026-12-21:

**`ai@7.1.16`** — bundled build:
- `type: module`, `sideEffects: false`, `main/types` + `exports` map with `types` condition first (`./dist/index.d.ts`, `./dist/index.js`), subpaths `./ui`, `./test`, `./internal`, `./package.json`. No CJS anywhere. `engines.node >=22`.
- Build: `tsdown` (0.23.x, Rolldown-based) — `dist/` contains hashed chunks (`core-CVyPd2y8.js`, `index-D-e56FLz.d.ts`) with `.js.map` and `.d.ts.map` (declaration maps present). Publishes `src` alongside `dist` (excluding tests), so declaration maps resolve to real sources for consumers.
- devDeps include the TS7/TS6 alias pair quoted in §1.2, `@types/node 22.19.19`, `tsx`, `esbuild`.
- `any` leakage check: 4 occurrences of `: any` across top-level `dist/*.d.ts` (small, deliberate-looking surface in a 1.9 MB tarball).

**`@strands-agents/sdk@1.29.0`** — per-file `tsc` build:
- `type: module`, `main/module/types` + large `exports` map (40+ subpaths, `types` condition first; the root entry adds a `node` condition). `engines.node >=22.0.0`. `sideEffects` lists only the node entry files.
- Build: plain `tsc --project src/tsconfig.json` — `dist/src/` mirrors `src/` file-for-file, each `.js` with `.js.map`, each `.d.ts` with `.d.ts.map`. Declaration files use explicit `.js` extensions in relative imports (`export { Agent } from './agent/agent.js'`) and `export type` for type-only re-exports — i.e. NodeNext-style authoring with `verbatimModuleSyntax`-compatible output.
- Scripts: `lint: eslint src test/integ`, `type-check: tsc --noEmit` over two projects, `test:types: vitest run --project types`. DevDep `typescript ^6.0.3` (no TS7 alias yet).
- `any` leakage check: 0 occurrences of `: any` in top-level `dist/src/*.d.ts` and `dist/src/agent/*.d.ts`.

Reference-point conclusions for the adapter: ESM-only is the norm on both sides; Node ≥22 is the floor on both sides; `types`-first exports conditions and shipped source maps + declaration maps are the norm; both per-file `tsc` emit (Strands) and bundled emit (AI SDK) are respectable, with different tradeoffs (§1.5).

### 1.5 Module/target/emit decisions for an ESM-only library (Node ≥22 + Next.js/bundlers)

- **`module` / `moduleResolution`: `NodeNext` / `NodeNext` for the library build.** This forces `.js` extensions on relative imports in source, which is what Node's ESM loader requires of unbundled output and what Strands' own `.d.ts` files do. Bundlers (Next.js/Turbopack/webpack) resolve NodeNext-style output without issue. The alternative, `moduleResolution: bundler`, permits extensionless imports but then plain `tsc` emit produces JS that Node cannot load directly — only safe if a bundler (tsdown) rewrites specifiers. Since §1.6 recommends per-file `tsc` emit, NodeNext is the coherent choice. (If the team later adopts tsdown, switch the *build* config to bundler resolution and keep a NodeNext typecheck job to prove Node-loadability.)
- **`target`: `ES2022`.** Node 22 fully supports ES2022; ES2023 adds little this library needs (`Array.prototype.toSorted` etc. are available via lib types without emit changes, since target only affects syntax transforms, and ES2022→ES2023 syntax delta is nil for our constructs). ES2022 keeps emitted JS readable (close to source — helps the user's explicit-style review) while bundlers downstream can downlevel if a consumer needs it. Do not use `ESNext` as target for a published library: emit then depends on the compiler version.
- **`lib`: `["ES2022", "DOM", "DOM.Iterable"]` for the core, `types: []`.** The canonical core must stay portable (Node route handler today; possibly edge/browser tomorrow) and dependency-free. Web-standard stream types (`ReadableStream`, `TextEncoder`, `AbortSignal`) come from the DOM lib in TS's bundled libs; `@types/node` would also provide them but drags Node globals (`process`, `Buffer`) into scope, inviting accidental Node-only code in the core. So: core config uses DOM libs + `types: []` (TS 7 default, stated explicitly); any Node-specific entrypoint (if one is ever added) gets its own config with `types: ["node"]`. Test config adds `types: ["node", "vitest/globals"]` only if globals-style tests are used; importing from `vitest` explicitly is preferred (no ambient globals).
- **Emit: `declaration: true`, `declarationMap: true`, `sourceMap: true`, `outDir: "dist"`, `rootDir: "src"`.** Both SDKs ship maps; consumers debugging through the adapter into SDK code need them. Ship `src` in the tarball (`files: ["dist", "src", ...]` excluding tests) so declaration maps resolve — the `ai` package does exactly this. Cost is a few hundred KB; the brief's asset-cost discipline says state it: measure at pack time and record tarball size in QA evidence.
- **`sideEffects: false`** in `package.json` (the `ai` package sets it; Strands sets a narrow list). The adapter's modules must be side-effect-free at import time for this to be honest — enforce by design (no top-level work beyond const definitions) and let tree-shaking work in Next.js.
- **Per-file `tsc` emit over bundling (recommendation).** Strands-style: `dist/` mirrors `src/`, one job per file stays visible in the output, no bundler config to maintain, declaration emit is native. tsdown (AI SDK style) wins when a package has many entrypoints or wants minified single-file chunks; a small adapter with 2–4 entrypoints does not need it, and bundling would obscure the file-per-job structure the user mandates. Revisit only if entrypoint count grows.

### 1.6 Recommended tsconfigs

Layout: solution-style root `tsconfig.json` (references only) + `tsconfig.build.json` (library emit) + `tsconfig.test.json` (typecheck tests/examples, no emit). `tsc -b` builds the graph; `tsconfigRootDir` for typed lint points at the root so `projectService` finds the right project per file (§3).

**(a) Library build — `tsconfig.build.json`:**

```jsonc
{
  "compilerOptions": {
    // Language / environment
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": [],

    // Modules (ESM-only, Node-loadable emit)
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "erasableSyntaxOnly": true,
    "noUncheckedSideEffectImports": true,
    "forceConsistentCasingInFileNames": true,

    // Strictness (strict is TS7-default; stated for the record)
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noPropertyAccessFromIndexSignature": true,
    "noFallthroughCasesInSwitch": true,
    "noImplicitReturns": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,

    // Emit
    "declaration": true,
    "declarationMap": true,
    "isolatedDeclarations": true,
    "sourceMap": true,
    "outDir": "dist",
    "rootDir": "src",
    "composite": true,

    // Pragmatics
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts"],
  "exclude": ["src/**/*.test.ts", "src/**/*.test-d.ts", "dist", "node_modules"]
}
```

Notes: relative imports in `src` must carry `.js` extensions (NodeNext). `composite: true` enables project references and incremental builds; it also satisfies `isolatedDeclarations`' declaration prerequisite. Tests colocated in `src` are excluded from emit but included by the test config below — that is how "tests next to code" coexists with clean published output (Strands excludes `dist/**/__tests__` and `*.test.*` at pack time; excluding at emit time is cleaner).

**(b) Typecheck of tests + examples — `tsconfig.test.json`:**

```jsonc
{
  "extends": "./tsconfig.build.json",
  "compilerOptions": {
    "noEmit": true,
    "composite": false,
    "declaration": false,
    "declarationMap": false,
    "isolatedDeclarations": false,
    "sourceMap": false,
    "rootDir": ".",
    "types": ["node"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext"
  },
  "include": ["src/**/*.ts", "examples/**/*.ts", "vitest.config.ts"],
  "references": [{ "path": "./tsconfig.build.json" }]
}
```

Notes: same strictness flags (tests should meet the same bar; relaxations live in lint config for tests, §3, not in weaker types). `isolatedDeclarations` off (nothing is emitted). Examples typecheck against the built declarations via the project reference, proving the public surface suffices. A Next.js example app keeps its own `tsconfig.json` generated by Next (with `moduleResolution: bundler`, `isolatedModules: true`, `jsx` settings) — do not force the library config onto the app; the app consuming the packed tarball cleanly *is* the compatibility test.

Root solution file:

```jsonc
{
  "files": [],
  "references": [{ "path": "./tsconfig.build.json" }, { "path": "./tsconfig.test.json" }]
}
```

`package.json` scripts: `"build": "tsc -b tsconfig.build.json"`, `"typecheck": "tsc -b"` (builds both projects; the test project is `noEmit` so it only checks), plus a `"typecheck:libcheck"` CI variant with `skipLibCheck: false` (via a tiny extending config or `--skipLibCheck false` CLI override — CLI flags after `-b` are limited, so prefer a third config file if this job is adopted).

---

## 2. Lint/format landscape, Dec 2026

### 2.1 Versions (npm registry, 2026-12-21)

| Package | `latest` | Notes |
|---|---|---|
| `eslint` | **10.17.0** | `maintenance` tag: 9.39.5. Engines: Node `^20.19.0 \|\| ^22.13.0 \|\| >=24`. |
| `@eslint/js` | 10.0.1 | Core recommended config for ESLint 10. |
| `typescript-eslint` | **8.76.0** | `canary 8.76.1-alpha.23`. Peers: eslint `^8.57 \|\| ^9 \|\| ^10`, typescript `>=4.8.4 <6.1.0` (see §1.2). |
| `@biomejs/biome` | **2.6.11** | Single Rust binary: lint + format + import organize. |
| `prettier` | **3.10.3** | `next` tag: 4.0.0-alpha.13 (not for production use). |
| `eslint-config-prettier` | 10.2.0 | Turns off ESLint rules that conflict with Prettier. |
| `oxlint` | **1.98.0** | Rust linter (Oxc/VoidZero). |
| `oxlint-tsgolint` | 7.1.2000 | Type-aware engine for oxlint, versioned by the TS it embeds (7.1). |
| `@oxlint/migrate` | 1.98.0 | Converts ESLint flat config → oxlint config. |
| `eslint-plugin-import-x` | 4.20.4 | Peers: eslint `^8.57 \|\| ^9 \|\| ^10`, `@typescript-eslint/utils ^8.56`. |
| `eslint-plugin-boundaries` | 7.4.5 | Peer: eslint `>=6`. |
| `eslint-plugin-promise` | 7.3.0 | Peer: eslint up to `^10`. Provides `prefer-await-to-then` (§3). |
| `globals` | 17.15.0 | Flat-config globals sets. |
| `@arethetypeswrong/cli` (attw) | 0.18.6 | Types-resolution auditor for published packages. |
| `publint` | 0.3.25 | package.json/exports auditor. |

### 2.2 ESLint 10: flat config is the only config

ESLint 10.0.0 (Feb 2026) **removed** the eslintrc system completely: `.eslintrc.*` and `.eslintignore` are ignored, `ESLINT_USE_FLAT_CONFIG` is not honored, eslintrc CLI flags (`--env`, `--no-eslintrc`, `--ignore-path`, …) are gone, `LegacyESLint`/`FlatESLint` APIs removed. Config lookup now starts from each linted file's directory and walks up. Node floor: `^20.19.0 || ^22.13.0 || >=24`. Sources: https://eslint.org/blog/2025/10/whats-coming-in-eslint-10.0.0/ and the v10 migration guide (https://deploy-preview-21369--docs-eslint.netlify.app/use/migrate-to-10.0.0). Practical meaning: any config snippet from pre-2024 material (`.eslintrc`, `extends: "plugin:..."` strings, `parserOptions.project` without `projectService`) is stale; use `eslint.config.mjs` with `defineConfig` from `eslint/config`, `globalIgnores`, and `tseslint.configs.*` (camelCase in flat config: `strictTypeChecked`, `stylisticTypeChecked`, `disableTypeChecked`).

### 2.3 typescript-eslint presets: what each enables

Official source: https://typescripteslint.io/users/configs/ (fetched 2026-12-21). Structure (two axes: strictness × type-awareness, plus a stylistic layer):

- `recommended` — correctness rules whose reports are almost always a real bug/bad practice; no type info needed; also disables core rules that conflict with TS. Stable under semver (rule changes only in majors).
- `recommendedTypeChecked` — `recommended` + recommended rules that require type information (e.g. `no-floating-promises`, `no-misused-promises`, the `no-unsafe-*` family, `await-thenable`, `unbound-method`). Requires `parserOptions.projectService: true` (or legacy `project`).
- `strict` — `recommended` + more opinionated bug-catching rules (e.g. `no-non-null-assertion` is *not* in strict by default; strict adds rules like `consistent-type-assertions` defaults, `no-unnecessary-boolean-literal-compare` family is type-checked-strict…). The docs warn: `strict`/`strict-type-checked` are **not semver-stable** — rule sets may change in minor releases; pin typescript-eslint exactly or accept minor-release rule drift in CI. Docs recommend strict only when a nontrivial share of the team is highly TS-proficient — true here by construction (agent team + strict brief), and pinning handles the drift.
- `strictTypeChecked` — `strict` + `recommendedTypeChecked` + strict type-aware rules (adds e.g. `no-unnecessary-condition`, stricter `no-floating-promises` options). This is the preset that makes the user's rules mechanically enforceable (§3).
- `stylistic` / `stylisticTypeChecked` — consistency rules that do not change program logic (`consistent-type-definitions`, `array-type`, `prefer-for-of` family; type-checked layer adds e.g. `prefer-nullish-coalescing`, `prefer-optional-chain`). Explicitly *not* formatting: they do not replace Prettier/Biome formatting and do not conflict with it.
- Utilities: `disableTypeChecked` (turns off all type-aware rules for a file subset — use for `eslint.config.mjs` itself and any JS files), `eslintRecommended` (included automatically), `all` (docs say do not use).

Type-aware linting mechanics (https://typescripteslint.io/linting/typed-linting/): enable via `languageOptions.parserOptions.projectService: true` + `tsconfigRootDir`. Cost, in the docs' own words: "you incur the performance penalty of asking TypeScript to do a build of your project before ESLint can do its linting… For small projects this takes a negligible amount of time (a few seconds or less)". This adapter is a small project (tens of files), so typed linting costs seconds in CI and is cached in the editor. The docs' verdict: "We strongly recommend you do use type-aware linting." One operational gotcha: every linted TS file must be included by some tsconfig the project service can find, or linting errors with a parsing error about type information — the solution-style tsconfig layout in §1.6 (build + test projects covering `src`, `examples`, config files) prevents this; files outside all projects (e.g. a stray script) need either inclusion or a `disableTypeChecked` block.

Rule-count context (Dec 2026 comparisons): typescript-eslint ships ~64 rules requiring type information (the set its `disableTypeChecked` config switches off). That full set, backed by the real TS checker, is the coverage benchmark the other tools are measured against below.

### 2.4 Biome 2.6: maturity and the type-aware gap

Official comparison page: https://biomejs.dev/introduction/comparison-with-other-tools/ (fetched via search 2026-12-21). Biome is a single Rust binary doing lint + format + import organization; its formatter matches Prettier's output in 97% of cases (won the Prettier challenge) with a short list of intentional differences (unquoting ES2015+ identifiers, computed-key assignment parentheses, trailing commas on arrow type params, parens around non-null-asserted optional chains) and different defaults (tabs vs spaces). Biome's own benchmarks claim ~25× Prettier formatting speed and ~15× ESLint lint speed — with the explicit caveat that the lint comparison excludes type-aware rules.

Type-aware status (Dec 2026, multiple independent comparisons converging): Biome 2.x has its own type inference ("Biotype", no TS compiler dependency) covering **~26 type-aware rules, of which ~22 are still in the `nursery` group** (off by default on stable releases; nursery rules may change or be removed). Early Biome tests caught roughly 75% of typescript-eslint's floating-promise cases. The gaps that matter for this project: the `no-unsafe-*` any-propagation family and full cross-file narrowing checks are not at parity; `no-misused-promises`-class coverage is partial; custom rules are GritQL patterns or preview JS plugins (v2.6), not the ESLint plugin ecosystem — so `eslint-plugin-boundaries`-style architectural enforcement and `no-restricted-syntax` selector depth are not equivalent. Biome also uses `biome-ignore` comments, not `eslint-disable`, and its versioning docs ask users to pin the exact version because even patches can change format/lint output.

Verdict for Biome as sole tool: excellent formatter and fast syntactic linter; **not sufficient alone** for a library whose core risks are unhandled promises, `any` leakage at SDK boundaries, and non-exhaustive switches — precisely the type-aware rules still in nursery. A hybrid (Biome for format+fast lint on save, typescript-eslint for the type-aware gate in CI) is a documented Dec-2026 pattern (https://pocketarc.com/typescript), but it means two linters reporting overlapping rules unless carefully partitioned.

### 2.5 Prettier 3.10.3: status

Prettier remains the reference formatter: broadest language coverage (JS/TS, CSS/SCSS, JSON, Markdown, YAML, HTML, Vue/Angular templates) plus a plugin ecosystem. 3.10.3 is the stable line; 4.0 is alpha (`4.0.0-alpha.13` on the `next` tag) — do not adopt alpha formatting for a published library's repo. Pairing rule: Prettier owns all formatting decisions; ESLint must not also enforce formatting (use `eslint-config-prettier` last in the flat config to disable conflicting core/stylistic formatting rules; typescript-eslint's `stylistic` presets are code-style, not formatting, and coexist fine). Never run Prettier and Biome's formatter on the same files.

### 2.6 Oxlint 1.98 + tsgolint: the credible challenger

Oxlint (Rust, Oxc project) reached 1.0 in June 2025 and ships 800+ rules ported from ESLint core and popular plugins. Two Dec-2026 developments matter:

- **Type-aware linting went stable 2026-07-22** via `oxlint-tsgolint` (now 7.1.2000), a Go engine built on TypeScript 7 itself. It implements **59 of typescript-eslint's 61 type-aware rules** (some Dec comparisons say 59–61 of ~63; the official stable post says 59/61 — https://oxc.void.app/blog/2026-07-22-type-aware-linting-stable.html). Published benchmarks: VS Code repo 83.2s → 6.96s (~12×), TypeScript repo 27.2s → 1.94s (~14×); a 403-file Next.js repo: 1.29s vs ESLint 20.5s (16×) with identical findings on that repo. Because tsgolint embeds TS 7, **oxlint has no TS7 peer conflict** — it is the only type-aware linter that natively matches the TS 7.1.2 compiler recommended in §1.
- **JS plugin support reached alpha** (Mar 2026) with near-complete ESLint v9+ plugin API compatibility, but JS-plugin rules run much slower than native rules (the 50–100× headline applies to Rust-native rules only), and plugin coverage (boundaries/import-x depth) is not yet at ESLint parity. Oxlint honors existing `eslint-disable` comments and ships `@oxlint/migrate` for flat-config conversion. It has no formatter (pair with Prettier or Oxfmt).

Honest gaps vs ESLint+typescript-eslint today: 2 of 61 type-aware rules missing (must diff the enabled set before trusting parity); `typeAware`/`typeCheck` are root-only options (cannot scope per-directory); architectural-boundary enforcement via boundaries/import-x plugins depends on alpha JS-plugin support; `naming-convention` and exotic `no-restricted-syntax` selectors need per-rule verification in oxlint's ports. For a small library, ESLint's speed disadvantage is seconds; oxlint's advantage is real but not decisive *yet*. It is the documented migration path (§4.3).

---

## 3. Concrete rule set enforcing the user's rules

Flat config (`eslint.config.mjs`), ESLint 10.17 + typescript-eslint 8.76. Presets: `js.configs.recommended` + `tseslint.configs.strictTypeChecked` + `tseslint.configs.stylisticTypeChecked`, then the project rules below, then `eslint-config-prettier` last. Typed linting via `projectService: true`, `tsconfigRootDir: import.meta.dirname`.

### 3.1 Rule table (user rule → mechanism)

| # | User rule / risk | Mechanism | Setting |
|---|---|---|---|
| 1 | NEVER nest ternaries | ESLint core `no-nested-ternary` (exists in core; disallows a ternary inside another ternary's branches). Belt-and-braces: `no-restricted-syntax` selector `ConditionalExpression > ConditionalExpression` catches nesting in the *test* position and any shape the core rule's definition might miss across versions. Also `no-unneeded-ternary` (core) bans ternaries replaceable by simpler expressions. Single, non-nested ternaries remain legal (the rule is "never nest", not "never use"). | `no-nested-ternary: error`; restricted-syntax selector below; `no-unneeded-ternary: error` |
| 2 | async/await over `.then()` chains | **Honest answer: ESLint core has no "prefer await" rule.** Mechanical enforcement is a stack: (a) `eslint-plugin-promise` `promise/prefer-await-to-then: error` + `promise/prefer-await-to-callbacks: error` — the closest direct rule, flags `.then()` chains that can be `await`; (b) `no-restricted-syntax` on `.then/.catch/.finally` member calls in `src` (selector below) as the hard ban, with a named allowlist file for genuine interop (e.g. converting a thenable SDK API at the boundary, `Promise.all` internals) — allowlist entries require a comment stating why `await` does not fit; (c) type-aware safety net so the `await` style is also *correct*: `@typescript-eslint/no-floating-promises`, `no-misused-promises`, `await-thenable`, `require-await` (core, via TS extension rules where applicable), `prefer-promise-reject-errors`, `@typescript-eslint/return-await: [error, "in-try-catch"]` (await inside try so `catch` actually catches). `no-floating-promises` is the highest-value rule in this stack: an un-awaited adapter call is a silently dropped stream. | See snippet §3.2 |
| 3 | Exhaustive switch over discriminated unions | `@typescript-eslint/switch-exhaustiveness-check` (type-aware; https://typescripteslint.io/rules/switch-exhaustiveness-check/) **plus** the compile-time `never` guard pattern in code (`default: { const exhaustive: never = event; throw ... }` via a shared `assertNever` helper). Options chosen deliberately: `considerDefaultExhaustiveForUnions: false` (default) — a `default` does **not** excuse missing cases, so adding a union member breaks every switch until handled; `allowDefaultCaseForExhaustiveSwitch: true` (default) — a redundant `default` with the `never` check stays legal as a runtime guard against values outside the union (wire data!); `requireDefaultForNonUnion: true` — switches over non-unions (e.g. raw string discriminants before narrowing) must still have a `default`. Pair with core `default-case` off (it would fight the exhaustiveness rule's comment pattern) and `noFallthroughCasesInSwitch` (compiler, §1.3). | `switch-exhaustiveness-check: [error, { considerDefaultExhaustiveForUnions: false, allowDefaultCaseForExhaustiveSwitch: true, requireDefaultForNonUnion: true }]` |
| 4 | Consistent type imports | `verbatimModuleSyntax: true` (compiler gate, §1.3) + `@typescript-eslint/consistent-type-imports: [error, { prefer: "type-imports", fixStyle: "inline-type-imports", disallowTypeAnnotations: true }]` for autofix ergonomics. `inline-type-imports` (`import { type Foo, bar }`) keeps one statement per module — smaller diffs than `separate-type-imports`. Also `@typescript-eslint/consistent-type-exports` (type-aware) so barrels re-export types with `export type`. Duplicate-report caveat handled per §1.3: lint `--fix` runs before `tsc` in the check pipeline. | As stated |
| 5 | No `any` leakage in public API | Layered: `@typescript-eslint/no-explicit-any: error` (bans writing `any`); the type-aware `no-unsafe-*` family — `no-unsafe-assignment`, `no-unsafe-call`, `no-unsafe-member-access`, `no-unsafe-return`, `no-unsafe-argument` (all in `recommendedTypeChecked`/`strictTypeChecked`) — stops `any` arriving from SDK types or `JSON.parse` from propagating; `@typescript-eslint/no-unsafe-type-assertion` (strictTypeChecked) restricts `as` casts from `any`/`unknown` without narrowing. Boundary discipline: untrusted wire JSON enters as `unknown` and is narrowed by type guards (no rule enforces this pattern directly — `no-unsafe-*` makes the alternative painful, which is the enforcement). Package-level backstops in QA, not lint: **`attw`** (`@arethetypeswrong/cli --pack`, 0.18.6) verifies the published types resolve correctly under every TS resolution mode; **`publint`** (0.3.25) audits `exports` condition order (`types` first — `EXPORTS_TYPES_SHOULD_BE_FIRST`), format masquerading, and missing files. Both run against the packed tarball in CI. | All `error` in `src`; tests may relax `no-unsafe-*` for mock construction only via a scoped block with a comment (see §3.2) |
| 6 | Short files, one job per file; module boundaries (hexagonal core) | Size: core `max-lines: [error, { max: 300, skipBlankLines: true, skipComments: true }]`, `max-lines-per-function: [error, { max: 80, skipBlankLines: true, skipComments: true }]`, `complexity: [error, 12]`, `max-depth: [error, 4]`, `max-params: [error, 4]` (forces options-object APIs, per brief), `max-classes-per-file: [error, 1]`. Treat 300 as a tripwire, not a target: the user's bar is "no hundreds-of-lines files", so most files should land well under it; a file hitting the limit must be split, not exempted. Boundaries: `eslint-plugin-boundaries` (7.4.5) with elements `core` (canonical contract + state machines, **zero runtime imports from either SDK**), `adapter-ai`, `adapter-strands`, `shared`; rules: `core` may import only `core`/`shared`; adapters may import `core`/`shared` + their own SDK; adapters may not import each other. Simpler fallback if boundaries config proves brittle: `eslint-plugin-import-x` `no-restricted-paths` zones expressing the same three prohibitions. Plus `import-x/no-cycle: error` (stream state machines + barrels are cycle-prone) and `import-x/no-extraneous-dependencies` so `core` cannot grow a runtime dep by accident. | As stated; boundaries config in §3.2 |
| 7 | Descriptive naming | `@typescript-eslint/naming-convention` is feasible but heavy: it is not in any preset, is type-aware for some selectors, and needs careful filtering or it false-positives on SDK-mandated names (wire-format fields, header names). Recommended scoped use: `typeLike` → PascalCase; `variable` → camelCase with `UPPER_CASE` allowed for `const` globals; `parameter` → camelCase (leading `_` allowed); `enumMember`-equivalent `as const` object keys → PascalCase/UPPER_CASE; interface/type properties that mirror wire formats get a `filter` exception for snake_case in the dialect modules only. Complement with core `id-length: [error, { min: 2, exceptions: ["i", "id", "ok"] }]`-style guardrails if desired — but honestly, `id-length` fights legitimate short names in stream code (`id` is a domain term here); prefer naming-convention + review. If naming-convention's config cost bites, the fallback is review-enforced naming with the rule table documenting the convention — state that plainly rather than shipping a config nobody maintains. | Snippet §3.2 (start minimal, grow) |
| 8 | Strict equality | Core `eqeqeq: [error, "always", { null: "ignore" }]` — `===`/`!==` everywhere except the idiomatic `== null` check for null-or-undefined, which stream code uses constantly. `@typescript-eslint/no-unnecessary-boolean-literal-compare` (strictTypeChecked) removes `=== true` noise. | As stated |
| 9 | Explicit intermediate results over dense expressions | No single rule enforces this; the stack approximates it: `no-nested-ternary` (#1), `complexity` + `max-depth` (#6), `@typescript-eslint/prefer-nullish-coalescing` + `prefer-optional-chain` (stylisticTypeChecked — they *reduce* density legitimately), core `no-sequences`, `no-multi-assign`, `@typescript-eslint/no-confusing-void-expression` (strictTypeChecked), and Prettier's line-width (100) making dense one-liners visibly wrap. State honestly in review: this rule is review-enforced, lint-assisted. | Presets + named rules |
| 10 | Shared constants/types in shared modules; single-use types colocated | Boundaries (#6) enforce direction; duplication itself is review-enforced. Supporting rules: `import-x/no-duplicates`, `@typescript-eslint/consistent-type-definitions` (stylistic; pick `type` — discriminated unions and options objects read better as `type`; interfaces only where declaration merging is intended, which is nowhere in this library), `@typescript-eslint/consistent-type-assertions: [error, { assertionStyle: "as", objectLiteralTypeAssertions: "never" }]` (bans `as` on object literals — use `satisfies` or a typed const, keeping shared constants honest). | As stated |
| 11 | Catch dead conditions / type lies | `@typescript-eslint/no-unnecessary-condition` (strictTypeChecked, type-aware): flags conditions the types prove always true/false — in stream state machines this catches "handled a case that cannot occur" and, more importantly, guards that *look* protective but are dead because an SDK type claims non-null. High value here. Caveats: (a) with `noUncheckedIndexedAccess` on, map-lookup guards are necessary and pass; (b) defensive checks against *wire* data typed as the union will be flagged — the correct fix is to type wire input as `unknown`/a loose wire type and narrow, not to disable the rule; (c) allow `allowConstantLoopConditions` default behavior for intentional loops. Keep `error` in `src`, `warn` in tests. Sibling rules in strictTypeChecked worth keeping: `no-unnecessary-type-assertion`, `no-unnecessary-type-arguments`, `no-redundant-type-constituents` (catches `string | "literal"` mistakes in union definitions). | `error` (src) |
| 12 | Typed errors, no throwing strings | `@typescript-eslint/only-throw-error` (type-aware successor of `no-throw-literal`), `prefer-promise-reject-errors`. Error classes themselves: `noImplicitOverride` (compiler) + naming (`*Error` suffix via naming-convention `filter` or review). | `error` |
| 13 | No console / no debugger in library code | Core `no-console: error` (library code logs through an injected logger or not at all), `no-debugger: error` (in recommended). Examples may use console via scoped override. | `error` |

### 3.2 Flat-config snippet (the load-bearing parts)

```js
// eslint.config.mjs
// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";
import promise from "eslint-plugin-promise";
import boundaries from "eslint-plugin-boundaries";
import importX from "eslint-plugin-import-x";
import globals from "globals";

export default defineConfig(
  globalIgnores(["dist/**", "coverage/**", "**/*.d.ts"]),

  {
    files: ["src/**/*.ts", "examples/**/*.ts"],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { promise, boundaries, "import-x": importX },
    settings: {
      "boundaries/elements": [
        { type: "core", pattern: "src/core/**" },
        { type: "shared", pattern: "src/shared/**" },
        { type: "adapter-ai", pattern: "src/adapters/ai/**" },
        { type: "adapter-strands", pattern: "src/adapters/strands/**" },
      ],
    },
    rules: {
      // --- Ternaries & density ---
      "no-nested-ternary": "error",
      "no-unneeded-ternary": "error",
      "complexity": ["error", 12],
      "max-depth": ["error", 4],
      "max-params": ["error", 4],
      "max-lines": ["error", { max: 300, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      "max-classes-per-file": ["error", 1],

      // --- Equality ---
      "eqeqeq": ["error", "always", { null: "ignore" }],

      // --- async/await discipline ---
      "promise/prefer-await-to-then": "error",
      "promise/prefer-await-to-callbacks": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/return-await": ["error", "in-try-catch"],
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/only-throw-error": "error",

      // --- Exhaustiveness & type honesty ---
      "@typescript-eslint/switch-exhaustiveness-check": ["error", {
        considerDefaultExhaustiveForUnions: false,
        allowDefaultCaseForExhaustiveSwitch: true,
        requireDefaultForNonUnion: true,
      }],
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/consistent-type-assertions": ["error", {
        assertionStyle: "as",
        objectLiteralTypeAssertions: "never",
      }],
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],

      // --- Type imports/exports (compiler flag does the gating; lint autofixes) ---
      "@typescript-eslint/consistent-type-imports": ["error", {
        prefer: "type-imports",
        fixStyle: "inline-type-imports",
        disallowTypeAnnotations: true,
      }],
      "@typescript-eslint/consistent-type-exports": "error",

      // --- Naming (start minimal; grow by exception) ---
      "@typescript-eslint/naming-convention": ["error",
        { selector: "typeLike", format: ["PascalCase"] },
        { selector: "variable", format: ["camelCase", "UPPER_CASE"], leadingUnderscore: "allow" },
        { selector: "parameter", format: ["camelCase"], leadingUnderscore: "allow" },
        { selector: "function", format: ["camelCase", "PascalCase"] },
      ],
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
      }],

      // --- Boundaries & imports ---
      "boundaries/element-types": ["error", { default: "disallow", rules: [
        { from: ["core"], allow: ["core", "shared"] },
        { from: ["shared"], allow: ["shared"] },
        { from: ["adapter-ai"], allow: ["core", "shared", "adapter-ai"] },
        { from: ["adapter-strands"], allow: ["core", "shared", "adapter-strands"] },
      ]}],
      "import-x/no-cycle": "error",
      "import-x/no-duplicates": "error",
      "import-x/no-extraneous-dependencies": "error",

      // --- Mechanical bans with no dedicated rule ---
      "no-restricted-syntax": ["error",
        {
          selector: "ConditionalExpression > ConditionalExpression",
          message: "Nested ternaries are banned. Extract an intermediate variable or use if/switch.",
        },
        {
          selector: "CallExpression[callee.property.name=/^(then|catch|finally)$/]",
          message: "Use async/await with try/catch instead of .then/.catch/.finally chains. Genuine interop belongs in the allowlisted boundary file with a comment.",
        },
      ],
      "no-console": "error",
    },
  },

  // Tests: same types, slightly relaxed lint where mocks need room.
  {
    files: ["src/**/*.test.ts", "src/**/*.test-d.ts"],
    rules: {
      "@typescript-eslint/no-unnecessary-condition": "warn",
      "max-lines": "off",
      "max-lines-per-function": "off",
      "no-console": "off",
      // no-unsafe-* stays error; relax per-line with a reason comment when a mock truly needs it.
    },
  },

  // The lint config itself is JS: no type-aware rules.
  {
    files: ["**/*.mjs", "**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },

  prettier, // last: disables formatting rules that would fight Prettier
);
```

Notes on the snippet: (1) `boundaries/element-types` syntax is version-sensitive (v7 renamed several options from v5/v6); the engineering agent must verify option names against the installed 7.4.5 docs and adjust — the *policy* (core imports no SDK; adapters don't import each other) is the invariant, the plugin spelling is not. (2) The `.then` selector also matches `Promise.all(...).then` and legitimate thenable interop; the allowlist mechanism is a file-scoped override (`files: ["src/adapters/**/interop.ts"]` with that one selector removed) plus a mandatory comment. If the selector proves too blunt (e.g. it flags `.then` on non-promise objects with a `then` method — rare and arguably also banned by style), `promise/prefer-await-to-then` alone is the fallback; keep at least one of the two as `error`. (3) `strictTypeChecked` already enables most `no-unsafe-*` and `no-unnecessary-condition`; listing them explicitly documents intent and survives preset changes (presets `strict*` are not semver-stable, §2.3 — pin `typescript-eslint` to an exact version, `8.76.0`, in devDependencies).

Prettier config (`.prettierrc.json`): `{ "printWidth": 100, "singleQuote": false, "trailingComma": "all", "semi": true }` — defaults except width; double quotes match both SDKs' shipped style and keep JSON-adjacent wire code visually consistent. Formatting is Prettier's job alone; do not add `@stylistic/eslint-plugin` formatting rules (6.1.0 exists; using it alongside Prettier is the classic double-formatter trap).

CI gates (in order): `prettier --check .` → `eslint .` (typed) → `tsc -b` → `vitest run` → `npm pack` + `attw --pack` + `publint` → fresh-install smoke test (per brief QA). Editor: ESLint + Prettier extensions with format-on-save via Prettier only; typed-lint results come from the ESLint server with caching, so editor latency is not the CI latency.

---

## 4. Toolchain recommendation

### 4.1 The one toolchain

**ESLint 10.17.0 + typescript-eslint 8.76.0 (`strictTypeChecked` + `stylisticTypeChecked`, typed linting via `projectService`) + Prettier 3.10.3 (+ `eslint-config-prettier` 10.2.0), with the TypeScript side-by-side alias: `@typescript/native: npm:typescript@^7.1.2` for the `tsc` binary and `typescript: npm:@typescript/typescript6@^6.0.2` for the lint/editor API.** Supporting plugins: `eslint-plugin-promise` 7.3.0, `eslint-plugin-boundaries` 7.4.5, `eslint-plugin-import-x` 4.20.4, `globals` 17.15.0. Package-shape gates: `attw` 0.18.6 + `publint` 0.3.25. Pin every lint-related devDependency exactly (no `^`) — `strict*` presets are explicitly not semver-stable.

Why this stack, with evidence:

1. **Coverage of the rules that matter.** The adapter's failure modes are unhandled promises, `any` leaking across SDK boundaries, and non-exhaustive switches over stream-event unions. Only typescript-eslint covers 100% of the type-aware rule set (~64 rules, backed by the real checker): `no-floating-promises`, `no-misused-promises`, full `no-unsafe-*`, `switch-exhaustiveness-check` with the exact options in §3, `no-unnecessary-condition`, `consistent-type-exports`. Biome covers ~26 type-aware rules with ~22 in nursery (§2.4); oxlint/tsgolint covers 59/61 (§2.6) but its boundary-plugin story rides on alpha JS plugins. The user's rules (boundaries, naming, restricted-syntax selectors) are all first-class in ESLint today.
2. **Speed is a non-issue at this scale.** Typed linting's cost is "a few seconds or less" for small projects (typescript-eslint docs, §2.3). This library is tens of files. Biome/oxlint speed wins (15–100×) matter for monorepos; here they buy nothing the user can feel, while costing rule coverage she explicitly asked for.
3. **The TS7 alias is proven by the reference packages.** `ai@7.1.16` ships exactly this alias pair (§1.4), so the adapter's toolchain matches its primary consumer-facing SDK; `tsc` still runs the fast native 7.1.2 for build/typecheck. The residual risk — lint types (TS 6 API) vs build types (TS 7) diverging — is minimal because TS 7 is a faithful port with identical semantics, and `tsc -b` (7.1.2) remains the type gate of record; lint is advisory on top of it. Alternative considered: plain `typescript ^6.0.3` like Strands — simpler, but forfeits TS7 build speed and defers an inevitable migration; the alias is one documented step, already validated upstream. If the alias ever causes a concrete failure in this repo, falling back to plain 6.0.3 is a one-line devDependency change with zero config impact — record that as the escape hatch.
4. **Formatting: Prettier, not Biome-formatter, not ESLint-stylistic.** Prettier 3.10.3 formats every file type this repo will contain (TS, JSON, Markdown in `.AGENTS/` docs if ever formatted, YAML for CI) with zero plugin risk. Biome's formatter is 97% Prettier-compatible and faster, but adopting it means either Biome-for-everything (rejected above) or two formatters' worth of config for a 3% output difference. ESLint stylistic rules must never own formatting alongside Prettier (§2.5).

### 4.2 Tradeoffs stated plainly

- Typed ESLint is the slowest option per run; mitigated by project size + editor caching + CI parallelism. If the repo grows into a monorepo, re-evaluate (§4.3).
- typescript-eslint `strict*` presets can change rules in minor releases; mitigated by exact pinning and explicit rule listings in §3.2.
- The TS6-API/TS7-binary split is a known wart of Dec 2026, not a choice this project invented; it disappears when typescript-eslint stabilizes its TS 7.1 backend (tracked in typescript-eslint#10940) — at that point delete the alias and depend on `typescript ^7.1.2` directly.
- `naming-convention` and `boundaries` configs are the two most maintenance-heavy pieces; §3 gives minimal starting forms and honest fallbacks.

### 4.3 Migration triggers (when to revisit)

- **Oxlint**: adopt as the primary linter when tsgolint reaches 61/61 type-aware rules *and* boundaries/import-x equivalents run natively (not via alpha JS plugins) *and* `naming-convention`/`no-restricted-syntax` parity is verified rule-by-rule against §3. Until then, oxlint may run as a non-blocking fast pre-check locally (`oxlint --type-aware`), never as a second CI gate with divergent verdicts.
- **Biome**: revisit only if its `types` domain exits nursery for the `no-unsafe-*` family and `no-misused-promises`; its formatter remains a drop-in Prettier replacement candidate if Prettier 4's alpha destabilizes the 3.x line (not currently the case).
- **TS alias removal**: when typescript-eslint ships stable TS ≥7.1 support (peer range includes 7.x), collapse to a single `typescript` dependency and delete `tsc6` references.

---

## 5. Summary for R5 / engineering

- **Compiler**: TS 7.1.2 via `@typescript/native` alias + TS 6.0.3 API via `@typescript/typescript6` for lint; explicit strict tsconfigs in §1.6 (NodeNext, ES2022, DOM libs for a portable core, `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax` + `isolatedDeclarations` + `erasableSyntaxOnly` all on, per-file `tsc` emit with declaration/source maps, `src` shipped for map resolution).
- **Lint/format**: ESLint 10.17 flat config, typescript-eslint 8.76 `strictTypeChecked` + `stylisticTypeChecked` with `projectService`, Prettier 3.10.3 owning formatting, exact-pinned plugins for promise/boundaries/import-x; rule table in §3.1 maps every standing user rule to a mechanical check, with honest notes where enforcement is review-based (density, type colocation).
- **Package gates**: `attw --pack` + `publint` on the tarball, on top of the brief's QA chain.
- **Reference points**: both SDKs are ESM-only, Node ≥22, `types`-first exports, maps shipped; `ai` bundles with tsdown and uses the TS alias pair; Strands uses per-file `tsc` emit on plain TS 6. The adapter follows Strands' emit shape and the AI SDK's compiler-alias posture.

## 6. Sources

Official docs (fetched 2026-12-21):
- TSConfig `strict`: https://www.typescriptlang.org/tsconfig/strict.html
- TSConfig `exactOptionalPropertyTypes`: https://www.typescriptlang.org/tsconfig/exactOptionalPropertyTypes.html
- TSConfig reference index: https://www.typescriptlang.org/tsconfig/force.html
- typescript-eslint shared configs: https://typescripteslint.io/users/configs/
- typescript-eslint typed linting: https://typescripteslint.io/linting/typed-linting/
- typescript-eslint `switch-exhaustiveness-check`: https://typescripteslint.io/rules/switch-exhaustiveness-check/
- typescript-eslint `consistent-type-imports`: https://typescripteslint.io/rules/consistent-type-imports/
- ESLint v10 announcement: https://eslint.org/blog/2025/10/whats-coming-in-eslint-10.0.0/
- ESLint v10 migration guide: https://deploy-preview-21369--docs-eslint.netlify.app/use/migrate-to-10.0.0
- Biome comparison: https://biomejs.dev/introduction/comparison-with-other-tools/
- Oxlint type-aware stable: https://oxc.void.app/blog/2026-07-22-type-aware-linting-stable.html
- publint rules: https://changeset-release-master.publint-14o.pages.dev/rules

Corroborating Dec-2026 analyses (used only where they report reproducible installs/benchmarks, cross-checked against npm peer data):
- TS7 × typescript-eslint blocker + alias fix: https://codingdunia.com/blog/typescript-eslint-typescript-7-peer-range/ ; https://www.javascripthacker.com/blog/typescript-7-native-compiler-migration ; https://www.thanush.co.in/blog/typescript-eslint-typescript-7-1
- TS 7.0 release notes (defaults/removed options): https://github.com/chan27-2/typescriptdocs/blob/HEAD/docs/release-notes/TypeScript%207.0.md
- Linter comparisons: https://www.devtoolreviews.com/reviews/oxlint-vs-eslint-vs-biome-javascript-linter-benchmark-2026 ; https://sph.sh/en/posts/compare-typescript-formatting-linting-tools/ ; https://pocketarc.com/typescript

## 7. Verification log (commands + outputs, 2026-12-21)

```
$ date -Iseconds
2026-12-21T08:04:53+00:00

$ npm view typescript version dist-tags        → version 7.1.2; latest 7.1.2, rc 7.1.1-rc, next 7.2.0-dev.20261217.1
$ npm view typescript time.7.1.2               → 2026-12-17T21:07:07.951Z (7.0.2: 2026-07-08; 6.0.3: 2026-04-16)
$ npm view eslint version                      → 10.17.0 (maintenance 9.39.5; engines ^20.19.0 || ^22.13.0 || >=24)
$ npm view typescript-eslint version           → 8.76.0
$ npm view typescript-eslint@8.76.0 peerDependencies
  → { "eslint": "^8.57.0 || ^9.0.0 || ^10.0.0", "typescript": ">=4.8.4 <6.1.0" }
$ npm view @biomejs/biome version              → 2.6.11
$ npm view prettier version                    → 3.10.3 (next: 4.0.0-alpha.13)
$ npm view oxlint version                      → 1.98.0 ; oxlint-tsgolint → 7.1.2000
$ npm view @typescript/typescript6 version     → 6.0.2
$ npm view ai version type engines             → 7.1.16, "module", node >=22
$ npm view @strands-agents/sdk version         → 1.29.0
$ npm view eslint-plugin-import-x version      → 4.20.4 ; eslint-plugin-boundaries → 7.4.5
$ npm view eslint-plugin-promise version       → 7.3.0 ; eslint-config-prettier → 10.2.0 ; globals → 17.15.0
$ npm view @arethetypeswrong/cli version       → 0.18.6 ; publint → 0.3.25 ; vitest → 5.1.2 ; tsdown → 0.23.11

$ npm pack ai@7.1.16 @strands-agents/sdk@1.29.0   (in /tmp/r5a)
  → ai-7.1.16.tgz (1.9M), strands-agents-sdk-1.29.0.tgz (1.4M)
  ai: type module, sideEffects false, tsdown build, hashed dist chunks + .d.ts.map,
      devDeps "@typescript/native": "npm:typescript@7.0.2",
              "typescript": "npm:@typescript/typescript6@6.0.2"
  strands: type module, build "tsc --project src/tsconfig.json", dist/src mirrors src,
      .d.ts uses './agent/agent.js' specifiers + export type, devDep typescript ^6.0.3
  grep ": any" in dist .d.ts → ai: 4 (top-level), strands: 0 (top-level + agent/)
```

Open items for engineering to verify at implementation time (not research blockers): exact `eslint-plugin-boundaries` 7.4.5 option spellings; whether the `.then` restricted-syntax selector needs the interop allowlist file on day one; tarball size with `src` shipped (record in QA evidence per the asset-cost rule).
