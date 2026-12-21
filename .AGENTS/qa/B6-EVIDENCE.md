# B6 Evidence — Examples & Docs (Fix Engineer F6)

Branch `fix/b6-docs` (worktree `~/workspace/strands-ai-sdk-adapter-b6`), based on
`fix/integration`. 10 commits. Working tree clean.

Tarball: `e2e/artifacts/strands-ai-sdk-adapter-0.1.0.tgz`, 611,963 bytes,
sha256 `a6316e619470beb07e7bed805dc760b97f2fdb79787d04166ba19461d4062816`
(rebuilt after final changes; supersedes integration's `9ff9d634…`).

## Findings closed

| Finding | Fix | Proof |
|---|---|---|
| QA2-D12 entrypoint malformed `toolResultEvent` + double-encode | `turn.ts`: yields `{data: event}` objects, `{type:"toolResultEvent", result}`; denied text = shared constant (no period) | `turn.test.ts` 7/7: dialect-guard frame shapes, single-encoded (`typeof data === "object"`), `strictEnvelopes` canonical legs → `tool-output-available` / `tool-output-denied`, zero `double-encoded-payload` warnings |
| QA2-D29 entrypoint leg (system prompt) | ADR-044.4: agent-configured `systemPrompt` wins; payload prompt only when agent has none | turn.test.ts precedence leg (both directions) |
| QA2-D31 example leg | `maxDuration = 300` on the example route | route region in README; Next build green |
| QA2-D32 citation state leak | `citationTransform()` returns `{create}` factory; numbering map per run. `RouteHandlerOptions.transforms` widened to accept factories (the option type was the gap; `composeTransforms` already resolved per run) | citations.test.ts per-run isolation (two runs → both number 1); handler.test.ts factory-per-run regression (create called twice, state resets); API goldens regen'd |
| QA2-D50 example parts | Redaction: reasoning blocks buffered/redacted, flush before terminal events, bounded email quantifiers. Mock: 10 MB body cap → 413, `/__log` full-payload note | redact.test.ts 8/8 (split reasoning email, flush-before-`run-error`, adversarial-input <1s); mock server.test.ts 14/14 (413 leg, denied-text exact-match leg) |
| QA3-F1 install 404 | README Install: pre-release tarball path + "registry publish pending"; per-path peer table | README §Install |
| QA3-F2 transport fragment | Full transport file as one region (imports included) + env-var table | README-alone proof below (4 TS errors → 0) |
| QA3-F3 page hook-only | Full renderer regions (MessageParts + ToolCard: approval shape `part.approval.id`, explicit `step-start` branch, `file` parts) + full page in collapsible | README-alone proof; E2E E11/E11b render through it |
| QA3-F4 `.js` imports break Next build | Extensionless imports + Bundler resolution in in-process/contract tsconfigs; root NodeNext test tsconfig excludes both (typechecked by check:examples) | README-alone proof: `next build` (Turbopack) green with in-process route dropped in verbatim |
| QA3-F5 scripted-model unseen | Full listing in collapsible, region-synced | README §In-process |
| QA3-F6 AgentCore+transforms unshown | `route-agentcore.ts` region in contract section | README §Contract layer |
| QA3-F7 onError discoverability | Usage logger + quickstart route wire `onError` with cause chain; README documents no-default-logging as design | Dead-URL probe: wire masked, server log `[agent] upstream-transport: AgentCore HTTP invocation failed. (cause: TypeError: fetch failed <- AggregateError: <- Error: connect ECONNREFUSED ::1:9999 <- …)` |
| QA3-F8 module-scope throw → bare 500 | Lazy source construction in route; config failure → JSON 500 | Probes: `AGENTCORE_MODE=bogus` → `500 {"error":"Agent source is not configured: Unknown AGENTCORE_MODE \"bogus\"; …"}`; `sdk` without ARN → `500 {"error":"… AGENTCORE_MODE=sdk requires AGENTCORE_RUNTIME_ARN to be set."}` |
| QA3-F9 bogus mode → silent HTTP | Transport throws on unknown mode | Same probe as F8 |
| QA3-F10 AWS SDK install unstated | Install table + quickstart SDK-mode note: `npm install @aws-sdk/client-bedrock-agentcore` | README §Install, §Quickstart |
| QA3-F11 ESM-only | Rejected in triage (documented design); README states ESM/Node ≥22 | — |
| QA3-F12 line-count framing | README states real counts: route 70, transport 57, page 136, renderer 161 | `wc -l` on the four files |
| B5 factory migration docs | In-process + contract routes use `agentSource(createAgent)`; README migration note (bare instance removed, throws with hint) | in-process demo OK; README §In-process |
| Work-item 6 docs | 31-code warnings table (incl. `event-restamped`), timeout = server provenance (fixed reason `"The run exceeded its time limit."`), `system-prompt-overridden`, `ParseChatRequestOptions.onWarning`, `DEFAULT_MAX_FRAME_BYTES` (10,000,000, @beta) | README §§Error/Warnings/API overview |

## Gates (all run in the b6 worktree, 2026-12-21)

| Gate | Command | Result |
|---|---|---|
| Verify chain | `npm run verify` | exit 0 — format, lint, typecheck, 1091 tests, type tests, coverage, build, check:warnings (31 codes), check:api, smoke, check:examples 12/12 PASS |
| E2E | `npm run test:e2e` | exit 0 — **14/14** (E1–E12 + E7a/b + new E11b deny leg asserting `data-state="output-denied"`) |
| README sync | `node scripts/check-readme.mjs` | OK — 16 TypeScript blocks match their examples |
| Entrypoint tests | `npm run test:entrypoint` (in check:examples) | 7/7 |
| Mock tests | `npm test` in examples/mock-agentcore | 14/14 |
| Contract tests | `npm test` in examples/custom-contract-layer | 11/11; demo OK |
| In-process demo | `npm run demo` | tool output `8`, final text `The answer is 8.`, demo OK |

Note: one verify run failed `test:coverage` with translator at 99.85% and a
second run measured 100% — nondeterministic istanbul hit-dropping, the flake
integration flagged for B7 ("istanbul coverage switch — re-verify"). Not a B6
regression (B6 touches no translator code); final verify run is green. B7
should treat coverage determinism as in-scope.

Also fixed en route: TC-H09 flake — the no-leak assertion `not.toContain("403")`
failed when the random UUID messageId contained "403" (~0.7%/run). Pinned
`generateId` in that test.

## README-alone proof (the QA3 bar)

Method: extracted the 8 quickstart/in-process code blocks **from README.md
itself** (not from examples/) into a fresh Next.js app at
`/tmp/b6-readme-proof/app` (route, transport, page, both components,
in-process route + agent + scripted-model placed literally), installed the
B6 tarball, `tsc --noEmit` clean, `next build` clean (both routes dynamic).
Then, against the mock AgentCore, five wire legs through the AI SDK's
`readUIMessageStream` oracle:

```
1 text: "Hello from the mock agent."
2 approval state: approval-requested approval id: tool:tooluse_1:approval
3 approved state: output-available output: "8" text: "The answer is 8."
4 denied state: output-denied
5 in-process state: output-available output: "8" text: "The answer is 8."
PROOF OK
```

No examples/ folder was opened to build this app; every file came from the
README. (Deny-leg text concatenation in the raw oracle output is a seed
artifact of reusing one seed message for both legs; the in-browser E11b
asserts the real useChat behavior.)

## SPEC / TEST-PLAN amendments (main repo `.AGENTS/planning/`, gitignored)

- SPEC §11.1: mode validation, `AGENTCORE_URL`, lazy JSON-500 route,
  `maxDuration`, onError logging, renderer part coverage.
- SPEC §11.2: mock body cap, `/__log` payload note, denied-text constant.
- SPEC §11.3: `agentSource(createAgent)`; extensionless/Bundler note +
  root-tsconfig exclusion.
- SPEC §11.4: citation factory form, reasoning redaction,
  flush-before-terminal, onError observer, `route-agentcore.ts`.
- SPEC §11.5: denied-text constant, ADR-044.4 prompt precedence,
  abort-between-executions, `turn.ts` + entrypoint unit tests.
- TEST-PLAN: E11b row; PK13 region-coverage list + README-alone bar;
  risk note updated (entrypoint unit tests in check:examples).

## Flags for parent / B7

1. **Coverage flake** (above): istanbul nondeterminism on the translator
   100% scope. B7 gates work should address determinism; B6's final verify
   is green but the flake can recur.
2. **`scripts/check-examples.mjs` gained one step** (`test agentcore-entrypoint`).
   B7 owns scripts/* per triage; the step is required by B6's mandated
   entrypoint regression tests — B7 should keep it.
3. **Entrypoint abort wiring:** `bedrock-agentcore@0.6.0`'s RequestContext
   exposes no disconnect signal (verified in installed types). `streamTurn`
   accepts an optional signal (checked between executions, forwarded as
   `cancelSignal`); under the current runtime, disconnect arrives as
   generator `return()` at a yield point, which stops further executions.
   Documented in `turn.ts` and SPEC §11.5.
4. **Denied text in examples is a literal**, not an import:
   `DENIED_TOOL_RESULT_TEXT` is not exported from the `./strands` subpath
   surface. Comments in entrypoint + mock name the constant it must match.
   If the architect wants it public, that's a small API addition for B7/QA
   to rule on — not required for correctness.
5. **Not verified:** live AWS AgentCore (out of scope, needs the user's
   account); Node 22 runtime (sandbox is Node 24 only); npm publish (user's
   account). First real-runtime test at handover: run
   `examples/nextjs-agentcore` with `AGENTCORE_MODE=sdk` against the
   deployed reference entrypoint and confirm the approval approve/deny legs
   against real Strands frames.
