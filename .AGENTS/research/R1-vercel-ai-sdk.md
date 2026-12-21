# R1 Research — Vercel AI SDK (useChat / UI Message Stream)

- Researcher: R1 (Vercel AI SDK)
- Date of verification: 2026-12-21 (America/Los_Angeles)
- Project: `~/workspace/strands-ai-sdk-adapter/`
- Scratch installs: `.AGENTS/research/scratch-r1/` (v7), `scratch-r1-v6/`, `scratch-r1-v5/`
- Method: npm registry (`npm view`), installed-package `.d.ts` + runtime JS inspection, live runtime smoke tests against the installed SDK, official docs (ai-sdk.dev). Nothing below is from training memory; every load-bearing claim cites a command output, an installed type, or a doc URL.
- Scope note: this report covers only the Vercel AI SDK side. It does not design the Strands side or the canonical contract; it states what the AI SDK side demands so the planner can design against it.

---

## 0. Bottom line for the planner

1. **The wire protocol is stable across AI SDK 5, 6, and 7.** All three installed versions emit/consume the same SSE framing and the same response header `x-vercel-ai-ui-message-stream: v1` (verified at runtime in all three scratch installs). The chunk vocabulary only *grows* between majors (v5 ⊂ v6 ⊂ v7, with two v6 additions and five v7 additions; §10). An adapter that emits only the common subset is wire-compatible with all three majors.
2. **Latest is AI SDK 7**: `ai@7.1.16` + `@ai-sdk/react@4.0.212` (both published 2026-12-20). v7 requires Node ≥22 and is ESM-only. v6 (`ai@6.0.351`, `@ai-sdk/react@3.0.354`) and v5 (`ai@5.0.302`, `@ai-sdk/react@2.0.305`) are still published under the `ai-v6` / `ai-v5` dist-tags and received patches as recently as 2026-12-18/20.
3. **The correct server-side emission point is `createUIMessageStream` + `createUIMessageStreamResponse`** (or a raw `ReadableStream<UIMessageChunk>` through `JsonToSseTransformStream`). These handle SSE framing, `[DONE]`, headers, message-id injection, and error masking. The adapter should produce `UIMessageChunk`s and let these helpers (or exact equivalents) do the framing — never hand-roll SSE in consumer code.
4. **Ordering invariants are enforced by the client state machine, and violations are fatal to that message** (they surface as `UIMessageStreamError` via `onError`, and the offending content is dropped). The non-negotiables: every `text-delta`/`text-end` needs a prior `text-start` with the same `id`; same for reasoning; `tool-input-delta` needs a prior `tool-input-start` with the same `toolCallId`; `tool-output-*` and `tool-approval-*` need an existing tool invocation for that `toolCallId`. `start`/`finish`/`start-step`/`finish-step` are, by contrast, *not* strictly required by the reader (verified by smoke test), but a well-formed adapter should always emit them (§5.3).
5. **The reverse direction (useChat → server) is a single JSON POST** with body `{ ...extraBody, id, messages, trigger, messageId }`. `messages` is the full `UIMessage[]` history (parts-based). The server's job is to validate (`validateUIMessages`) and translate; `convertToModelMessages` exists for the AI-SDK-native path and is **async in v6/v7, sync in v5** — a real peer-range hazard if the adapter calls it (§7, §10).
6. **Testing oracle exists and is public**: `readUIMessageStream` runs the exact same `processUIMessageStream` state machine that `useChat` uses internally (the internal function itself is *not* exported). QA should assert adapter output through `readUIMessageStream` with `terminateOnError: true`, plus `uiMessageChunkSchema` validation, plus a `DefaultChatTransport` fake-fetch round-trip (§8).
7. **Recommended peer range**: `ai: ^6.0.0 || ^7.0.0` as the supported-and-CI-tested range, with the emitted chunk subset kept v5-compatible so `^5.0.0` can be added by planner decision at low cost. Full reasoning in §11. The user's own app version is unknown to R1 — the planner must confirm it (Planner-must-decide #1).

---

## 1. Versions (npm registry, verified 2026-12-21)

Commands run:

```bash
npm view ai version dist-tags time --json
npm view @ai-sdk/react version dist-tags time --json
npm view ai peerDependencies engines dependencies --json
```

Results:

| Package | `latest` | Published (UTC) | `ai-v6` tag | `ai-v5` tag |
|---|---|---|---|---|
| `ai` | **7.1.16** | 2026-12-20T23:40:21Z | 6.0.351 (2026-12-18) | 5.0.302 (2026-12-20) |
| `@ai-sdk/react` | **4.0.212** | 2026-12-20T23:38:45Z | 3.0.354 (2026-12-18) | 2.0.305 (2026-12-20) |

Major-version first releases (from the same `time` map):

- `ai@5.0.0` — 2025-07-31; `ai@6.0.0` — 2025-12-22; `ai@7.0.0` — 2026-06-25.
- `@ai-sdk/react@4.0.0` — 2026-06-25 (v7 line). Note the react package's major is offset: AI SDK 5 ↔ react 2, AI SDK 6 ↔ react 3, AI SDK 7 ↔ react 4. An adapter peer-depending on `ai` must not assume `@ai-sdk/react` shares its major number.

Installed-package metadata (scratch installs, `package.json` read directly):

| | `ai@7.1.16` | `ai@6.0.351` | `ai@5.0.302` |
|---|---|---|---|
| `engines.node` | `>=22` | `>=18` | `>=18` |
| `peerDependencies` | `zod: ^3.25.76 \|\| ^4.1.8` | same | same |
| `exports` subpaths | `.`, `./internal`, `./test`, `./ui`, `./package.json` | `.`, `./internal`, `./test`, `./package.json` | same as v6 |
| Module format | ESM-only (exports have only `import`/`default` → `dist/index.js`; no CJS build) | dual-era layout | dual-era layout |

v7 adds the `./ui` subpath export (`ai/ui` re-exports the UI surface: transports, `UIMessage*` types, `readUIMessageStream`, etc.). All UI symbols are also exported from the package root in v7 (verified: `import * as m from 'ai'` exposes `createUIMessageStream`, `DefaultChatTransport`, `readUIMessageStream`, …). The adapter can import from `'ai'` root on all three majors; `'ai/ui'` is v7-only and must not be used if v5/v6 are in the peer range.

---

## 2. The transport contract (what useChat actually does)

### 2.1 Client → server request

`useChat` (from `@ai-sdk/react`, re-exporting the framework-agnostic `AbstractChat` from `ai`) sends through a `ChatTransport`. The default, `DefaultChatTransport extends HttpChatTransport`, POSTs JSON. Verified by capturing the request with a fake `fetch` against the installed v7 build:

```text
REQ /api/agent POST {"sessionId":"s1","id":"chat1","messages":[{"id":"m1","role":"user","parts":[{"type":"text","text":"hi"}]}],"trigger":"submit-message"}
```

Exact body construction (from installed `default-chat-transport-*.js`, `HttpChatTransport.sendMessages`):

```js
body = preparedRequest?.body ?? {
  ...resolvedBody,        // transport-level `body` option
  ...options.body,        // per-request body (ChatRequestOptions)
  id: options.chatId,     // chat id
  messages: options.messages,
  trigger: options.trigger,     // 'submit-message' | 'regenerate-message'
  messageId: options.messageId, // set for regenerate; undefined otherwise
}
```

