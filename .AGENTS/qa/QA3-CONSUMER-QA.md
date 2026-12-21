# QA3 — Consumer Experience QA

Tester role: QA3 (consumer experience). Method: fresh Next.js app outside the
repo, tarball install, README treated as the only docs until a step forced
looking elsewhere (each such moment logged as friction). Stack per brief:
`ai@6.0.351`, `@ai-sdk/react@3.0.354`, Next.js 16.5.3, React 19.3.1,
Node v24.22.1. Adapter: `strands-ai-sdk-adapter-0.1.0.tgz` built from
`feat/integration` (`npm run build && npm pack`, 473 KB).

Consumer workspace: `/home/hatch/workspace/strands-adapter-consumer-qa/`
(app in `consumer-app/`, logs in `logs/`, screenshots in `screenshots/`).
Scaffold: hand-scaffolded minimal Next 16 App Router app (recorded choice;
`create-next-app` not used — hand scaffold mirrors its output: `app/layout.tsx`,
`tsconfig.json`, `next.config.mjs`, `next-env.d.ts`).

## Consumer verdict

**A competent Next.js dev succeeds — but only with the `examples/` folder
open next to the README. The README alone is not sufficient.** The adapter
core behaved strongly once wired (8/9 browser scenarios pass; contract layer
and in-process paths work), and TypeScript errors guide well. The gaps are
documentation completeness (incomplete transport/page snippets, an import
style that breaks the Next build) and two real defects in error paths
(dropped text delta, stripped error detail). Friction: 12 items (1 high,
6 medium, 5 low/info). Defects: 2 (both medium).

## Task 1 — Fresh consumer build from the README

Install: `npm install next@16.5.3 react@19.3.1 react-dom@19.3.1 ai@6.0.351
@ai-sdk/react@3.0.354 ../strands-ai-sdk-adapter-0.1.0.tgz` — clean, no peer
warnings (`logs/consumer-install.log`). First friction before that: the
README's own install command fails (QA3-F1).

README-only attempt 1: route pasted verbatim from the quickstart; transport
file containing only the README's snippet. Result: 4 TypeScript errors —
`Cannot find name 'CanonicalEventSource'`, `'sdkTransport'`,
`'httpTransport'`, `'agentCoreSource'` (`logs/readme-only-attempt1-tsc.log`).
Resolution required opening `examples/nextjs-agentcore/lib/transport.ts`
(48 lines) and copying it. After that: `tsc --noEmit` clean, `next build`
clean (route `ƒ /api/agent`).

Line counts (consumer-written wiring, initial AgentCore app):
route 11 lines verbatim (7 non-blank) — the "~10 lines" route claim holds;
transport 48 lines (copied from example); page 73 lines (hook from README +
rendering written by me). Total consumer wiring ≈ 132 lines. The route is
genuinely tiny; the transport file is the real consumer code and the README
does not contain it.

Page rendering: README gives the `useChat` hook and prose ("render
`message.parts` as usual"). I had to determine the approval shape
(`part.approval.id`) from the `ai` types — TypeScript accepted the guess
immediately, so this cost minutes, not hours — and parts include
`step-start`, which the README's render list does not mention (a naive
renderer prints it raw; see screenshots).

## Task 2 — Browser scenarios against the mock

Mock started from `examples/mock-agentcore` (`npm start`, `/ping` Healthy).
Consumer app production build served on :3100. Playwright 1.66.1 (installed
in the QA workspace), script `qa-browser.mjs`, results
`logs/browser-results.json` + `logs/browser-run2.log`.

| Scenario | Result | Observation |
| --- | --- | --- |
| Text streaming | PASS | 6 distinct DOM text states observed (`Hello` → `Hello from the mock agent.`) — truly incremental |
| Multi-turn | PASS | 2 user + 2 assistant messages after second send |
| Regenerate | PASS | Assistant count stays 2 (last replaced), text re-streamed |
| Tool call + result | PASS | `dynamic-tool` state `output-available`, input `{a:5,b:3}`, output `"8"`, final "The answer is 8." |
| Approval → approve | PASS | `approval-requested` UI with buttons; after approve, tool executes, "The answer is 8." |
| Approval → deny | PASS | After deny, "Understood — I will not run the calculator." |
| Stop/abort (slow) | PASS | Partial text `Streaming slowly: 1` retained, status returned to `ready`, stream halted |
| Mid-stream error | **FAIL (QA3-D1)** | Masked banner "An error occurred." correct, but partial text is `Partial` — the second delta `ans` never arrives |
| Pre-stream error | PASS | Error banner "An error occurred.", status `error` |

