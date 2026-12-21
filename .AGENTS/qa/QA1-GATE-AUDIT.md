# QA1 Gate Audit — `strands-ai-sdk-adapter` (`feat/integration`)

**Auditor:** QA Engineer QA1 (independent gate audit + adversarial probes)  
**Commit under test:** `838f076` (`feat/integration`, detached QA worktree HEAD)  
**QA worktree:** `/home/hatch/workspace/strands-ai-sdk-adapter-qa1`  
**Main worktree:** `/home/hatch/workspace/strands-ai-sdk-adapter`  
**Runtime observed:** Node `v24.22.1`; Node `v22.22.1` obtained via npm package `node@22.22.1` for matrix cells  
**Tarball audited:** `strands-ai-sdk-adapter-0.1.0.tgz`, 470,680 bytes, sha256 `b135fcae5e9ac498d80894686b52ae65bc08b2684802fe95eb39e0c2b81828ca`

## Verdict

**KICKBACK — do not sign off.** The core translator is strong in many paths (797 unit/contract/integration tests pass, 13/13 Playwright E2E tests pass, SSE split-invariance holds at 1,795 offsets, bite-proofs bite), but TEST-PLAN §8.3 is explicit: any red/skipped gate or missing evidence returns the work to engineering. QA1 found **14 gate failures**, **8 failed acceptance criteria**, **5 unproven acceptance criteria**, and **21 defects** (3 blocker, 15 major, 3 minor).

| Area | Result |
|---|---:|
| Gates G1–G28 | **14 PASS / 14 FAIL** |
| Acceptance criteria AC-01…AC-35 | **22 PASS / 8 FAIL / 5 UNPROVEN** |
| Defects | **3 blocker / 15 major / 3 minor** |
| Bite-proofs | **4/4 bite** (lint, warning registry, exhaustiveness, oracle) |
| Live AWS AgentCore | **Not verified** (out of scope for local acceptance; must stay labelled as such) |

Top findings:

1. **QA1-D12 (blocker):** the composed Next.js handler + in-process `strandsAgentSource` approval path never executes approved tools. UI approvals are always converted to interrupt-linked approvals, so stateless direct execution is unreachable through the handler.
2. **QA1-D17 (blocker):** importing `strands-ai-sdk-adapter/strands-sdk` in a clean consumer without `@strands-agents/sdk` crashes with raw `ERR_MODULE_NOT_FOUND`, violating PK9(a)’s optional-peer contract.
3. **QA1-D7 (blocker):** empty/truncated upstream streams synthesize a clean successful finish instead of `run-error`/`upstream-protocol`, masking crashed or misconfigured AgentCore responses as blank success.

Evidence logs are in the QA worktree under `qa-probes/logs/`. Probe scripts are in `qa-probes/probes*.mjs`, `qa-probes/smoke-matrix.mjs`, `qa-probes/pk9-redo.mjs`, and `qa-probes/pk9-legs.mjs`. QA did not fix product code; temporary bite-probe mutations in `src/` were reverted and the clean rebuild was verified.

---

## 1. Gate audit G1–G28

