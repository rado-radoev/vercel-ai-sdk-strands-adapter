# B7 Evidence — Gates, Fixtures & Evidence Hardening

Branch `fix/b7-gates` @ `43352ca` (off `fix/integration`), 2026-12-21.
Full gate outputs: `evidence/2026-12-21-43352ca/` (manifest + 29 numbered
artifacts). Every claim below names its command and output file.

## Headline results

- `npm run verify` (ADR-046.1 chain: format → lint → build → libcheck →
  typecheck → test → test:types → coverage → warnings → api → package →
  docs → smoke → examples): **exit 0** in-worktree.
- `npm run clean-verify` (fresh clone + `npm ci` + verify): **exit 0,
  twice**. Both runs at `43352ca` (earlier pair at `0c4801c` also green); the only failure
  mode found en route was the sandbox `/tmp` 512 MB tmpfs — clean-verify
  now honors `CLEAN_VERIFY_TMPDIR` and names the failing step
  (commit `fd89017`).
- Tests: **90 files, 1,579 passed, 0 skipped** (`07-vitest.log`). The two
  B7 property regressions that shipped skipped are now fixed and green.
- Smoke matrix: **79/79 legs PASS** across Node 22.14.0/24.22.1 ×
  ai 6.0.351/7.1.16 (`25-smoke-matrix/`).
- E2E: **13/13 passed** (`27-e2e/`), against the bundle tarball.
- Tarball: 389,889 B, sha256
  `cbcb27c141bb8f8cd6c9f4694b55c6ab85e266c353eefa20d74403701bb3f009`;
  pack-twice byte-identical; same sha in smoke log and E2E artifacts.

## Gate honesty (bite-proofs, all re-run for this bundle)

| Gate | Violation injected | Result | Restored |
|---|---|---|---|
| G2 lint | Probe file: nested ternary + floating promise | eslint exit 1 (`no-nested-ternary`, `no-floating-promises`) | probe deleted, exit 0 |
| G5 libcheck | `DoesNotExist` appended to `dist/index.d.ts` | check:libcheck exit 1 | rebuild → exit 0 |
| G11 build freshness | `rm -rf dist`; then stale `dist/.tsbuildinfo` + deleted `dist/index.d.ts` | both rebuilds exit 0, `dist/index.d.ts` present | — |
| G17 exhaustiveness | `BiteProbeEvent` added to `CanonicalEvent` union | typecheck exit 2, errors at chunk-emitter, accumulate (assertNever), event-guards, translator route | reverted → exit 0 |
| G27 warnings | `bite-probe-code` added to registry without snapshot update | check:warnings exit 1 | reverted → exit 0 (31 codes) |
| Build strip self-check | (historical, this batch) scanner-based strip corrupted template literals | smoke caught it (6/7 legs failed); strip rewritten parser-based with a re-parse assertion that fails the build on any unparseable output | all 155 dist JS files `node --check` clean |

Two gate defects found and fixed while proving honesty:

1. **Stale dist outputs shipped.** `tsc -b --force` does not purge
   outputs of deleted inputs; a deleted probe source left
   `dist/core/bite-probe-promise.js` in a packed tarball. Build now
   removes `dist` before emit (commit `a00928b`); file count 156 → 155.
2. **Comment strip vs release tags.** `removeComments` (pack budget)
   stripped the `@public`/`@beta` tags API Extractor enforces (92
   `ae-missing-release-tag` warnings). Build now emits with comments on;
   `scripts/strip-dist-comments.mjs` reduces JS to code and d.ts to
   release-tag-only blocks via parser comment ranges (commit `d4e9dc2`).
   Cost, recorded for Q-B7-1: shipped d.ts carries tags but no prose
   (goldens show `(undocumented)`); full prose returns if the pack
   budget rises to ≥2.2 MB unpacked.

## Coverage honesty (istanbul re-verification)

The integrator's istanbul switch (e118542) was re-verified: thresholds
in `vitest.config.ts` were **not** lowered (per-scope table in
`10-coverage/`; config diff vs integration shows scope additions only).
Spot-check: `src/agentcore/sse.ts:210` (abort-reason fallback) was
genuinely untested before B7's coverage child added its leg — the
istanbul number moved only when the test landed, confirming the
instrumentation reports real execution. All per-scope gaps closed
(compose 53.84 → 100; sse/guards/normalize-classify/legacy-wire/
accumulate/translator → 100; core 99.08; next 97.75 — statements).

## Fixture provenance (48 entries)

Manifests: `src/strands/fixtures/manifest.json` (38) +
`src/agentcore/fixtures/manifest.json` (10). Every `.meta.json` carries
`recorded` + `sdkVersion` + reviewer note; `fixtures.test.ts` asserts
manifest↔disk completeness and F01–F36 coverage.

- **SDK-recorded (27, `@strands-agents/sdk@1.29.0` fake-Model):** F01,
  F02, F03, F04, F05, F06, F07, F08, F08b, F09, F10, F10b, F12, F13,
  F14, F15, F15b, F16, F18, F19, F20, F21, F21b, F22, F23, F30, TC-S07b.
  F24 composed from the F04 recording (envelope framing added by hand,
  recorded as such in its meta). CI re-derives every recorded fixture
  from a real SDK run (`record-fixtures.test.ts`, 28 tests) and asserts
  byte-identical events; `RECORD_FIXTURES=1` regenerates.
