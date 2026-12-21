---
"strands-ai-sdk-adapter": minor
---

AgentCore + Next fix batch from the QA triage round (ADR-039/042/043/044/045):

- Empty or truncated AgentCore streams now settle `run-error`
  (`upstream-protocol`) instead of blank success; shorthand text keeps its
  EOF completion. All frame/body pulls race abort, and abort settlement
  closes open blocks before `run-aborted`.
- `onFinish` is boundary-aware: a failed run returns an empty assistant
  message and leaves history untouched instead of re-labeling the previous
  answer; continuation merges keep the frontier assistant id.
- Server `systemPrompt` (new on route/chat options) wins over client
  system messages with a `system-prompt-overridden` warning; mid-history
  system messages are a pre-stream 400.
- New options: `AgentCoreSourceOptions.onWarning` and `maxFrameBytes`
  (NDJSON/SSE per-frame cap), chunk passthroughs on route/chat options
  (`redactToolErrors`, `resolveFileUrl`, `onProtocolViolation`,
  `maxFileBytes`, `interruptedFinishReason`), and `RunContext.warn`.
- Transport and status errors serialize fixed adapter text with upstream
  detail in `cause` only; observers receive the live cause chain.
- Canonical passthrough frames are re-stamped with the run identity;
  `parseEvent` output is re-stamped and its terminal ends the run.
  Session ids always carry a hash suffix; payloads over the 100 MB
  runtime cap throw `AdapterInputError`.