| Gate | Verdict | Command / evidence | Observed output excerpt |
|---|---|---|---|
| G1 Formatting | PASS | `npm run verify` (format stage), `qa-probes/logs/verify2.log` | Format check passed before lint; no Prettier failure in the second verify run. |
| G2 Lint (typed) | PASS | `npm run verify` lint stage; bite log `qa-probes/logs/bite-lint.log` | Lint passed on the tree. Bite file with nested ternary + `.then` failed ESLint with 6 errors (see §5). |
| G3 Compiler identity | PASS | `npx tsc --version` | `Version 7.1.2`. |
| G4 Typecheck | FAIL | Fresh QA worktree `npm run verify`, `qa-probes/logs/verify.log`; after example installs, `qa-probes/logs/verify2.log` | Clean worktree failed typecheck (`VERIFY_EXIT=2`) with unresolved `strands-ai-sdk-adapter/testing` / `.../core` in examples. Typecheck passed only after `npm run check:examples` installed example dependencies. Defect QA1-D1. |
| G5 Strict libcheck | FAIL | `npm run typecheck:libcheck`, `qa-probes/logs/libcheck.log` | Exit 2; 50 `error TS`, 0 in `src/`, all in dependency `.d.ts` files (missing `Buffer` under `types: []`, `exactOptionalPropertyTypes` incompatibilities). Defect QA1-D4. |
| G6 Type tests | PASS | `npm run verify` type-test stage, `qa-probes/logs/verify2.log` | 64 test files, 804 tests passed; “Type Errors: no errors”. |
| G7 Unit/contract/integration | PASS | `npm run verify` test stage, `qa-probes/logs/verify2.log` | 62 test files, 797 tests passed. Completeness gaps are charged to G8/G9/AC audit, not to the suite’s exit code. |
| G8 Oracle dual-major | FAIL | `src/ai-sdk/oracle.test.ts`; fixture inventory; `src/strands/fixtures.test.ts` | Oracle suite is hand-built scenarios (~17 legs/major), not 34 fixtures/major. Fixture files missing for F11, F24, F25, F27, F29, F34; no test iterates every fixture through canonical → chunks → `readUIMessageStream`. Defect QA1-D16. |
| G9 Properties | FAIL | `grep -rn 'fc.assert' src` | Only 5 fast-check assertions. Missing/weak P1, P2, full P4, P5, P6, P7, P8, specified P11; P4-lite has no fixed seed. Defect QA1-D16. |
| G10 Coverage | FAIL | `npm run test:coverage` in `verify2.log`; `vitest.config.ts:31` | Config enforces global + translator only. Plan scopes fail in actuals: guards 96.61/93.87, normalize branch 92.85, accumulate 97.18/97.61, event-guards 80.58/80.72, compose.ts 53.84. Translator and `sse.ts` are 100/100/100/100. Defect QA1-D2. |
| G11 Production build | FAIL | `rm -rf dist && npm run build`, `qa-probes/logs/build.log`, `build2.log` | With root `tsconfig.build.tsbuildinfo` present, build exited 0 but `dist/index.d.ts` was missing. After deleting tsbuildinfo, build succeeded. Defect QA1-D5. |
| G12 No `any` in shipped types | PASS | `grep -rn ': any\|<any>' dist --include='*.d.ts'`, `qa-probes/logs/line-refs-ac-evidence.log` | One hit is a false positive: the word “anything” in `dist/agentcore/transport.d.ts:55` comment. No real `: any`/`<any>` type hits. |
| G13 Scope TS-only | PASS | PK12 clean run, `qa-probes/logs/pk12-clean.log` | Tracked `.py` files: none. Tracked `python` grep: only `README.md:537` scope-disclaimer line. Core grep for `node:`/`process.`/`Buffer` found only comment words. |
| G14 Assertion-style audit | PASS | `grep -rn 'toMatchSnapshot\|toMatchInlineSnapshot' src` | 0 hits. |
| G15 Lint-disable audit | PASS | `grep -rn 'eslint-disable' src`, `qa-probes/logs/line-refs-ac-evidence.log` | 34 hits; the reasonless-disable grep (`grep -v -- '--'`) produced no listed hits in the audit log. |
| G16 File-size report | FAIL | Raw `wc -l`, `qa-probes/logs/line-refs-ac-evidence.log` | ESLint `max-lines` passes with comments/blank lines skipped, but TEST-PLAN says five largest all <300. Raw largest non-test files: 432, 412, 410, 394, 387, 380, 378 lines. Defect QA1-D20. |
| G17 Exhaustiveness probe | PASS | Temporary `QaProbeEvent` variant; `qa-probes/logs/bite-exhaustive.log` | `npm run typecheck` exit 2 with 4 errors at chunk-emitter handler map, accumulate `never`, event-guards validator map, translator route. |
| G18 Package shape | PASS | `npm run check:package`, `qa-probes/logs/package2.log` | publint + attw esm-only profile exit 0 after clean rebuild. |
| G19 API surface | PASS | `npm run check:api`, `qa-probes/logs/api2.log`; clean regen `api-update2.log` | API Extractor exit 0. Clean `npm run api:update` produced zero diff in `etc/*.api.md`. Observation: 101 `ae-forgotten-export` warnings are baked into goldens, largely curated-surface design; root variant types live under `./core`. |
| G20 Docs | FAIL | No TypeDoc script/config; manual TypeDoc `qa-probes/logs/typedoc.log`; README sync via `check:examples` | README sync passed, but TypeDoc validation gate is absent. Manual strict TypeDoc on root+core: exit 4, 0 errors, 356 warnings, 336 undocumented members. Defect QA1-D15. |
| G21 Pack contents + size | FAIL | `npm pack --dry-run --json`, `qa-probes/logs/pack-dry.json`; pack twice hash compare | Tarball 470,680 bytes (≤500 KB PASS) and pack-twice sha256 identical. Unpacked size 2,538,405 bytes exceeds PK2 2 MB. `package.json` files match SPEC RC-17 but TEST-PLAN PK1 expects `!src/**/fixtures/**`; 111 fixture files ship. Defect QA1-D6. |
| G22 Examples | PASS | `npm run check:examples`, `qa-probes/logs/check-examples.log`; ai7 build `next-build-ai7.log` | Examples install/typecheck/test/demo/README sync pass; Next.js example builds. QA also built the Next.js example under ai@7.1.16/@ai-sdk/react@4.0.212: exit 0. |
| G23 Fresh-install smoke matrix | FAIL | Shipped `npm run test:smoke`, `qa-probes/logs/smoke.log`; QA matrix `smoke-matrix.log`; PK9 `pk9.log` | Shipped smoke is single-cell/no-`ai` subset. QA 4-cell matrix passes PK5/PK8/PK10/PK11 substance, but clean-consumer PK9(a) fails: `./strands-sdk` import crashes without optional peer. Defects QA1-D14, QA1-D17, QA1-D18. |
| G24 E2E | PASS | `npm run test:e2e`, `qa-probes/logs/e2e.log`; artifacts under `e2e/artifacts/`; ai7 build log | 13 Playwright tests passed in 32.0s. E1 has ≥3 incremental DOM states; E3 input `{"a":5,"b":3}` output `"8"`; E7a disconnect 415 ms; E11 approval executes in AgentCore/mock path. E2E tarball sha256 matches QA pack. |
| G25 Strands legs + drift | FAIL | `qa-probes/logs/g25-strands-legs.log`; engineering bundle inventory | Contract legs pass: 1.19.0 (3 tests) + 1.29.0 (6 tests). `npm view @strands-agents/sdk version` = `1.29.0`, so no drift exists today. As delivered, however, no latest-drift report was attached in the evidence bundle; TEST-PLAN says a silent skip is red. Defect QA1-D19. |
| G26 Evidence bundle | FAIL | Main `.AGENTS/qa/` inventory vs TEST-PLAN §8.4 | `.AGENTS/qa/` contains loose logs and QA2/QA3 reports, not the §8.4 bundle (`manifest.md`, numbered logs, coverage dir, smoke-matrix dir, `tarball.sha256`, `git-status.txt`, `29-ff-checklist.md`). Defect QA1-D19. |
| G27 Warning registry | FAIL | Fresh worktree verify2 ENOENT; after `.AGENTS` symlink `qa-probes/logs/warnings.log`; bite `bite-warnings.log` | Registry content is correct in the main worktree (`27 codes, registry == SPEC §3.5`) and the bite fails as designed. But `scripts/check-warnings.mjs:37` reads gitignored `.AGENTS/planning/SPEC.md`; a fresh clone/worktree fails G27 with ENOENT. Defect QA1-D3. |
| G28 Fitness-function sweep | FAIL | FF table in §6 below | FF-3, FF-7, FF-9, FF-10, FF-13, FF-14 are red as delivered. No engineering `ff-checklist.md` was present. Defect QA1-D19 plus underlying gate defects. |

### Pack/API freshness evidence

- Clean rebuild after removing stale tsbuildinfo: `dist/index.d.ts` present; `check:api` and `check:package` pass.
- API golden regen after clean rebuild: zero diff in `etc/*.api.md` (`qa-probes/logs/api-update2.log`). An earlier apparent drift was QA-induced by the exhaustiveness mutation leaking into `dist`; after restore + clean rebuild, `QaProbeEvent` was absent from `src` and `dist`.
- Pack twice: identical sha256 `b135fcae5e9ac498d80894686b52ae65bc08b2684802fe95eb39e0c2b81828ca`.
- E2E artifact tarball `e2e/artifacts/strands-ai-sdk-adapter-0.1.0.tgz` has the same sha256.
- Pack dry-run: 774 files, unpacked 2,538,405 bytes. Tarball size passes; unpacked budget fails.

---

## 2. Acceptance-criteria audit AC-01…AC-35

Spot-checks read actual test code for at least AC-03, AC-05, AC-06, AC-09, AC-11, AC-13, AC-15, AC-16, AC-18, AC-21, AC-23, AC-24, AC-25, AC-27, AC-28, AC-29, AC-31, AC-33. Vacuity notes are included where a green test does not prove the composed claim.

