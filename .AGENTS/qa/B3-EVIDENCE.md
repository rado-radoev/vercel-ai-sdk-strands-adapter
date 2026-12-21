# B3 Evidence Bundle — AI-SDK Edge (Fix Engineer F3)

- Branch: `fix/b3-aisdk` in worktree `~/workspace/strands-ai-sdk-adapter-b3`
- Base: `fix/b0-foundations` @ `c320a03`
- Date: 2026-12-21
- Governing doc: `.AGENTS/reviews/ARCH-QA-TRIAGE.md` §3 B3; ADR-038/041/044

## Commits (11, oldest → newest)

| Hash | Fix | Findings |
|---|---|---|
| `baf9db1` | Frontier via `core/frontier`; trailing user turns repair instead of 400; mid-history system → `AdapterInputError`; leading systems concatenate `"\n\n"` | QA2-D18, QA1-D21, ADR-038.9, ADR-044.1 |
| `1daef98` | Approval linkage only from recorded interrupt ids; emitter + `canonicalToUIMessages` persist `data-strands-interrupt` linkage parts; denied-without-approval renders `output-error` | ADR-038.1, QA1-D12, QA2-D20 |
| `c4e4787` | Descriptor string wrap; circular tool input/output → tool-error channel (`circular:"throw"`), never stripped success | QA2-D19, QA1-D11 |
| `6d04bb9` | Inbound file/source drop+warn on missing fields (no fabricated defaults); `onWarning` threaded through every inbound `toJsonValue` + `sanitizeMetadata`; additive `ParseChatRequestOptions.onWarning` | QA2-D20, QA2-D24 |
| `0e784b2` | `start` always emitted (synthesized + flushed before content/terminals); prototype-safe dispatch/usage/extra; `tool-calls` downgrade → `"other"`; per-variant `Extract<UIMessageChunk>` builders | ADR-041.4, QA2-D11, QA2-D16, QA2-D44, QA2-D48, QA3-D1 edge |
| `76b3e70` | Emitter-synthesized starts warn `repair-synthesized-start`; unknown intents drop before framing synthesis; canonical client-tool leg | QA2-D47 (edge legs) |
| `ab5dc80` | Changeset + API golden regen (diff = additive `onWarning` + line-number churn only) | — |
| `2fbdae2` | Prettier formatting | — |
| `45571a3` | Lint complexity/params/void-expression compliance | — |
| `6caaf38` | `next/handler.test.ts`: TC-H09 `[start, error]` expectations; TC-H04 fixtures carry linkage parts | ADR-041.4, ADR-038.1 (test-only) |
| `8c449bc` | `etc/warning-codes.json`: retire `repair-synthesized-start` pending entry (first emit sites wired) | QA2-D47 |
| `5bd935e` | Revert example lockfile churn from worktree installs | — |

## Gates (all run in the B3 worktree, final state)

| Gate | Command | Result |
|---|---|---|
| Format | `npm run format:check` | exit 0 — all files Prettier-clean |
| Lint | `npm run lint` | exit 0 — 0 errors (14 initial errors fixed: complexity, max-params, void-expression, unsafe-any, unnecessary assertion, max-lines) |
| Typecheck | `npm run typecheck` | exit 0 (after installing example deps in the fresh worktree; root tsconfig includes `examples/**`) |
| Unit/integration | `npm test` | exit 0 — **875 passed, 67 files** |
| Type tests | `npm run test:types` | exit 0 — 882 passed, no type errors |
| Coverage | `npm run test:coverage` | exit 0 — thresholds met |
| Build | `npm run build` | exit 0 |
| Warnings | `npm run check:warnings` | exit 0 — 30 codes, registry == snapshot; pending: `system-prompt-overridden:B4`, `step-id-mismatch:B1` |
| API | `npm run check:api` | exit 0 — all 8 entry points |
| Smoke | `npm run test:smoke` | exit 0 — tarball installs/imports/runs/typechecks in clean consumer |
| Examples | `npm run check:examples` | exit 0 — 11/11 PASS (build, 4 typechecks, mock tests, Next build, contract tests+demo, README sync) |

### Dual-major oracle legs (explicit)

`npx vitest run src/ai-sdk/oracle.test.ts` → **40 passed**. The suite
runs `describe.each` over ai v7.1.16 and ai v6.0.351 (`ai-v6`
alias), asserting `readUIMessageStream` final messages on both
majors. New B3 oracle legs green on both majors: TC-H09
`[start, error]` framing and the ADR-038.1 linkage round-trip
(approval-responded history preserves `interruptId` through
`uiMessagesToCanonical`).

### Test counts

- Baseline (B0 base, `src/ai-sdk`): 166 tests, 8 files.
- B3 final (`src/ai-sdk`): **214 tests, 10 files** (new
  `tool-output.test.ts` +15, `messages-in-parts.test.ts` +10, plus
  additions in messages-in/out, chunks, oracle, edges, branches).
- Full suite: 875 passed (67 files); no test deleted without a
  rewritten equivalent (TC-M11 rewritten to the ADR-038 frontier
  definition; TC-H09 expectations updated to `[start, …, error]`).

