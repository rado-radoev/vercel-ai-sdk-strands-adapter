# Custom contract layer example

The adapter's middle layer — the **canonical contract** — is where
your own logic lives. Transforms and observers written against
canonical events sit between the Strands dialect and the AI SDK
dialect: the agent never sees them, the browser never sees them,
and they keep working if you swap either side.

```
Strands agent ──► strands dialect ──► [ YOUR transforms ] ──► ai-sdk dialect ──► useChat
                                          │
                                          └─► [ YOUR observers ] ──► logs / metrics / DB
```

## Run it

```sh
npm install
npm run demo   # scripted canonical stream through the transforms
npm test       # transform unit tests
```

The demo feeds text containing an email address split across two
deltas, a citation source, and token usage through the pipeline
and asserts the redacted output, the citation data part, and the
usage log.

## What's here

- `src/redact.ts` — **hard redaction transform.** A per-delta regex
  cannot redact reliably (an email can straddle two deltas, and
  the first half is already on the wire), so this transform
  buffers each text/reasoning block until its end event, redacts
  the complete text, and re-emits it as a single delta. Buffered
  blocks flush before a terminal event, so redacted content is
  never stranded behind the run's end. Trade-off: content appears
  block-by-block instead of token-by-token. Pay that price when
  redaction is a guarantee you must keep, not a best effort.
  Buffering is bounded by one block; blocks still open at
  stream end are flushed redacted.
- `src/citations.ts` — **citation transform.** Canonical `source`
  events become numbered `data` events (`name: "citation"`), which
  the AI SDK side renders as `data-citation` parts — footnote-style
  `[1] Title — url` references in your UI. It uses the factory
  form (`{ create }`) so numbering state is per run and never
  leaks across runs.
- `src/usage-logger.ts` — **usage + error observer.** Observers are
  pure taps: they cannot drop, reorder, or mutate events, and
  their failures never break the stream. That makes them the
  right home for metrics, billing logs, and persistence hooks.
  Its `onError` hook logs the live error with its cause chain —
  the server-side detail the masked wire error hides.
- `src/route.ts` / `src/route-agentcore.ts` — the three wired
  into `createRouteHandler` over an in-process source and an
  AgentCore source respectively; the middle layer is identical
  either way. Transforms compose in array order; sequences are
  re-stamped gaplessly after transforms, so your code never
  manages cursors.

## One limitation to know

History is client-held: `useChat` sends the full message history
with every request, and the adapter forwards it to the agent.
Redaction transforms clean what the **stream** carries; they do
not rewrite history the client already holds. If a secret reached
the browser before your transform existed, treat it as disclosed
and rotate it — the transform prevents future leaks, it cannot
un-send past ones.

## Typecheck

```sh
npm run typecheck
```
