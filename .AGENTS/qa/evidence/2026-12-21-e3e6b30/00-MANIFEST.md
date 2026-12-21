# Evidence bundle — handover commit e3e6b30 (fix/integration), 2026-12-21

Package: strands-ai-sdk-adapter@0.1.0 · tarball 449,976 B · sha256 1a260186b8e2ecbbf98d6c46cc46b5f2d8aae9a945b151cc4b4c08f4e3b0a540

## Final verification (manager-run on merged tree, 2026-12-21)
- `npm run clean-verify` (fresh clone + npm ci + full verify): exit 0 → 01-clean-verify.log
- `npm run test:e2e`: 16/16 passed → 02-e2e.log, 03-e2e-observations.json
- `npm run check:package` (publint + attw): exit 0
- Tests: 91 files / 1,593 passed (B8 clean-checkout count; merged clean-verify green)

## Review consensus
- QA round 2 (`.AGENTS/qa/QA-REVIEW-ROUND2.md`): SHIP — gates 28/28 clean checkout, AC-01…35 35/35, QA2 V1–V8 re-probed fixed, README-only consumer build on ai@6
- Architect final review (`.AGENTS/reviews/ARCH-FINAL-REVIEW.md`): HOLD→B8 (ADR-051/052/053); B8 completed against the stated bar → SHIP
- QA minor-1 (warning label) fixed in B8 commit 5552d9a

## Verified matrix
Node 22.14.0 + 24.22.1 × ai 6.0.351 + 7.1.16 — smoke 79/79 legs (B7, re-verified in clean-verify chain)

## Not verified (user's calls)
- Live AWS AgentCore/Bedrock call (needs her account; first real-runtime test documented in README)
- npm publish (name verified free 2026-12-21; tarball is v1 distribution)
