# Evidence Manifest — B7 (Gates, Fixtures & Evidence Hardening)

- Branch: `fix/b7-gates` @ `43352ca (full sha in git-status.txt)`
- Date: 2026-12-21
- Node v24.22.1 / npm 10.9.4 (Node 22 legs use downloaded v22.14.0 at
  `~/workspace/tools/node-v22.14.0-linux-x64/bin/node`)
- Tarball: `strands-ai-sdk-adapter-0.1.0.tgz`, 389,889 B,
  sha256 `cbcb27c141bb8f8cd6c9f4694b55c6ab85e266c353eefa20d74403701bb3f009`
  (identical in smoke log, E2E artifacts, and a fresh pack; pack-twice
  byte-identical)
- Full chain: `npm run verify` exit 0 in-worktree; `npm run clean-verify`
  exit 0 twice from fresh clones (transcripts summarized in
  `../../B7-EVIDENCE.md`)

| Gate | Command | Exit | Output file |
|---|---|---|---|
| G1 | `npm run format:check` | 0 | `01-format.log` |
| G2 | `npm run lint` + bite probes (nested ternary, floating promise) | 0; probes fail as required | `02-lint.log` |
| G3 | `npx tsc --version` (7.1.2) + `npm ls typescript` | 0 | `03-tsc-version.txt` |
| G4 | `npm run typecheck` + `grep -rn 'node:' src/core` (empty) | 0 | `04-typecheck.log` |
| G5 | `npm run check:libcheck` + bite (injected `DoesNotExist`) | 0; bite exit 1 | `05-libcheck.log` |
| G6 | `npm run test:types` | 0 | `06-type-tests.log` |
| G7 | `npm run test` — 90 files, 1,579 tests | 0 | `07-vitest.log` |
| G8 | fixture-oracle + oracle suites (ai6 + ai7) | 0 | `08-oracle-summary.txt` |
| G9 | P1–P11 property suites (seeds 20261221–20261231, ≥500 runs each) | 0 | `09-properties.txt` |
| G10 | `npm run test:coverage` (istanbul; thresholds in config, none lowered) | 0 | `10-coverage/` |
| G11 | `rm -rf dist && npm run build`; stale-tsbuildinfo leg | 0; `dist/index.d.ts` present both legs | `11-build.log` |
| G12 | `grep -rn ': any\|<any>' dist --include='*.d.ts'` → 0 hits | — | `13-any-grep.txt` |
| G13 | `node scripts/check-pack.mjs` (PK12 scope: no `.py`, no `.AGENTS/`) | 0 | `14-scope-check.txt` |
| G14 | `grep -rn 'toMatchSnapshot\|toMatchInlineSnapshot' src` → 0 hits | — | `15-snapshot-grep.txt` |
| G15 | `grep -rn 'eslint-disable' src scripts` — every hit reasoned | — | `16-eslint-disable-audit.txt` |
| G16 | Five largest `src` files by raw lines (cap = ESLint counted lines ≤300, G2-gated) | — | `17-file-sizes.txt` |
| G17 | Exhaustiveness probe: add `BiteProbeEvent` variant → typecheck | fails at 4 sites; reverted → 0 | `18-exhaustiveness-probe.log` |
| G18 | `npm run check:package` (publint --strict + attw --pack + pack audit) | 0 | `19-check-package.log` |
| G19 | `npm run check:api` (api-extractor; goldens regenerated for 3 new exports, changeset `b7-api-surface`) | 0 | `20-api-extractor.log` |
| G20 | `npm run check:docs` (TypeDoc, warnings-as-errors: 757 → 0) + PK13 README-sync | 0 | `21-typedoc.log`, `22-readme-sync.log` |
| G21 | `npm pack --dry-run --json` (471 files; PK1/PK2/PK15 in `14-scope-check.txt`) | 0 | `23-pack-contents.json` |
| G22 | `npm run check:examples` | 0 | `24-examples.log` |
| G23 | `npm run test:smoke` — Node 22/24 × ai 6/7 | 0; 79/79 legs PASS | `25-smoke-matrix/` |
| G24 | `npm run test:e2e` — 13/13; ai7 leg = example `next build` in smoke matrix | 0 | `27-e2e/` |
| G25 | Contract suites 1.29.0 + 1.19.0; drift `npm view` | 0; latest = 1.29.0 pinned | `28-strands-legs.log` |
| G26 | This bundle | — | `manifest.md` |
| G27 | `npm run check:warnings` (31 codes, snapshot gate) + bite | 0; bite exit 1 | `26-warning-check.log` |
| G28 | FF-1…FF-14 sweep | all rows green | `29-ff-checklist.md` |

Freshness: no source file changed after this bundle was produced
(`git-status.txt` clean at `43352ca`).
