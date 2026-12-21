# STATE — Strands ↔ Vercel AI SDK Adapter (resume checkpoint, 2026-12-21 17:48 UTC)

Purpose: if tokens/session end, a fresh session resumes from this file alone. All detail lives in `.AGENTS/` (research/, planning/, reviews/, qa/).

## Where things stand

- Package `strands-ai-sdk-adapter@0.1.0` (MIT, ESM, Node ≥22). Repo `~/workspace/strands-ai-sdk-adapter`. Nothing on main (standing rule); nothing published to npm (user's account decision).
- Build + integration done (797 tests), independent QA kicked back (QA1 14/28 gates, QA2 DO NOT SHIP 12 blockers, QA3 README-insufficient). Architect triage: 92 findings → batches B0–B7.
- **B0–B6 complete.** B1–B5 merged on branch `fix/integration` + architect round 4 (ADR-048 `event-restamped` 31st warning code, ADR-049 macrotask cleanup grace, ADR-050 timeout = server provenance; pump-close and D21 stash-fallback fixes). Merged state: 1,090 tests, E2E 13/13, warnings 31/31 zero pending, tarball 609,946 B sha256 `9ff9d634…`.
- **B6 complete** on branch `fix/b6-docs` (off fix/integration): README rewritten (16 synced blocks), README-alone consumer proof passed (fresh Next app from README blocks only, Turbopack build, 5 oracle wire legs), E2E 14/14 (new E11b deny), tarball 611,963 B sha256 `a6316e61…`. Evidence: `.AGENTS/qa/B6-EVIDENCE.md`.
- **B7 in flight** (worktree `~/workspace/strands-ai-sdk-adapter-b7`, branch `fix/b7-gates`): clean-checkout verify reproducibility, gate bite-proofs, fixture-oracle replay on both ai majors, real-SDK fixture re-recording (QA2-D42), smoke matrix incl. Node 22 attempt, tarball audit. B6 flagged an istanbul coverage flake (99.85% vs 100% threshold on one run) — B7 owns determinism.

## Remaining steps (in order)

1. B7 handover → merge `fix/b6-docs` + `fix/b7-gates` into `fix/integration` (small; expect `scripts/check-examples.mjs` overlap — keep B6's entrypoint-test step). Full `npm run verify` + `test:e2e` + `check:package`; rebuild tarball, record sha256.
2. QA re-review against the bar: gates 28/28 from clean checkout, AC-01…35 all PASS, consumer build from README regions only, QA2 repros V1–V8 as passing regression tests, round-4's five named tests present. **User chose the token-lean finish 2026-12-21 09:49 PST:** ONE combined QA agent (gate audit + fixed-area blind probes + consumer re-run) instead of three separate QA agents; manager does the B6+B7 merge + verify herself to save agent tokens.
3. Final review: research + planning + architect consensus ("done only when everyone agrees"). Token-lean: one architect-led review checking research facts still hold + spec conformance.
4. Any criticisms → engineering fix loop (small batches), re-verify.
5. Manager final verification: production build after last change, fresh-clone check, E2E evidence bundle.
6. Handover to user: tarball + source, README quickstart, 3 examples, evidence bundle, not-verified labels (live AWS AgentCore; Node 22 if B7 couldn't obtain it; npm publish is hers). Close tracked item goal_b63e2cb3a3a3 only at delivery.

## Key facts a resuming session needs

- User's app: `ai@^6.0.289`, `@ai-sdk/react@^3.0.292` → peer range `ai: ^6.0.0 || ^7.0.0`, emit only v6∩v7 chunk subset. ai@6 rejects `finish{interrupted}` → runtime probe (ADR-032).
- Strands TS `@strands-agents/sdk@1.29.0`; AgentCore `POST /invocations` + `accept: text/event-stream` mandatory.
- TypeScript only (no Python anywhere). Agent docs in `.AGENTS/` (gitignored). Never push to main. Code rules: no nested ternaries, short modules, async/await, strict TS, ESLint-clean, Vitest.
- Manager (Viki) does not write adapter code; agents do, with evidence bundles; QA sweeps before delivery. Architect holds design authority (ADR-001…050 in `.AGENTS/planning/ARCHITECTURE.md`).
- Sandbox Node v24.22.1 only. Build under `~/workspace`, never `/tmp` (512 MB tmpfs corrupts node_modules).
