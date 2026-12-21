---
"strands-ai-sdk-adapter": minor
---

Add the `event-restamped` warning code (ADR-048, 31st registry code). The translator's runId/sequence repair sites now emit `event-restamped` instead of `unknown-event`, which keeps its established meaning (an unrecognized event or block shape). By-design re-stamping in the AgentCore normalizer and `restampSequences` does not warn.