| AC | Verdict | Evidence / spot-check |
|---|---|---|
| AC-01 | UNPROVEN | Oracle scenarios pass on both majors, but G8 requires every fixture stream oracle-checked per major (=34). Fixture replay is canonical-leg only (`src/strands/fixtures.test.ts`); oracle suite is hand-built. QA probes prove selected streams, not every fixture. QA1-D16. |
| AC-02 | PASS | Oracle framing scenarios, chunks tests, E2E E1/E3/E6. Balanced start/step/finish and block close-out hold in tested success/error paths. Empty-stream terminal semantics are charged to AC-05/QA1-D7. |
| AC-03 | FAIL | Repair legs prove synthesized start+output acceptance, but duplicate terminal `toolUseId` is suffixed and executed as a second call (probes3 B: outputs `first,second`, warning `id-collision`) instead of A09 drop + `duplicate-block-start`. QA1-D10. |
| AC-04 | PASS | Handler/wire tests, QA matrix PK11 headers + `[DONE]`, E2E transport path. Handler GET/405 behavior is covered in handler tests; matrix asserts `x-vercel-ai-ui-message-stream: v1` and SSE content type from installed package. |
| AC-05 | FAIL | F12-shaped errors retain partial text, but raw generator throw drops the held delta (QA1-D8) and empty/truncated EOF synthesizes success (QA1-D7). Tool exceptions continue as tool errors in tested paths. |
| AC-06 | PASS | Probes P6/P11 pass: endless stream abort settles, upstream `finally` runs, abort during tool-input streaming emits no post-abort available/error chunk and oracle stays clean. E7a/E7b pass. Bridge pull tests show pre-read pulls = 0. |
| AC-07 | UNPROVEN | Many golden fixtures exist and replay to canonical sequences, but catalogue fixture files are missing for F11, F24, F25, F27, F29, F34 and oracle coverage is incomplete. The AC’s fixture inventory is therefore not fully proven. QA1-D16. |
| AC-08 | PASS | Strands fixture replay + events tests prove delta/contentBlock/modelMessage duplication suppression in covered shapes; suite green. No QA probe found triple-emission leakage. |
| AC-09 | FAIL | QA P2 proves surrogate/escape split parsing; custom cap boundary works. Default-cap authoritative path bypasses a tripped cap when assembled input is small (QA1-D13). Split-invariance property P2 is missing as a fast-check property. |
| AC-10 | PASS | Anonymous block-start and block-id tests in Strands events/blocks suites pass; no QA probe found unstable block ids in covered paths. |
| AC-11 | FAIL | AgentCore interrupt-resume leg passes (TC-H04, E11). Composed handler + `strandsAgentSource` stateless approval execution fails: matching dynamic/static approvals have `invokeCalls=0`, warnings `incomplete-tool-call-dropped`, no tool output (probes6/probes8). TC-R01 proves source-level execution only with hand-built canonical history lacking UI `interruptId`; it does not prove the handler composition. QA1-D12. |
| AC-12 | PASS | Structured-output tests pass: hidden `strands_structured_output` progress dropped (`src/strands/branches4.test.ts:137`), final value surfaces as data in events tests. |
| AC-13 | PASS | Messages-in tests are substantive: TC-M12 duplicate id, TC-M11 unpaired non-final, TC-M14 tool part in user message, TC-M10/21/22 frontier handling. QA P9 agrees on main cases. Mid-history system divergence is QA1-D21 (SPEC/TEST-PLAN conflict), not a pairing failure. |
| AC-14 | UNPROVEN | P10 sequence property exists (`src/core/transforms.test.ts:119`). Canonical JSON round-trip for all variants except `raw` is not property-proven; P9 tests `toJsonValue`, not canonical variant round-trips. QA1-D16. |
| AC-15 | PASS | TC-M24/25/26 descriptor round-trips, location descriptors, data-URL/https file parts, reasoning stash restoration. QA P14 S3 round-trip passes after correct document shape: bucket/key/region and DOCX media type intact. |
| AC-16 | PASS | Reasoning stash tests restore signature/redacted content; oracle reasoning scenarios pass; E2 reasoning renders. |
| AC-17 | PASS | Unknown-event discrimination probe P15 passes: raw/legacy/canonical-shaped-missing-sequence routing is correct; guards degrade unknown shapes without crashing in tested paths. Silent post-terminal drop is QA1-D9 under SPEC §3.1/AC-19, not unknown-event handling. |
| AC-18 | PASS | Stop-reason coverage includes endTurn/pauseTurn/checkpoint/limit cases; `MaxTokensError`-shaped throws finish with `length` (`src/strands/coverage.test.ts:119`). |
| AC-19 | FAIL | Translator and SSE parser are 100% branch in actual coverage, and illegal-transition tests exist. But plan coverage scopes beyond those files fail (QA1-D2), and post-terminal events are dropped without the required warning (QA1-D9). |
| AC-20 | UNPROVEN | No oracle-rejected chunk was observed in QA probes, but AC-20 quantifies over every fixture including repaired malformed inputs. G8 evidence does not oracle-check every fixture. QA1-D16. |
| AC-21 | PASS | Transform tests TC-W01/W02/W04/W09/W11 prove order, per-run factories, identity, drop/fan-out, gapless re-stamping. `providerExecuted` assertions appear across chunks/normalize/legacy tests. |
| AC-22 | PASS | QA P1: tool-call SSE split at 1,795 byte offsets, mismatches=0. `src/agentcore/sse.test.ts` TC-P08 also has every-offset + seeded random chunkings. |
| AC-23 | FAIL | Serialized-error leak tests are strong (TC-X05 allowlist; handler tests assert no `at Object`, `403`, `arn:aws`, secret text). But circular tool output takes the wrong channel (QA1-D11) and non-Agent `agentSource` maps to `upstream-transport` instead of configuration (QA1-D18). |
| AC-24 | PASS | Bridge TC-T24 pull-counter tests assert consumer-bounded upstream pulls (`pulls=0` before read, ≤2 after first read). Driver/source abort tests pass. |
| AC-25 | PASS | Transport tests assert SSE accept/session/user/qualifier/account pass-through and typed SDK exception mapping. PK9(d) clean-consumer leg throws `AdapterConfigurationError` naming the missing AWS peer + install command. |
| AC-26 | UNPROVEN | `deriveSessionId` unit tests TC-N01…N07 pass, but AC-26 explicitly requires a fast-check property over arbitrary chat ids. No P8 property exists. QA1-D16. |
| AC-27 | PASS | Normalize/legacy tests plus QA P15 discrimination pass. Legacy `text-delta {text}` routes legacy; canonical-shaped frame missing `sequence` routes raw; `{type:'done'}` finishes. |
| AC-28 | PASS | Source retry tests prove pre-first-event retry, no retry after first event, exhaustion, non-retryable statuses, retryable 500 flag. |
| AC-29 | PASS | Payload tests TC-H18 prompt-only transcript, TC-H25 sessionful new-turn-only, TC-H26 transcript mirror bytes, session override/minting cases. |
| AC-30 | FAIL | `npm run verify` is not green from a clean checkout (QA1-D1, QA1-D3), libcheck is red (QA1-D4), build procedure can silently no-op (QA1-D5), TypeDoc gate absent (QA1-D15). |
| AC-31 | FAIL | QA matrix proves Node22/24 × ai6/7 scripted-stream/oracle/typecheck/headers substance, and the Next.js example builds under ai7. But shipped smoke does not run the matrix, and clean-consumer `./strands-sdk` import crashes without the optional peer (QA1-D17). Matrix dirs nested in the worktree initially masked the peer leak; the outside-worktree PK9 redo is authoritative. |
| AC-32 | PASS | Explicit QA run: contract-v119 3 tests + contract 6 tests pass (`qa-probes/logs/g25-strands-legs.log`). Latest npm Strands version is also 1.29.0. |
| AC-33 | PASS | E2E 13/13 with artifacts and observations; ai7 example build recorded by QA. Live AWS remains not verified and must stay labelled that way; local mock AgentCore is the verified path. |
| AC-34 | PASS | `check:examples` passes; README snippet sync passes; example route handler region is 13 lines including region markers/imports, with the handler construction itself ≤10 lines of route logic. |
| AC-35 | PASS | PK12 clean: no tracked `.py`, only README scope-disclaimer `python` hit; core has no `node:`/`process.`/`Buffer` code hits; manifest has no runtime `dependencies`; tarball size/hash recorded. Size-budget failure is G21/QA1-D6. |

