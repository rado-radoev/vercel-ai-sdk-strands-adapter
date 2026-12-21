# B8 Evidence — Architect Final-Review Follow-ups (ADR-051/052/053 + QA round-2 Minor-1)

Branch `fix/b8-final` (worktree `~/workspace/strands-ai-sdk-adapter-b8`), base `fix/integration` @ `72be50b`. Working tree clean. Scope: exactly the architect's three B8 items (`.AGENTS/reviews/ARCH-FINAL-REVIEW.md` §7) plus QA round-2 Minor-1 (`.AGENTS/qa/QA-REVIEW-ROUND2.md` §7), folded in per manager instruction. SPEC/TEST-PLAN amendments applied in `.AGENTS/planning/` (gitignored): SPEC §1.2 files array + ADR-051 budget text, §1.3 build note, §5.7 grammar-split parenthetical + interrupt-correlation paragraph (verbatim), §11.5 RC-1 both-shapes; TEST-PLAN PK1/PK2 rows.

## Commits (6)

| Hash | Item |
|---|---|
| `4ea3b75` | ADR-053: single `@public` `InferUIMessageMetadata` (duplicate `@internal` deleted; `./next` + root re-export); every entrypoint exports the types its public signatures reference (ae-forgotten-export closure, iterated to convergence over 4 api-extractor rounds); `TranslatorIntent` promoted `@beta`→`@public` (alias of public `CanonicalEvent`, referenced by a `@public` member — was `ae-incompatible-release-tags`); new `scripts/check-api-warnings.mjs` appended to `check:api`, failing on any `ae-` line or `(undocumented)` in goldens |
| `47aff2d` | ADR-051: strip script ships `.d.ts` as emitted + keeps `.d.ts.map` (JS strip + `.js.map` exclusion unchanged); `package.json` files drops `!dist/**/*.d.ts.map`; check-pack PK2 → 550,000 / 2,600,000 B + declaration-fidelity assertions |
| `9d5a533` | ADR-052: `toolCallIdOfInterruptId` + `approvalResponseForInterrupt` in `core/frontier.ts` (boundaries: agentcore cannot import strands, so the grammar helper is core); dialect correlation via the shared grammar; resume shape splits by grammar at both `frontierApprovalResponses` and AgentCore `approvalInterruptResponses`; entrypoint + mock accept both shapes (`response === true/false` or `{approved}`); F15c recorded from real SDK 1.29.0; TC-S-HOOK1…5; mock `hook-approval` scenario; E2E E15/E15b; README approvals paragraph (verbatim) |
| `5552d9a` | QA Minor-1: settled-id re-start via `tool-input-available` warns `duplicate-block-start` (ADR-040.3), matching the input-start path; TC-T07c updated; regression test pins the QA repro |
| `dd9dd42` | Goldens regen + `.changeset/b8-final-review.md` (minor) |
| `fff4b73` | ADR-051 prose assertion samples a parameterized declaration (root `index.d.ts` is re-exports + package docs, no `@param`) |
| `aec08cb` | Root exports `buildAgentCorePayload` beside its options type (exporting `BuildPayloadOptions` surfaced `ae-unresolved-link` in `check:api`); goldens regen |

## Re-review bar — evidence

| Bar item | Command | Result |
|---|---|---|
| Clean-checkout verify | `npm run clean-verify` (fresh clone of `fix/b8-final` @ `aec08cb`, `npm ci`, `npm run verify`) | **exit 0** — "clean-verify OK: fix/b8-final @ aec08cb… verify exit 0 from fresh clone" (first attempt failed at `check:api` on the `ae-unresolved-link` above; fixed in `aec08cb`, rerun green) |
| Unit + type tests | `npm test` / `npm run test:types` (inside clean-verify and worktree) | 91 files / **1,593 tests passed** (worktree run); typecheck leg green in clean-verify |
| E2E incl. hook scenario | `npm run test:e2e` | **16/16 passed** — E1–E12, E7a/b, E11, E11b, **E15 hook approval approve**, **E15b hook approval deny** (resume payload asserts `hook:beforeToolCall:tooluse_1:approval` + `"response":true/false`) |
| Goldens hygiene | `node scripts/check-api-warnings.mjs`; `grep -c "ae-\|(undocumented)" etc/*.api.md` | OK; **0** in all 8 goldens. `(undocumented)` went 404 total → 0 purely from prose restoration; no source-comment fixes were needed |
| Pack gate at new budgets | `node scripts/check-pack.mjs` | OK — tarball **449,976 B** ≤ 550,000; unpacked **2,407,459 B** ≤ 2,600,000; 624 files |
| Fidelity assertions bite-proven | see bite-proofs below | all three bites fail the gate; restored → OK |
| Examples + README sync | `npm run check:examples` | exit 0 — 16/16 PASS incl. README snippet sync (16 blocks), mock/entrypoint tests, Next build |
| Package gate | `npm run check:package` | exit 0 (publint/attw green; node10/CJS ignored per ESM-only design) |
| Lint / typecheck | `npm run lint`, `npm run typecheck` | exit 0 / exit 0 |
| Tarball | `npm pack` from HEAD `aec08cb` | `strands-ai-sdk-adapter-0.1.0.tgz`, **449,976 B**, sha256 `1a260186b8e2ecbbf98d6c46cc46b5f2d8aae9a945b151cc4b4c08f4e3b0a540` |

