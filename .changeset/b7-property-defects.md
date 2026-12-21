---
"strands-ai-sdk-adapter": patch
---

Fix two defects found by the completed P1–P11 property suite (B7):

- Session-id derivation now hashes UTF-16 code units instead of
  TextEncoder bytes. TextEncoder replaces lone surrogates with
  U+FFFD, so chat ids differing only in lone surrogates derived the
  same AgentCore session id. Derived ids change for all inputs
  (pre-1.0; sessions re-pin on next run).
- UI history conversion accepts an empty-string `toolCallId` as a
  present id, matching the outbound leg, so canonical → UI →
  canonical round-trips empty-id tool calls instead of throwing
  `AdapterInputError`.