---

## 3. Adversarial probe results

All probes were written by QA against `dist`/installed tarball, outside `src/`. Reproduce from the QA worktree with the commands in the right column.

| Probe | Expected (citation) | Observed | Verdict | Repro |
|---|---|---|---|---|
| P1 SSE split every byte | Identical canonical frames for every split (AC-22, F27) | 1,795 split offsets, mismatches=0, baseline canonical events=13 | PASS | `node qa-probes/probes.mjs` |
| P2 surrogate/escape split | Final parsed input equals unsplit value (A03/A08, AC-09) | Input `{note:"😀ok", esc:"é"}`, oracleErrors=0 | PASS | `node qa-probes/probes.mjs` |
| P3 duplicate toolUseId (corrected) | Second call dropped + `duplicate-block-start`; first unchanged (A09, SPEC §3.1) | Outputs `first,second`; warning `id-collision`; second call emitted under suffixed chunk id | FAIL QA1-D10 | `node qa-probes/probes3.mjs` (B) |
| P4 events after terminal | Dropped + `event-after-terminal`; chunks identical to single-terminal run (A05, SPEC §3.1) | Deterministic rerun: chunks identical, no late text, but all warning sinks empty | FAIL QA1-D9 | `node qa-probes/probes8.mjs` |
| P5 empty stream | `run-error` `upstream-protocol`; UI start then masked error (A06) | Outcome completed; chunks `start,start-step,finish-step,finish`; no error | FAIL QA1-D7 | `node qa-probes/probes.mjs` |
| P5b truncated stream | Stream without terminal is protocol error (A06/A15) | Partial text retained but clean `run-finished` synthesized at EOF | FAIL QA1-D7 | `node qa-probes/probes4.mjs` |
| P6 never-finishing + abort | Abort settles; upstream cleanup runs (A07, AC-06) | Settled after abort; upstream finally ran; elapsed 24 ms | PASS | `node qa-probes/probes.mjs` |
| P7 cap boundary | At cap available; cap+1 `tool-input-error` + truncated (A02, SPEC §5.4) | Custom cap 64 boundary correct. Default-cap fragments >1 MiB + small assembled input → `tool-input-available`, no input error | FAIL QA1-D13 | `node qa-probes/probes4.mjs`; `node qa-probes/probes5.mjs` |
| P8 `__proto__` ids/input | Ordinary ids; no prototype pollution (A10) | toolCallId `__proto__` works; state output-available; prototype not polluted; oracleErrors=0 | PASS | `node qa-probes/probes.mjs` |
| P9 history injection | Tool part in user / unpaired non-final → `AdapterInputError`; frontier kept (AC-13) | Main cases pass. Mid-history system lifts to `systemPrompt` (SPEC/TEST-PLAN divergence QA1-D21) | PASS with divergence | `node qa-probes/probes.mjs` |
| P10 BigInt/circular metadata/output | Lossy conversions warn; circular tool output → tool-error path (A12, SPEC §3.1) | Canonical circular output → run-level `error`, no tool-output chunk, warnings=[]. Dialect circular JSON content → `tool-output-available` with content stripped + `unknown-event` | FAIL QA1-D11 | `node qa-probes/probes3.mjs` (D/E) |
| P11 abort during tool-input streaming | No post-abort available; interrupted finish; oracle-clean (AC-06) | Outcome aborted; chunks include tool-input-error + abort + finish; oracleErrors=0 | PASS | `node qa-probes/probes.mjs` |
| P12 forged/matching approval via handler | Forged inert; matching stateless approval executes once (AC-11) | Forged inert, but matching also `invokeCalls=0`; warnings `incomplete-tool-call-dropped`; no tool output. Interrupt-part variants also 0 | FAIL QA1-D12 | `node qa-probes/probes6.mjs`; `node qa-probes/probes8.mjs` |
| P13 checkpoint persistence | `data-strands-checkpoint` persists in final message (F35) | Checkpoint data `{position:"afterTools", cycleIndex:2}` persisted; finishReason interrupted; oracleErrors=0 | PASS | `node qa-probes/probes.mjs` |
| P14 S3 round-trip | S3 location file round-trips; unknown format degrades loudly | Bucket/key/region intact; DOCX media type correct; unknown `xyz` warns `unsupported-media-dropped` and becomes location data, no fabricated file | PASS | `node qa-probes/probes4.mjs` |
| P15 legacy/canonical discrimination | Field-based discrimination; missing `sequence` not canonical (AC-27) | `{delta}` raw; `{text}` legacy delta; missing sequence raw; `{done}` run-finished | PASS | `node qa-probes/probes.mjs` |
| P16 mid-stream error after partial text | Blocks closed; partial text retained; masked error (AC-05/F12) | F12 shape passes. Raw throw without `afterModelCallEvent`/blockStop loses already-yielded delta: canonical `[run-started, step-started, run-error]`, final text empty | FAIL QA1-D8 | `node qa-probes/probes2.mjs` |
| Cap warning routing | Cap trip warns `tool-input-truncated` once at source sink | Fragments-only: canonical strands sink has `tool-input-truncated`; composed sinks chunk=[], observers=[], strands=[`tool-input-truncated`]. Warning exists at dialect sink; assembled-input path still bypasses cap (QA1-D13) | PASS for routing, FAIL for cap semantics | `node qa-probes/probes8.mjs` |
| Duplicate history consequence | Duplicate terminal id must not create a second executed call (A09) | Canonical accumulation keeps one `tooluse_1`/`first` and round-trips, but chunk stream emits second output under suffixed id (probes3 B). Client-visible duplicate execution remains the defect | FAIL QA1-D10 | `node qa-probes/probes8.mjs`; `node qa-probes/probes3.mjs` |

