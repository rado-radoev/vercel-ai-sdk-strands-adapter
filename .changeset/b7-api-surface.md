---
"strands-ai-sdk-adapter": minor
---

Export three types that public signatures already referenced, so
consumers can name them (TypeDoc `notExported` validation, B7):
`InferUIMessageMetadata` (root + ai-sdk), `AdapterInputErrorOptions`
(root + core), and `StrandsWireToolCall` (testing). No runtime
behavior change.
