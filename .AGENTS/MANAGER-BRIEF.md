# Manager Brief — Strands ↔ Vercel AI SDK Adapter

Manager: Viki. User (Radoslav) will not supervise; do not ask her questions.
Done = research + planning + engineering + QA all agree the goal is met,
with evidence (commands + outputs), never bare "verified" claims.

## Goal
npm-installable TypeScript adapter translating between Vercel AI SDK
`useChat` (UI Message Stream) and the Strands Agents SDK running in
AgentCore Runtime, via a Next.js `/api/agent` route. Pluggable: a
canonical contract layer sits between the two SDKs so the user can insert
their own middle layer. `npm install`, import, convert — no hacky installs,
no complicated implementation for the consumer.

**TypeScript ONLY (user, 2026-12-21, emphatic):** the adapter, examples,
mock servers, and tests are TypeScript/Node only. The target agent is the
TypeScript Strands SDK (`@strands-agents/sdk`) in AgentCore. The Python
Strands dialect is OUT of scope for v1 — do not build, test, or document
Python support; the pluggable translator interface may leave room for a
future dialect, but no Python code or Python-shaped fixtures ship.

## Code quality bar (user instruction 2026-12-21 + her standing rules)
- Follow good code principles and patterns; review the LATEST code styles
  and guidelines; when in doubt, check the latest documentation online
  (official docs / installed package types / registry — never memory).
- Her standing rules: NEVER nest ternaries; short, focused files/modules
  (one job per file, no hundreds-of-lines files); shared constants/types in
  shared modules, not duplicated; async/await over `.then()` chains;
  explicit intermediate results over dense expressions; descriptive naming;
  strict TypeScript; ESLint-clean; Vitest tests; single-use types colocated,
  only truly shared types in a shared types module; tests next to the code
  they test where practical for a library layout.
- Patterns the team must evaluate and apply where they fit: ports-and-
  adapters (hexagonal) boundaries between SDK dialects and the canonical
  core; discriminated unions with exhaustive `switch` + `never` checks for
  events; explicit state machines for stateful stream translation (block
  start/delta/stop pairing, partial tool-JSON accumulation keyed by id);
  options-object APIs; typed error classes; `AbortSignal` threading;
  dependency inversion so the core has zero runtime dependencies.
- Every non-obvious API choice cites the doc/version it was checked against.

## Deliverables
- The npm package (tarball + source repo) with README quickstart.
- Usage examples (user request 2026-12-21), all TypeScript and typechecked:
  1. `examples/nextjs-agentcore` — full Next.js App Router example: a
     `useChat` page + `app/api/agent/route.ts` invoking AgentCore Runtime,
     runnable locally against the mock AgentCore server with one env switch
     to the real runtime ARN.
  2. `examples/in-process-strands` — same adapter with a Strands `Agent`
     running in-process (no AgentCore hop), for local development.
  3. `examples/custom-contract-layer` — inserting a middle contract layer:
     custom middleware on canonical events (e.g. redaction, citations as
     data parts, usage reporting) without touching either SDK's code.
- Examples are part of QA: they must typecheck, build, and the Next.js
  example is the app driven in the in-environment end-to-end test. README
  code snippets must match the typechecked examples (no drift).

## Team structure
- **Manager (Viki):** runs the project, assigns work, holds the quality
  bar, routes questions, owns delivery. Does not write the adapter code.
- **Software Architect:** standing decision authority for design questions
  (user instruction 2026-12-21). The manager consults the architect when
  making decisions; any agent with a design question addresses it to the
  architect (routed by the manager, answered in
  `.AGENTS/planning/ARCHITECTURE.md` ADRs). Architect decisions bind the
  team unless new evidence overturns them; overturns are recorded as new
  ADRs superseding the old.
- Research → planning → implementation → QA → research/planning/architect
  re-review. Criticisms loop back to engineering. Repeat until consensus.
- Agent docs (.md working files) live in `.AGENTS/` (gitignored).
- Never push to main; this project ships as a local package + tarball here.
- QA must include: production build, full test suite, typecheck, lint,
  `npm pack` + fresh-install smoke test in a clean project, and proof that
  the AI SDK's own stream reader (useChat's consumption path) accepts the
  emitted stream.
- In-environment end-to-end test before delivery (user instruction
  2026-12-21): run the whole chain in this sandbox — a TypeScript mock
  AgentCore `/invocations` server emitting realistic TypeScript Strands
  stream events over SSE, the adapter installed from the
  packed tarball into a real Next.js example app, the app built and run,
  and a headless browser driving the actual `useChat` UI: send a message,
  watch text stream in, watch a tool call + tool result render, exercise
  abort. Report what was observed (counts/durations), with screenshots or
  DOM assertions as evidence. The only part that cannot be tested here is
  a live AWS AgentCore Runtime / Bedrock call (needs her AWS account) —
  label that plainly as not verified and give her the exact first test to
  run against her real runtime. User confirmed 2026-12-21: local testing
  suffices; the adapter itself is the focus, live AWS is out of scope for
  acceptance.
