---
"strands-ai-sdk-adapter": patch
---

AI SDK edge fixes from the QA triage round (Batch B3):

- History conversion uses the shared approval frontier (last assistant
  message containing tool calls). An abandoned frontier call followed
  by a fresh user turn now drops with a warning on submit instead of
  failing every later request; system messages are accepted only as a
  leading block and later system messages are a pre-stream
  `AdapterInputError`.
- Approval linkage is recorded only from explicit
  `data-strands-interrupt` linkage parts; the UI approval id is never
  promoted to an interrupt id. The chunk emitter and
  `canonicalToUIMessages` persist linkage parts so approvals survive
  message round-trips, and denied results without an approval state
  render as `output-error` instead of fabricating an approval id.
- Single JSON string tool outputs wrap in descriptor form so they
  round-trip as JSON, not text. Circular tool input/output settles as
  a tool error with `json-lossy-conversion`, never a stripped success.
- Inbound file/source parts missing required fields drop with
  `unsupported-part-dropped`; no `application/octet-stream` or
  empty-string defaults are fabricated, and every lossy conversion on
  the inbound path warns. `ParseChatRequestOptions` gains an additive
  `onWarning` sink.
- Chunk framing always emits `start` before content and terminals
  (pre-content failures are `[start, …, error]`), synthesized starts
  warn `repair-synthesized-start`, intent dispatch and finish-reason
  handling are prototype-safe, and a `tool-calls` finish with no
  pending client call downgrades to `other`, not `stop`.