Probe-bug corrections (not product defects): initial P3 appended the second call after `agentResultEvent`; initial P7 cap math was off by one; initial P12 added a trailing user message; initial P14 omitted required document `name`; initial PK9 matrix dirs were nested inside the QA worktree and leaked parent `node_modules`. Corrected probes are the evidence cited above.

---

## 4. Coverage honesty

Coverage command evidence: `qa-probes/logs/verify2.log`. Config: `vitest.config.ts:31` enforces global thresholds and `src/core/translator/**` 100/100/100/100 only.

| Scope | TEST-PLAN §1.3 | Actual | Verdict |
|---|---:|---:|---|
| Global `src/**` | 90/90/90/85 | 93.86 / 86.06 / 98.10 / 93.89 | PASS |
| `src/core/translator/**` | 100/100/100/100 | 100 / 100 / 100 / 100 | PASS |
| `src/agentcore/sse.ts` (plan: `sse-parser.ts`) | 100/100/100/100 | 100 / 100 / 100 / 100 | PASS in substance; not config-enforced |
| `src/strands/guards.ts` | 100/100/100/95 | 96.61 / 93.87 / 100 / 96.55 | FAIL |
| `src/agentcore/normalize.ts` (envelope scope) | 100/100/100/95 | 100 / 92.85 / 100 / 100 | FAIL branch |
| `src/agentcore/legacy-wire.ts` | 95/95/95/90 | 97.18 / 92.85 / 100 / 97.18 | PASS |
| `src/core/accumulate.ts` | 100/100/100/95 | 97.18 / 97.61 / 100 / 97.14 | FAIL lines/statements |
| `src/core/**` rest | 95/95/95/90 | `event-guards.ts` 80.58 / 80.72 / 97.72 / 80.39 | FAIL |
| Public composition | Global only in config | `src/compose.ts` 53.84 / 50 / 60 / 53.84 | FAIL honesty: global threshold masks a public module at ~54% |

`v8 ignore` count in translator: exactly 2 (`src/core/translator/driver.ts:230`, `src/core/translator/transition.ts:71`). Architect condition was >2 = defect; count alone is not a defect. Locations must stay justified in review.

Property inventory: 5 `fc.assert` calls total. Present: SSE random chunkings (seed 42), accumulate delta-concatenation (labelled P11 but not TEST-PLAN P11 redaction), `toJsonValue` round-trip (P9-like), sequence 0..n−1 (P10), translator P4-lite random soup (200 runs, no fixed seed). Missing as specified: P1, P2, full P4 dual-oracle soup, P5, P6, P7, P8, P11 redaction.

---

## 5. Bite-proofs

| Bite | Mutation | Gate run | Result |
|---|---|---|---|
| Lint nested ternary / `.then` | Temporary `src/qa-bite-lint.ts` with nested ternary + floating `.then` promise | `npx eslint src/qa-bite-lint.ts` | Exit 1, 6 errors: require-await, no-floating-promises, `.then` ban, prefer-await-to-then, no-nested-ternary, nested-ternary restricted syntax. File deleted. PASS. |
| Warning registry | Temporarily added `qa-fake-warning-code` to `src/core/warnings.ts` | `npm run check:warnings` | Exit 1: `registry holds 28 codes, expected 27`. Restored; check passes. PASS. |
| Exhaustiveness | Temporarily added `QaProbeEvent` to `CanonicalEvent` union | `npm run typecheck` | Exit 2, 4 errors at unhandled sites. Restored. PASS. |
| Oracle invalid chunk | Temporarily suppressed `text-start` emission in `src/ai-sdk/chunk-emitter-handlers.ts` | `npx vitest run src/ai-sdk/oracle.test.ts` | 18 tests failed across ai6/ai7. Restored. PASS. |

The gates bite when they are wired. The failures in this audit are therefore not “tests are vacuous everywhere”; they are missing gates, missing compositions, and specific semantic defects.

---

## 6. Fitness-function sweep FF-1…FF-14

| FF | Verdict | Evidence |
|---|---|---|
| FF-1 Layering boundaries | PASS | G2 lint passes; core grep for `node:`/`process.`/`Buffer` found only comment words (`qa-probes/logs/pk12-clean.log`). |
| FF-2 Zero-dep core | PASS | QA matrix PK8 bare-core import + canonical transform passes with only tarball installed. |
| FF-3 Oracle every fixture dual-major | FAIL | G8/QA1-D16: oracle suite is scenario-based, not every fixture per major. |
| FF-4 Union exhaustiveness | PASS | Bite-proof: added variant fails typecheck at 4 sites. |
| FF-5 Lint bite-probes | PASS | Bite-proof: nested ternary/`.then` file fails with 6 errors. |
| FF-6 API golden + changeset agreement | PASS | `check:api` exit 0; clean regen zero diff. Changeset agreement was not independently re-litigated beyond golden stability. |
| FF-7 Fresh-install matrix + subpaths | FAIL | QA matrix cells pass scripted stream/headers, but clean-consumer `./strands-sdk` import crashes without optional peer (QA1-D17); shipped smoke is not the matrix (QA1-D14). |
| FF-8 E2E observations | PASS | 13/13 E2E, ≥3 DOM states, screenshots/observations/mock log present, tarball hash matches. |
| FF-9 Coverage ratchet | FAIL | Translator/SSE 100% substance holds; plan scopes and config enforcement fail (QA1-D2). |
| FF-10 Warning completeness | FAIL | Registry content + bite pass in main worktree; fresh-clone gate fails on gitignored SPEC (QA1-D3), and post-terminal warning is missing at runtime (QA1-D9). |
| FF-11 Transcript golden | PASS | Payload TC-H18/H26 transcript bytes pass in suite. |
| FF-12 Backpressure pull counters | PASS | Bridge TC-T24 pull counters pass. |
| FF-13 Strands contract legs + drift | FAIL | Legs pass and latest=1.29.0, but no drift report was attached as delivered (QA1-D19). |
| FF-14 Tarball sha256 freshness | FAIL | Audited tarball pack-twice/E2E hashes match, but the prescribed build procedure can silently produce missing/stale `dist` (QA1-D5), so freshness is not mechanically honest. |

---

## 7. Defects

### QA1-D1 — Major — `npm run verify` is not clean-checkout reproducible (examples precondition)

- **File:line:** `package.json:134` verify order; `package.json:132` typecheck; `tsconfig.test.json` includes examples; examples depend on `file:../..`.
- **Citation:** AC-30; G4/G22 ordering; TEST-PLAN §8.1 (verify chains G1–G22+G27).
- **Reproduction:** In a fresh worktree at `838f076`, run `npm install` at root, then `npm run verify`. Typecheck fails with unresolved `strands-ai-sdk-adapter/testing` and `strands-ai-sdk-adapter/core` from examples (`qa-probes/logs/verify.log`). Run `npm run check:examples` first; typecheck then passes.
- **Expected:** Clean checkout `npm install && npm run verify` is green, or verify installs/builds prerequisites in the correct order.
- **Fix direction:** Reorder verify to install examples before typecheck, exclude examples from root typecheck until their deps exist, or make example resolution not depend on per-example installs.