Screenshots: `screenshots/01-text-streaming.png` … `10-pre-stream-error.png`
(01 text, 02 multi-turn, 03 regenerate, 04 tool, 05 approval-requested,
06 approval-approved, 07 approval-denied, 08 abort, 09 mid-stream-error,
10 pre-stream-error).

Note on my first run: two failures were my script's selector bug (grabbed the
user message's text part). Fixed and re-run; only the mid-stream-error
failure above is real, and it is confirmed at the wire level (QA3-D1).

## Task 3 — Contract-layer consumer test

Wrote a consumer transform + observer following the README contract section
(`mapEvents` uppercase text-delta transform; usage observer) in
`consumer-app/lib/contract.ts` (20 lines), wired via
`transforms: [uppercaseTransform()], observers: usageObserver()` on the
AgentCore route. Typecheck clean first try; the types guided the shape.
Result: wire deltas `HELLO / FROM / THE / MOCK / AGENT / .`
(`logs/contract-uppercase.sse`), browser renders
`HELLO FROM THE MOCK AGENT.` (`screenshots/11-contract-uppercase.png`),
server log shows `[consumer-qa] run finished usage={"inputTokens":10,
"outputTokens":5,"totalTokens":15}` and `onFinish status=completed`.

Friction: the README's contract-route snippet is shaped around
`strandsAgentSource` (in-process). An AgentCore consumer must infer that
`transforms`/`observers` attach to the same `createRouteHandler` options —
true, and the option types confirm it, but the README never shows the
AgentCore + transforms combination (QA3-F6).

## Task 4 — In-process Strands consumer test

Installed `@strands-agents/sdk@1.29.0` + `zod`, copied `agent.ts` +
`scripted-model.ts` from the example (the README shows `agent.ts` importing
`./scripted-model.js` but never shows that 135-line file — QA3-F5), and
wrote `app/api/inprocess/route.ts` from the README snippet.

First build **failed**: `Module not found: Can't resolve './agent.js'`
(`logs/consumer-build-inprocess.log`). `tsc` passes; Next/Turbopack does
not resolve the NodeNext-style `.js` specifier. Changing `./agent.js` →
`./agent` and `./scripted-model.js` → `./scripted-model` fixed the build
(QA3-F4 — the README says "drop this POST into a Next.js route", but the
literal copy breaks).

After the fix: tool round-trip verified on the wire
(`logs/inprocess.sse`: `tool-input-start/delta×2/available`,
`tool-output-available` `"8"`, text `The answer is 8.`) and in the browser
(`screenshots/12-inprocess-tool.png`, tool state `output-available`).

## Task 5 — API ergonomics audit

Misconfigurations tried (server log + client UI recorded for each):

1. **Bad payloads** — excellent. Invalid JSON → `400
   {"error":{"code":"invalid-input","message":"Request body is not valid
   JSON.","issues":["invalid JSON body"]}}`; missing/wrong-typed `messages`
   → `400 … "messages must be a non-empty array"` (`logs/bad-payload.log`).