## Bite-proofs (ADR-051 fidelity assertions)

1. Re-strip prose (tag-only `/** @public */`) in `dist/index.d.ts` + `dist/next/route-handler.d.ts` → `FAIL ADR-051 dist/index.d.ts carries TSDoc prose`, gate exit 1. Restored → PASS.
2. Delete `dist/index.d.ts.map` → `FAIL ADR-051 entrypoint declaration maps resolve to shipped src — dist/index.d.ts.map missing`. Restored → PASS.
3. Rewrite map source to `../src/does-not-exist.ts` → `FAIL … dist/index.d.ts.map -> src/does-not-exist.ts not shipped`. Rebuilt → `check-pack OK`.

## ADR-052 test evidence

- **TC-S-HOOK1** (`src/strands/hook-approval.test.ts`): hook interrupt → `tool-approval-requested` (approvalId = hook id, tracked input `{a:5,b:3}`); `reason.input` fabrication blocked (input stays tracked; reason rides as prompt content only); held synthetic interrupted result discarded (no `tool-output-error`).
- **TC-S-HOOK2** (`src/strands-sdk/contract.test.ts`, real SDK 1.29.0 Agent + `BeforeToolCallEvent` hook): approve → resume bare `true` → tool executes exactly once → `tool-output-available` "8"; deny → bare `false` → hook cancels (`event.cancel`), zero executions, canonical `tool-output-error` (shape asserted, not the SDK's literal cancel string). Note: the raw-hook contract requires the hook to read the interrupt response and cancel on `false` — the test hook implements exactly the documented contract.
- **TC-S-HOOK3**: shape split asserted at `extractInterruptResponses` (hook → `true`/`false`, denial reason dropped; tool → `{approved, reason}`) and in the AgentCore payload leg (`response: true`).
- **TC-S-HOOK4**: `beforeModelCall`/`beforeTools` interrupts remain generic `interrupt-requested`; no approval fabrication.
- **TC-S-HOOK5** (`src/next/composed-approval.test.ts`): stateless hook-linked approval executes via `invokeTool` exactly once with history input; oracle final part `output-available`; `interruptResponses` empty (hook does not re-run statelessly).
- **F15c**: recorded via `RECORD_FIXTURES=1` harness from real SDK 1.29.0 (scripted fake Model + `BeforeToolCallEvent` interrupt); events carry `"id": "hook:beforeToolCall:tooluse_1:approval"`, canonical carries `tool-approval-requested` with that approvalId; non-recording re-record run passes (29/29 in `record-fixtures.test.ts`).

## QA round-2 Minor-1

`trackToolInputAvailable` terminal branch now emits `duplicate-block-start` ("already settled; duplicate input available dropped") instead of `event-after-terminal`. Repeat `tool-output-*` for a settled id still warns `event-after-terminal` (ADR-040.3). Regression test: `available(dup) → output(dup) → available(dup) → output(dup)` → one output kept ("first result"), warnings contain `duplicate-block-start` before `event-after-terminal`. TC-T07c (cap-tripped then available) updated to the same code for symmetry with the input-start path.

## Not verified / unchanged labels

Live AWS AgentCore (out of acceptance scope; needs the user's account), Node 22 runtime (sandbox is Node 24), npm publish (user's account). Nothing merged to main.