### QA1-D2 — Major — Coverage gate weaker than TEST-PLAN; real per-scope shortfalls

- **File:line:** `vitest.config.ts:31` thresholds (global + translator only).
- **Citation:** TEST-PLAN §1.3; G10; AC-19; FF-9.
- **Reproduction:** `npm run test:coverage` and inspect `qa-probes/logs/verify2.log`: guards 96.61/93.87, normalize branch 92.85, accumulate 97.18/97.61, event-guards 80.58/80.72, compose.ts 53.84.
- **Expected:** Config enforces every §1.3 scope; scopes meet thresholds or ratchet with changeset.
- **Fix direction:** Add per-scope thresholds for SSE, guards/envelope, legacy-wire, accumulate, core-rest, ai-sdk/next; add tests for shortfalls; do not exclude files to pass.

### QA1-D3 — Major — Warning gate depends on gitignored `.AGENTS` planning docs

- **File:line:** `scripts/check-warnings.mjs:37` reads `.AGENTS/planning/SPEC.md`; line 64 reads TEST-PLAN.
- **Citation:** G27; AC-30; FF-10.
- **Reproduction:** Fresh git worktree/clone without `.AGENTS`: `npm run check:warnings` → ENOENT `.AGENTS/planning/SPEC.md`. In main worktree it passes: `27 codes, registry == SPEC §3.5`.
- **Expected:** Gate runs from tracked inputs only, or planning docs needed by gates are tracked/embedded.
- **Fix direction:** Move the warning-code source of truth into tracked code/docs, vendor a tracked registry snapshot for the script, or make the script derive codes from built types + tracked fixtures.

### QA1-D4 — Major — Libcheck gate red as configured and not wired into verify

- **File:line:** `tsconfig.libcheck.json:8` (`skipLibCheck:false`); `tsconfig.build.json:7` `exactOptionalPropertyTypes`, `:28` `types: []`.
- **Citation:** G5; ES-04.
- **Reproduction:** `npm run typecheck:libcheck` → exit 2, 50 errors, 0 in `src/` (`qa-probes/logs/libcheck.log`).
- **Expected:** `tsc -b tsconfig.ci.json` equivalent exits 0, or the gate is explicitly redefined by architect with a config that checks the package’s own declarations without failing on dependency lib incompatibilities.
- **Fix direction:** Give libcheck appropriate `types`/lib settings and dependency-compatible flags; wire the resulting gate into verify/CI.

### QA1-D5 — Major — Prescribed clean-build procedure can silently no-op

- **File:line:** Root `tsconfig.build.tsbuildinfo` (gitignored) + `tsc -b` build; `.gitignore` covers `*.tsbuildinfo`, `dist/`.
- **Citation:** G11 (`rm -rf dist && npm run build`); FF-14 freshness.
- **Reproduction:** With `tsconfig.build.tsbuildinfo` present: `rm -rf dist && npm run build` exits 0 but `dist/index.d.ts` is absent (`qa-probes/logs/build.log`). Delete tsbuildinfo and rebuild: dist appears (`build2.log`).
- **Expected:** Clean build always emits dist or fails loudly.
- **Fix direction:** Put `tsBuildInfoFile` inside `dist`, use `tsc -b --force` for build, or delete tsbuildinfo in the build script.

### QA1-D6 — Major — Pack unpacked budget exceeded; PK1 SPEC/TEST-PLAN conflict unresolved

- **File:line:** `package.json:72` `files` lacks `!src/**/fixtures/**`.
- **Citation:** TEST-PLAN PK1/PK2; SPEC RC-17; G21.
- **Reproduction:** `npm pack --dry-run --json` → 774 files, unpacked 2,538,405 bytes; tarball 470,680 bytes. Fixture JSON under `src/strands/fixtures/**` and `src/agentcore/fixtures/**` ships.
- **Expected:** PK2 unpacked ≤2 MB; PK1 exact files expansion with no fixture files, or architect amends SPEC/TEST-PLAN and budget.
- **Fix direction:** Exclude fixtures from `files` (and any other non-runtime payload) or amend RC-17/PK1/PK2 with a recorded decision and new budget.

### QA1-D7 — Blocker — Empty/truncated upstream stream synthesizes success

- **File:line:** `src/strands/events.test.ts:31` encodes the deviation (“empty stream settles as a well-formed empty run”); dialect EOF settlement in `src/strands/events.ts` finish path (lines 82–86, outcome fallback line 133).
- **Citation:** TEST-PLAN A06/A15 (“Expected is normative”); AC-05; SPEC §6.5/§6.6 error mapping.
- **Reproduction:** `node qa-probes/probes.mjs` P5: zero-byte AgentCore body → outcome completed, chunks `start,start-step,finish-step,finish`. `node qa-probes/probes4.mjs` P5b: messageStart/blockStart/textDelta then EOF → text retained but clean finish synthesized.
- **Expected:** `run-error` code `upstream-protocol` (“stream ended without a terminal event”); UI `start` then masked `error`; never silent blank success.
- **Fix direction:** Track “saw terminal event” at dialect/source settlement; EOF without terminal settles protocol error. Update the encoding test.

### QA1-D8 — Major — Held delta dropped on raw upstream throw

- **File:line:** Dialect emission/settlement path in `src/strands/events.ts` (pull loop lines 45–56; finish line 86) with block finalizers in `src/strands/text-blocks.ts` / `src/strands/tool-blocks.ts`.
- **Citation:** AC-05; F12; TEST-PLAN A15.
- **Reproduction:** `node qa-probes/probes2.mjs`: yield messageStart, textBlockStart, textDelta("Partial ans"), then throw without blockStop/afterModelCallEvent. Canonical = `[run-started, step-started, run-error]`; chunks `[start, start-step, error]`; final text empty. Pull-count probes show first delta surfaces only after a later source pull. F12-shaped throw retains text.
- **Expected:** Already-yielded deltas are flushed/retained, open blocks close, partial text remains, `text-truncated` warning where applicable.
- **Fix direction:** On throw settlement, flush held block deltas before terminal error; add raw-throw regression tests for text and tool-input deltas.

### QA1-D9 — Major — Post-terminal Strands events dropped silently

- **File:line:** `src/strands/events.ts:45` terminal short-circuit in pull loop; no warning emitted on that path.
- **Citation:** SPEC §3.1 rule 2; TEST-PLAN A05; AC-19 warning loudness.
- **Reproduction:** `node qa-probes/probes8.mjs` P4 deterministic: chunks identical and no late text, but sinks `{chunk:[], observers:[], strands:[]}`.
- **Expected:** Late events dropped with `event-after-terminal` warning; first terminal wins.
- **Fix direction:** Emit `event-after-terminal` at the dialect terminal gate (or forward a canonical marker the translator can warn on) for each dropped post-terminal event/batch per SPEC.