- **Hand-authored (reason in meta):** F13b, F17, F18b, F18c
  (assembler-impossible adversarial shapes), F28 (SDK never emits
  `contentBlockIndex`), F35 (experimental checkpoint config), F36
  (custom S3 Tool), TC-T07b/c, F31–F33/F32b (legacy `lib/wire.ts`
  shapes — no SDK emits them).
- **Oracle leg (G8):** `fixture-oracle.test.ts` replays 41 canonical
  legs + 7 programmatic = **48 per ai major** through
  `readUIMessageStream({terminateOnError:true})` with chunk-schema and
  `validateUIMessages` checks; the count is asserted in-test so a
  skipped fixture fails the gate. Error legs F12/F33: exactly one
  masked `"An error occurred."`, oracle rejects.
- Divergences between TEST-PLAN premises and real SDK behavior are
  recorded in fixture metas (F09 text repeated per citationsDelta; F13
  warns `text-truncated`; F14 no `text-truncated`; F15/F15b interrupt
  shapes; F16 `run-finished` carries `tool-calls`; F19 second
  `tool-input-available` + `tool-input-reconciled`; F08 double-wrap
  keeps one level).

## Properties (G9)

P1–P11 complete, ≥500 runs each, fixed seeds 20261221–20261231
(P1 20261221, P2 20261222, P3 20261223, P4 20261224, P5 20261225,
P6 20261226, P7 20261227, P8 20261228, P9 20261229, P10 20261230,
P11 20261231). P3 includes the F24 every-byte-offset leg. Output:
`09-properties.txt`.

## Defects found and fixed in B7 (4)

1. **Wire tool-output loss (serious).** SDK `toJSON` wraps tool results
   as `{toolResult:{…}}`; `classifyToolResult` expected the bare shape,
   so every wire-form result degraded to canonical `raw` +
   `unknown-event` — the AgentCore path lost all tool outputs (the
   in-process path was unaffected, which is why contract tests passed).
   Fixed by unwrapping one level in `classifyToolResult`
   (`src/strands/classify-tool-content.ts`); regression
   `src/strands/wire-tool-result.test.ts` (4 tests, incl. F04 replay →
   `tool-output-available`, no `raw`, no `unknown-event`). Found by
   re-recording fixtures from the real SDK.
2. **SDK transport factory crash.** Missing ARN threw a raw TypeError.
   Fixed via `validateRuntimeArn`; regression
   `src/agentcore/factory-validation.test.ts` (5 tests).
3. **P8 session-id collision.** `fnv1a64Hex` hashed TextEncoder bytes;
   lone surrogates collapse to U+FFFD, so chat ids `"\uD83D"`,
   `"\uDE00"`, `"\uFFFD"` derived one AgentCore session id. Now hashes
   UTF-16 code units; regression un-skipped
   (`src/agentcore/session-id-property.test.ts`). Changeset
   `b7-property-defects` (derived ids change; pre-1.0).
4. **P1 empty-toolCallId asymmetry.** Canonical `toolCallId: ""` →
   UI part `""` → `uiMessagesToCanonical` rejected it. Inbound now
   treats only `undefined` as missing; regression un-skipped
   (`src/strands/messages.test.ts`).

## Pack audit (G21)

`23-pack-contents.json`: 471 files, tarball 389,889 B, unpacked
1,863,345 B (budgets 500 KB / 2 MB — PASS, `14-scope-check.txt`).
No `.py` files, no `.AGENTS/`, no test files, no fixtures beyond
`src` runtime code (fixtures/test-utils excluded by `files`).
`etc/warning-codes.json` snapshot gate bite-proven (above).

## Residual-flag verification

- `DEFAULT_MAX_FRAME_BYTES` @beta: present in source and in the
  regenerated API goldens (`etc/*.api.md`) after the comment-strip fix.
- Classify-path citation-warning limitation: recorded in SPEC §5.3 as a
  known limitation.
- Three exports added for TypeDoc `notExported` (`InferUIMessageMetadata`,
  `AdapterInputErrorOptions`, `StrandsWireToolCall`) — goldens
  regenerated, changeset `b7-api-surface`; no exports removed.

## Open architect questions (filed in QUESTIONS-FOR-ARCHITECT.md)

- **Q-B7-1** pack budget vs emit fidelity: interim 389,889 B /
  1,863,345 B (tag-only d.ts, no maps, `src` ships). Restore levels:
  ≥2.2 MB → declaration maps + d.ts summaries; ≥2.5 MB → full commented
  d.ts. Options: A ratify interim / B raise to 2.5 MB / C raise ~3.2 MB.
- **Q-B7-2** hook approvals (`hook:beforeToolCall:<id>:approval`) don't
  match the `^tool:` correlation, so they surface as generic
  `interrupt-requested`, never `tool-approval-request`. Correlate, or
  document as a v1 limitation?

## Not verified (explicit labels)

- **Live AWS AgentCore**: not verified (needs the user's account; local
  mock + recorded envelopes only). Per the commission, local testing
  suffices for acceptance.
- **npm publish**: not performed; tarball install is v1, publish is the
  user's decision. Package name verified free 2026-12-21.
- Node 22: **verified** locally with downloaded v22.14.0 (smoke matrix
  node22 cells, `25-smoke-matrix/node22-*.log`).