2. **Dead mock URL** (`AGENTCORE_URL=http://localhost:9999`) — client sees
   masked `An error occurred.` (by design), but the **server log says
   nothing** by default: no adapter error line at all
   (`logs/dead-mock-url.log`, `screenshots/13-dead-mock-url.png`). Adding an
   `onError` observer (not shown in the README's observer example) yields
   `code=upstream-transport message=AgentCore HTTP invocation failed.
   cause=undefined` — no URL, no `ECONNREFUSED`, no status. The underlying
   fetch error is stripped before observers see it (QA3-D2).
3. **SDK mode without ARN** (`AGENTCORE_MODE=sdk`, no
   `AGENTCORE_RUNTIME_ARN`) — server log is clear (`Error: AGENTCORE_MODE=sdk
   requires AGENTCORE_RUNTIME_ARN to be set.`, from the example transport),
   but because `createAgentSource()` runs at module scope, the route returns
   a bare `500` with an empty body and the client's `error.message` is
   empty: the UI shows status `error` with a blank banner
   (`logs/sdk-no-arn.log`, `screenshots/14-sdk-no-arn.png`) (QA3-F8).
   With a fake ARN and `@aws-sdk/client-bedrock-agentcore` **not installed**
   (the quickstart never tells the consumer to install it — QA3-F10), the
   result is the same masked error with a silent server log.
4. **Bogus mode** (`AGENTCORE_MODE=bogus`) — silently falls back to HTTP
   transport and works against the mock (`logs/bogus-mode.log`). A typo'd
   mode in production would silently talk HTTP to localhost (QA3-F9).

TypeScript DX: intentional misuse produces precise, guiding errors
(`Property 'source' is missing…`, `Type 'number' is not assignable to type
'CanonicalEventSource'`, `Type 'number' is not assignable to type
'CanonicalEvent | readonly CanonicalEvent[]'` — `logs/misuse-tsc.log`).
All 8 subpaths import cleanly at runtime in the consumer (root 34 exports,
core 42, strands 12, agentcore 10, ai-sdk 7, next 2, strands-sdk 3, testing
23 — `logs/subpath-imports.log`). ESM-only: `require()` fails with
`ERR_PACKAGE_PATH_NOT_EXPORTED` (documented behavior; Next/Turbopack builds
fine — QA3-F11, info).

## Task 6 — README accuracy audit

- `npm install strands-ai-sdk-adapter` → **404** (package unpublished;
  `logs/npm-view.log`). True today, false as written for an external reader.
- Quickstart route snippet: accurate and complete. Transport snippet:
  incomplete (QA3-F2). Page snippet: hook only (QA3-F3). In-process
  snippet: `.js` imports break Next builds (QA3-F4); `scripted-model`
  unseen (QA3-F5).
- "Try it without an AWS account" commands: verified equivalent flow works
  (mock on :8080 + app on :3100 in my run; the example's own
  `npm run typecheck` and entrypoint typecheck pass —
  `logs/example-nextjs-typecheck.log`).
- API overview table vs actual exports: every named root export exists
  (`agentCoreSource`, `createRouteHandler`, both transports,
  `translateStrandsStream`, `toStrandsInput`, converters —
  `logs/api-overview-check.log`); subpath contents match the table.
- "27 event variants": verified — the `CanonicalEvent` union has exactly 27.
- Compatibility table: `ai ^6` + `@ai-sdk/react ^3` verified end-to-end by
  this QA; Node ≥22, Next 16 verified. `ai ^7` not exercised by QA3.
  `interruptedFinishReason` probing claim not independently verified by QA3.
- Error semantics prose: masking verified (client never sees `boom`);
  "full detail is available to observers" is **not** accurate for transport
  failures (QA3-D2). Abort-as-outcome verified (Task 2). Stateless approvals
  verified both ways (Task 2).
- Security notes: consistent with observed behavior (masked errors, session
  derivation not independently audited by QA3).
- Development commands (`verify`, `check:examples`, `test:e2e` E1–E12):
  scripts exist; e2e spec contains E1–E12 (13 tests incl. E7a/E7b). Note
  E6 asserts only `Partial`, which is why QA3-D1 shipped (see defect).

## Friction log

- **QA3-F1 (high)** — README install command 404s: package not on npm.
  Consumer's first command fails. (Expected pre-publish, but the README
  presents it as live; tarball path works.)
- **QA3-F2 (medium)** — Quickstart transport snippet is a fragment: 4 TS
  errors verbatim; consumer must copy the 48-line example file. Env vars
  (`AGENTCORE_URL`, `MOCK_AGENTCORE_URL`, `AWS_REGION`) appear only in
  example comments, not in the quickstart.
- **QA3-F3 (medium)** — Page snippet is hook-only. Approval shape
  (`part.approval.id`, `addToolApprovalResponse({id, approved})`) not shown;
  `step-start` parts arrive in `message.parts` but are absent from the
  README's render list, so a naive renderer prints them raw.
- **QA3-F4 (medium)** — In-process README snippet uses `./agent.js` /
  `./scripted-model.js`; `tsc` passes but `next build` fails
  (`Can't resolve './agent.js'`). "Drop this into a Next.js route" is not
  literally true.