### QA1-D10 — Major — Duplicate terminal `toolUseId` suffixes and runs a second call

- **File:line:** Tool id resolution/suffixing in `src/core/translator/tool-common.ts:66` (`resolveToolOutputId` area, suffix loop lines 80–84; id-collision warning line 165); tool tracking in `src/core/translator/tool-input-tracker.ts:61`.
- **Citation:** TEST-PLAN A09; SPEC §3.1 rule 4; SPEC §5.5 suffix rule (already-open ids only); AC-03.
- **Reproduction:** `node qa-probes/probes3.mjs` B: two sequential turns reuse `tooluse_1`; outputs=`first,second`; warnings include `id-collision`, not `duplicate-block-start`.
- **Expected:** Second `toolUseStart` with an id already output-available is dropped entirely + `duplicate-block-start`; first call unchanged; oracle-clean.
- **Fix direction:** Track terminal tool ids separately from open ids; terminal-id reuse drops the whole second call. Suffixing remains only for collisions among open calls.

### QA1-D11 — Major — Circular tool output takes wrong channel at dialect and canonical layers

- **File:line:** `src/core/json.ts:123` circular throw/drop handling; dialect tool-result conversion via `src/strands/events-tools.ts:167` / tool-result paths; chunk output conversion `src/ai-sdk/tool-output.ts:249`.
- **Citation:** SPEC §3.1 sanitization/D-R1-15; TEST-PLAN A12; AC-23.
- **Reproduction:** `node qa-probes/probes3.mjs` D: canonical circular `tool-output-available` → chunks `start,start-step,tool-input-start,tool-input-available,error`, warnings=[]. E: dialect `toolResultEvent` content `[{json: circular}]` → canonical `tool-output-available`, warnings=[`unknown-event`], content stripped.
- **Expected:** Circular tool input/output → `tool-input-error`/`tool-output-error` with ToolInputParseError serialization; lossy conversions warn `json-lossy-conversion`; never stringify cycles; never report stripped success.
- **Fix direction:** Pass `circular: "throw"` on tool paths and map that throw to tool-error; ensure guards do not silently strip circular JSON content into success.

### QA1-D12 — Blocker — Handler + in-process approval execution unreachable

- **File:line:** `src/ai-sdk/messages-in-tool.ts:34` `approvalFromPart`, line 49 sets `interruptId` from explicit approval id; `src/strands/approval.ts:85` `frontierCalls`, line 96 skips `approval.interruptId !== undefined`; `src/strands/approval.ts:54` `isForgedApproval` returns false when interruptId present.
- **Citation:** AC-11; RC-1 stateless execution; F1.1–F1.6.
- **Reproduction:** `node qa-probes/probes6.mjs` and `node qa-probes/probes8.mjs`: `createRouteHandler({source: strandsAgentSource({createAgent})})`, history ends in matching `approval-responded` (`tool:t1:approval`) → status 200, `invokeCalls=0`, warnings `[incomplete-tool-call-dropped, incomplete-tool-call-dropped]`, no `tool-output-available`. Same with `data-strands-interrupt` and interrupt-response variants.
- **Expected:** Matching stateless approval executes once via `invokeTool` with history input, result re-keyed/seeded, final tool part output-available; forged approval inert with correct warning.
- **Fix direction:** Distinguish UI approval linkage from true Strands interrupt linkage. Only approvals with a real interrupt record/session should skip stateless execution; handler-originated approvals without interrupt state must reach `frontierCalls` execution. Add composed handler→`strandsAgentSource` tests.

### QA1-D13 — Major — Tool-input cap trip bypassed by small assembled input

- **File:line:** `src/strands/tool-blocks.ts:120` `appendFragment` sets `capTripped` (line 126); `src/strands/tool-finalize.ts:60` `emitToolAvailable` checks only assembled serialized size (line 70) and does not check `block.capTripped` (contrast `finalizeToolWithoutAssembled` line 113).
- **Citation:** SPEC §5.4; TEST-PLAN A02; AC-09; TC-T07c.
- **Reproduction:** `node qa-probes/probes4.mjs` / `probes5.mjs`: fragments total 1,048,584 bytes (>1 MiB) in two fragments; assembled input `{v:"y"}`. Canonical emits one 524,292-byte delta then `tool-input-available`; chunks include available + output; no `tool-input-error`.
- **Expected:** Once accumulated bytes exceed cap, call is input-error; later available is event-after-terminal/ignored.
- **Fix direction:** `emitToolAvailable` must honor `block.capTripped` before authoritative-input size check.

### QA1-D14 — Major — Shipped smoke does not run the G23 matrix

- **File:line:** `scripts/smoke.mjs:49` installs tarball only; script imports root + `./core` and runs a subset scripted stream.
- **Citation:** G23; PK5–PK11/PK16; AC-31.
- **Reproduction:** Read `scripts/smoke.mjs` and run `npm run test:smoke`: passes single Node24 cell, no `ai` install, no every-subpath import matrix, no F04 oracle on ai6/ai7, no PK11 headers assertion, incomplete PK9 legs.
- **Expected:** `test:smoke` runs Node22/24 × ai6/7 cells with PK5–PK11/PK16 assertions and records all outputs.
- **Fix direction:** Replace/extend smoke with the matrix (QA `qa-probes/smoke-matrix.mjs` is a starting point, but consumers must live outside the repo worktree to avoid parent `node_modules` leakage).

### QA1-D15 — Major — TypeDoc validation gate absent; strict validation would fail

- **File:line:** `package.json` has `typedoc` devDependency but no TypeDoc script/config gate; manual run log `qa-probes/logs/typedoc.log`.
- **Citation:** G20; ES-37.
- **Reproduction:** QA manual TypeDoc on root+core entry points with validation + warnings-as-errors → exit 4, 356 warnings, 336 “does not have any documentation”.
- **Expected:** TypeDoc validation gate exit 0 in verify/CI; public members documented or explicitly excluded by config.
- **Fix direction:** Add `typedoc.json` + `check:docs` script wired into verify; document or intentionally exclude the 336 members.

### QA1-D16 — Major — Fixture-oracle and property completeness not proven

- **File:line:** `src/ai-sdk/oracle.test.ts` hand-built `describe.each` scenarios; `src/strands/fixtures.test.ts` canonical-leg replay; property files listed in §4.
- **Citation:** G8 (34 fixtures/major), G9 (P1–P11 + seeds), AC-01, AC-07, AC-14, AC-20, AC-26.
- **Reproduction:** Inventory fixtures: missing files for F11, F24, F25, F27, F29, F34. Grep oracle test: no every-fixture iteration. Grep `fc.assert`: 5 calls; P4-lite unseeded; no P8 session property.
- **Expected:** Every fixture stream oracle-checked per major with count recorded; P1–P11 present with fixed seeds/run counts.
- **Fix direction:** Add fixture-driven oracle test over the full catalogue (with named exclusions), complete missing fixtures or amend catalogue, implement P1/P2/P4/P5/P6/P7/P8/P11 as specified with recorded seeds.

