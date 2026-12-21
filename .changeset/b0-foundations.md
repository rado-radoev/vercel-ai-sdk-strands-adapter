---
"strands-ai-sdk-adapter": minor
---

Shared foundations from the QA triage round (ADR-038/039/045/046):

- Warning registry grows from 27 to 30 codes (`system-prompt-overridden`,
  `step-id-mismatch`, `repair-synthesized-start`), mirrored by the tracked
  `etc/warning-codes.json` snapshot gate.
- Serialized error messages are now adapter-authored fixed text: foreign
  thrown values classify as `unknown` with "An upstream error occurred."
  and the original value preserved only in `cause`. Server-side observers
  receive the live error with its cause chain via the detail registry.
- `UpstreamTransportError` retryability now derives from
  408/409/425/429/500/502/503/504 (402 is no longer retryable).
- Internal: shared approval-frontier definition, abort pull primitive
  with bounded cleanup, and a single limits module for byte-cap defaults.