- **QA3-F5 (low)** — `scripted-model.ts` (135 lines) is imported by the
  shown `agent.ts` but never shown; consumer must fetch it from the example.
- **QA3-F6 (low)** — Contract-layer route snippet is in-process-shaped;
  AgentCore + transforms combination never shown (types rescue it).
- **QA3-F7 (medium)** — Error observability discoverability: README's
  observer example shows `onEvent`/`onFinish` only; `onError` (the hook
  that receives failures) is never shown, and by default the server logs
  nothing on transport failure.
- **QA3-F8 (medium)** — Module-scope `createAgentSource()` throw (missing
  ARN) → bare 500, empty body, empty client `error.message`: silent UI
  failure. Server log is clear; client is mute.
- **QA3-F9 (low)** — Example transport: unknown `AGENTCORE_MODE` silently
  means HTTP. Typo `sdk`→`skd` would silently target localhost.
- **QA3-F10 (medium)** — SDK mode needs
  `@aws-sdk/client-bedrock-agentcore`; quickstart never says to install it
  (only the peer list at the top and the example's package.json imply it).
  Missing package + fake ARN is indistinguishable from any other masked
  failure server-side (compounds QA3-D2).
- **QA3-F11 (info)** — ESM-only: `require()` → `ERR_PACKAGE_PATH_NOT_EXPORTED`.
  Documented; Next builds fine.
- **QA3-F12 (low)** — Framing: route is 11 lines, but total consumer wiring
  is ~132 lines (transport + page). "One route handler" undersells the
  transport file the consumer must own.

## Defects

- **QA3-D1 (medium) — Last text delta before an error terminal is dropped.**
  Mock emits `textDelta("Partial ")` then `textDelta("ans")` then an SSE
  `error` frame (`logs/mock-mid-stream.sse`). The adapter emits only
  `text-delta "Partial "` then `text-end` + `error` (`logs/mid-stream-error.sse`);
  the UI shows `Partial`. Reproduced at the canonical layer without HTTP:
  `strandsEventsToCanonical` over the same events with a throwing generator
  yields `text-delta "Partial "` then `text-end`, `run-error` — `ans` lost
  (`logs/delta-drop-canonical.log`); with a normal block stop both deltas
  arrive (`logs/delta-normal-canonical.log`). Pattern: the translator emits
  text deltas with a one-event lag (holds the latest delta until the next
  event), and the held delta is not flushed on the error terminal. The
  repo's E6 e2e asserts only `Partial`, so the gate cannot catch this.
  Engineers should also check reasoning deltas and tool-input fragments on
  error/abort terminals for the same held-buffer pattern.
- **QA3-D2 (medium) — Observer error detail is stripped, contradicting the
  README.** With `onError` wired, a dead-URL failure reports
  `code=upstream-transport, message="AgentCore HTTP invocation failed.",
  cause=undefined` — no URL, no `ECONNREFUSED`, no status code. The HTTP
  transport does pass `cause: thrown`, but the error is serialized through
  the allowlisted shape (which by design never carries cause chains/URLs)
  before observers receive it, so the detail is unrecoverable server-side.
  README: "full detail is available to observers" — not true for transport
  failures; a consumer cannot distinguish dead URL vs 406 vs missing AWS
  package vs bad credentials from anything the adapter surfaces.

## Evidence index

Workspace `/home/hatch/workspace/strands-adapter-consumer-qa/`:
`logs/browser-run2.log` + `logs/browser-results.json` (scenario results),
`logs/readme-only-attempt1-tsc.log` (F2), `logs/consumer-build*.log`,
`logs/mid-stream-error.sse` + `logs/mock-mid-stream.sse` +
`logs/delta-drop-canonical.log` + `logs/delta-normal-canonical.log` (D1),
`logs/bad-payload.log`, `logs/dead-mock-url.log`, `logs/sdk-no-arn.log`,
`logs/bogus-mode.log`, `logs/sdk-fake-arn-no-aws-pkg.log` (Task 5),
`logs/misuse-tsc.log`, `logs/subpath-imports.log`, `logs/require-test.log`,
`logs/api-overview-check.log`, `logs/contract-uppercase.sse`,
`logs/inprocess.sse`, `logs/npm-view.log` (F1). Screenshots
`screenshots/01…14-*.png` as referenced per task.
