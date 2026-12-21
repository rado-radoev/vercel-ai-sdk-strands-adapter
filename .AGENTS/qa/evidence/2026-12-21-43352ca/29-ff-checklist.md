# G28 Fitness-Function Sweep (FF-1…FF-14)

Branch `fix/b7-gates` @ `43352ca`, 2026-12-21. One row per FF with its
command/probe and the evidence file carrying the output.

| FF | Proves (per ARCHITECTURE §4 mapping) | Command / probe | Output | Result |
|---|---|---|---|---|
| FF-1 | Module boundaries hold | `npm run lint` (import-boundary rules) | `02-lint.log` | exit 0 |
| FF-2 | Bare-core import works with zero peers (PK8) | `npm run test:smoke` bare-core leg | `25-smoke-matrix/smoke-full.log` | PASS |
| FF-3 | Oracle acceptance on both ai majors | fixture-oracle + oracle suites (`readUIMessageStream({terminateOnError:true})`, ai6 + ai7) | `08-oracle-summary.txt` | exit 0; 41 canonical legs + 7 programmatic = 48/major |
| FF-4 | Exhaustiveness: new canonical variant breaks the build | Added `BiteProbeEvent` variant → `npm run typecheck` | `18-exhaustiveness-probe.log` | FAILS at 4 sites (chunk-emitter, accumulate assertNever, event-guards, translator route); reverted → exit 0 |
| FF-5 | Code-rule probes bite | Probe file with nested ternary + floating promise → `npx eslint` | `02-lint.log` (bite section) | FAILS with `no-nested-ternary` + `no-floating-promises`; probe deleted |
| FF-6 | API surface reviewed | `npm run check:api` (api-extractor, goldens vs changeset) | `20-api-extractor.log` | exit 0 |
| FF-7 | Fresh-install matrix | `npm run test:smoke` (Node 22/24 × ai 6/7) | `25-smoke-matrix/` | 79/79 legs PASS |
| FF-8 | E2E in a real browser | `npm run test:e2e` (Playwright, mock AgentCore → tarball adapter → Next.js useChat) | `27-e2e/` | 13/13 passed; screenshots + observations + mock log attached |
| FF-9 | Coverage thresholds enforced | `npm run test:coverage` (istanbul, per-scope thresholds in config) | `10-coverage/` | exit 0, no threshold errors |
| FF-10 | Warning registry complete | `npm run check:warnings` (snapshot `etc/warning-codes.json`, 31 codes) + bite (unsnapshotted code) | `26-warning-check.log` | exit 0; bite FAILS (exit 1); reverted → exit 0 |
| FF-11 | Handler security legs (TC-H18) | Included in `npm run test` | `07-vitest.log` | exit 0 (1,579 tests) |
| FF-12 | Backpressure / pull bounds (TC-T24, TC-P14, TC-H16) | Included in `npm run test` + P7 property | `07-vitest.log`, `09-properties.txt` | exit 0 |
| FF-13 | Strands contract legs + drift | Contract suites on 1.29.0 + 1.19.0; `npm view @strands-agents/sdk version` | `28-strands-legs.log` | both legs green; latest 1.x = 1.29.0 (pinned, no drift) |
| FF-14 | Tarball identity + freshness | `sha256sum` of the exact tarball installed by G23/G24; pack-twice byte-identical | `tarball.sha256` | `cbcb27c1…f009`, 389,889 B; smoke log and E2E artifacts carry the same sha |