- Method `POST`, header `content-type: application/json`, `credentials` default `'same-origin'`, abort via `AbortSignal` (`signal: abortSignal`).
- `messageId: undefined` is dropped by `JSON.stringify`, so a submit body has no `messageId` key (see capture above). Server code must treat `messageId` as optional.
- `prepareSendMessagesRequest({ id, messages, trigger, messageId, body, headers, credentials, api, requestMetadata })` can replace the body entirely — consumers may send only the last message, rename fields, etc. **The adapter's server helper must therefore not assume the default body shape blindly**; it should accept the parsed default shape but allow the route to hand it `messages` directly (Planner-must-decide #4).
- Default `api` is `'/api/chat'`; the user's route is `/api/agent`, so their frontend either passes `new DefaultChatTransport({ api: '/api/agent' })` or a custom transport. Official docs confirm the equivalence: "By default, `useChat` uses HTTP POST requests to send messages to `/api/chat`" and show the explicit-transport form (https://ai-sdk.dev/v5/docs/ai-sdk-ui/transport).
- `trigger: 'regenerate-message'` semantics (from `AbstractChat.regenerate` in installed JS): the client first truncates its history (drops the target assistant message and everything after, or keeps through the target user message), then sends with `messageId` = the message being regenerated. The server receives the already-truncated `messages`; it should simply generate a fresh assistant response. No special server handling is required beyond not resurrecting the dropped message — but if the server persists by `id`, it must overwrite, not append (Planner-must-decide #5).
- `ChatRequestOptions` also carries per-call `headers`, `body`, and `metadata` (request metadata is *not* merged into the JSON body by default; it is passed to `prepareSendMessagesRequest` as `requestMetadata`). Anything the adapter needs from the client (session ids, auth) arrives via headers or the extra `body` fields.

### 2.2 Server → client response (SSE framing)

`DefaultChatTransport.processResponseStream` parses the response body with `parseJsonEventStream({ stream, schema: uiMessageChunkSchema })` (from `@ai-sdk/provider-utils`). Consequences:

- Every SSE event must be `data: {json}\n\n` where `{json}` validates against `uiMessageChunkSchema` (a zod-mini union of `looseObject`s — unknown *fields* are tolerated, unknown chunk *types* are not in the union and fail validation).
- The stream ends with `data: [DONE]\n\n`. `JsonToSseTransformStream` (exported from `ai`) does exactly this: `transform` enqueues `` `data: ${JSON.stringify(part)}\n\n` ``, `flush` enqueues `"data: [DONE]\n\n"` (installed `ui-runtime-*.js`, quoted from source comments: "Each object is serialized to JSON and wrapped in `data: ...\n\n` format. When the stream ends, a `data: [DONE]\n\n` message is sent.").
- Non-2xx responses: the transport reads the body as text and throws an `APICallError` with that text as the message. A route that fails *before* streaming starts should return a plain error response; a route that fails *mid-stream* should emit an `error` chunk (§5.4), not close the socket abruptly (an abrupt close surfaces client-side as a disconnect, `isDisconnect: true` in `onFinish`, with partial content kept).
- Empty body throws `EmptyResponseBodyError`.

Required response headers — exported constant `UI_MESSAGE_STREAM_HEADERS`, verified at runtime in all three majors (identical):

```json
{"content-type":"text/event-stream","cache-control":"no-cache","connection":"keep-alive","x-vercel-ai-ui-message-stream":"v1","x-accel-buffering":"no"}
```

`createUIMessageStreamResponse({ stream, status?, statusText?, headers?, keepAliveMs?, consumeSseStream? })` sets these (merging caller headers) and returns a web `Response` — the natural fit for a Next.js App Router route. `pipeUIMessageStreamToResponse({ response, stream, ... })` is the Node `ServerResponse` equivalent (Express-style). `keepAliveMs` inserts SSE comment keep-alives; `consumeSseStream` tees a copy of the SSE byte stream (useful for resumable-stream storage, §9.6).

Note: does the client *check* `x-vercel-ai-ui-message-stream`? In the installed `DefaultChatTransport`/`HttpChatTransport` code path, response processing goes straight to `parseJsonEventStream` — the header is not asserted by the default transport. It is still part of the protocol contract (other tooling and future versions may rely on it; the docs' stream-protocol page lists it), and `x-accel-buffering: no` matters behind nginx-style proxies. Emit all five headers; using `createUIMessageStreamResponse` makes this automatic.

### 2.3 Reconnect (resumable streams) — wire shape

`HttpChatTransport.reconnectToStream` issues `GET {api}/{encodeURIComponent(chatId)}/stream`; `204` means "no active stream" (returns `null`); otherwise the body is parsed as a UI message stream. `useChat({ resume: true })` drives this. Out of scope for v1 of the adapter, but the planner should know the route shape it would need: `GET /api/agent/[id]/stream` returning `204` when nothing is resumable. Official guidance: with resumption on, client aborts are *disconnects*, not cancellations; explicit cancellation needs a separate stop endpoint (https://ai-sdk.dev/docs/troubleshooting/abort-breaks-resumable-streams). This interacts with abort design (§5.5, Planner-must-decide #6).

---

## 3. `UIMessage` and message parts (the persisted/rendered shape)

From installed v7 types (`dist/parse-partial-json-*.d.ts`, the chunk that carries the UI types; re-exported via `dist/ui/index.d.ts` and the root):

```ts
interface UIMessage<METADATA = unknown, DATA_PARTS extends UIDataTypes = UIDataTypes, TOOLS extends UITools = UITools> {
  id: string;
  role: 'system' | 'user' | 'assistant';
  metadata?: METADATA;
  parts: Array<UIMessagePart<DATA_PARTS, TOOLS>>;
}

type UIMessagePart<DATA_TYPES extends UIDataTypes, TOOLS extends UITools> =
  | TextUIPart | CustomContentUIPart | ReasoningUIPart
  | ToolUIPart<TOOLS> | DynamicToolUIPart
  | SourceUrlUIPart | SourceDocumentUIPart
  | FileUIPart | ReasoningFileUIPart
  | DataUIPart<DATA_TYPES> | SteeringMessageUIPart | StepStartUIPart;
```

Part variants (v7; v5/v6 subsets noted in §10):

| Part `type` | Shape (abridged) | Notes |
|---|---|---|
| `text` | `{ text: string; state?: 'streaming' \| 'done'; citations?: Citation[]; providerMetadata? }` | `citations` is v7-only. |
| `reasoning` | `{ id?: string; text: string; state?: 'streaming' \| 'done'; providerMetadata? }` | `id` present when streamed. |
| `tool-{name}` | `{ toolCallId: string; title?; toolMetadata?; providerExecuted? } & state-union` | Static (schema-known) tool. State union below. |
| `dynamic-tool` | `{ toolName: string; toolCallId: string; dynamic?: false; title?; toolMetadata?; providerExecuted? } & state-union` | Tool not in the client's static tool set (e.g. MCP / server-defined). `dynamic: false` marks a static part normalized to dynamic because its schema was unavailable — preserves static origin across persistence. |
| `source-url` | `{ sourceId: string; url: string; title?; providerMetadata? }` | |
| `source-document` | `{ sourceId: string; mediaType: string; title: string; filename?; providerMetadata? }` | |
| `file` | `{ mediaType: string; url: string; filename?; providerMetadata?; providerReference? }` | `url` may be a data URL. Media type may be full (`image/png`) or top-level (`image`). |
| `reasoning-file` | `{ mediaType: string; url: string; providerMetadata? }` | v7-only part. |
| `custom` | `{ kind: `${string}.${string}`; providerMetadata? }` | v7-only part. Provider-specific content marker; payload rides in `providerMetadata`. |
| `data-{name}` | `{ id?: string; data: DATA_TYPES[name] }` | Typed via `UIDataTypes`. Same `id`+`type` ⇒ update in place. |
| `step-start` | `{ type: 'step-start' }` | Boundary marker inserted per `start-step` chunk. Rendering/persistence code splits steps on it. |
| `steering-message` | `{ id: string; parts: Array<TextUIPart \| FileUIPart> }` | Experimental, v7-only. A user message injected mid-run. |

Tool part state machine (`UIToolInvocation`, shared by static and dynamic parts) — states: `input-streaming` (with `input?: DeepPartial<…>`, `rawInput?: string`, `inputEncoding?: 'json' \| 'text'`), `input-available`, `approval-requested`, `approval-responded`, `output-available` (with `output`, `preliminary?`), `output-error` (with `errorText`), `output-denied`. The approval states and `output-denied` arrived in v6; v5 has only `input-streaming | input-available | output-available | output-error` (plus `callProviderMetadata`/`resultProviderMetadata` splits that already exist in v5's `output-error` deprecation of `rawInput` — see §10).

Type helpers the adapter/consumer will meet: `isTextUIPart`, `isReasoningUIPart`, `isToolUIPart` (v6+: static **and** dynamic), `isStaticToolUIPart`, `isDynamicToolUIPart`, `isDataUIPart`, `isFileUIPart`, `getToolName`, `getStaticToolName`, `lastAssistantMessageIsCompleteWithToolCalls`, `lastAssistantMessageIsCompleteWithApprovalResponses`.


---

## 4. `UIMessageChunk` — the complete stream vocabulary

`UIMessageChunk<METADATA = unknown, DATA_TYPES extends UIDataTypes = UIDataTypes>` in installed v7 is a discriminated union of **29 fixed variants plus the open `data-*` family**. Full field-level table (required fields bold in prose; `?` = optional):

| Chunk `type` | Fields | Purpose |
|---|---|---|
| `start` | `messageId?`, `messageMetadata?` | Opens the assistant message; sets/overrides message id and metadata. |
| `finish` | `finishReason?`, `messageMetadata?` | Closes the message; carries final finish reason + metadata. |
| `start-step` | — | Opens a step; client inserts a `step-start` part. |
| `finish-step` | — | Closes a step (client-side no-op beyond bookkeeping; server `onStepEnd` fires). |
| `reset-step` | — | v7-only. Removes all parts added during the current step (retry/repair). |
| `text-start` | `id`, `providerMetadata?` | Opens a text part under `id`. |
| `text-delta` | `id`, `delta`, `providerMetadata?` | Appends text to part `id`. |
| `text-end` | `id`, `citations?` (v7), `providerMetadata?` | Closes text part `id` (`state: 'done'`). |
| `reasoning-start` | `id`, `providerMetadata?` | Opens a reasoning part under `id`. |
| `reasoning-delta` | `id`, `delta`, `providerMetadata?` | Appends reasoning text. |
| `reasoning-end` | `id`, `providerMetadata?` | Closes reasoning part `id`. |
| `reasoning-file` | `url`, `mediaType`, `providerMetadata?` | v7-only. Reasoning file part. |
| `custom` | `kind: `${string}.${string}``, `providerMetadata?` | v7-only. Provider-specific content. |
| `tool-input-start` | `toolCallId`, `toolName`, `inputEncoding?` (`'json' \| 'text'`, v6+), `providerExecuted?`, `providerMetadata?`, `toolMetadata?` (v6+), `dynamic?`, `title?` (v6+) | Opens a tool invocation in `input-streaming` state. |
| `tool-input-delta` | `toolCallId`, `inputTextDelta` | Appends raw input text (partial JSON by default). Client accumulates and best-effort parses partial JSON into `input`. |
| `tool-input-available` | `toolCallId`, `toolName`, `input`, `providerExecuted?`, `providerMetadata?`, `toolMetadata?`, `dynamic?`, `title?` | Final parsed input; state → `input-available`. Triggers client `onToolCall` when `!providerExecuted`. |
| `tool-input-error` | `toolCallId`, `toolName`, `input`, `errorText`, `providerExecuted?`, `providerMetadata?`, `toolMetadata?`, `dynamic?`, `title?` | Input failed validation/parsing; state → `output-error`. |
| `tool-approval-request` | `approvalId`, `toolCallId`, `approvalDescriptor?`, `inputSchemaInput?`, `reason?` (v7), `isAutomatic?` (v7), `signature?` | v6+. State → `approval-requested`. |
| `tool-approval-response` | `approvalId`, `approved`, `reason?`, `providerExecuted?`, `providerMetadata?` | v7 chunk (v6 handles approvals via client `addToolApprovalResponse` + resubmission; the stream chunk for the response is new in v7). |
| `tool-output-available` | `toolCallId`, `output`, `providerExecuted?`, `providerMetadata?`, `toolMetadata?`, `dynamic?`, `preliminary?` | State → `output-available`. `preliminary: true` = interim output, more may follow. |
| `tool-output-error` | `toolCallId`, `errorText`, `providerExecuted?`, `providerMetadata?`, `toolMetadata?`, `dynamic?` | State → `output-error`. |
| `tool-output-denied` | `toolCallId` | v6+. State → `output-denied` (approval denied). |
| `source-url` | `sourceId`, `url`, `title?`, `providerMetadata?` | Appends a source part. |
| `source-document` | `sourceId`, `mediaType`, `title`, `filename?`, `providerMetadata?` | Appends a document source part. |
| `file` | `url`, `mediaType`, `filename?` (v7), `providerMetadata?` | Appends a file part. |
| `data-{name}` | `id?`, `data`, `transient?` | Custom data. `transient: true` ⇒ delivered to `onData` only, not persisted as a part. With `id`, later chunks with same `type`+`id` replace `data` in place. |
| `steering-message` | `id`, `parts: Array<TextUIPart \| FileUIPart>` | Experimental, v7-only. |
| `message-metadata` | `messageMetadata` (required) | Merges metadata into the message mid-stream. |
| `error` | `errorText` | Stream-level error; client `onError` fires with `new Error(errorText)`. |
| `abort` | `reason?` (v6+; v5 has no `reason`) | Marks the stream aborted (server-side outcome tracking; see §5.5). |

`FinishReason = 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'interrupted' | 'other'` (identical in v5/v6/v7 schema).

`ProviderMetadata = Record<string, JSONObject>` (outer key = provider name, inner = provider-specific keys) — from `@ai-sdk/provider` (`SharedV4ProviderMetadata`). It is JSON-only by construction; anything non-JSON placed there breaks SSE serialization.

Exact excerpt (installed v7, abridged to three variants; full union is in the scratch `.d.ts`):

```ts
type UIMessageChunk<METADATA = unknown, DATA_TYPES extends UIDataTypes = UIDataTypes> = {
  type: 'text-start'; id: string; providerMetadata?: ProviderMetadata;
} | {
  type: 'text-delta'; delta: string; id: string; providerMetadata?: ProviderMetadata;
} | {
  type: 'text-end'; citations?: Array<Citation>; id: string; providerMetadata?: ProviderMetadata;
} | /* … 26 more variants + DataUIMessageChunk<DATA_TYPES> … */ {
  type: 'finish'; finishReason?: FinishReason; messageMetadata?: METADATA;
} | {
  type: 'abort'; reason?: string;
} | {
  type: 'message-metadata'; messageMetadata: METADATA;
};
```

---

## 5. Emission rules: what the server must send, in what order

Evidence base for this section: the installed client state machine `processUIMessageStream` (internal, in `dist/ui-runtime-*.js`; not exported — `'processUIMessageStream' in ai === false`, verified), the `UIMessageStreamError` doc comment ("Error thrown when a UI message stream reports an error or contains invalid or out-of-sequence chunks… A delta chunk is received without a corresponding start chunk… A tool invocation is not found for the given toolCallId"), and live smoke tests through the public `readUIMessageStream` (which wraps the same state machine).

### 5.1 Hard invariants (violation ⇒ `UIMessageStreamError`, content dropped)

Verified by smoke test (v7, `readUIMessageStream`):

```text
delta-no-start            onError=[ 'Received text-delta for missing text part with ID "x". Ensure a "text-start" chunk is sent before any "text-delta" chunks.' ]
delta-no-start-terminate  THROW UIMessageStreamError …same message…
tool-output-no-input      onError=[ 'No tool invocation found for tool call ID "c1".' ]
```

The full invariant list, from the state-machine source:

1. `text-delta` / `text-end` require an *active* text part with the same `id` (created by `text-start`, not yet ended). After `text-end`, the id is deleted from the active map — reusing an ended id without a new `text-start` throws. Multiple concurrent text parts are allowed if ids differ; parts render in `text-start` order.
2. Same pairing for `reasoning-start` → `reasoning-delta` → `reasoning-end`.
3. `tool-input-delta` requires a partial-tool-call entry created by `tool-input-start` with the same `toolCallId` ("Ensure a \"tool-input-start\" chunk is sent before any \"tool-input-delta\" chunks").
4. `tool-output-available`, `tool-output-error`, `tool-output-denied`, `tool-approval-request` require an existing tool invocation with that `toolCallId` in the message (searched current-step first, then whole message backwards). `tool-approval-response` requires an invocation whose `approval.id` matches `approvalId`.
5. `tool-input-available` / `tool-input-error` / `tool-input-start` *create or update* the invocation — they do not require a prior chunk. A tool call can therefore be emitted as a single `tool-input-available` with no preceding `tool-input-start` (verified: `tool-dynamic` smoke test passed with `tool-input-available` as the first chunk). Streaming input (`tool-input-start` + deltas) is optional polish, not a requirement.
6. Unknown chunk `type`s never reach the state machine: `uiMessageChunkSchema` validation in the transport rejects them first (the union has no catch-all; `data-*` is matched by prefix via `isDataUIMessageChunk` *after* schema validation — note the schema includes a `data-*` pattern variant, so arbitrary `data-foo` types pass).

Behavior on violation differs by consumer: `readUIMessageStream` default (`terminateOnError` unset) reports via `onError` and *skips* the bad chunk, continuing the stream; `terminateOnError: true` throws. `useChat`'s `AbstractChat` treats a processing throw as a stream error (status `error`, partial message kept). Either way the content is lost — the adapter must never emit out-of-order chunks, and must close every opened text/reasoning part even on upstream failure paths (§5.4).

### 5.2 ID rules

- Text/reasoning part `id`s: adapter-generated, unique per part within the message, stable across start/delta/end. The SDK's own converter uses ids like `txt-0`-style counters (docs examples use `'example-text'` with the comment "The id must be consistent across text-start, text-delta, and text-end steps" — https://ai-sdk.dev/v5/docs/reference/ai-sdk-ui/create-ui-message-stream). Any string works; collisions with a still-active part overwrite the active-map entry (the earlier part would stop receiving deltas) — so ids must be unique among *concurrently open* parts at minimum; unique-per-message is the safe rule.
- `toolCallId`: must be stable across input-start/delta/available/output for one call, and unique per call. It is also the join key when the history round-trips back to the server (§7.3), so it must survive JSON round-trips unchanged (plain string, no encoding tricks).
- `sourceId`: identifies a source part; sources are append-only parts (no update semantics).
- Data part `id`: optional; when present, same `type`+`id` updates in place (progress-bar pattern); when absent, every chunk appends a new part.
- Message id: `start.messageId` sets the assistant message id. `createUIMessageStream` injects one automatically when `originalMessages` is provided (persistence mode) or a `generateId` is in play — verified by smoke test: writer wrote `{type:'start'}` and the wire carried `{"type":"start","messageId":"632hxD7gDPkinJdw"}`. If the adapter bypasses `createUIMessageStream` and emits a raw chunk stream, it must supply `messageId` itself if persistence matters.

### 5.3 Required vs optional framing chunks

Smoke-test evidence (v7 `readUIMessageStream`):

```text
no-start-finish  OK  parts=[{type:'text', text:'a', state:'done'}]   // text-start/delta/end only — accepted
abort-chunk      OK  (no message emitted, no error)
data-transient   OK  parts=[{type:'data-status', id:'d1', data:{n:2}}]  // transient n:1 not persisted
```

So the *reader* tolerates a stream with no `start`, no `finish`, no step chunks. But three consumers care about the framing even if the reader doesn't:

- `useChat` status/`onFinish`: `finishReason` is taken from the `finish` chunk; `isAbort`/`isError`/`isDisconnect` derive from how the stream ends. Without `finish`, the client still completes when the HTTP body closes, but `finishReason` is `undefined` and metadata-on-finish is lost.
- Persistence (`createUIMessageStream` `onEnd`/`onStepEnd`, `handleUIMessageStreamFinish`): step callbacks fire on `finish-step`; the final persisted message and `isContinuation` logic key off `start.messageId` vs the last original message.
- Multi-step tool loops: `step-start` parts delimit steps for `lastAssistantMessageIsCompleteWithToolCalls` and for `convertToModelMessages` step reconstruction (§7.3). Omitting `start-step` collapses all tool calls into one implicit step — usually harmless for a single-agent-turn adapter, wrong if the upstream agent does multi-turn tool loops that must round-trip as separate steps.

**Adapter rule (recommended to planner): always emit the full frame** — `start` → (`start-step` … `finish-step`)+ → `finish` — and always close open text/reasoning parts before `finish-step`. It costs nothing and satisfies every consumer. Canonical sequences:

Text-only turn:

```text
start → start-step → text-start(id) → text-delta(id)* → text-end(id) → finish-step → finish{finishReason:'stop'}
```

Reasoning + text (reasoning part closed before text opens, or interleaved with distinct ids — both legal):

```text
start → start-step → reasoning-start(id) → reasoning-delta(id)* → reasoning-end(id)
      → text-start(id2) → text-delta(id2)* → text-end(id2) → finish-step → finish
```

Server-executed tool call (the AgentCore/Strands case — tools run server-side, results stream back in the same response):

```text
start → start-step
  → tool-input-start(toolCallId, toolName) → tool-input-delta(toolCallId)* → tool-input-available(toolCallId, input)
  → tool-output-available(toolCallId, output)        // or tool-output-error(toolCallId, errorText)
  → text-start → text-delta* → text-end               // model's post-tool text, same or next step
→ finish-step → finish{finishReason:'stop'}           // 'tool-calls' only if the turn ends awaiting client tool results
```

Notes on the tool sequence:

- `providerExecuted: true` marks tools executed by the provider/server rather than the client. It matters twice: (a) client `onToolCall` fires only when `!providerExecuted` (state-machine source: `if (onToolCall && !chunk.providerExecuted) await onToolCall(...)` on `tool-input-available`); (b) `convertToModelMessages` round-trip handling differs. For Strands/AgentCore server-side tools, `providerExecuted: true` is the semantically correct flag — but see Planner-must-decide #7: some consumers render `providerExecuted` tools differently, and the flag also suppresses client-side auto-execution flows. Either way, if the adapter emits `tool-output-available` itself, the client will not try to execute the tool.
- Client-executed tools (no `execute` on the server definition): emit `tool-input-available` and stop the step; the client runs `onToolCall`/`addToolOutput`, then resubmits the whole history (via `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls`) as a *new* POST whose last assistant message contains the tool part in `output-available` state. The server must recognize this continuation shape (§7.3). Whether v1 of the adapter supports client tools is Planner-must-decide #8.
- `preliminary: true` on `tool-output-available` allows streaming partial tool output; a later non-preliminary output for the same `toolCallId` replaces it. Legal and useful for long-running Strands tools, but optional.
- Parallel tool calls: multiple `toolCallId`s may be open simultaneously; deltas interleave by id. The state machine keys partial calls by `toolCallId`, so interleaving is safe.
- `dynamic: true` on tool chunks (or omitting the tool from the client's static set) yields `dynamic-tool` parts. A Strands agent's tool set is generally *not* known to the frontend's `UIMessage` generic, so **dynamic is the default-safe choice** unless the consumer declares matching `UITools`. Verified: `dynamic:true` input + output-error produced a well-formed `dynamic-tool` part with `state:'output-error'`.

Sources/files/data can appear anywhere inside a step (they are append-only parts): `source-url`, `source-document`, `file`, `data-*`. `message-metadata` can appear anywhere (merges into `message.metadata`; if the client configured `messageMetadataSchema`, the merged metadata is validated and a mismatch throws).

### 5.4 Errors

Three distinct error channels; the adapter needs a policy for each (Planner-must-decide #9):

1. **Stream-level `error` chunk** `{type:'error', errorText}` — client `onError(new Error(errorText))`, status becomes `error`. In `readUIMessageStream` it is reported via `onError` and the stream continues unless `terminateOnError`. This is the right channel for "the agent run failed" after streaming has begun. After an `error` chunk the adapter should close any open parts (emit `text-end` etc. first, or the parts stay `state:'streaming'` forever in the persisted message) and end the stream; emitting `finish` after `error` is legal but semantically muddy — `createUIMessageStream`'s own behavior on a thrown `execute` is to emit only the `error` chunk then `[DONE]` (verified by smoke test).
2. **Tool-level errors** — `tool-input-error` (bad input) and `tool-output-error` (execution failed). These keep the stream alive; the model-facing round-trip converts them to error tool results. Strands tool exceptions belong here, not in channel 1.
3. **Pre-stream HTTP errors** — non-2xx with text body ⇒ client `APICallError` with that text. Right channel for auth/validation failures before any chunk exists.

Error-text hygiene: `createUIMessageStream`'s default `onError` is `() => 'An error occurred.'` — "so server-side error details are not leaked to the client" (installed type doc). Verified: throwing `new Error('secret')` in `execute` produced `{"type":"error","errorText":"An error occurred."}`. The adapter should default to masking and let the consumer opt into richer messages — mirroring the SDK (§12).

### 5.5 Abort

- Client → server: `useChat.stop()` aborts the fetch; the route sees it as `req.signal` abort (Next.js) / the transport's `abortSignal`. The adapter must thread an `AbortSignal` into the AgentCore invocation and stop emitting; writing to a cancelled stream must be guarded (the writer pattern in `createUIMessageStream` tolerates this; a hand-rolled `ReadableStream` controller does not — `enqueue` after cancel throws, so the adapter's stream pump needs a closed-flag/`desiredSize` check or must build on `createUIMessageStream`).
- Server → client: the `abort` chunk `{type:'abort', reason?}`. In the client state machine it has **no case** (verified: `abort-chunk` smoke test produced no message and no error; the chunk is enqueued through). Its effect is on the *server* side of `createUIMessageStream` (`handleUIMessageStreamFinish` sets `isAborted`, outcome `aborted`) and on `onFinish({isAbort})` bookkeeping when the stream is processed by `AbstractChat`'s finish handler. Practically: emitting `abort` is how a server that *detects* cancellation (e.g. AgentCore session cancelled out-of-band) tells persistence callbacks the outcome was aborted rather than completed. A client-initiated stop does not need an `abort` chunk — the connection is already gone.
- Resumable mode flips the meaning of disconnect (§2.3): with `resume: true`, a dropped connection must *not* cancel the agent run. The adapter's abort policy must be explicit about which mode it assumes (Planner-must-decide #6).

### 5.6 What `createUIMessageStream` does for you (use it)

Signature (v7 installed types):

```ts
declare function createUIMessageStream<UI_MESSAGE extends UIMessage>(options: {
  execute: (options: { writer: UIMessageStreamWriterWithOutcome<UI_MESSAGE> }) => Promise<void> | void;
  onError?: (error: unknown) => string;
  originalMessages?: UI_MESSAGE[];
  onStepEnd?: UIMessageStreamOnStepEndCallback<UI_MESSAGE>;
  onStepFinish?: …; // deprecated alias
  onEnd?: UIMessageStreamOnEndCallback<UI_MESSAGE>;
  onFinish?: …;     // deprecated alias
  generateId?: IdGenerator;
}): ReadableStream<InferUIMessageChunk<UI_MESSAGE>>;

interface UIMessageStreamWriter<UI_MESSAGE extends UIMessage = UIMessage> {
  write(part: InferUIMessageChunk<UI_MESSAGE>): void;
  merge(stream: ReadableStream<InferUIMessageChunk<UI_MESSAGE>>): void;
  onError: ErrorHandler | undefined;
}
interface UIMessageStreamWriterWithOutcome<…> extends UIMessageStreamWriter<…> {
  setOutcome(outcome: UIMessageStreamOutcome): void; // {status:'completed'} | {status:'failed', error?} | {status:'aborted'} | {status:'unknown'}
}
```

Behaviors verified or read from installed source:

- Injects `messageId` into the `start` chunk (from `originalMessages` continuation logic or `generateId`).
- A throw in `execute` or a merged stream becomes an `error` chunk via `onError` (masked by default) and a `failed` outcome; the stream still closes cleanly with `[DONE]` after `createUIMessageStreamResponse`.
- `merge()` forwards another chunk stream and keeps the outer stream open until merged streams finish — the composition point if the adapter wants to merge e.g. a data-part stream with the agent stream. Official docs show exactly this pattern (`writer.merge(result.toUIMessageStream(...))`, https://ai-sdk.dev/v5/docs/reference/ai-sdk-ui/create-ui-message-stream).
- `onStepEnd`/`onEnd` receive the accumulated `UIMessage`(s) — the persistence hook. `onEnd` event: `{ messages, isContinuation, isAborted, outcome, responseMessage, finishReason? }`.
- It does **not** synthesize `start`/`finish` framing if you don't write it (verified: text-only writes produced text-only wire output). Framing is the adapter's job (§5.3).

Also available: `toUIMessageStream({ stream, tools?, sendReasoning?, sendSources?, sendStart?, sendFinish?, onError?, redactToolErrors?, messageMetadata?, originalMessages?, generateMessageId?, onStepEnd?, onEnd? })` converts an AI SDK `TextStreamPart` stream (from `streamText`) into UI chunks, and `toUIMessageChunk(part, options)` converts a single part. These are the SDK's own model→UI converters and are the closest in-SDK precedent for the adapter's shape (§12) — but they consume `TextStreamPart`, not Strands events, so the adapter cannot reuse them directly; it can mirror their option names (`sendReasoning`, `sendSources`, `onError`, `messageMetadata`) for familiarity.

`createUIMessageStreamResponse` options beyond `stream`: `status`, `statusText`, `headers`, `keepAliveMs`, `consumeSseStream`. For Next.js routes the adapter's top-level helper should return this `Response` (or expose the chunk stream and let the route wrap it — Planner-must-decide #3).


---

## 6. `useChat` surface the adapter must respect (client side)

From `@ai-sdk/react@4.0.212` installed types:

```ts
declare function useChat<UI_MESSAGE extends UIMessage = UIMessage>(options?: UseChatOptions<UI_MESSAGE>): UseChatHelpers<UI_MESSAGE>;
type UseChatHelpers<UI_MESSAGE extends UIMessage> = {
  readonly id: string;
  setMessages: …;
  error: Error | undefined;
} & Pick<AbstractChat<UI_MESSAGE>, 'sendMessage' | 'regenerate' | 'stop' | 'resumeStream' | 'addToolResult' | 'addToolOutput' | 'addToolApprovalResponse' | 'status' | 'messages' | 'clearError' | …>;
```

`ChatInit` options that interact with the adapter:

- `transport` — defaults to `DefaultChatTransport({ api: '/api/chat' })`.
- `messages` — initial history (persistence rehydration).
- `messageMetadataSchema` / `dataPartSchemas` — client-side validation of `messageMetadata` and `data-*` payloads; a server emitting metadata/data that fails these schemas throws client-side. The adapter cannot know these schemas; it must pass consumer-supplied metadata through untouched and type its data-part emission generically (§9.4).
- `onToolCall` — fires on `tool-input-available` when `!providerExecuted`; the callback calls `addToolOutput` (without awaiting) to complete client tools.
- `sendAutomaticallyWhen({ messages })` — decides resubmission after finish/tool-output/approval. Canonical predicates: `lastAssistantMessageIsCompleteWithToolCalls`, `lastAssistantMessageIsCompleteWithApprovalResponses` (both exported from `ai`).
- `onFinish({ message, messages, isAbort, isDisconnect, isError, finishReason })`, `onError`, `onData`.
- `resume?: boolean` (react-level) — resumable streams (§2.3).
- `status`: `'submitted' | 'streaming' | 'ready' | 'error'`.

The adapter is server-side; it does not ship client code. But its chunk choices determine which of these client paths fire (e.g. `providerExecuted` gates `onToolCall`; `finishReason: 'tool-calls'` + complete tool parts gate auto-resubmission). The README/examples the team ships must show the matching client configuration for whichever tool mode is chosen (Planner-must-decide #8).

---

## 7. Reverse direction: from `UIMessage[]` to the agent

### 7.1 What the route receives

`POST /api/agent` with JSON body `{ id, messages, trigger, messageId?, ...extra }` (§2.1). `messages: UIMessage[]` is the *full* history as the client holds it, including assistant tool parts in terminal states, `data-*` parts (non-transient), file parts (possibly data URLs), and message `metadata`. The last message is normally the new user message (`submit-message`) or the truncated history (`regenerate-message`).

Server-side validation: `validateUIMessages({ messages, metadataSchema?, dataSchemas?, tools? })` / `safeValidateUIMessages` — validates structure and, given `tools`, tool-part inputs/outputs against tool schemas. Official persistence guidance: "When processing messages on the server that contain tool calls, custom metadata, or data parts, you should validate them using `validateUIMessages` before sending them to the model" (https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence). The adapter's request-parsing helper should offer this validation (with the consumer's tools/schemas when provided) rather than trusting the body — the body is client-controlled.

### 7.2 `convertToModelMessages` and `ModelMessage` (the AI-SDK-native target shape)

```ts
// v6/v7 (installed v7 types):
declare function convertToModelMessages<UI_MESSAGE extends UIMessage>(
  messages: Array<Omit<UI_MESSAGE, 'id'>>,
  options?: {
    tools?: ToolSet;
    ignoreIncompleteToolCalls?: boolean;
    convertDataPart?: (part: DataUIPart<InferUIMessageData<UI_MESSAGE>>) => TextPart | FilePart | undefined;
  },
): Promise<ModelMessage[]>;
```

- **v5 returns `ModelMessage[]` synchronously; v6/v7 return a Promise** (verified at runtime in all three scratch installs: v5 `convert returns Array`, v6/v7 `convert returns Promise`). `await` works on both (awaiting a non-Promise is a no-op), so adapter code that always `await`s is cross-major safe at runtime; the *type* differs, which matters for a peer-typed library (§11).
- Conversion behavior (from installed implementation + docs): text parts → text content; file parts → file/image parts; tool parts in `output-available`/`output-error`/`output-denied` → assistant tool-call + tool-result message pairs (using `tools` to shape outputs via each tool's `toModelOutput` when provided); incomplete tool calls (`input-streaming`/`input-available` without output) are dropped or kept per `ignoreIncompleteToolCalls`; `data-*` parts are dropped unless `convertDataPart` maps them; `step-start` parts delimit assistant steps (each step becomes its own assistant+tool message group); reasoning parts → reasoning content (with provider metadata preserved for round-trip); `providerMetadata` on parts maps to `providerOptions` on model parts.
- `ModelMessage = SystemModelMessage | UserModelMessage | AssistantModelMessage | ToolModelMessage` (from `@ai-sdk/provider-utils`):
  - `SystemModelMessage = { role:'system'; content: string; providerOptions?; summary? }`
  - `UserModelMessage = { role:'user'; content: string | Array<TextPart | ImagePart | FilePart>; providerOptions?; summary? }`
  - `AssistantModelMessage = { role:'assistant'; content: string | Array<TextPart | CustomPart | FilePart | ReasoningPart | ReasoningFilePart | ToolCallPart | ToolResultPart | ToolApprovalRequest>; providerOptions?; summary? }`
  - `ToolModelMessage = { role:'tool'; content: Array<ToolResultPart | ToolApprovalResponse>; providerOptions?; summary? }`
  - `ToolCallPart = { type:'tool-call'; toolCallId; toolName; input; providerExecuted?; providerOptions? }`, `ToolResultPart = { type:'tool-result'; toolCallId; toolName; output: ToolResultOutput; … }` where `ToolResultOutput` is a tagged union (`{type:'text', value}` | `{type:'json', value}` | `{type:'error-text', value}` | `{type:'error-json', value}` | `{type:'content', value: …}` | `{type:'execution-denied', reason?}`).

For the Strands adapter, `ModelMessage` is *not* the target — the canonical contract is. But `convertToModelMessages` is the reference implementation for "how UI history becomes model history," including its edge-case decisions (incomplete calls, data parts, step splitting). The planner should treat its behavior as the spec to mirror for the UI→canonical direction, and decide explicitly where the adapter delegates to it vs reimplements (Planner-must-decide #10). Delegating has a cost: it requires a `ToolSet` for faithful tool round-trips and it bakes in AI-SDK model semantics the canonical layer may not want.

Smoke evidence:

```text
MODEL [{"role":"user","content":[{"type":"text","text":"hello"}]}]
```

### 7.3 Continuation shapes the server must recognize

Three non-fresh-turn shapes arrive at the route:

1. **Client-tool continuation**: last message is `assistant`, its last step contains tool parts now in `output-available`/`output-error` (client executed them), and the client resubmitted automatically. The server must continue the agent loop from those tool results, not start a new user turn. Detection helper on the client side is `lastAssistantMessageIsCompleteWithToolCalls`; the server needs the equivalent check over the received `messages` (the same exported function works server-side — it is a pure function over `UIMessage[]`).
2. **Approval continuation**: last assistant step has `approval-responded` parts (user approved/denied via `addToolApprovalResponse`). Approved calls must now execute (server-side) or be sent to the provider; denied calls become `execution-denied` tool results. `lastAssistantMessageIsCompleteWithApprovalResponses` is the predicate.
3. **Regenerate**: `trigger:'regenerate-message'`, history pre-truncated by the client (§2.1). Treat as a fresh generation over the given history; if persisting, replace the message at `messageId` rather than appending a sibling.

How much of this the adapter handles vs leaves to the consumer's route is a core API-design decision (Planner-must-decide #5, #8). At minimum the adapter's request helper should *classify* the incoming turn (fresh / tool-continuation / approval-continuation / regenerate) so the consumer doesn't re-derive it.

---

## 8. Testing: simulating useChat consumption

Public, supported utilities (verified in installed v7 exports):

| Utility | Import | Use for adapter QA |
|---|---|---|
| `readUIMessageStream({ message?, stream, onError?, terminateOnError? })` | `ai` | **Primary oracle.** Runs the real client state machine; yields successive `UIMessage` snapshots. Assert final message deep-equals expected; run with `terminateOnError: true` so invariant violations fail the test instead of being swallowed. Passing `message` seeds a resumed/continuation message. |
| `uiMessageChunkSchema` | `ai` | Validate every emitted chunk against the wire schema (catches bad field types the TS types might miss after JSON round-trip). |
| `createUIMessageStreamResponse` + `response.text()` | `ai` | Assert exact SSE bytes: `data: {…}\n\n` framing, terminal `data: [DONE]\n\n`, and the five `UI_MESSAGE_STREAM_HEADERS`. |
| `DefaultChatTransport` with fake `fetch` | `ai` | End-to-end: capture the request the client would send; feed the adapter's `Response` back through `sendMessages` and assert the chunk stream parses. Proves transport-level compatibility, including `[DONE]` handling. |
| `convertArrayToReadableStream`, `convertReadableStreamToArray`, `simulateReadableStream`, `mockId`, `mockValues` | `ai/test` | Build chunk streams from arrays; drain streams to arrays for assertions; deterministic ids. |
| `MockLanguageModelV4` (+ V3), `MockProviderV4`, … | `ai/test` | Only needed if tests exercise `streamText`/`toUIMessageStream` reference behavior; not needed for the adapter itself. |
| `validateUIMessages` / `safeValidateUIMessages` | `ai` | Assert the final accumulated message is a valid `UIMessage` (and tool parts validate against a test `ToolSet`). |
| `AbstractChat` (subclass with in-memory `ChatState`) | `ai` | Heaviest fidelity: drives the full chat lifecycle (`sendMessage` → transport → state machine → `onFinish`). The React `Chat` class does this with React state; a test subclass with a trivial state object is feasible and is how the SDK's own tests exercise `AbstractChat`. Worth one integration test; `readUIMessageStream` covers the rest. |

Not available: `processUIMessageStream` is internal (not exported from `ai` or `ai/ui` in v7; verified). Tests must go through `readUIMessageStream`/`AbstractChat`, which is fine — they wrap the same code.

Recommended QA matrix (for the planner/QA, AI-SDK side only):

1. Golden-stream tests: canned Strands-side event sequences → assert exact chunk arrays (ids normalized via injected `generateId`/`mockId`).
2. Oracle tests: every golden stream also passes `readUIMessageStream({terminateOnError:true})` and yields the expected final `UIMessage`; every chunk passes `uiMessageChunkSchema`.
3. Wire tests: SSE bytes + headers via `createUIMessageStreamResponse`; `DefaultChatTransport` fake-fetch round-trip.
4. Negative tests: upstream error mid-text (parts closed, `error` chunk, masked text), tool exception (`tool-output-error`, stream continues), abort mid-stream (no enqueue-after-cancel throw; outcome aborted), partial tool JSON split across many deltas including splits inside strings/escapes.
5. Cross-major: run the oracle tests against `ai@5`, `ai@6`, `ai@7` installs (the chunk subset is common; the reader behavior for the subset is identical in the three installed builds for every case smoke-tested here — planner to confirm the matrix is worth it, §11).

---

## 9. Gotchas and edge cases

### 9.1 Partial tool-input JSON (`tool-input-delta`)

The client accumulates `inputTextDelta` strings into `partialToolCalls[toolCallId].text` and best-effort parses with `parsePartialJson` (exported from `ai`): incomplete JSON yields a `DeepPartial` input for rendering; unparseable prefixes yield `undefined` input until enough text arrives. With `inputEncoding: 'text'` (v6+), the accumulated text is used as-is (for tools whose input is a raw string, not JSON). Consequences for the adapter:

- Deltas may split anywhere (mid-string, mid-escape, mid-number). The adapter must forward Strands' raw partial-JSON fragments verbatim as `inputTextDelta` — never re-serialize a partially-parsed object, which would corrupt the accumulation.
- The final `tool-input-available.input` must be the *parsed* value (any JSON value, `unknown` in the type). If Strands delivers the complete input as one JSON string, the adapter parses it once at the end; a parse failure at that point should become `tool-input-error` with the raw input attached, not a stream-level `error`.
- `rawInput` on the persisted part: while `input-streaming`, the client stores the accumulated raw text so a persisted-and-resumed message can continue appending deltas. Official persistence docs call this out explicitly: "Persist the complete UI message, including this field, so a resumed stream can append later tool-input deltas to the exact text received before the interruption" (https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence). If the adapter supports resume/continuation of a persisted partial message, it must respect existing `rawInput` (the state machine seeds `partialToolCalls` from it — verified in `createStreamingUIMessageState`).

### 9.2 Dynamic vs static tools

Static tool parts are typed `tool-{name}` and validated/rendered against the client's `UITools` generic. If the server emits a static chunk for a tool the client doesn't declare, the part still materializes (the state machine creates `tool-{name}` parts dynamically), but `validateUIMessages` with a `tools` set will flag it, and typed consumers get `unknown`-ish rendering. `dynamic: true` forces `dynamic-tool` parts with `toolName` as data. Strands tools are server-defined and typically unknown to the frontend bundle → default to dynamic; allow the consumer to declare known tools to opt into static parts (Planner-must-decide #7). Note `DynamicToolUIPart.dynamic?: false` quirk: a static part normalized to dynamic (schema unavailable at validation time) keeps `dynamic: false` to preserve its origin — round-trip code must not treat `dynamic-tool` + `dynamic:false` as truly dynamic.

### 9.3 `providerMetadata`, `toolMetadata`, `title`

- `providerMetadata` (`Record<string, JSONObject>`) rides on most chunks and lands on parts (`callProviderMetadata` vs `resultProviderMetadata` split for tools). It round-trips through persistence and `convertToModelMessages` (→ `providerOptions`). Use it for Strands/AgentCore correlation ids *only if* they are JSON-safe and safe to expose to the browser — everything in a chunk is visible to the client. Never put secrets, signed URLs, or internal ARNs there.
- `toolMetadata` (v6+, `JSONObject`) is the tool-scoped equivalent (e.g. display hints). v5 chunks don't have it; emitting it to a v5 client is harmless on the wire (`looseObject` schema tolerates unknown fields) but the v5 state machine ignores it. Safe to emit within a v6+ peer range; strip or keep under a v5-inclusive range (it is ignored, not rejected — verified schema style, but planner should confirm with a v5 oracle test if v5 is supported).
- `title` (v6+) is a human-readable tool-call title for UI rendering.

### 9.4 Message metadata and data parts

- Metadata flows: `start.messageMetadata` → `message-metadata` chunks → `finish.messageMetadata`, each *merged* into `message.metadata` (shallow merge via `mergeObjects` in the state machine; later keys win). If the client set `messageMetadataSchema`, the merged result is validated on every update and a mismatch throws. The adapter should type metadata generically (`UIMessageChunk<METADATA, DATA>`) and never invent metadata keys of its own in the consumer's namespace; SDK/adapter-internal telemetry belongs in `data-*` transient parts or nowhere.
- Data parts: `data-{name}` with `transient: true` → `onData` only (status/progress events — the right channel for "agent is thinking / tool X started" ephemera that shouldn't persist). Without `transient`, they persist as parts and round-trip to the server on the next POST (where `convertToModelMessages` drops them unless `convertDataPart` maps them). With `id`, updates replace in place. Client `dataPartSchemas` validate payloads per name. The adapter's contract layer should map Strands lifecycle events (e.g. agent loop start, tool start) to transient data parts *optionally* — some consumers will want them, others will want a clean transcript (Planner-must-decide #11).

### 9.5 Reasoning

Reasoning chunks produce `reasoning` parts with `state: 'streaming' | 'done'`. Whether reasoning is *shown* is a client rendering choice; whether it is *sent* is a server choice (`toUIMessageStream` defaults `sendReasoning: true` in the SDK's converter — the .NET port's docs state the same defaults: `SendReasoning` default true, `SendSources` default false). Strands/Bedrock reasoning content (e.g. extended-thinking blocks, including signature/redacted variants) raises two questions for the planner: (a) redacted reasoning has no UI chunk — it can only round-trip via `providerMetadata` on a reasoning part (the model-message side has `ReasoningPart` with provider options for exactly this); (b) reasoning signatures needed for multi-turn continuation must survive the UI round-trip or the next turn breaks. This is the single most lossy seam in the UI protocol (Planner-must-decide #12). If the canonical contract carries reasoning signatures, the AI-SDK side must stash them in `providerMetadata` under a namespaced key and restore them on the reverse path.

### 9.6 Resumable streams (out of scope, noted)

Full support needs: server keeps producing after disconnect, stores the SSE stream (the `consumeSseStream` tee + a stream store keyed by chat id), `GET {api}/{id}/stream` replay, `204` when inactive, and a separate stop endpoint for explicit cancellation (§2.3). `DefaultChatTransport` v7 adds `resumeStreamIsReplay` (default `true`): replay-from-start streams reset client state on the first `start` chunk. The adapter should not preclude this: emitting a well-formed `start` with stable `messageId` and keeping chunk production independent of the HTTP connection lifecycle (i.e. the chunk `ReadableStream` outlives any single `Response`) is sufficient future-proofing for v1.

### 9.7 Sources, files, citations

- `source-url`/`source-document` are append-only; there is no "update source" chunk. Dedupe by `sourceId` is the adapter's job if the upstream repeats sources.
- `file` chunks: `url` may be hosted or a data URL. Large base64 payloads in SSE are legal but inflate every persisted message and every subsequent POST body (the full history round-trips). Prefer hosted URLs; if Strands returns inline bytes, the adapter needs a consumer hook to offload (Planner-must-decide #13).
- `text-end.citations` (v7-only) attaches citation objects to a text part — distinct from `source-*` parts ("References supporting this text, separate from retrieved sources"). Under a v6-inclusive peer range, citations must degrade to `source-url` parts or `providerMetadata`.

### 9.8 Approvals (v6+)

`tool-approval-request` → part state `approval-requested`; the user acts via `addToolApprovalResponse({ id, approved, reason })`; resubmission carries `approval-responded`; the server then executes (→ `tool-output-*`) or the stream carries `tool-output-denied`. v7 adds the `tool-approval-response` *chunk* (server-originated approval outcomes, e.g. automatic approvals with `isAutomatic`). Signature fields (`signature`, `inputSchemaInput`) exist to prevent client tampering with approved inputs — if the adapter supports approvals, it must not let a client-modified `input` execute without revalidation (`validateUIMessages` with tools does this). Strands has interrupt/human-in-the-loop patterns; mapping them to approvals vs client-tools is Planner-must-decide #8/#14.

### 9.9 Smaller traps

- **Empty text parts**: `text-start` immediately followed by `text-end` yields a persisted empty text part. Harmless but noisy; the adapter should suppress zero-delta text parts (open lazily on first non-empty delta).
- **Whitespace-only deltas** are meaningful content; never trim.
- **`finish` without `finishReason`** is legal; consumers' `onFinish` then gets `finishReason: undefined`. Always send one (`'stop'` default; `'tool-calls'` when ending for client tool execution; `'length'`/`'content-filter'`/`'error'`/`'interrupted'` when the upstream says so).
- **Multiple `start` chunks**: a second `start` with a different `messageId` mid-stream re-ids the message (and, under replay-resume, resets state). Emit exactly one `start`, first.
- **Chunk JSON must be JSON**: `undefined` fields vanish in `JSON.stringify` (fine), but `BigInt`, `Date` (becomes string — silently changes type), `Map`/`Set` (become `{}`), and circular structures (throw) in `input`/`output`/`data`/`providerMetadata` corrupt or crash the stream. The adapter needs a JSON-safety normalization step for tool inputs/outputs coming from Strands (Planner-must-decide #15).
- **Backpressure**: `ReadableStream` pull-based flow works through `createUIMessageStreamResponse`; a push-everything-immediately adapter defeats it and buffers unboundedly for slow clients. The adapter's pump should respect `writer`/`controller.desiredSize` semantics — `createUIMessageStream`'s writer is fire-and-forget `write()` calls, so pacing is the adapter's responsibility (await upstream events; don't pre-drain).
- **Next.js specifics**: route handlers must not buffer (the `x-accel-buffering: no` header helps behind proxies); long agent runs may need `export const maxDuration` raised — consumer-side concern, but the adapter README should mention it. Edge runtime: everything here is web-standard (`ReadableStream`, `Response`, `TextEncoder`) and edge-safe; `pipeUIMessageStreamToResponse` is the only Node-only helper.


---

## 10. v5 vs v6 vs v7 — differences that matter to an adapter

Primary evidence: side-by-side diff of the three installed packages (`ai@5.0.302`, `ai@6.0.351`, `ai@7.1.16`) in scratch dirs. Secondary migration write-ups are cited where used and labeled as such.

### 10.1 Chunk vocabulary diff (from installed `.d.ts` unions)

| | v5 | v6 | v7 |
|---|---|---|---|
| Fixed chunk types | 24 + `data-*` | 26 + `data-*` | 29 + `data-*` |
| `tool-approval-request` | — | ✅ | ✅ (+`reason?`, `isAutomatic?`) |
| `tool-output-denied` | — | ✅ | ✅ |
| `tool-approval-response` chunk | — | — | ✅ |
| `custom`, `reasoning-file`, `reset-step`, `steering-message` | — | — | ✅ |
| `abort.reason` | — (bare `abort`) | ✅ | ✅ |
| `tool-input-start.inputEncoding` | — | ✅ | ✅ |
| `toolMetadata`, `title` on tool chunks | — | ✅ | ✅ |
| `providerMetadata` on `tool-output-available/error` | — | ✅ | ✅ |
| `text-end.citations`, `file.filename` | — | — | ✅ |
| `file` chunk fields | `url, mediaType, providerMetadata?` | same | + `filename?` |

The common subset (24 types) covers the entire core adapter need: text, reasoning, tools (input streaming/available/error, output available/error), sources, file, data, steps, start/finish, error, abort, message-metadata. Everything outside the subset is an enhancement (approvals, citations, steering, reset) the adapter can feature-gate.

### 10.2 API/behavior diffs

| Surface | v5 | v6 | v7 |
|---|---|---|---|
| `convertToModelMessages` | **sync** → `ModelMessage[]` | **async** → `Promise<ModelMessage[]>` | async |
| `isToolUIPart` | static tools only | static **and** dynamic (`isStaticToolUIPart` is the static-only check) | same as v6; `isToolOrDynamicToolUIPart` removed |
| Tool part states | 4 (`input-streaming`, `input-available`, `output-available`, `output-error`) | 7 (+ `approval-requested`, `approval-responded`, `output-denied`) | 7 |
| `createUIMessageStream` callbacks | `onFinish`, `onStepFinish` | same | `onEnd`/`onStepEnd` primary; `onFinish`/`onStepFinish` kept as deprecated aliases; writer gains `setOutcome` |
| Stream→response helpers | `result.toUIMessageStreamResponse()` on `streamText` result | same | standalone `toUIMessageStream({stream})` + `createUIMessageStreamResponse({stream})` (result method gone) |
| `UI_MESSAGE_STREAM_HEADERS` | identical five headers | identical | identical |
| Request body (`DefaultChatTransport`) | `{...body, id, messages, trigger, messageId}` | same | same |
| Node / modules | Node ≥18 | Node ≥18 (installed pkg; some guides say v6 dropped 18 — the installed `engines` field says `>=18`, trust the package) | Node ≥22, ESM-only |
| Exports | `.`, `./internal`, `./test` | same | + `./ui` |
| `useChat` client API | transport-based (`sendMessage`, `parts`) | same | same (no breaking `useChat` change in v7 per migration write-ups) |

Secondary-source claims (not verified against official docs by R1; planner may verify if load-bearing): AI SDK 5 support ends end of 2026 and AI SDK 6 support ends 2027-06-01 (dev.to migration write-up, crawled 2026-12-20); v7 rejects `{role:'system'}` messages inside `messages` by default in `streamText` (same source; relevant only if the adapter routes history through `streamText`, which it should not need to). The v5→v6 and v6→v7 official migration guides exist under ai-sdk.dev/docs/migration-guides/ (the 5.0 guide was located: https://ai-sdk.dev/docs/migration-guides/migration-guide-5-0); R1's installed-package diffs above are the primary evidence and are sufficient for peer-range decisions.

### 10.3 What this means for the adapter

- Emitting only the common subset ⇒ one code path serves v5+v6+v7 on the wire.
- Approvals require v6+; citations/`reset-step`/`steering-message`/`custom`/`reasoning-file` require v7. If the canonical contract wants these, they must be capability-gated (options flag or peer-major detection), never emitted unconditionally under a wide peer range.
- Calling `convertToModelMessages` (if the design delegates to it) must `await` — runtime-safe on all three, but the *types* differ per major, so a library typed against v7's `Promise<…>` signature will mislead v5 consumers at compile time. Avoid depending on its type in public signatures (§11).
- `onFinish` vs `onEnd`: if the adapter wraps `createUIMessageStream`, pass both? No — pass `onEnd`/`onStepEnd` under v7 types and `onFinish`/`onStepFinish` under v5/v6 types; at runtime v7 honors the deprecated aliases, v5/v6 ignore unknown options silently… but silently ignoring `onEnd` on v6 would break persistence callbacks. The safe cross-major pattern is to pass *both* names pointing at the same handler (each major reads the name it knows; v7 prefers `onEnd` and treats `onFinish` as its alias — passing both with the same function risks double-invocation on v7 if both fire; installed v7 code deprecates `onFinish` *as* `onEnd`'s alias, and R1 did not verify double-fire behavior). Planner must decide: feature-detect, dual-pass with a once-guard, or narrow the peer range (§11).

---

## 11. Recommended `peerDependency` range for `ai`

**Recommendation: `"ai": "^6.0.0 || ^7.0.0"` as the declared, CI-tested peer range for v1 of the adapter, with the emitted chunk subset kept within the v5∩v6∩v7 common vocabulary so that widening to `^5.0.0 || ^6.0.0 || ^7.0.0` remains a one-line change plus one CI matrix entry.**

Reasoning:

1. **The user's app version is unknown.** The adapter must work in *her* Next.js app, whose `ai` version R1 cannot see. The planner/manager must check her `package.json` (Planner-must-decide #1). If she is on v5, the range must include v5 or the install fails with a peer conflict — the exact "hacky install" outcome the user forbade.
2. **v6+v7 cover the actively-supported present.** v7 is latest (2026-06-25 major, patches through 2026-12-20); v6 received a patch 2026-12-18 and (per secondary sources) is supported into 2027. v5's support window is closing (secondary source: end of 2026) — including it is cheap on the wire (common subset) but adds a third type-surface to compile against (`convertToModelMessages` sync type, no `toolMetadata`/`inputEncoding`/approvals in types).
3. **Types are the real cost of a wide range, not runtime.** The wire subset is identical; runtime behavior for the subset matched across all three builds in every smoke test. The friction is TypeScript: chunk types gain optional fields per major (harmless — extra optional fields in v7 types don't break v6-typed consumers), but callback names (`onEnd` vs `onFinish`) and `convertToModelMessages`' return type genuinely differ. Mitigations, in order of preference:
   - Type the adapter's public surface against the *subset* it emits (its own chunk type or `UIMessageChunk` narrowed), and keep `ai` types at the boundary only. This aligns with the pluggable contract-layer design: the canonical core should not import `ai` at all; only the AI-SDK edge module does.
   - In the edge module, avoid `createUIMessageStream` callback-name dependence by using the raw `ReadableStream<UIMessageChunk>` + `createUIMessageStreamResponse` path (both names stable across majors) and implementing persistence callbacks in adapter code over `readUIMessageStream`-style accumulation. This sidesteps the `onEnd`/`onFinish` split entirely.
   - If `createUIMessageStream` is used, resolve the dual-pass question with a v7 runtime test before shipping (§10.3).
4. **Node/ESM floor:** v7's Node ≥22 + ESM-only means a v7-inclusive adapter should itself ship ESM (with CJS interop only if the planner wants v5/v6 CJS consumers — Next.js App Router consumers are ESM-first; a dual build is low-value). Declare `engines.node: >=18` if v6 is the floor, `>=22` only if the range narrows to v7-only.
5. **`@ai-sdk/react` should not be a peer dep of a server adapter.** The adapter runs in the route; `useChat` lives in the browser bundle. Peer-depend on `ai` only. (If a future client helper ships, it peers on `@ai-sdk/react` separately, remembering the major offset: react 2↔ai5, 3↔ai6, 4↔ai7.)
6. **`zod`**: `ai` peers on `zod ^3.25.76 || ^4.1.8`. The adapter should not add its own zod peer unless it exposes zod-typed APIs; validation via `validateUIMessages`/`uiMessageChunkSchema` works without the consumer installing zod for the adapter's sake (they already have it for `ai`).

If the planner narrows to v7-only (`^7.0.0`), the adapter gains: `setOutcome`, `reset-step`, citations, `tool-approval-response` chunk, `./ui` subpath imports, and simpler types — at the cost of excluding any v6 app (plausibly including the user's). R1 recommends against v7-only until the user's version is confirmed.

---

## 12. Code-style / API-design implications of the AI SDK surface

*(Per manager steering note: patterns the SDK itself uses that the adapter should mirror. General TS standards are R5's brief; this section is AI-SDK-specific.)*

1. **Options-object APIs everywhere.** `createUIMessageStream({ execute, onError, originalMessages, … })`, `createUIMessageStreamResponse({ stream, status, headers, keepAliveMs })`, `readUIMessageStream({ stream, message, onError, terminateOnError })`, `new DefaultChatTransport({ api, headers, body, prepareSendMessagesRequest })`. No positional-arg soup, no builder chains. The adapter's public functions should take a single options object with the same naming habits (`stream`, `onError`, `generateId`, `abortSignal`).
2. **Discriminated unions + exhaustive handling.** `UIMessageChunk` and `UIMessagePart` are `type`-discriminated unions; the SDK's own state machine is one big `switch (chunk.type)` with a `default` that handles the open `data-*` family. The adapter's Strands→chunk translator should mirror this: exhaustive `switch` with a `never` check on the canonical event union, and an explicit default policy (ignore-with-warning vs throw) for unknown upstream events. Note the SDK's `default` does *not* throw on unknown types post-schema — unknown non-`data-` chunks are silently enqueued through. For an adapter, silent-drop vs fail-fast is a deliberate choice to surface in options (e.g. `onUnknownEvent`).
3. **Errors: typed classes + masked-by-default messages.** `UIMessageStreamError` carries structured fields (`chunkType`, `chunkId`) and a human message naming the invariant and the fix ("Ensure a \"text-start\" chunk is sent before…"). `createUIMessageStream` masks error text by default (`'An error occurred.'`) and lets `onError: (error: unknown) => string` opt into detail. The adapter should: (a) throw/emit typed errors with machine-readable codes for its own invariant violations, (b) default to masked client-facing text with an `onError` formatter option named exactly that, (c) never leak upstream exception messages into `errorText` by default.
4. **Writer/stream duality.** The SDK offers both push-style (`writer.write`/`merge` inside `execute`) and pull-style (`ReadableStream<UIMessageChunk>`, `toUIMessageStream`). The adapter should expose the pull-style core (an async-iterable/`ReadableStream` transform — composable, testable, transport-agnostic) and optionally a `createUIMessageStream`-compatible writer adapter on top. This matches the pluggable contract-layer requirement: canonical events → chunk stream → (writer | Response) are separate, composable stages.
5. **Naming mirrors the domain, not the implementation.** `sendReasoning`, `sendSources`, `sendStart`, `sendFinish`, `redactToolErrors`, `messageMetadata` (from `toUIMessageStream` options). The adapter should reuse these option names where semantics match, so AI-SDK users need no new vocabulary. New options should follow the same verb/noun style (`sendToolInputDeltas`, `includeLifecycleData`…).
6. **Generics carry the consumer's types.** `UIMessage<METADATA, DATA_PARTS, TOOLS>`, `InferUIMessageChunk<T>`, `InferUITools<T>`. The adapter's chunk-emitting functions should be generic over the consumer's `UIMessage` type so `data-*` and metadata stay typed end-to-end, with `UIMessage` as the default. Avoid `any` at the boundary; use `unknown` + narrowing like the SDK does (`input: unknown`, `output: unknown` on tool chunks).
7. **`AbortSignal` threading is idiomatic.** Transports take `abortSignal`; `streamText` takes `abortSignal`. The adapter's options should accept `abortSignal?: AbortSignal` and thread it to the AgentCore call and to its own stream pump (stop emitting, close open parts, settle outcome as aborted).
8. **`generateId` injection.** `createUIMessageStream({ generateId })`, `ChatInit.generateId`, `mockId` in tests. The adapter should accept `generateId?: () => string` for part/message ids — deterministic tests and consumer id schemes both depend on it.
9. **Deprecated aliases are kept, not broken.** v7 keeps `onFinish`/`onStepFinish` working while steering to `onEnd`/`onStepEnd`. Lesson for the adapter's own evolution: ship aliases with `@deprecated` JSDoc rather than breaking renames within a major.
10. **Subpath exports for test utilities.** `ai/test` isolates mocks from the production bundle. The adapter should do the same (`<pkg>/test` exporting fake Strands event sources / chunk-stream assertions) so consumers' test code doesn't pull test helpers into prod.
11. **JSDoc on every public symbol, with `@param`/`@returns` and behavior notes** (the installed `.d.ts` files are heavily documented, including defaults and deprecation paths). The adapter's public API should meet the same bar; the manager brief's "every non-obvious API choice cites the doc/version" maps naturally onto JSDoc `@see` links to ai-sdk.dev pages.
12. **Loose wire schema, strict types.** `uiMessageChunkSchema` uses `looseObject` (tolerates extra fields) while the TS union is precise. The adapter should validate *outbound* chunks strictly in tests (schema + oracle) but tolerate *inbound* extra fields from clients (forward compatibility), mirroring this asymmetry.

---

## 13. Open questions / risks for the planner

- **R-1. The user's installed `ai`/`@ai-sdk/react` versions are unknown.** Everything about peer range and feature gating depends on it. Mitigation: manager checks her `package.json` before planning locks the range.
- **R-2. Reasoning signature round-trip (§9.5)** is the most likely silent-failure seam: if Bedrock/Strands requires reasoning signatures to continue a multi-turn conversation and the UI round-trip drops them, turn 2 fails. Needs a Strands-side finding (R2/R3) joined with the `providerMetadata` stash design here.
- **R-3. `onEnd`/`onFinish` dual-pass behavior on v7 is unverified** (double-fire risk). One 10-line runtime test settles it; needed only if the design wraps `createUIMessageStream`.
- **R-4. Client-tool and approval support scope** (§7.3, §9.8) is the biggest API-surface fork: server-tools-only is a much smaller adapter than full bidirectional tool/approval bridging. Strands' interrupt model (R2/R3 findings) should drive this.
- **R-5. History ownership**: `useChat` sends full history every POST. Does the adapter forward full history to AgentCore (stateless route, AgentCore session per chat id) or send only the new turn (stateful session)? The AI-SDK side supports both (`prepareSendMessagesRequest` can trim client-side; server can extract last-turn). This is an architecture decision with cost/latency consequences, not an AI-SDK constraint.
- **R-6. Persistence**: `createUIMessageStream`'s `onEnd`/`onStepEnd` + `originalMessages` give a clean persistence story, but only if the route loads/saves messages. Whether the adapter ships persistence helpers or leaves storage to the consumer affects the API shape (§5.6).
- **R-7. v5 oracle parity**: R1 smoke-tested v7 deeply and v5/v6 for headers/body/convert-sync/chunk-unions. Full oracle parity (every §8 test on all three majors) is asserted by schema/header identity but not exhaustively proven. If v5 enters the peer range, QA must run the matrix.
- **R-8. `data-*` schema validation client-side**: consumers with `dataPartSchemas` will throw on adapter-emitted data parts that don't match. The adapter must namespace its data part names (e.g. `data-strands-*`… naming is planner's call) and document that consumers with strict schemas need entries for them, or emit lifecycle data only when opted in.
- **R-9. File/media size**: inline file data URLs round-trip in every POST body (§9.7). If Strands tools return images/files, the adapter needs an offload hook or history will bloat fast.
- **R-10. Proxy buffering in the user's deployment**: SSE through Next.js on Vercel vs self-hosted differs; `x-accel-buffering: no` + `keepAliveMs` cover the known cases. The README should note `maxDuration` and proxy settings; QA can't fully verify her deployment from here.

---

## 14. Planner must decide

1. **Confirm the user's `ai` + `@ai-sdk/react` versions** (read her `package.json`) and lock the peer range: R1 recommends `^6.0.0 || ^7.0.0` (widen to include `^5.0.0` iff she is on v5 or the team accepts the third CI matrix entry). Decide ESM-only vs dual build and the `engines.node` floor accordingly.
2. **Emission architecture**: raw `ReadableStream<UIMessageChunk>` core + `createUIMessageStreamResponse` at the edge (R1 preference; avoids callback-name split), vs building on `createUIMessageStream`'s writer (gains id injection + outcome tracking; incurs R-3 verification). Decide where `start`/`finish` framing is synthesized (R1: always emit full frame, §5.3).
3. **Public API shape**: top-level helper returning `Response` for a Next.js route vs composable stream transforms vs both (R1: both, layered — chunk stream core, Response helper on top, mirroring §12.4). Include a request-parsing/validation helper for the POST body, or leave `req.json()` to the consumer?
4. **Request-body contract**: assume `DefaultChatTransport` default body `{id, messages, trigger, messageId}` or accept `messages` handed in directly (supporting custom `prepareSendMessagesRequest`)? R1: support both — parse helper for the default shape, core functions take `UIMessage[]`.
5. **Turn classification & history handling**: does the adapter classify fresh/tool-continuation/approval-continuation/regenerate turns (§7.3) and handle each, or expose classification and let the consumer route? Does it forward full history or last-turn-only to AgentCore (R-5)? How are regenerate overwrites persisted?
6. **Abort & resumable policy**: v1 = client-stop cancels the AgentCore run (thread `AbortSignal`, settle aborted), resumable streams deferred but not precluded (§9.6)? Or resumable from day one (stream store + `GET …/stream` + stop endpoint)? R1: former.
7. **Tool rendering mode**: dynamic tools by default (`dynamic: true`), static when the consumer declares `UITools`? `providerExecuted: true` for Strands server-side tools — confirm semantics against consumer rendering expectations (§5.3).
8. **Client-executed tools & approvals in v1?** Server-tools-only (smaller, matches AgentCore reality) vs full bidirectional (client tools via `onToolCall`/`addToolOutput`, approvals via `tool-approval-*`). Decide based on Strands interrupt findings; R1: server-tools in v1, design the contract so client tools/approvals slot in without breaking changes.
9. **Error policy**: masking default (`'An error occurred.'`) with `onError` formatter opt-in (mirror SDK)? Which upstream failures become stream `error` vs `tool-output-error` vs pre-stream HTTP errors? Close-open-parts-before-error as an invariant?
10. **Reverse-direction implementation**: delegate history conversion to `convertToModelMessages` (async-awaited, needs `ToolSet`) as an intermediate, or convert `UIMessage[]` → canonical contract directly, mirroring its edge-case behavior (§7.2)? R1: direct conversion; use `convertToModelMessages` behavior as the spec and as a test oracle where shapes overlap.
11. **Lifecycle/data parts**: map Strands lifecycle events to transient `data-*` parts? Opt-in or default-on? Namespace for data part names (R-8)? Sources on/off by default (SDK converter defaults `sendSources: false` — mirror or diverge)?
12. **Reasoning handling**: send reasoning by default? How are redacted blocks/signatures preserved through the UI round-trip (`providerMetadata` stash under what key)? What happens when the consumer's `UIMessage` generic has no room for it?
13. **Files**: hosted-URL only, data-URL passthrough, or consumer offload hook for inline bytes (R-9)? Size limits?
14. **Approval mapping** (if #8 includes approvals): Strands interrupts → `tool-approval-request` with signed `inputSchemaInput`? Who validates approved inputs on resubmission?
15. **JSON-safety normalization**: where does tool input/output sanitization live (canonical layer or AI-SDK edge)? Policy for non-JSON values: coerce, stringify, or `tool-output-error`?
16. **Persistence helpers**: ship `onEnd`-style persistence hooks / `originalMessages` support, or document the pattern and leave storage to the consumer (R-6)?
17. **Test matrix**: `readUIMessageStream` oracle + schema + SSE wire + `DefaultChatTransport` round-trip as the QA bar (§8)? Cross-major matrix (v5/v6/v7) or single-major with subset discipline? `ai/test` utilities and a `<pkg>/test` subpath for consumers?

---

## 15. Evidence index (commands, sources)

Commands run (scratch dirs under `.AGENTS/research/`):

```bash
npm view ai version dist-tags time --json
npm view @ai-sdk/react version dist-tags time --json
npm view ai peerDependencies engines dependencies --json
npm init -y && npm i ai @ai-sdk/react            # scratch-r1  → ai@7.1.16, @ai-sdk/react@4.0.212
npm i ai@6.0.351 @ai-sdk/react@3.0.354           # scratch-r1-v6
npm i ai@5.0.302 @ai-sdk/react@2.0.305           # scratch-r1-v5
```

Files read in installed packages: `ai/package.json` (exports/engines/peers), `ai/dist/parse-partial-json-*.d.ts` (UI types, chunks, transports, writer — v7), `ai/dist/index-*.d.ts` (`convertToModelMessages`), `ai/dist/ui/index.d.ts`, `ai/dist/test/index.d.ts`, `ai/dist/ui-runtime-*.js` (`processUIMessageStream`, `JsonToSseTransformStream`, `createUIMessageStreamResponse`), `ai/dist/default-chat-transport-*.js` (`HttpChatTransport.sendMessages`/`reconnectToStream`), `ai/dist/ui-message-chunks-*.js` (`uiMessageChunkSchema`), `ai/dist/helpers-*.js` (`UI_MESSAGE_STREAM_HEADERS`), `@ai-sdk/react/dist/index.d.ts` (`useChat`), `@ai-sdk/provider-utils` dist types (`ModelMessage` family), `@ai-sdk/provider` dist types (`ProviderMetadata`).

Runtime smoke tests executed (v7 unless noted; outputs quoted in §2/§5/§7/§10): SSE bytes + headers from `createUIMessageStreamResponse`; message-id injection into `start`; masked vs custom `onError`; `readUIMessageStream` invariant violations (delta-without-start, output-without-input), full tool sequence, dynamic tool sequence, transient data parts, abort chunk, no-framing stream; `DefaultChatTransport` fake-fetch request capture + chunk round-trip; `convertToModelMessages` sync (v5) vs async (v6/v7); `UI_MESSAGE_STREAM_HEADERS` identity across v5/v6/v7; `'processUIMessageStream' in ai === false`.

Official docs consulted (ai-sdk.dev):

- Transport — https://ai-sdk.dev/v5/docs/ai-sdk-ui/transport (default transport equivalence, `prepareSendMessagesRequest`)
- createUIMessageStream — https://ai-sdk.dev/v5/docs/reference/ai-sdk-ui/create-ui-message-stream (writer pattern, id-consistency note)
- createUIMessageStreamResponse — https://ai-sdk.dev/v5/docs/reference/ai-sdk-ui/create-ui-message-stream-response
- Chatbot Message Persistence — https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence (`validateUIMessages`, `rawInput` persistence)
- Abort and resumable streams — https://ai-sdk.dev/docs/troubleshooting/abort-breaks-resumable-streams
- Generating Text — https://ai-sdk.dev/docs/ai-sdk-core/generating-text (`toUIMessageStream` + `createUIMessageStreamResponse` as the route pattern)
- Migrate AI SDK 4.x to 5.0 — https://ai-sdk.dev/docs/migration-guides/migration-guide-5-0 (parts-based `UIMessage`, transport-based config)

Secondary sources (labeled as such where cited): dev.to AI SDK 7 migration write-ups (support windows, v7 behavior changes) — http://dev.to/dsspec/ai-sdk-7-migration-for-chat-apps-upgrade-from-ai-sdk-6-or-5-47j2 and http://dev.to/fabwaseem/ai-sdk-7-migration-upgrading-from-ai-sdk-6-what-the-codemod-misses-26me. No load-bearing claim in this report rests solely on a secondary source; version/support-window claims from them are flagged for planner verification.

*End of R1 report.*
