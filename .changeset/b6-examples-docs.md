---
"strands-ai-sdk-adapter": patch
---

Examples and docs now meet the README-alone bar, and
`RouteHandlerOptions.transforms` accepts the factory form.

- `RouteHandlerOptions` / `ChatStreamOptions` `transforms` widened
  to `readonly (CanonicalEventTransform | CanonicalEventTransformFactory)[]`
  (additive): stateful transforms can use the `{ create }` factory
  form through the route handler, resolved once per run.
- Reference AgentCore entrypoint: single-encoded `{ data: event }`
  frames, `toolResultEvent` in the `{ type, result }` wire shape,
  denied executions report the shared denied text so the UI settles
  `tool-output-denied`, agent-configured system prompt wins over
  the payload prompt, abort honored between approved executions.
  Entrypoint unit tests added (fake agent + `strictEnvelopes`
  canonical legs).
- Example route: lazy source construction with a JSON 500 on
  configuration failure, `maxDuration = 300`, `onError` logging
  with the cause chain; unknown `AGENTCORE_MODE` throws.
- Citation example uses per-run factory state; redaction example
  covers reasoning blocks, flushes before terminals, and uses
  bounded regex quantifiers.
- README: honest pre-release install path (tarball; registry
  publish pending), complete quickstart files (transport, page,
  parts renderer with the approval shape), in-process factory
  migration note, AgentCore contract-layer wiring, error/timeout/
  system-prompt semantics, and the 31-code warnings table.
