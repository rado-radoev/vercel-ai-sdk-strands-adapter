# End-to-end gate

Proves the whole path in this environment (TEST-PLAN §6, E1–E12):
packed adapter tarball → real Next.js `useChat` app → mock
AgentCore → headless Chromium.

```sh
npm run test:e2e   # from the repository root
# or
cd e2e && npm test
```

`run.mjs` builds and packs the adapter, installs the tarball into
a copy of `examples/nextjs-agentcore` (`e2e/.app`), starts the
mock on port 18080 and Next on 13000, runs Playwright, and tears
everything down. Ports are overridable via `E2E_APP_PORT` /
`E2E_MOCK_PORT`.

Artifacts land in `e2e/artifacts/`:

- `E*.png` — full-page screenshot per scenario
- `e2e-observations.json` — measured facts (DOM states, latencies,
  payload assertions)
- `e2e-mock-log.json` — every request/disconnect the mock recorded
- `playwright-results.json`, `playwright-report/` — Playwright output
- the packed `strands-ai-sdk-adapter-*.tgz`

Scenarios: E1 incremental text, E2 reasoning, E3 tool call, E4
parallel tools, E5 tool error, E6 masked mid-stream error, E7a
client abort disconnect latency, E7b server cancel, E8 multi-turn
history, E9 regenerate, E10 pre-stream failure, E11 approval flow,
E12 legacy wire events.

Live AWS is deliberately out of scope here; the mock implements
the AgentCore HTTP contract (session header, SSE accept gate,
Strands wire events). The first real-runtime test is documented in
the root README.
