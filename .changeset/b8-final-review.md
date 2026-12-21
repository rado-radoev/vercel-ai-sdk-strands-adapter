---
"strands-ai-sdk-adapter": minor
---

Declaration fidelity restored (ADR-051): shipped `.d.ts` files now
carry full TSDoc prose and `.d.ts.map` declaration maps, so editor
hover shows the documentation and go-to-definition resolves into
the shipped `src`. JS comment stripping and `.js.map` exclusion
are unchanged. Pack budgets re-set to tarball ≤ 550 KB /
unpacked ≤ 2.6 MB, with gate assertions proving the prose and
map resolution ship.

Hook approval correlation (ADR-052): `hook:beforeToolCall`
interrupts — the SDK's `confirm()`/intervention approval pattern —
now correlate to useChat tool-approval requests under the same
discipline as tool-raised interrupts. On resume, hook approvals
receive the bare boolean (`true`/`false`, the SDK
`defaultEvaluate` contract) while tool interrupts keep
`{ approved, reason? }`; denial reasons are not forwarded to
hooks. `beforeModelCall`/`beforeTools`/multi-agent hook
interrupts remain generic `interrupt-requested` events.

API surface integrity (ADR-053): `InferUIMessageMetadata` has a
single `@public` definition (in `./ai-sdk`), re-exported by
`./next` and the root entry; the duplicate `@internal` copy is
gone. Every entry point now exports the types its public
signatures reference, and the API goldens are gated free of
`ae-` warnings and `(undocumented)` exports.