## Regression tests added (named, per triage B3 list)

- Frontier with trailing user turn repairs on submit (QA2-D18) —
  `messages-in.test.ts`; frontier kept on continuation.
- Linkage round-trip both directions — `oracle.test.ts`
  (ADR-038.1), `messages-out.test.ts`, `messages-in.test.ts`
  (no-explicit-id never links; mismatched toolCallId doesn't link).
- Prototype finishReason (`__proto__`/`constructor`/`toString` →
  `"other"`) and `__proto__` intent dispatch — `chunks.test.ts`.
- Client tool runs: genuine start → `providerExecuted:false` →
  `output-available` — `chunks.test.ts`; ADR-041 emitter legs
  (repair start unresolved, resolution at available).
- Held-delta flush before error terminal (QA3-D1 edge) —
  `chunks.test.ts`.
- Descriptor string wrap + circular paths — `tool-output.test.ts`,
  `chunks.test.ts`.
- Inbound drop+warn + lossy warnings — `messages-in-parts.test.ts`.
- Synthesized-start warnings (QA2-D47) — `chunks.test.ts`.

## SPEC / TEST-PLAN amendments (edited in main repo `.AGENTS/planning/`, gitignored)

- SPEC §4.1: descriptor string-wrap + file-descriptor exactness +
  circular-throw note; ADR-038.1 linkage paragraph; QA2-D20/D24
  drop+warn sentences.
- SPEC §4.2: linkage part emission; denied-without-approval
  `output-error` rendering.
- SPEC §4.3: frontier bullets replaced with ADR-038.9 definition
  (last assistant containing tool calls); 27→30 code registry.
- SPEC §4.4: system paragraph replaced with triage §5 verbatim
  (leading block only, `"\n\n"` concat, later system →
  `AdapterInputError`, server `systemPrompt` precedence +
  `system-prompt-overridden`).
- SPEC §5.6: descriptor mapping gains string wrap; framing bullet
  gains triage §5 verbatim (start always emitted; repair start
  unresolved `providerExecuted`, resolution at available).
- TEST-PLAN: TC-H09/TC-H10 shape `[start, …, error]`; TC-M11 scoped
  to outside-frontier; TC-M22 frontier wording + QA2-D18 note.
  A21 unchanged (already ADR-044-aligned).
- Not touched (other batches own): SPEC §3.5/§5.4/§5.7/§6.5/§7.2/
  §8/§10.5.

## Scope notes / sequencing flags (no architect questions; no ruling found impossible)

1. **B1 dependency — repair-path oracle leg.** The canonical
   delta-without-start repair path (QA2 V2: repair start resolves
   `providerExecuted:false` for client tools) lives in the core
   tracker (B1). B3 pinned the emitter-intent legs (unresolved
   repair start omits `providerExecuted`; available resolves it)
   and the genuine-start client-tool leg. The end-to-end repair
   oracle test must land with/after B1's tracker fix; it fails on
   the B0 base by design (tracker locks `providerExecuted:true` at
   repair start).
2. **B4 coordination.** `system-prompt-overridden` emit site stays
   B4's (server `systemPrompt` precedence); B3 implemented only
   the inbound leading-block rule + `AdapterInputError`. B3 edited
   `src/next/handler.test.ts` expectations/fixtures only (TC-H09
   framing, TC-H04 linkage parts) — B4's D50 work in the same file
   should rebase over `6caaf38` cleanly.
3. **B2 coordination.** Denied text is the literal
   `"Tool execution denied by user"` in `messages-out-parts.ts`
   (matches strands `tool-result.ts`); when B2 exports the shared
   `DENIED_TOOL_RESULT_TEXT` constant, swap the literal for the
   import. Strands-side system lift is B2's; B3's inbound
   concatenation leg is verified via
   `canonicalToStrandsMessages(...).systemPrompt`.
4. **`stash.ts` / `turn.ts` reviewed, no change.** `stash.ts` uses
   fixed-key reads only (no prototype surface). `turn.ts`
   classification is unaffected by the frontier change;
   frontier-with-trailing-user on submit is handled by messages-in
   drop+warn; execution semantics are B5's.
5. **D45 not swept in B3.** The `| undefined` option-field sweep
   is B1's batch item; B3's new `ParseChatRequestOptions.onWarning`
   already follows the `| undefined` form. No lint gate fails on
   the remaining fields in ai-sdk options.
6. **D47 B3 legs complete.** Emitter-synthesized starts warn;
   warning messages in ai-sdk files embed only correlation ids
   (allowed); no URLs. `step-id-mismatch` remains B1-pending;
   `system-prompt-overridden` remains B4-pending.
7. **API goldens.** Regenerated in-worktree for the ai-sdk + root
   entries (needed for `check:api` green); triage's post-merge
   regen will subsume them. Diff verified: exactly the additive
   `onWarning` option plus `ae-forgotten-export` line-number churn.
8. **No new warning codes** added by B3; all codes used pre-exist
   in the 30-code registry.
