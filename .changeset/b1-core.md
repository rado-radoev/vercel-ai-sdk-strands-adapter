---
"strands-ai-sdk-adapter": minor
---

Core translator/driver fixes from the QA triage round (Batch B1):

- Abort architecture (ADR-039): the translator driver, stream bridge,
  transforms, and `accumulateMessage` race every pull against abort —
  aborting during a slow pull settles promptly with bounded upstream
  teardown; a pre-aborted signal performs zero pulls. `onTerminal`
  fires exactly once, including on consumer early return; observer
  failures route to the new `TranslatorDriverHooks.onError`.
- `toTransformStream` is pull-driven: `flush()` drains the full tail
  and readable cancellation returns the transform iterator.
- `CanonicalEventTransformFactory` is now the object form
  `{ create(): CanonicalEventTransform }` (no arity sniffing).
  Canonical events and intents are shallow-frozen before transforms,
  observers, and the chunk emitter see them.
- Tool-call identity (ADR-040): settled tool ids are never reused —
  a duplicate start drops the whole call; suffixing applies only
  among open calls. Settled calls are stored payload-free.
- `providerExecuted` resolution (ADR-041): repair-synthesized starts
  carry it unresolved; resolution happens at `tool-input-available`
  from the real tool name/value and then locks. `start` is always
  emitted, including before pre-content errors.
- New warning emit sites: `step-id-mismatch` and
  `repair-synthesized-start`. Delta-after-available reconciles,
  tool-progress gates on available input, runId/sequence regressions
  warn and restamp, and the tool-input cap error carries a byte
  count instead of the crossing fragment.
- Unserializable (circular) tool input/output payloads terminalize
  as tool errors at the translator, accumulation, and chunk edges
  instead of throwing downstream.
- `fromReadableStream` and `accumulateMessage` accept an abort
  signal; `accumulateMessage` stops pulling at the terminal event
  and warns on unknown event variants.
- Chunk edge: signal-provenance aborts suppress the `abort` chunk;
  `finishReason: "tool-calls"` without a pending client call
  downgrades to `"other"`; tool start/error chunks carry the
  reasoning-signature stash.
