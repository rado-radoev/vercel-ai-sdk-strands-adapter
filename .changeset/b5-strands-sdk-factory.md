---
"strands-ai-sdk-adapter": major
---

`./strands-sdk` is now structural with zero runtime SDK import, and
`agentSource` takes a per-run agent factory.

Breaking changes:

- `agentSource(agent, options)` → `agentSource(createAgent, options)`.
  The factory is called per run and must return a fresh `Agent` for
  stateless runs (a reused stateless agent duplicated seeded history
  every run). Sessionful consumers return the session's instance;
  the factory context carries the session id. Migration:
  `agentSource(() => new Agent({ model, tools }))`. A non-function
  factory throws `AdapterConfigurationError` with this hint.
- `StrandsSdkMessagesResult.messages` is now
  `readonly StrandsMessageData[]` (structural `MessageData`) instead
  of SDK `Message` instances. The SDK accepts `MessageData` in
  `InvokeArgs` directly, so seeding code keeps working; code that
  called `Message` instance methods on the result should read the
  structural fields instead.
- `StrandsSdkAgent` gains the optional writable `systemPrompt`
  member; the adapter assigns the resolved per-run prompt before
  streaming.
- Importing `./strands-sdk` no longer requires
  `@strands-agents/sdk` to be installed (type-only imports); the
  peer is needed to construct agents. Passing a non-agent value to
  `toStrandsAgentLike` raises `AdapterConfigurationError` naming
  the missing member instead of failing obscurely.

Also: `InvokeToolFn` gains an optional third `signal` parameter
(additive); approval execution now follows the frontier/topology
model — stateless runs execute every approved frontier call,
sessionful runs resume only interrupt-linked calls — and
`approvalId` values are never validated (correlation is by
`toolCallId` only, so custom approval ids execute).