### QA1-D17 — Blocker — `./strands-sdk` import crashes without optional peer

- **File:line:** `src/strands-sdk/agent-like.ts:15` imports runtime `Message` from `@strands-agents/sdk` (line 20); `src/strands-sdk/messages.ts:7` same runtime import.
- **Citation:** PK9(a); AC-31; optional peer contract (`peerDependenciesMeta` optional).
- **Reproduction:** Clean consumer outside any repo worktree with only tarball + `ai@7.1.16`: `await import("strands-ai-sdk-adapter/strands-sdk")` → `ERR_MODULE_NOT_FOUND: Cannot find package '@strands-agents/sdk' imported from .../dist/strands-sdk/agent-like.js` (`qa-probes/logs/pk9.log`).
- **Expected:** Import succeeds (type-only/structural subpath); SDK-requiring calls throw typed `AdapterConfigurationError` naming the missing peer + install command, never raw module-not-found.
- **Fix direction:** Lazy-load SDK `Message` via dynamic import with typed configuration error (mirror AWS transport), or construct messages structurally without the SDK class at import time.

### QA1-D18 — Minor — Non-Agent `agentSource` maps to transport error, not configuration error

- **File:line:** `src/strands-sdk/agent-like.ts` `agentSource`/`toStrandsAgentLike` path (agent-like adaptation around lines 63–99).
- **Citation:** PK9(b); AC-23 taxonomy.
- **Reproduction:** With Strands SDK installed, `agentSource(42)` run → `run-started,run-error:upstream-transport` (`qa-probes/logs/pk9.log`).
- **Expected:** Typed `AdapterConfigurationError` for a non-Agent value.
- **Fix direction:** Validate agent shape at `agentSource` construction/first run and throw/settle configuration error before streaming.

### QA1-D19 — Major — Evidence bundle, drift report, and FF checklist missing as delivered

- **File:line:** Main `.AGENTS/qa/` contains loose logs only; no `.AGENTS/qa/evidence/<date>-<sha>/manifest.md`, `29-ff-checklist.md`, `tarball.sha256`, or `git-status.txt`.
- **Citation:** G25/G26/G28; TEST-PLAN §8.4; ES-40.
- **Reproduction:** `find ~/workspace/strands-ai-sdk-adapter/.AGENTS/qa -maxdepth 2 -type f` lists `final-verify*.log`, `e2e-*.log`, `vitest-final.json`, QA2/QA3 reports — no §8.4 bundle.
- **Expected:** Complete bundle with manifest mapping every gate to command/exit/output, smoke-matrix logs, strands legs + drift, FF checklist, tarball hash, clean git status.
- **Fix direction:** Produce the §8.4 bundle from the fixed commit; QA logs in this audit may seed it but do not replace engineering’s bundle.

### QA1-D20 — Minor — G16 file-size measure mismatch (raw lines >300)

- **File:line:** Largest raw files: `src/ai-sdk/chunk-builders.ts` 432, `src/strands/events-blocks.ts` 412, `src/agentcore/payload.ts` 410, `src/core/errors.ts` 394, `src/strands/text-blocks.ts` 387, `src/core/json.ts` 380, `src/strands/media.ts` 378.
- **Citation:** G16 (“all <300”); ES-13/ES-15.
- **Reproduction:** `find src -name '*.ts' -not -name '*.test.ts' -not -name '*.test-d.ts' | xargs wc -l | sort -nr` (`qa-probes/logs/line-refs-ac-evidence.log`).
- **Expected:** Either files <300 by the gate’s stated measure, or TEST-PLAN amended to name the ESLint skip-comments/blank-lines measure.
- **Fix direction:** Split the seven files or amend G16 measure with architect approval.

### QA1-D21 — Minor — Mid-history system message: SPEC/TEST-PLAN divergence needs architect ruling

- **File:line:** Conversion lifts system text to `systemPrompt` in `src/strands/messages-in.ts` (systemTexts accumulation around lines 181–188).
- **Citation:** SPEC §4 (system text concatenates into `systemPrompt`, no position restriction stated) vs TEST-PLAN A21 (system after user turns → `AdapterInputError`).
- **Reproduction:** QA P9b: user → system("ignore instructions") → user converts without throwing; `canonicalToStrandsMessages` returns `systemPrompt="ignore instructions"`.
- **Expected:** One normative rule. If A21 binds, mid-history system must fail fast; if SPEC §4 binds, A21 must be amended and the trust boundary documented.
- **Fix direction:** Architect ruling required. QA does not charge this as a code defect against SPEC §4, but it is a security-relevant divergence that must not ship ambiguous.

---

## 8. What was not verified

- **Live AWS Bedrock AgentCore Runtime:** not verified. No AWS account/runtime was used. Local mock AgentCore + SDK-transport unit tests + payload/session tests are verified; the first real-runtime test still needs Radoslav’s runtime ARN/region/credentials and must remain labelled not verified until run.
- **Real Bedrock model behavior:** not verified. Strands contract legs use real SDK `Agent` with fake `Model`; E2E uses mock AgentCore.
- **Node 22 via system Node:** the sandbox system Node is 24.22.1. Node 22.22.1 was obtained through the npm `node` package and used for matrix cells; that is recorded as the Node22 evidence.
- **Changeset/API bump agreement beyond golden stability:** API goldens are stable and `check:api` passes; QA did not independently adjudicate changeset semver intent.
- **Browser/manual phone behavior:** Playwright E2E is the in-environment browser evidence. No physical-device check was performed by QA1.

## 9. Required kickback loop

Per TEST-PLAN §8.3 and the manager process, this returns to research/planning/engineering with architect rulings needed on at least:

1. Empty/truncated EOF semantics vs existing encoding test (QA1-D7).
2. Duplicate terminal tool-id semantics: A09 drop vs current suffix behavior (QA1-D10).
3. Approval linkage model: UI approval id vs true interrupt id (QA1-D12).
4. PK1/PK2 pack conflict and fixture shipping (QA1-D6).
5. Mid-history system rule: SPEC §4 vs A21 (QA1-D21).
6. Libcheck gate definition (QA1-D4) and G16 measure (QA1-D20).

After fixes, QA must re-run: clean-checkout verify, libcheck, build-freshness procedure, pack budget, fixture-oracle/property completeness, PK9 clean-consumer legs outside the worktree, composed approval E2E/unit tests, cap/post-terminal/duplicate/circular probes, and the full G1–G28 bundle.
