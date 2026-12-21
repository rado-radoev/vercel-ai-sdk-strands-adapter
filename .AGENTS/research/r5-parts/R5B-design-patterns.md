# R5-B — Design Patterns for Stream-Translation Adapter Libraries (Dec 2026)

**Role:** Researcher R5-B (design patterns), supporting R5. Evidence-backed research only; no adapter implementation code. Signature sketches below are types only.
**Scope:** TypeScript only. Target agent is the TypeScript Strands SDK (`@strands-agents/sdk`) in AgentCore. The Python Strands dialect is out of scope for v1 (one-line note only; no Python code, fixtures, docs, or tooling recommended anywhere in this report).
**Manager brief:** `~/workspace/strands-ai-sdk-adapter/.AGENTS/MANAGER-BRIEF.md` (re-read after the 2026-12-21 scope update).
**Sibling evidence used for cross-checks (not re-derived):** R1 `../R1-vercel-ai-sdk.md` §5.4–5.6 (error/abort channels), R2 `../R2-strands-ts-sdk.md` §12–13 (Strands TS patterns, structural-typing recommendation), R3 `../R3-agentcore-runtime.md` §6 (transport layering).

---

## 0. Method and verified versions

All pattern claims below were checked against installed package contents (`.d.ts` + shipped `.js`), the npm registry, or official docs/spec pages — never memory. Scratch install: `~/workspace/strands-ai-sdk-adapter/.AGENTS/research/r5-parts/scratch-b/` (`package.json` + `node_modules/`).

Commands run (2026-12-21, Node v24.22.1, npm 10.9.4, TypeScript 5.9.3 via scratch install):

```bash
npm view @ai-sdk/langchain version dist-tags.latest time.modified
npm view @mastra/ai-sdk version dist-tags.latest time.modified
npm view @ag-ui/core version dist-tags.latest time.modified
npm view ai version dist-tags.latest time.modified
npm view @ai-sdk/provider version
npm install --no-audit --no-fund ai@7.1.16 @ai-sdk/langchain@3.0.207 @mastra/ai-sdk@1.12.4 @ag-ui/core@1.0.6 typescript@5
npm install --no-audit --no-fund @ag-ui/client@1.0.6 @types/node@24
node -e "console.log(typeof ReadableStream.from, typeof ReadableStream.prototype[Symbol.asyncIterator])"
node -e "console.log(typeof AbortSignal.any, typeof AbortSignal.timeout)"
./node_modules/.bin/tsc --noEmit --target es2022 --module nodenext --moduleResolution nodenext --lib es2022,dom,dom.iterable /tmp/check-stream.ts
```

Observed registry/install results:

| Package | Version verified | Registry `time.modified` | Role in this study |
|---|---|---|---|
| `ai` (Vercel AI SDK) | **7.1.16** | 2026-12-20T23:40:22.208Z | Outbound dialect owner: `UIMessageChunk`, `createUIMessageStream`, `ChatTransport`, middleware, errors |
| `@ai-sdk/provider` | **4.0.43** (transitive) | — | `LanguageModelV4Middleware`, `AISDKError` hierarchy, `LanguageModelV4StreamPart` |
| `@ai-sdk/langchain` | **3.0.207** | 2026-12-20T23:39:37.727Z | Closest single-purpose translator precedent: `toUIMessageStream`, `toBaseMessages`, `LangSmithDeploymentTransport` |
| `@mastra/ai-sdk` | **1.12.4** | 2026-12-21T04:07:14.090Z | Layered precedent: `toAISdkStream` → `handleChatStream` → `chatRoute`; `version: 'v5'\|'v6'\|'v7'` |
| `@ag-ui/core` | **1.0.6** (`PROTOCOL_VERSION = "1.0"`) | 2026-12-20T23:43:40.889Z | Canonical-protocol precedent: generated event union, `EventType`, `RunErrorEvent` |
| `@ag-ui/client` | **1.0.6** | — | Middleware/agent precedent: `AbstractAgent`, `Middleware`, `AgentSubscriber` |

Key runtime/type facts proven by execution (full detail in §8):

- Node v24.22.1: `typeof ReadableStream.from === "function"`, `typeof ReadableStream.prototype[Symbol.asyncIterator] === "function"`, `typeof AbortSignal.any === "function"`.
- TypeScript 5.9.3 with `lib: es2022,dom,dom.iterable`: **errors** — `Property 'from' does not exist on type ... ReadableStream` and `Type 'ReadableStream<number>' must have a '[Symbol.asyncIterator]()' method`. The runtime supports both; the DOM lib types do not. With `@types/node@24` and `node:stream/web` imports the same check compiles (its `stream/web.d.ts` declares `[Symbol.asyncIterator](): ReadableStreamAsyncIterator<T>`).

Official docs/spec URLs consulted via search (verbatim URLs returned by search):

- Mastra `handleChatStream` reference: https://mastra.ai/reference/ai-sdk/handle-chat-stream
- Mastra AI SDK integration (llms index): https://mastra.ai/integrations/agentic-ui/ai-sdk-ui/llms.txt
- Mastra `@mastra/ai-sdk` source tree: https://github.com/mastra-ai/mastra/tree/main/client-sdks/ai-sdk
- AG-UI `AbstractAgent` docs: https://docs.ag-ui.com/sdk/js/client/abstract-agent
- WHATWG Streams Standard (`ReadableStream.from`, async iteration): https://streams.spec.whatwg.org/
- Node.js Web Streams API docs (`ReadableStream.from` added v20.6.0): https://nodejs.org/api/webstreams.html

---

## 1. Recommended pattern set (executive summary)

| # | Decision | Recommendation | Primary precedent |
|---|---|---|---|
| P1 | Layering | Ports-and-adapters: zero-dependency canonical core; Strands-TS inbound dialect, AgentCore wire dialect, AI SDK inbound/outbound dialects, and a web-standard Next.js handler shell at the edges. SDK types never enter the core. | Mastra 3-tier layering; R2 §13 structural typing |
| P2 | Canonical events | Discriminated union on a string-literal `type` field, kebab-case (`'text-start'`, `'tool-input-delta'`), `readonly` payloads, intrinsic correlation ids (`blockId`, `toolCallId`) + `runId` on every event, plus `raw`/`custom` escape hatches from day 1. No TS `enum`. | `ai` `UIMessageChunk`; Mastra `BaseChunkType`; AG-UI (naming only, not enum) |
| P3 | Exhaustiveness | `switch (event.type)` + `never` check in all internal consumers; runtime tolerance for unknown variants at dialect boundaries (forward to `raw`, never throw). | `ai` unions; AG-UI generated union |
| P4 | Translator engine | Pure transition core (state in → state + outputs out) wrapped by an async generator that owns I/O. Per-block-kind tracker modules keyed by `Map<string, …>`. One translator instance per run, created by a factory. | LangChain state Maps (shape only); Mastra `TransformStream` factories |
| P5 | Malformed input | Two regimes: inbound dialects are tolerant-repairing (synthesize missing starts, close open blocks at end, warn via hook); canonical→outbound is strict (invariant violations are adapter bugs → typed invariant error). Configurable `onProtocolViolation: 'repair' \| 'fail'`, default `'repair'` inbound. | LangChain lifecycle synthesis; AI SDK client strictness (R1 §5.1) |
| P6 | Partial tool JSON | Accumulate raw string fragments keyed by `toolCallId`; forward as deltas; parse once at block end; parse failure → tool-input-error path, not run failure. Cap accumulated bytes. Never partial-parse per delta in the core. | LangChain fragment forwarding; AI SDK client-side `parsePartialJson` |
| P7 | Middleware | Primary: pipeline of event transforms (async-generator transforms; `TransformStream` adapter provided). Secondary: observer hooks (`onEvent`, `onWarning`, `onError`, `onFinish`) that cannot mutate or drop events. No Koa-style `next()` onion as the primary model. | Mastra `MastraStreamTransform` factories; LangChain `StreamCallbacks`; AG-UI (contrast) |
| P8 | Errors | Typed `AdapterError` hierarchy with marker-symbol `isInstance`, string-literal `code` union, `cause` chaining, `retryable` flag. Pre-stream failures throw; mid-stream failures become canonical error events → AI SDK `error` chunk via a masking serializer. Tool failures are tool-level events, never run errors. | `AISDKError` (`@ai-sdk/provider`); `ai` `onError` masking; Mastra safe-field serialization |
| P9 | Abort | Thread one composed signal (`AbortSignal.any` of request signal + optional timeout + internal controller) through every stage; `throwIfAborted()` at loop tops; `{ once: true }` listeners removed in `finally`; downstream cancel aborts the internal controller; emit `abort` chunk only for server-detected cancellation, not client disconnect. | `ai` `mergeAbortSignals`, `consumeStream`; R1 §5.5 |
| P10 | Stream surfaces | Core speaks `AsyncIterable<CanonicalEvent>` (async generators). AI SDK dialect returns `ReadableStream<UIMessageChunk>` (required by `ChatTransport` / `createUIMessageStreamResponse`). Ship a pull-based `toReadableStream` bridge; do not rely on `ReadableStream.from` typing. | `ai` `AsyncIterableStream`; WHATWG/Node streams specs |
| P11 | Dependencies | Core: zero runtime deps. `ai`: peer dependency (outbound dialect only). `@strands-agents/sdk`: optional peer for a thin typed subpath only; structural types + runtime guards elsewhere. Target `ai@^7` only in v1 — no `version: 'v5'\|'v6'\|'v7'` overload matrix. | R2 §13; Mastra overload matrix (anti-pattern); LangChain pinned dep (anti-pattern) |
| P12 | Public API shape | Options-object APIs everywhere; three tiers — pure translators, `createChatStream` (returns `ReadableStream`), `createRouteHandler` (`Request → Promise<Response>`). One-import convenience at package root. | Mastra tiers; LangChain `toUIMessageStream(stream, options?)` |

The rest of this report substantiates each row with file/type evidence, then gives signature sketches (§2–§8) the planner can lift into specs.

---

## 2. Library deep dives

### 2.1 `ai` 7.1.16 (Vercel AI SDK) — the outbound dialect owner

**Where the types live.** `node_modules/ai/dist/index.d.ts` re-exports from two chunk files; the UI stream vocabulary is in `dist/parse-partial-json-Dg_Gq8xp.d.ts` (6,771 lines), implementations in `dist/ui-runtime-D6hCUvui.js` and `dist/helpers-BEJBLoQw.js`. Runtime stream-part validation schema: `dist/ui-message-chunks-CdVPExAk.js` (`uiMessageChunkSchema`, built with loose objects).

**`UIMessageChunk` discriminated union** (`parse-partial-json-*.d.ts`, `type UIMessageChunk<METADATA, DATA_TYPES>`). Variants observed: `text-start|text-delta|text-end`, `reasoning-start|reasoning-delta|reasoning-end`, `custom` (with `` kind: `${string}.${string}` ``), `error` (`errorText: string`), `tool-input-start|tool-input-delta|tool-input-available|tool-input-error`, `tool-approval-request|tool-approval-response`, `tool-output-available|tool-output-error|tool-output-denied`, `source-url|source-document`, `file`, `reasoning-file`, `data-*` (via `DataUIMessageChunk<DATA_TYPES>`), `steering-message`, `start-step|finish-step|reset-step`, `start`, `finish`, `abort`, `message-metadata`. Design facts worth copying:

- Discriminator is a plain string literal on `type`; naming is kebab-case `<noun>-<verb>` (`tool-input-delta`, `text-end`). Lifecycle verbs are `start` / `delta` / `end` (not `stop`), and the terminal pair is `start`/`finish` for the message, `start-step`/`finish-step` for steps.
- Correlation ids are intrinsic and minimal: text/reasoning blocks carry `id: string`; tool variants carry `toolCallId: string` (+ `toolName` only where the name is first known: `tool-input-start`, `tool-input-available`, `tool-input-error`). Deltas never repeat the tool name.
- Escape hatches are first-class union members: `data-${string}` (typed via generics), `custom` with namespaced `kind`, and `providerMetadata` / `toolMetadata` pass-through fields. Extensibility does not require breaking the union.
- Error is a stream part, not a throw: `{ type: 'error', errorText: string }`. Tool failures are separate parts (`tool-input-error`, `tool-output-error`) so one tool failure does not kill the run. Abort is its own part: `{ type: 'abort', reason?: string }`.
- The union is generic over metadata/data types (`UIMessageChunk<METADATA = unknown, DATA_TYPES extends UIDataTypes = UIDataTypes>`), with `InferUIMessageChunk<T extends UIMessage>` deriving chunk types from the message type. Generics buy type safety without runtime cost.

**`createUIMessageStream` writer pattern** (`ui-runtime-*.js`, `createUIMessageStream`). Options object: `{ execute, onError, originalMessages, onStepEnd, onEnd, generateId }` (deprecated aliases `onStepFinish`/`onFinish` retained). `execute` receives `{ writer }` where `writer: UIMessageStreamWriterWithOutcome` = `{ write(part): void; merge(stream): void; onError; setOutcome(outcome) }`. Verified implementation behavior:

- `onError` defaults to `() => "An error occurred."` — server error details are masked by default; the consumer opts into richer text.
- A throw in `execute` or in a merged stream is caught, converted to an `error` chunk via `onError`, records a `failed` outcome, and the stream still closes cleanly. `onError` itself throwing escalates to `controller.error(...)` (stream-level failure) — observer/handler errors are not swallowed silently.
- `write` uses a `safeEnqueue` wrapper (`try { controller.enqueue(data) } catch {}`), so writing after cancel does not throw into producer code. `cancel(reason)` cancels all merged-stream readers.
- `merge(stream)` keeps the outer stream open until merged streams finish — the sanctioned composition point for side streams (e.g. data parts).
- `setOutcome` is first-write-wins for declared outcomes; fatal failures override. Outcome (`completed|failed|aborted|unknown`) is operation-level bookkeeping separate from chunks (see `UIMessageStreamOutcome` in the `.d.ts`).
- It does **not** synthesize `start`/`finish` framing for you (R1 §5.6); framing remains the producer's job. `handleUIMessageStreamFinish` injects message ids and drives `onStepEnd`/`onEnd` persistence callbacks from accumulated messages.

**`ChatTransport` interface** (`parse-partial-json-*.d.ts`). Two methods, both options-object style: `sendMessages(options: { trigger, chatId, messageId, messages, abortSignal } & ChatRequestOptions): Promise<ReadableStream<UIMessageChunk>>` and `reconnectToStream(options): Promise<ReadableStream<UIMessageChunk> | null>`, plus optional `close()` and `resumeStreamIsReplay`. Facts: the transport boundary is `ReadableStream`, not `AsyncIterable`; `abortSignal: AbortSignal | undefined` is threaded explicitly (not read from ambient state); request customization is data (`headers`, `body`, `metadata` via `ChatRequestOptions`), not subclass hooks.

**`createUIMessageStreamResponse`** (`ui-runtime-*.js`): takes `{ stream, status, statusText, headers, keepAliveMs, consumeSseStream }`, pipes chunks through an SSE transform (`data: ${JSON.stringify(part)}\n\n`, terminating `data: [DONE]\n\n`), sets `UI_MESSAGE_STREAM_HEADERS`, returns a web-standard `Response`. This is the exact shape a Next.js route returns; our handler shell should delegate framing to it rather than hand-rolling SSE.

**Middleware** (`@ai-sdk/provider` `LanguageModelV4Middleware`; `ai` re-exports as `LanguageModelMiddleware`). An object type with all-optional hooks: `specificationVersion: 'v4'`, `overrideProvider`, `overrideModelId`, `overrideSupportedUrls`, `transformParams({ type, params, model })`, `wrapGenerate({ doGenerate, doStream, params, model })`, `wrapStream({ doGenerate, doStream, params, model })`. Composition: `wrapLanguageModel({ model, middleware: Middleware | Middleware[] })` — documented order: "the first middleware will transform the input first, and the last middleware will be wrapped directly around the model" (input transforms run in array order; wrapping is onion-like around the model). The model interface itself (`LanguageModelV4`) uses a `specificationVersion: 'v4'` literal discriminator and `doGenerate`/`doStream` naming ("`do` prefix to prevent accidental direct usage"). `LanguageModelV4StreamPart` mirrors the UI union at provider level (`text-start`, `tool-input-delta`, …, plus `stream-start`, `response-metadata`, `finish`, `ping`, `raw`, `error` with `error: unknown`).

**Errors** (`@ai-sdk/provider` `AISDKError`). Base class: `class AISDKError extends Error { readonly cause?: unknown; constructor({ name, message, cause }); static isInstance(error): error is AISDKError; protected static hasMarker(error, marker) }` with a `unique symbol` brand (`private readonly [symbol]`). Subclasses (`APICallError` with `url`, `statusCode`, `isRetryable`, `data`, …; `EmptyResponseBodyError`; `NoSuchToolError`; `InvalidToolInputError`; …) each add readonly fields and their own `isInstance`. The marker-symbol + `isInstance` pattern exists because `instanceof` breaks across duplicate package copies/realms — directly relevant to an adapter that will sit next to consumer-installed `ai` copies.

**Abort utilities** (`helpers-*.js`): `mergeAbortSignals(...signals)` maps numbers to `AbortSignal.timeout(n)`, returns `undefined` for zero signals, the single signal unwrapped for one, else `AbortSignal.any(validSignals)`. `consumeStream({ stream, onError, abortSignal })` registers `addEventListener("abort", cancelOnAbort, { once: true })`, calls `reader.cancel()` on abort, and removes the listener + releases the reader lock in `finally`. `isCausedByAbort(error)` walks the `cause` chain (depth < 5) checking for abort errors — providers wrap aborts, so name-checking the top error is insufficient. `createAsyncIterableStream<T>(source: ReadableStream<T>): AsyncIterableStream<T>` where `AsyncIterableStream<T> = AsyncIterable<T> & ReadableStream<T>` — the SDK's own bridge type.

**Borrow:** kebab-case literal union + intrinsic ids + escape-hatch variants; writer/`merge` composition; masked-by-default `onError`; options-object APIs; marker-symbol error classes with `cause`; `AbortSignal.any` composition + once-listener cleanup; `AsyncIterableStream` intersection type.
**Avoid:** deprecated alias accumulation (`onFinish`/`onStepFinish` kept forever — pick one name in v1 and version it); the 12k-line bundled `.d.ts` chunking (our package should ship per-module declarations); `error: unknown` payloads at boundaries we control (serialize deliberately, §6).

### 2.2 `@ai-sdk/langchain` 3.0.207 — closest single-purpose translator

**Surface** (`dist/index.d.ts`, 178 lines — admirably small): `toBaseMessages(messages: UIMessage[]): Promise<BaseMessage[]>`, `convertModelMessages(modelMessages: ModelMessage[]): BaseMessage[]`, `toUIMessageStream<TState>(stream: AsyncIterable<AIMessageChunk> | ReadableStream, options?: ToUIMessageStreamOptions<TState>): ReadableStream<UIMessageChunk>`, and `LangSmithDeploymentTransport implements ChatTransport`. Options: `ToUIMessageStreamOptions extends StreamCallbacks<TState>` = `{ sendStart?: boolean; sendFinish?: boolean }` + callbacks `onStart`, `onToken`, `onText`, `onFinal(completion)`, `onFinish(finalState)`, `onError(error: Error)`, `onAbort()` — all `Promise<void> | void`, all optional. Package deps: `ai@7.1.16` as a **regular dependency** (pinned), `@langchain/core`/`@langchain/langgraph` as peers.

**Implementation** (`dist/index.js`, 1,989 lines, single bundled file). `toUIMessageStream` auto-detects three inbound dialects on first value (model stream / LangGraph tuple stream / streamEvents) and dispatches to `processModelChunk` / `processLangGraphEvent` / `processStreamEventsEvent`. State is two plain objects: `modelState` (flags + `textMessageId`/`reasoningMessageId` tracked so `text-end` reuses the `text-start` id) and `langGraphState` with ~20 `Map`/`Set` fields keyed by message id, namespace key (`JSON.stringify(namespace ?? [])`), and tool-call index. Notable verified behaviors:

- **Lifecycle synthesis (tolerant repair):** emits `text-start` lazily on first text, closes reasoning before text, synthesizes `tool-input-start` before `tool-input-available` when the upstream only sends the completed call ("Emit tool-input-start first to ensure proper lifecycle"), synthesizes start+available for tool outputs observed without a prior call, and at stream end closes any open text/reasoning parts before `finish`. Dedup is explicit: `emittedToolCalls`, `emittedToolInputs`, `emittedToolOutputs…ByNamespace` sets prevent double emission across overlapping upstream modes (`values` + `messages`).
- **Partial tool JSON:** tool-call chunks arrive as `{ index, id?, name?, args? }` where later chunks omit id/name. The translator stores `{ id, name }` by `(messageId, index)` on first sight (`toolCallInfoByIndex`), recovers the id for later fragments, emits `tool-input-delta` only when `args` is non-empty, and **forwards fragments raw** — no partial JSON parsing in the translator. The parsed input is emitted once as `tool-input-available` from the accumulated message (`toolCall.args`).
- **Prototype-pollution hygiene:** a comment records that `Map` keys keep remote-controlled ids like `"__proto__"` from touching `Object.prototype`. Ids are treated as untrusted input.
- **Errors/abort:** the pump loop is `try { while (true) { const { done, value } = await iterator.next(); … } } catch (error) { … } finally { controller.close(); }`. On error it calls `onFinal` with aggregated text, then `onAbort` if `isAbortError(error)` (name check for `AbortError`/`DOMException`) else `onError`, then enqueues `{ type: "error", errorText: errorObj.message }` and closes. Non-`Error` throws are wrapped: `error instanceof Error ? error : new Error(String(error))`. Note: abort still enqueues an `error` chunk (message of the abort error) — a choice our adapter should **not** copy (§7).
- **Stream plumbing:** returns `new ReadableStream({ async start(controller) { … } })` — a push-style `start` loop that enqueues as fast as the upstream yields. A callback controller wrapper intercepts `text-delta` for `onToken`/`onText`/`onFinal` aggregation and forwards `desiredSize`, but the loop never reads `desiredSize` — **backpressure is ignored**. There is no `pull` and no `cancel` handler: downstream cancellation does not stop the upstream iterator (the loop keeps pulling until the upstream ends or errors). This is the clearest anti-pattern in the study.
- **Transport:** `LangSmithDeploymentTransport.sendMessages` converts messages, opens the remote graph stream, and returns `toUIMessageStream(...)`; it ignores `options.abortSignal` entirely (not forwarded to the graph stream) and `reconnectToStream` throws `new Error("Method not implemented.")` instead of returning `null` per the `ChatTransport` contract. Both are anti-patterns: abort must be threaded, and unimplemented reconnect must return `null`.

**Borrow:** tiny public surface (4 exports); options-object + observer callbacks (`StreamCallbacks`); dialect auto-detection behind one entry point (with explicit selection also available — see §4); lifecycle synthesis + dedup sets; id-recovery-by-index for fragment streams; `Map`-keyed untrusted ids; non-Error wrapping; `sendStart`/`sendFinish` framing toggles.
**Avoid:** 1,989-line single-file implementation with a 20-field state bag (violates our short-file rule; state must be split per concern); push-style `start()` pump ignoring backpressure and cancellation; abort-as-error-chunk; unthreaded `abortSignal` in the transport; throwing from `reconnectToStream`; pinning `ai` as a regular dependency (duplicate-copy risk — use a peer).

### 2.3 `@mastra/ai-sdk` 1.12.4 — layered handler precedent

**Surface** (`dist/index.d.ts`): `chatRoute`/`handleChatStream`, `workflowRoute`/`handleWorkflowStream`, `networkRoute`/`handleNetworkStream`, `toAISdkStream`/`toAISdkV5Stream`, `workflowSnapshotToStream`, `smoothStream`, `withSseHeartbeat`, `withMastra`, `toAISdkFormat` (deprecated, typed `(): never`). Subpath exports: `.` and `./ui` (message conversion). Peers: `@mastra/core >=1.83.0-0 <2.0.0-0`, `zod`. Internal type copies of three AI SDK majors are bundled under `dist/_types/@internal_ai-sdk-v5@0.0.103`, `@internal_ai-v6@…`, `@internal_ai-v7@…` — the cost of supporting three majors simultaneously.

**Three-tier layering** (the pattern to copy):
1. **Pure stream transform:** `toAISdkStream(stream, options)` — `options` is a discriminated union on `from: 'agent' | 'workflow' | 'network'` intersected with `version?: 'v5' | 'v6' | 'v7'`; agent options include `sendStart`, `sendFinish`, `sendReasoning`, `sendSources`, `lastMessageId`, `includeSubAgentMetadata`, `experimentalTransform`, `messageMetadata`, `onError`. Returns `ReadableStream<InferUIMessageChunk<…>>`.
2. **Framework-agnostic handler:** `handleChatStream(options: ChatStreamHandlerOptions): Promise<ReadableStream<…>>` — takes `{ mastra, agentId, params: { messages, trigger, … }, version, onError, messageMetadata, … }`, resolves the agent, runs it, returns the converted stream. Documented Next.js usage: `const params = await req.json(); const stream = await handleChatStream({ mastra, agentId, version: 'v7', params }); return createUIMessageStreamResponse({ stream })` (https://mastra.ai/reference/ai-sdk/handle-chat-stream). The handler deliberately does not read the `Request`; disconnect cancellation is opt-in via `params.abortSignal = req.signal` (documented under "Cancelling on disconnect").
3. **Framework route factory:** `chatRoute(options)` registers a POST route on Mastra's own server (`registerApiRoute`), with `path: '/chat/:agentId'` templating, `resumable` mode (registers a reconnect GET route, returns `[postRoute, reconnectRoute]`), `heartbeatMs` SSE keep-alive, and synchronous programmer-error throws (`@throws {Error}` when path lacks `:agentId` and no fixed agent; `RangeError` for invalid `heartbeatMs` — validated by exported `assertValidHeartbeatMs`).

**Transform internals** (`dist/transformers.d.ts`, `dist/helpers.d.ts`): conversion is built from `TransformStream` factories — `createAgentStreamToAISDKTransformer(convertChunk, options)`, `createWorkflowStreamToAISDKTransformer`, `createAgentNetworkToAISDKTransformer` — each taking a chunk-converter function (`ConvertMastraChunkToAISDK = (args: { chunk, mode? }) => any`) plus options, returning `TransformStream<ChunkType, UIChunk>`. Version-specific converters (`convertMastraChunkToAISDKv5`, `…v6`) share a base (`convertMastraChunkToAISDKBase`) parameterized by injected normalizers (`normalizeWarnings`, `normalizeUsage`, `normalizeFinishReason`) — dependency inversion inside the converter: version differences are injected functions, not branches scattered through the code. Mastra-specific concepts with no AI SDK equivalent (sub-agent runs, workflow steps) are emitted as typed `data-*` parts (`data-tool-agent`, `data-tool-agent-step`, `data-workflow`) with ancestry metadata (`AgentStreamAncestryEntry { toolCallId, toolName?, agentId? }`) — the escape-hatch pattern applied to a real gap. Tool errors from nested agents are normalized to JSON-safe `errorText` because "`JSON.stringify(new Error(...))` yields `"{}"`" (comment in `transformers.d.ts`) — error serialization is treated as a wire-format problem, not an afterthought.

**Stream transforms as middleware:** `MastraStreamTransform<OUTPUT> = () => TransformStream<ChunkType<OUTPUT>, ChunkType<OUTPUT>>` (`@mastra/core/dist/stream/types.d.ts`), `MastraStreamTransformOptions = Transform | readonly Transform[]`, applied by `applyMastraStreamTransforms(stream, transforms)`. The factory shape is deliberate: "Transform factories are reusable across requests, unlike `TransformStream` instances, which can only be consumed once" (`smooth-stream.d.ts`). `smoothStream(options)` is the reference transform. Transforms operate on the **canonical (Mastra) chunk layer before AI SDK conversion** (`experimentalTransform` — "applied to Mastra chunks before AI SDK UI conversion"), which is exactly where our canonical-layer middleware should sit.

**Error serialization:** `chatRoute`'s `onError?: (error: unknown) => string` doc specifies the default policy precisely: the client receives only error `name` + `message` plus an allowlist of safe fields (`code`, `id`, `domain`, `category`, `statusCode`, `isRetryable`, provider `type`/`status`/`param`, redacted `cause`); `stack`, `url`, and provider payloads are dropped; a custom `onError` receives the full error. This allowlist approach is the strongest error-hygiene precedent in the study.

**Chunk base fields:** `@mastra/core` `BaseChunkType { runId: string; traceId?: string; from: ChunkFrom; metadata?; index?: number }` — every chunk carries run correlation + an optional monotonic `index` documented as the resume cursor ("observe the run from the last received chunk's `index + 1`"). The `index` field is a thoughtful touch for resumability/debugging that our canonical layer should adopt (§3).

**Borrow:** 3-tier layering; discriminated options (`from:` + `version:`); `TransformStream` **factories**; converter dependency inversion (injected normalizers); `data-*` parts for unmappable concepts; allowlist error serialization; per-chunk `runId`/`index`; synchronous validation throws in factories (`RangeError` for bad options).
**Avoid:** the `version` overload matrix — `toAISdkStream` alone has 12 overload signatures (3 sources × 3 versions + legacy), `handleChatStream` has 4, and the package bundles three internal copies of AI SDK types. For a new v1 adapter this cost buys nothing: target `ai@^7`, peer-depend on it, and add a versioned subpath later only if a second major must be supported. Also avoid: `=> any` converter return types (`ConvertMastraChunkToAISDK` returns `any`); `experimentalTransform` naming in a stable API (name our middleware plainly); handler not threading `req.signal` by default (our shell must thread it automatically, §7).

### 2.4 `@ag-ui/core` 1.0.6 + `@ag-ui/client` 1.0.6 — canonical protocol precedent

**Core union** (`dist/version-*.d.ts`, generated from a spec schema; `src/generated` regenerated via `pnpm --filter @ag-ui/spec generate`). `Event` is a 31-variant discriminated union: lifecycle (`RUN_STARTED`, `RUN_FINISHED`, `RUN_ERROR`, `STEP_STARTED`, `STEP_FINISHED`), text (`TEXT_MESSAGE_START|CONTENT|END|CHUNK`), tool calls (`TOOL_CALL_START|ARGS|END|CHUNK|RESULT`), state (`STATE_SNAPSHOT|DELTA`, `MESSAGES_SNAPSHOT`), activity, reasoning (6 variants incl. encrypted value), subagents (`SUBAGENT_STARTED|FINISHED|ERROR`), and escape hatches (`RAW`, `CUSTOM`). Discriminator: `type: EventType.X` where `EventType` is a TS **`enum`** with SCREAMING_SNAKE values. Every event repeats the base fields (`type`, `timestamp?`, `rawEvent?`, `metadata?`) inline in its generated type — the `.d.ts` repeats the same four JSDoc blocks 31 times. Correlation: `messageId` ties text triads, `toolCallId` ties tool quads, `threadId`+`runId` on run lifecycle, `stepName` ties steps, `subagentRunId` attributes nested work. `RunFinishedEvent` carries a nested discriminated `outcome` (`success|interrupt|cancelled` variants) and `usage?: TokenUsage[]`; `RunErrorEvent` is `{ message: string; code?: string; usage? }` with `code` explicitly "an open string: the protocol defines no vocabulary". `PROTOCOL_VERSION = "1.0"` is generated from the schema `$id` — versioning is spec-level, with `src/compat.d.ts` aliasing historic names (`AGUIEvent = Event`) and deprecated aliases kept "for one release" with a `DEPRECATIONS.md`. Runtime validators live in a separate subpath (`@ag-ui/core/schemas`), keeping the main entry types+small helpers (`mergeMetadata`, `omitOptionalNulls`, `tokenUsageFromAiSdkUsage`, …). Errors: `AGUIError extends Error`, `AGUIConnectNotImplementedError extends AGUIError` — plain classes, no codes, no `cause` discipline.

Design lessons: (a) the **CHUNK shorthand variants** (`TEXT_MESSAGE_CHUNK`, `TOOL_CALL_CHUNK`) stand in for start+content+end sequences "for producers that cannot know in advance where a message begins", with middleware synthesizing the triad — a pragmatic concession to real producers that our inbound dialect should mirror (accept shorthand, normalize to explicit triads in the canonical layer). (b) Empty deltas are explicitly legal ("providers emit empty deltas as keep-alives… rejecting them would kill runs that are working correctly") — tolerance is spec'd, not accidental. (c) `rawEvent` on every event preserves the provider-native payload for debugging — useful, but carrying it through our canonical layer by default would leak dialect shapes into the core; we should carry raw payloads only on the `raw` variant and behind a debug option (§3). (d) Generated-from-schema types guarantee wire/type agreement but produce unreadable `.d.ts` and an `enum` discriminator; our union is hand-authored TypeScript with runtime guards (§3), so we get readability without a codegen pipeline. (e) The compat layer shows the real cost of renaming in a public union: aliases + deprecation registry + era-shim middleware (`BackwardCompatibility_0_0_39`, `…_0_0_45` in the client). Naming must be right at v1.

**Client middleware/agent** (`@ag-ui/client/dist/index.d.ts`). `AbstractAgent` is the port: `abstract run(input: RunAgentInput): Observable<BaseEvent>`, `runAgent(parameters?, subscriber?)`, `subscribe(subscriber): { unsubscribe }`, `use(...middlewares: (Middleware | MiddlewareFunction)[]): this`, `abortRun()`, `getCapabilities?()`. `Middleware` is an abstract class: `abstract run(input: RunAgentInput, next: AbstractAgent): Observable<BaseEvent>` with protected helpers `runNext(input, next)` and `runNextWithState(input, next): Observable<EventWithState>` (event + post-event messages/state). `MiddlewareFunction = (input, next: AbstractAgent) => Observable<BaseEvent>`. Middleware executes in registration order, each wrapping the next (onion). `AgentSubscriber` is the observer surface: ~20 optional per-event callbacks (`onEvent`, `onRunStartedEvent`, `onTextMessageContentEvent({ event, textMessageBuffer })`, …) receiving `{ messages: ReadonlyArray<Readonly<Message>>, state: Readonly<State>, agent, input }` and optionally returning `AgentStateMutation { messages?, state?, stopPropagation? }` — observers can **mutate state and stop propagation**, i.e. they are not pure observers. The `FilterToolCallsMiddleware` doc comment is a cautionary tale about onion middleware state: per-run state stored on the middleware instance breaks under concurrent/stalled runs; the fix (`defer` per subscription + reset on `RUN_STARTED`) is subtle and easy to get wrong. Everything is RxJS `Observable` — a hard dependency and a second stream algebra to learn.

**Borrow:** lifecycle-first taxonomy (run/step/text/tool/reasoning/error as distinct families); CHUNK-shorthand tolerance; empty-delta legality; nested outcome unions (`RunFinishedOutcome`) instead of boolean flags; separate `./schemas` subpath for runtime validators; generated `PROTOCOL_VERSION` idea (export a `CANONICAL_PROTOCOL_VERSION` const); per-event typed subscriber params with readonly state snapshots.
**Avoid:** TS `enum` discriminator (runtime object, nominal flavor, breaks plain-JSON typing — use string literals); SCREAMING_SNAKE values (kebab-case matches the AI SDK side our users read daily); repeating base fields per variant in source (use a shared base intersection); `rawEvent: any` + `metadata: Record<string, any>` openness in the core (use `unknown`-typed, namespaced extension points); RxJS `Observable` as the stream type (dependency + learning cost; `AsyncIterable`/`ReadableStream` are native); observers that can mutate/stop propagation (split observers from transforms, §5); class-based middleware with instance state (factories + per-run state, §5).

### 2.5 Cross-library pattern matrix

| Concern | `ai` 7.1.16 | `@ai-sdk/langchain` 3.0.207 | `@mastra/ai-sdk` 1.12.4 | AG-UI 1.0.6 |
|---|---|---|---|---|
| Public stream type | `ReadableStream<UIMessageChunk>` (+ `AsyncIterableStream`) | `ReadableStream<UIMessageChunk>` | `ReadableStream<InferUIMessageChunk>` | `Observable<BaseEvent>` |
| Inbound accepted | `TextStreamPart` stream / writer | `AsyncIterable \| ReadableStream` (3 dialects auto-detected) | `MastraModelOutput` / workflow / network streams | `RunAgentInput` → event stream |
| Options style | Single options object | Options object + callbacks | Options object, discriminated (`from`, `version`) | Config object + `use()` registration |
| State machine | Client reducer (`readUIMessageStream`) with `partialToolCalls` keyed by id | Two state objects, ~20 Maps/Sets, lifecycle synthesis | `TransformStream` closures + buffered state | `apply` reducer → messages/state; chunk→triad synthesis |
| Partial JSON | Client `parsePartialJson` per delta | Forward raw fragments; parse at completion | Client-side (bundled AI SDK) partial parse | Spec: args fragments concatenate; protocol does not validate |
| Backpressure | Pull-based (`pull` in stitchable stream; reader loops) | **Ignored** (push `start()` loop) | `TransformStream` (native backpressure) | RxJS (no backpressure by default) |
| Cancellation | `cancel()` cancels merged readers; `AbortSignal.any` merging | No `cancel` handler; abort → `error` chunk | `params.abortSignal` opt-in; resumable mode disables abort-on-disconnect | `abortRun()`; subscription teardown |
| Mid-stream error | `error` chunk via masked `onError`; outcome `failed` | `error` chunk with raw `error.message` | `error` chunk via allowlist serializer / custom `onError` | `RUN_ERROR` event (`message`, open `code?`) |
| Pre-stream error | Throws (typed `AISDKError` subclasses) | Throws (transport) | Throws (`Error`/`RangeError` from factories) | Throws (`AGUIError`) |
| Middleware | Object hooks (`transformParams`, `wrapGenerate`, `wrapStream`) | Observer callbacks only | `() => TransformStream` factories (canonical layer) | Onion `run(input, next)` + mutating subscribers |
| Versioning | `specificationVersion: 'v4'` literals; deprecated aliases kept | Follows `ai` (pinned dep) | `version: 'v5'\|'v6'\|'v7'` overloads + bundled type copies | Spec `PROTOCOL_VERSION`, compat aliases, era shims |
| Escape hatches | `data-*`, `custom`, `providerMetadata` | `dynamic: true` tool parts | Typed `data-*` parts with ancestry | `RAW`, `CUSTOM`, `rawEvent`, open `metadata` |


---

## 3. Ports-and-adapters layering for this adapter

### 3.1 Layers and dependency rules

The adapter is a translation hexagon: one canonical core, dialect adapters at the edges, and a thin HTTP shell. Dependencies point inward only; the core imports nothing from any SDK.

```text
                    ┌─────────────────────────────────────────────┐
  Next.js route ───▶│  handler shell  (web-standard Request/       │
  (consumer code)   │  Response; no `next` import)                 │
                    └──────────────┬──────────────────────────────┘
                                   │ options object
                    ┌──────────────▼──────────────────────────────┐
  useChat ◀─────────│  AI SDK dialect (outbound)                   │──▶ createUIMessageStreamResponse
  (SSE)             │  canonical → UIMessageChunk                  │    (from `ai`, peer)
                    └──────────────▲──────────────────────────────┘
                                   │ CanonicalEvent stream
                    ┌──────────────┴──────────────────────────────┐
  user middleware ─▶│  CANONICAL CORE (zero runtime deps)          │
  (pluggable)       │  events · translator engine · transforms ·   │
                    │  observers · errors · abort · stream bridge  │
                    └──────────────▲──────────────────────────────┘
                                   │ CanonicalEvent stream
              ┌────────────────────┴───────────────────┐
              │  Strands TS dialect (inbound)           │  AgentCore wire dialect (inbound)
              │  Strands TS events → canonical          │  SSE/JSON envelope → Strands TS events
              │  structural types + guards              │  fetch/transport port (injected)
              └────────────────────▲───────────────────┘
                                   │
                    @strands-agents/sdk in AgentCore (remote)
                    or in-process agent.stream() (local)
```

Layer contracts:

- **Canonical core** (`src/core/`): owns the event union (§4), the translator engine (§5), transform/observer types (§6), the error hierarchy (§7), abort composition helpers (§8), and the `AsyncIterable → ReadableStream` bridge (§9). Runtime dependencies: **none**. It may reference standard globals by type only (`AbortSignal`, `AsyncIterable`, `ReadableStream` via the bridge's structural types). It must not import `ai`, `@strands-agents/sdk`, `@aws-sdk/*`, or `next` — enforced by an ESLint `no-restricted-imports` rule scoped to `src/core/**` and by a package test that imports the built core entry in a bare Node process.
- **Strands TS inbound dialect** (`src/strands/`): translates TypeScript Strands stream events (in-process class instances or their `toJSON()` wire shapes) into canonical events, and canonical input messages into Strands message data. Per R2 §13: **structural types + runtime guards, no SDK import** in the default path. Class instances satisfy the structural types by duck-typing on `type`/keys; never `instanceof` against SDK classes. An optional thin subpath (`./strands-sdk`, §3.3) re-exports helpers typed against the real SDK for in-process users.
- **AgentCore wire dialect** (`src/agentcore/`): owns transport (invocation request, SSE/JSON stream reading, envelope normalization) behind an injected **port**: the consumer (or our default AWS-SDK-backed adapter in the same subpath) supplies a function that yields raw wire frames. The core never sees HTTP. Transport failures are classified here into typed errors (§7) before entering the canonical layer. Local development (`fetch` to a local `/invocations` endpoint) and remote AgentCore share this dialect; only the transport adapter differs (R3 §6.1).
- **AI SDK dialects** (`src/ai-sdk/`): inbound converts `UIMessage[]` (what the route receives) into canonical input messages; outbound converts canonical events into `UIMessageChunk`s and owns all AI SDK framing rules (start/finish, block pairing as the client reducer requires, `sendReasoning`/`sendSources`-style toggles named after the SDK's own `UIMessageStreamOptions` for familiarity — R1 §5.6). This layer imports `ai` **types** freely and uses `createUIMessageStream`/`createUIMessageStreamResponse` at runtime; `ai` is a peer dependency so the consumer's copy is the only copy.
- **Handler shell** (`src/next/` — name is for discoverability; the code is framework-free): `createRouteHandler(options)` returns `(request: Request) => Promise<Response>` using only web-standard `Request`/`Response`. It parses/validates the JSON body, threads `request.signal` (§8), maps pre-stream errors to HTTP responses (§7), and returns `createUIMessageStreamResponse({ stream })`. No `next` import: Next.js App Router route handlers are plain functions of `Request`, so the shell works unchanged in any fetch-based runtime and in tests.

Direction of translation is symmetric and explicit: request path is `UIMessage[] → canonical input → Strands invocation`; response path is `Strands events → canonical events → (user transforms) → UIMessageChunk stream`. History conversion (both directions) is pure functions separate from stream translation (R2 §12.3), so round-trip fidelity (reasoning signatures, tool pairing) is testable without streams.

### 3.2 Keeping SDK types at the edges: structural typing vs imports

Decision rule, by edge:

- **AI SDK edge: import types, peer the package.** The outbound contract must match `UIMessageChunk` exactly, including generics (`InferUIMessageChunk<UI_MESSAGE>`); structural copies would drift silently across `ai` minors. Type-only imports (`import type { UIMessageChunk } from 'ai'`) cost nothing at runtime, and the two runtime functions we call (`createUIMessageStream`, `createUIMessageStreamResponse`) come from the peer. This is the Mastra approach minus the bundled type copies: one supported major (`ai@^7`), declared as `peerDependencies: { "ai": "^7.0.0" }`.
- **Strands edge: structural types, optional peer.** Everything needed from Strands is data shapes (R2 §13: the SDK is ~48 MB installed with a hard zod peer; forcing it on Next.js consumers whose agent is remote contradicts "npm install and just use it"). The dialect defines its own discriminated-union types mirroring the SDK's `toJSON()` shapes, plus runtime guards (`isStrandsStreamEvent(value: unknown): value is StrandsStreamEvent`). In-process `agent.stream()` output satisfies these types structurally. `@strands-agents/sdk` appears only as an **optional peer** (`peerDependenciesMeta: { "@strands-agents/sdk": { "optional": true } }`) used by the `./strands-sdk` subpath's types, and as a pinned devDependency for contract tests (drift detection in CI, zero consumer cost).
- **AgentCore edge: injected port, no AWS types in core.** The transport port is a function type owned by the dialect (§3.4). The default transport adapter may use `@aws-sdk/client-bedrock-agentcore` types, but only inside `src/agentcore/`, and the AWS SDK is an optional peer for that subpath — consumers with their own invocation plumbing (or local dev fetch) never install it.
- **Core: standard-library types only.** `AbortSignal` is referenced as the global type (available via `lib.dom` or `@types/node`; Next.js apps always have one). Where the core needs stream primitives it defines minimal structural interfaces (e.g. a `ReadableStreamLike<T>` with `getReader`/`cancel`) so it compiles without DOM lib assumptions and never depends on `ReadableStream.from` typing (§9).

Anti-patterns rejected: LangChain's pinned regular dependency on `ai@7.1.16` (duplicate copies break `instanceof` and bloat installs; `AISDKError.isInstance` exists precisely because duplicates happen); Mastra's bundled `_types/@internal_ai-sdk-v5|v6|v7` copies (three majors of frozen types to maintain); AG-UI's generated mega-`.d.ts` (unreadable declarations hurt the "just use it" goal — ship per-module `.d.ts` from per-module source).

### 3.3 Public subpath exports

`package.json` `exports` maps layers to subpaths so consumers pull only what they use, and so the layering is enforced by the module graph (a subpath cannot import a sibling's internals — only the core and its own files):

```jsonc
{
  "exports": {
    ".":            { "types": "./dist/index.d.ts",            "import": "./dist/index.js" },
    "./core":       { "types": "./dist/core/index.d.ts",       "import": "./dist/core/index.js" },
    "./ai-sdk":     { "types": "./dist/ai-sdk/index.d.ts",     "import": "./dist/ai-sdk/index.js" },
    "./strands":    { "types": "./dist/strands/index.d.ts",    "import": "./dist/strands/index.js" },
    "./strands-sdk":{ "types": "./dist/strands-sdk/index.d.ts","import": "./dist/strands-sdk/index.js" },
    "./agentcore":  { "types": "./dist/agentcore/index.d.ts",  "import": "./dist/agentcore/index.js" },
    "./next":       { "types": "./dist/next/index.d.ts",       "import": "./dist/next/index.js" },
    "./testing":    { "types": "./dist/testing/index.d.ts",    "import": "./dist/testing/index.js" },
    "./package.json": "./package.json"
  },
  "sideEffects": false
}
```

- `.` (root): the one-import convenience surface — `createRouteHandler`, `createChatStream`, `translateStrandsStream`, canonical types, error classes. Root re-exports from subpaths; it contains no logic of its own (thin barrel, per R2 §12.2.8).
- `./core`: canonical events, translator engine primitives, transform/observer types, errors, bridge helpers. For users writing their own middle layer or a custom dialect — this is the "pluggable contract layer" surface.
- `./ai-sdk`: `UIMessage[] ↔ canonical` converters, canonical→`UIMessageChunk` stream factory, `ChatTransport` factory for direct use (mirroring LangChain's transport precedent, with abort threaded and `reconnectToStream` returning `null` when unsupported).
- `./strands`: structural Strands TS types, guards, event/message translators (no SDK dependency).
- `./strands-sdk`: optional-peer helpers typed against `@strands-agents/sdk` (e.g. accepting an `Agent` instance directly).
- `./agentcore`: transport port type, default AgentCore transport, local-dev fetch transport, envelope normalizer.
- `./next`: `createRouteHandler` + request parsing/validation helpers (web-standard only).
- `./testing`: fake canonical event sources, stream assertion helpers, recorded-fixture loaders (TypeScript Strands fixtures only). Mirrors `ai/test` precedent (`simulateReadableStream` etc.).

ESM-only output (both `ai@7` and `@strands-agents/sdk` are ESM-first; Node ≥22 per `ai` engines). `sideEffects: false` for tree-shaking (as in `ai`'s package.json).

### 3.4 Port signature sketches (types only)

```ts
// ---- core ports (src/core/ports.ts) ----

/** Inbound port: anything that yields canonical events for one run. */
export interface CanonicalEventSource {
  run(input: CanonicalRunInput, context: RunContext): AsyncIterable<CanonicalEvent>;
}

export interface CanonicalRunInput {
  readonly messages: readonly CanonicalMessage[];
  readonly metadata?: Readonly<Record<string, JsonValue>>;
}

export interface RunContext {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly observers?: StreamObservers;
}

/** Outbound port: anything that consumes canonical events. */
export interface CanonicalEventSink {
  consume(events: AsyncIterable<CanonicalEvent>, context: RunContext): Promise<RunOutcome>;
}

// ---- agentcore transport port (src/agentcore/transport.ts) ----

export interface AgentCoreTransport {
  invoke(request: AgentCoreInvokeRequest): AsyncIterable<WireFrame>;
}

export interface AgentCoreInvokeRequest {
  readonly payload: JsonValue;
  readonly sessionId?: string;
  readonly signal: AbortSignal;
}

export type WireFrame =
  | { readonly type: 'event'; readonly data: unknown }
  | { readonly type: 'error'; readonly statusCode?: number; readonly message: string };
```

Ports are interfaces with a single method (the AG-UI lesson: "implementing `run(input)` is the entire surface area"), options objects for everything else, and `AsyncIterable` as the stream currency inside the hexagon (§9).

---

## 4. Canonical event discriminated-union design

### 4.1 Naming and discriminator

- **Discriminator:** a single `type` field with string-literal values. Not a TS `enum` (AG-UI's `EventType` enum is a runtime object that leaks into JSON typing and forces value imports; string literals are erased, JSON-native, and structurally checkable). Where a constants object helps (e.g. for exhaustive test fixtures), export `const CanonicalEventTypes = { TextStart: 'text-start', … } as const` and derive the literal union from it — values remain plain strings.
- **Naming convention:** kebab-case `<family>-<verb>`, families: `run`, `step`, `text`, `reasoning`, `tool-input`, `tool-output`, `source`, `file`, `data`, `error`, `raw`. Lifecycle verbs: `started`/`finished` for run/step (past tense: facts), `start`/`delta`/`end` for streamed blocks (matching AI SDK chunk verbs so the outbound mapping is name-preserving), `available`/`error`/`denied` for tool completion states (matching AI SDK). This gives the outbound translator near-identity mappings (`text-start → text-start`) while keeping canonical names independent of any one SDK.
- **One event per fact.** No wrapper/indirection events (R2 §12.2.2: Strands' triple-nested `modelStreamUpdateEvent.event.delta` is absorbed by the dialect, never exposed canonically). No shorthand chunk variants in the canonical union: inbound shorthand is normalized to explicit start/delta/end by the dialect (AG-UI keeps shorthands in its protocol and pushes synthesis into middleware; we synthesize once, at the edge, so every canonical consumer sees one shape).

### 4.2 Proposed canonical vocabulary (types only)

```ts
export type CanonicalEvent =
  // run lifecycle
  | RunStartedEvent
  | RunFinishedEvent
  | RunErrorEvent
  | RunAbortedEvent
  // step lifecycle
  | StepStartedEvent
  | StepFinishedEvent
  // streamed content blocks
  | TextStartEvent | TextDeltaEvent | TextEndEvent
  | ReasoningStartEvent | ReasoningDeltaEvent | ReasoningEndEvent
  // tool lifecycle
  | ToolInputStartEvent | ToolInputDeltaEvent | ToolInputAvailableEvent | ToolInputErrorEvent
  | ToolOutputAvailableEvent | ToolOutputErrorEvent | ToolOutputDeniedEvent
  // attachments & citations
  | SourceEvent | FileEvent
  // extension points
  | DataEvent | RawEvent;

export interface CanonicalEventBase {
  readonly runId: string;
  /** Monotonic per-run sequence assigned by the emitting dialect; resume/debug cursor. */
  readonly sequence: number;
  readonly traceId?: string;
}

export interface RunStartedEvent extends CanonicalEventBase {
  readonly type: 'run-started';
  readonly protocolVersion: typeof CANONICAL_PROTOCOL_VERSION;
  readonly threadId?: string;
}

export interface RunFinishedEvent extends CanonicalEventBase {
  readonly type: 'run-finished';
  readonly finishReason: CanonicalFinishReason;
  readonly usage?: TokenUsage;
}

export type CanonicalFinishReason =
  | 'stop' | 'length' | 'content-filter' | 'tool-calls'
  | 'error' | 'interrupted' | 'other' | (string & {});

export interface RunErrorEvent extends CanonicalEventBase {
  readonly type: 'run-error';
  readonly error: SerializedAdapterError;
  readonly usage?: TokenUsage;
}

export interface RunAbortedEvent extends CanonicalEventBase {
  readonly type: 'run-aborted';
  readonly reason?: string;
}

export interface StepStartedEvent extends CanonicalEventBase {
  readonly type: 'step-started';
  readonly stepId: string;
}

export interface StepFinishedEvent extends CanonicalEventBase {
  readonly type: 'step-finished';
  readonly stepId: string;
  readonly finishReason?: CanonicalFinishReason;
  readonly usage?: TokenUsage;
}

export interface TextStartEvent extends CanonicalEventBase {
  readonly type: 'text-start';
  readonly blockId: string;
}

export interface TextDeltaEvent extends CanonicalEventBase {
  readonly type: 'text-delta';
  readonly blockId: string;
  readonly delta: string;
}

export interface TextEndEvent extends CanonicalEventBase {
  readonly type: 'text-end';
  readonly blockId: string;
  readonly citations?: readonly Citation[];
}

export interface ReasoningStartEvent extends CanonicalEventBase {
  readonly type: 'reasoning-start';
  readonly blockId: string;
}

export interface ReasoningDeltaEvent extends CanonicalEventBase {
  readonly type: 'reasoning-delta';
  readonly blockId: string;
  readonly delta: string;
}

export interface ReasoningEndEvent extends CanonicalEventBase {
  readonly type: 'reasoning-end';
  readonly blockId: string;
  /** Opaque provider signature that must round-trip into history. */
  readonly signature?: string;
}

export interface ToolInputStartEvent extends CanonicalEventBase {
  readonly type: 'tool-input-start';
  readonly toolCallId: string;
  readonly toolName: string;
}

export interface ToolInputDeltaEvent extends CanonicalEventBase {
  readonly type: 'tool-input-delta';
  readonly toolCallId: string;
  readonly inputTextDelta: string;
}

export interface ToolInputAvailableEvent extends CanonicalEventBase {
  readonly type: 'tool-input-available';
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: JsonValue;
}

export interface ToolInputErrorEvent extends CanonicalEventBase {
  readonly type: 'tool-input-error';
  readonly toolCallId: string;
  readonly toolName: string;
  readonly inputText: string;
  readonly error: SerializedAdapterError;
}

export interface ToolOutputAvailableEvent extends CanonicalEventBase {
  readonly type: 'tool-output-available';
  readonly toolCallId: string;
  readonly output: JsonValue;
  readonly preliminary?: boolean;
}

export interface ToolOutputErrorEvent extends CanonicalEventBase {
  readonly type: 'tool-output-error';
  readonly toolCallId: string;
  readonly error: SerializedAdapterError;
}

export interface ToolOutputDeniedEvent extends CanonicalEventBase {
  readonly type: 'tool-output-denied';
  readonly toolCallId: string;
}

export interface SourceEvent extends CanonicalEventBase {
  readonly type: 'source';
  readonly sourceId: string;
  readonly source: CanonicalSource;
}

export interface FileEvent extends CanonicalEventBase {
  readonly type: 'file';
  readonly file: CanonicalFile;
}

export interface DataEvent extends CanonicalEventBase {
  readonly type: 'data';
  /** Namespaced extension name, e.g. 'strands.metrics'. */
  readonly name: string;
  readonly data: JsonValue;
  readonly transient?: boolean;
}

export interface RawEvent extends CanonicalEventBase {
  readonly type: 'raw';
  /** Dialect that produced the unrecognized payload, e.g. 'strands-ts'. */
  readonly dialect: string;
  readonly payload: unknown;
}
```

Design rules embodied above, with precedent:

- **Shared base via intersection, written once.** `CanonicalEventBase` carries `runId` + `sequence` + optional `traceId` (Mastra's `BaseChunkType` precedent). AG-UI's generated per-variant repetition is rejected for source readability; the emitted `.d.ts` still shows each variant's full shape via interface extension.
- **Correlation ids are intrinsic, never positional.** Text/reasoning events correlate by `blockId`; tool events by `toolCallId`; steps by `stepId`. No event relies on "the currently open block" (AG-UI's field-less `TEXT_MESSAGE_CHUNK` continuation is normalized away at the edge). Ids are minted by the dialect when the upstream lacks them, and the derivation is documented (R2 §12.2.4: never ship declared-but-dead fields).
- **Immutability:** every field `readonly`; arrays `readonly T[]`; JSON payloads typed as a recursive `JsonValue` with readonly object/array variants (Mastra's `ReadonlyJSONValue` precedent). Events are facts: translators and transforms create new objects, never mutate inputs. Deep-freezing at runtime is not required (cost on the hot path); `readonly` + tests that assert input non-mutation carry the contract.
- **Open-but-guarded enums:** `CanonicalFinishReason` ends with `(string & {})` (Strands' open `StopReason` precedent, R2 §12.1.7) so unknown upstream reasons flow through typed as strings, paired with a `normalizeFinishReason` runtime guard mapping unknowns to `'other'` at the AI SDK edge (R2 §12.2.7 — openness with guards, not stringly-typed leakage).
- **Extension points from day 1:** `data` (namespaced, JSON-safe, maps to AI SDK `data-*` parts) and `raw` (unrecognized dialect payloads, `payload: unknown`). Both exist so that adding real variants later is additive for consumers who already handle the escape hatches. `raw` payloads are dropped by the AI SDK outbound dialect by default (with an observer warning), never forwarded blindly.
- **No `metadata: Record<string, any>` catch-all** (AG-UI's open metadata). Extension data goes through `data` events or typed fields; per-event metadata bags become untyped junk drawers and defeat exhaustive handling.
- **Usage on terminal events:** `usage?: TokenUsage` on `run-finished`/`run-error`/`step-finished` (AG-UI precedent: usage accrued before failure is reported on `RUN_ERROR`). `TokenUsage` is a small readonly struct of optional counts; absent counts stay `undefined`, never zero-filled (AG-UI `tokenUsageFromAiSdkUsage` precedent: "not reported" must stay distinct from zero).

### 4.3 Exhaustive handling

Internal consumers (outbound translator, test assertions, docs examples) switch exhaustively with a `never` check:

```ts
// shape only — the pattern every internal consumer follows
export type CanonicalEventType = CanonicalEvent['type'];

export function assertNever(value: never, context: string): never;

export type CanonicalEventOf<T extends CanonicalEventType> =
  Extract<CanonicalEvent, { type: T }>;

export type CanonicalEventByType = {
  readonly [K in CanonicalEventType]: CanonicalEventOf<K>;
};
```

Rules: (1) every `switch (event.type)` in our code ends in `default: return assertNever(event, '…')` so adding a variant is a compile error at every unhandled site — the compiler maintains the checklist. (2) `CanonicalEventOf<T>` / `CanonicalEventByType` mapped types (AG-UI's `AGUIEventByType` precedent) are exported for users building handler maps. (3) Runtime boundaries never trust the type: dialect parsers validate `unknown` input with guards and route unrecognized shapes to `raw` events (forward compatibility with weekly Strands minors, R2 §12.1.7). Exhaustiveness is a compile-time discipline inside the hexagon; tolerance is a runtime discipline at its edges. Both, not either/or.

### 4.4 Versioning the union

Adding a variant to a discriminated union is **breaking for exhaustive consumers** (their `never` check stops compiling) even though it is additive on the wire. Policy:

- `CANONICAL_PROTOCOL_VERSION = '1'` exported const, carried on `run-started` (AG-UI `PROTOCOL_VERSION` precedent). Consumers can assert compatibility at runtime.
- **Minor release:** new variants, new optional fields, new `data` names. Changelog calls out the new variants; the `raw`/`data` escape hatches mean well-behaved consumers (default-case ignores `raw`, forwards `data`) keep working without recompiling. Our own docs show the tolerant consumer pattern alongside the exhaustive one.
- **Major release:** removing/renaming variants or fields, changing a field's type or meaning, changing lifecycle ordering guarantees. Renames ship with deprecated aliases for one major (AG-UI compat-layer precedent) — but the v1 naming in §4.1 is chosen to make renames unnecessary.
- **Wire stability:** canonical events are an in-process contract first; when serialized (tests, logging, future transports) the `type` strings are the wire format and follow the same policy. `sequence` + `runId` make recorded streams replayable for regression tests.


---

## 5. Stateful translator patterns

Stream translation is stateful: blocks must pair start/delta/end, tool JSON arrives in fragments, steps nest blocks, and upstreams emit overlapping/redundant events. Three candidate shapes were evaluated against the studied libraries.

### 5.1 Shape comparison

| Shape | Precedent | Strengths | Weaknesses |
|---|---|---|---|
| Class with private state (`class Translator { #blocks = new Map(); push(event): CanonicalEvent[] }`) | LangChain's state objects (function-shaped, same idea); AG-UI `AbstractAgent.apply` | Explicit state ownership; easy to inspect in tests; natural per-run instance | Mutable class state invites shared-instance bugs (AG-UI `FilterToolCallsMiddleware` lesson); harder to reuse across `AsyncIterable` and `TransformStream` surfaces without adapters |
| Async generator with local state (`async function* translate(source, options) { const blocks = new Map(); for await (…) { … yield … } }`) | Strands `agent.stream()` primitive (R2 §12.1.4); Mastra `for await (const part of toAISdkStream(…))` usage | Pull-based backpressure for free; `finally` cleanup semantics; local state cannot leak across runs; composes with `for await` | Transition logic is entangled with I/O loop; unit-testing a single transition requires driving the generator; state is not inspectable mid-flight |
| Pure reducer + driver (`transition(state, event) → { state, outputs }`, driven by a generator or `TransformStream`) | AG-UI `apply`/`defaultApplyEvents` reducer core; AI SDK client reducer (`readUIMessageStream` state machine) | Transitions are pure, table-testable functions; same core drives generator, `TransformStream`, and test harness; state is an explicit value | Slightly more ceremony (state type + transition function per concern); outputs-as-array allocation per event (negligible at chat-stream rates) |

**Recommendation: pure transition core, generator driver, factory-created per-run instances.** The transition core is split by concern into small modules (one job per file, per the code bar):

```text
src/core/translator/
  translator-state.ts        // TranslatorState type + createTranslatorState()
  transition.ts              // transition(state, event) → { state, outputs, warnings }
  text-block-tracker.ts      // block pairing for text/reasoning
  tool-call-tracker.ts       // tool lifecycle + fragment accumulation
  step-tracker.ts            // step open/close, finish-reason capture
  translate-stream.ts        // async generator driver (I/O, abort, cleanup)
  create-translator.ts       // factory: options → per-run translator instance
```

Signature sketches (types only):

```ts
export interface TranslatorState {
  readonly phase: 'awaiting-run-start' | 'running' | 'finished' | 'failed' | 'aborted';
  readonly textBlocks: ReadonlyMap<string, BlockState>;
  readonly reasoningBlocks: ReadonlyMap<string, BlockState>;
  readonly toolCalls: ReadonlyMap<string, ToolCallState>;
  readonly openStepId: string | undefined;
  readonly emittedToolCallIds: ReadonlySet<string>;
  readonly emittedToolInputIds: ReadonlySet<string>;
  readonly emittedToolOutputIds: ReadonlySet<string>;
}

export type BlockState =
  | { readonly status: 'open'; readonly blockId: string }
  | { readonly status: 'closed'; readonly blockId: string };

export type ToolCallState =
  | { readonly status: 'input-streaming'; readonly toolCallId: string; readonly toolName: string; readonly inputText: string }
  | { readonly status: 'input-available'; readonly toolCallId: string; readonly toolName: string; readonly input: JsonValue }
  | { readonly status: 'input-error'; readonly toolCallId: string; readonly toolName: string; readonly inputText: string }
  | { readonly status: 'output-available'; readonly toolCallId: string }
  | { readonly status: 'output-error'; readonly toolCallId: string }
  | { readonly status: 'output-denied'; readonly toolCallId: string };

export interface TransitionResult {
  readonly state: TranslatorState;
  readonly outputs: readonly CanonicalEvent[];
  readonly warnings: readonly ProtocolWarning[];
}

export interface ProtocolWarning {
  readonly code: ProtocolWarningCode;
  readonly message: string;
  readonly eventType?: string;
}

export type ProtocolWarningCode =
  | 'delta-without-start'
  | 'end-without-start'
  | 'duplicate-start'
  | 'duplicate-terminal-event'
  | 'unclosed-block-at-finish'
  | 'tool-fragment-without-start'
  | 'tool-input-parse-failed'
  | 'unknown-event'
  | 'event-after-terminal';

export interface TranslatorOptions {
  readonly onProtocolViolation?: 'repair' | 'fail';
  readonly maxToolInputBytes?: number;
  readonly observers?: StreamObservers;
}

export interface StreamTranslator {
  translate(source: AsyncIterable<CanonicalEvent>, context: RunContext): AsyncIterable<CanonicalEvent>;
}

export declare function createStreamTranslator(options?: TranslatorOptions): StreamTranslator;

export declare function transition(
  state: TranslatorState,
  event: CanonicalEvent,
  options: ResolvedTranslatorOptions,
): TransitionResult;
```

Why this shape wins for this codebase:

- **State is a value, not a bag of Maps on a class.** `TranslatorState` is one readonly type; each tracker module owns the transitions for its slice. LangChain's ~20-field `langGraphState` object in a 1,989-line file is the anti-pattern: untestable in isolation, every concern entangled. Our trackers are independently table-testable: feed `(state, event)`, assert `(state', outputs)`.
- **Per-run isolation by construction.** `createStreamTranslator` returns an instance whose `translate` creates fresh state per call. The AG-UI middleware bug class (instance state leaking across concurrent runs) cannot occur because state lives in the generator's frame / transition values, never on a shared object.
- **One core, three drivers.** The generator driver serves the `AsyncIterable` surface; a `TransformStream` driver (§6, §9) wraps the same `transition`; tests drive `transition` directly for state-machine coverage and the generator for integration coverage.
- **Block state is itself a discriminated union** (`open | closed`, tool states above), so illegal transitions (delta after close, output before input) are representable as explicit cases with explicit policy (§5.3), not as `undefined` checks scattered through code. No nested ternaries: transitions use `switch` + early returns with named intermediate results.

### 5.2 Start/delta/end pairing and partial tool-JSON accumulation

Pairing rules (enforced by trackers, verified against LangChain + AI SDK client behavior):

1. `text-start`/`reasoning-start` opens a block keyed by `blockId`. A second start for an open id is a duplicate: warn (`duplicate-start`), ignore.
2. `text-delta` for an open block appends. Delta for an unknown id: repair by synthesizing the start first (LangChain synthesizes `text-start` lazily on first text; the AI SDK client reducer throws `UIMessageStreamError` for delta-without-start — R1 §5.1 — so repair must happen **before** the outbound edge, in the dialect/core, never be left to the client).
3. `text-end` closes the block and **reuses the start's id** (LangChain tracks `textMessageId` explicitly for this). End for an unknown id: warn (`end-without-start`), ignore (repair mode) — emitting an unmatched end would corrupt the client reducer.
4. At `run-finished`/`run-error`/`run-aborted`, close every open block (emit ends in open order) before the terminal event (LangChain closes open parts before `finish`; R1 §5.4: parts left `state:'streaming'` persist forever otherwise). Warn `unclosed-block-at-finish` per repaired block.
5. Steps: `step-started` while a step is open closes the previous step first (repair) or fails (strict). Tool outputs arriving for a previous step's call are attributed by `toolCallId`, not by current step (LangChain's `unfinishedToolCallsByNamespace` + delayed-output handling is the precedent for cross-step tool results).
6. Dedup: terminal tool events are emitted at most once per `toolCallId` (`emittedToolInputIds`/`emittedToolOutputIds` sets). Upstreams that report the same fact twice (Strands emits at multiple granularities, R2 §3.3) are absorbed here.

Tool-input accumulation (keyed by `toolCallId`, `Map<string, ToolCallState>`):

1. `tool-input-start` creates `input-streaming` state with `inputText: ''`. Fragments arriving without a start (Strands/Bedrock-style streams may omit ids on later fragments — LangChain recovers id/name by `(messageId, index)`): the **dialect** recovers identity (by index within the message) and synthesizes the start; the core tracker only ever sees identified fragments. Identity recovery is dialect knowledge and stays in the dialect.
2. `tool-input-delta` appends `inputTextDelta` to `inputText` and forwards the delta unchanged. Empty deltas are forwarded or dropped? Canonical layer: drop empty deltas silently (they carry no information; AG-UI permits them as keep-alives at the wire level, but the canonical layer is not a wire). Byte cap: if accumulated length exceeds `maxToolInputBytes` (default 1 MiB, options-object configurable), transition to `input-error` with a `ToolInputTooLargeError` (§7) and stop accumulating — unbounded accumulation of untrusted stream data is a memory DoS (Mastra's SSE parser `maxBufferSize` termination is the precedent for capping stream buffers).
3. At input completion (dialect signals end-of-input, or `tool-input-available` arrives with a parsed value): if only fragments were seen, parse `inputText` once with `JSON.parse` inside a try/catch. Success → `tool-input-available` with the parsed `JsonValue`. Failure → `tool-input-error` carrying the raw `inputText` and a `ToolInputParseError`; the run continues (tool-level error channel, §7). **Never partial-parse per delta in the core**: the AI SDK client already partial-parses for rendering (`parsePartialJson` in `readUIMessageStream`), LangChain forwards raw fragments, and AG-UI's spec explicitly leaves argument text unvalidated in transit. Partial parsing in the translator would duplicate client work and invent semantics for incomplete JSON.
4. `tool-output-available` with `preliminary: true` may repeat (progressive results); the final (non-preliminary) output transitions the call to `output-available` and is deduped. Output for an unknown `toolCallId`: synthesize `tool-input-start` + `tool-input-available` (with `input: null`? No — synthesize start, then emit output; input availability is asserted only when input was actually observed. The outbound dialect maps this to the AI SDK lifecycle the client accepts: `tool-input-start` then `tool-output-available` is legal; fabricating an input value is not — R2 §12.2.4, never invent field values).

### 5.3 Malformed / out-of-order events: repair vs fail-fast

Two regimes, by layer (this split is the central robustness decision):

| Layer | Regime | Rationale |
|---|---|---|
| Inbound dialects (Strands TS, AgentCore wire) | **Tolerant repair** (default): synthesize missing starts, close open blocks, recover ids, route unknown shapes to `raw`, warn via `onWarning` observer. | Upstreams are outside our control, version weekly, and emit known quirks (missing ids on fragments, multi-granularity duplication, empty keep-alive deltas). Killing a user-visible run over a repairable ordering quirk is the worst outcome. LangChain's lifecycle synthesis is the existence proof. |
| Canonical core transitions | **Repair by default, fail on request**: `onProtocolViolation: 'repair' \| 'fail'` (default `'repair'`). In `'fail'` mode, violations throw `ProtocolViolationError` (§7). | The core is where user middleware plugs in; strict mode gives middleware authors and tests a way to catch their own bugs loudly. Default stays repair so production runs survive upstream quirks. |
| Canonical → AI SDK outbound | **Strict**: invariant violations (delta for closed block, output for unknown call after synthesis rules, event after terminal) are adapter bugs. In development/test they throw `AdapterInvariantError`; in production the outbound translator still repairs defensively (close blocks, drop post-terminal events) but reports through `onError` observer + `run-error` if the stream is unrecoverable. | The AI SDK client reducer is strict (R1 §5.1: violations raise `UIMessageStreamError` and drop content). Anything invalid reaching the wire is our bug, and the client must never see it. Strictness here is about never emitting invalid chunks, not about crashing the user's request. |
| Programmer errors (bad options, missing required config, invalid `UIMessage[]` input) | **Fail fast, synchronously** where possible: factory validation throws `AdapterConfigurationError`/`AdapterInputError` before any stream exists (§7). | Mastra precedent: `chatRoute` throws `RangeError` for invalid `heartbeatMs` at setup time. Misconfiguration must surface at startup, not mid-stream. |

Events after a terminal event (`run-finished`/`run-error`/`run-aborted`): drop + warn (`event-after-terminal`) in repair mode; the phase field in `TranslatorState` makes this a single check. A second terminal event: drop + warn (`duplicate-terminal-event`); first terminal wins (mirrors `createUIMessageStream`'s first-outcome-wins `setOutcome`).

### 5.4 Backpressure

- The generator driver is pull-based by construction: it pulls the next upstream event only when the consumer pulls the next output (with a bounded internal output queue for 1-to-many transitions — outputs of one transition are yielded before pulling again). Slow consumers (a stalled HTTP client) therefore slow the upstream pull, which propagates to the AgentCore fetch reader. Memory is O(open blocks + accumulated tool input), never O(stream length).
- The `ReadableStream` bridge (§9) uses `pull(controller)` to drive the generator — one `iterator.next()` per pull — and never the push-style `start()` loop (LangChain anti-pattern: unbounded `enqueue` ignoring `desiredSize`, no `cancel` handler).
- `TransformStream` drivers get native backpressure from the writable side; the transition core is synchronous and allocation-light, so transform `transform()` never needs to buffer beyond one event's outputs.
- Explicitly rejected: RxJS-style push observables (AG-UI) — no backpressure protocol, and a stalled consumer buffers unboundedly.

---

## 6. Middleware composition

### 6.1 Models compared

| Model | Precedent | Fit for stream translation |
|---|---|---|
| Onion `next()` (Koa-style) | AG-UI `Middleware.run(input, next: AbstractAgent): Observable<BaseEvent>`; AI SDK `wrapStream({ doStream })` | Powerful (can replace the whole downstream, retry, short-circuit) but the unit of composition is a **run**, not an event; per-run state management is error-prone (AG-UI filter-middleware lesson); ordering semantics ("first registered wraps outermost") confuse; testing requires full run harnesses. Right tool for wrapping model calls (`wrapLanguageModel`), wrong primary tool for event translation. |
| Pipeline of transforms | Mastra `MastraStreamTransform = () => TransformStream<Chunk, Chunk>`; `applyMastraStreamTransforms` | The unit is the **event stream**; each transform sees events in order, may drop/synthesize/reorder-with-buffering; composition is `pipeThrough` chaining; factories solve single-use stream instances; transforms are independently testable with event arrays. Directly matches "user inserts their own middle layer". |
| Observer hooks | LangChain `StreamCallbacks` (`onToken`, `onFinal`, `onError`, `onAbort`); AI SDK `onError`/`onStepEnd`/`onEnd`; AG-UI `AgentSubscriber` (mutating variant) | Perfect for logging, metrics, persistence triggers, UI side-effects. Must not be able to alter the stream — otherwise ordering/mutation semantics become unreason-able (AG-UI subscribers returning `stopPropagation` + state mutations blur observer/transform lines). |

### 6.2 Recommendation: transform pipeline (primary) + pure observers

**Primary: canonical transform pipeline.** A transform is an async-generator function over canonical events, with a `TransformStream` adapter for stream-native composition:

```ts
export interface TransformContext {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly warn: (warning: ProtocolWarning) => void;
}

export type CanonicalEventTransform = (
  events: AsyncIterable<CanonicalEvent>,
  context: TransformContext,
) => AsyncIterable<CanonicalEvent>;

/** Factory form: a fresh transform per run (TransformStream instances are single-use). */
export type CanonicalTransformFactory = () => CanonicalEventTransform;

export interface MiddlewareOptions {
  readonly transforms?: readonly (CanonicalEventTransform | CanonicalTransformFactory)[];
  readonly observers?: StreamObservers;
}

export declare function composeTransforms(
  transforms: readonly (CanonicalEventTransform | CanonicalTransformFactory)[],
): CanonicalEventTransform;

export declare function toTransformStream(
  transform: CanonicalEventTransform,
  context: TransformContext,
): TransformStream<CanonicalEvent, CanonicalEvent>;
```

Composition semantics (documented, tested): transforms apply in array order — `transforms[0]` sees inbound canonical events first; each transform's output feeds the next. (Contrast `wrapLanguageModel`, where input transforms run in array order but wrapping nests in reverse; our pipeline has one direction only, stated in one sentence.) A transform may drop events (filter), synthesize events (enrichment), buffer (e.g. smooth/coalesce deltas — Mastra `smoothStream` precedent), or fail the stream by throwing a typed `AdapterError` (converted to `run-error` by the driver, §7). Transforms receive the run's `AbortSignal` and must honor it (the driver also enforces abort between pulls, §8). Per-run state lives in the generator frame; factory form is available for transforms that need construction-time configuration. Stateless event-mapping transforms can be written as plain functions; a `mapEvents` helper (1-to-many synchronous mapping) should ship in `./core` for the common case:

```ts
export declare function mapEvents(
  map: (event: CanonicalEvent, context: TransformContext) => readonly CanonicalEvent[],
): CanonicalEventTransform;
```

**Secondary: observer hooks.** Observers watch; they cannot mutate, drop, or reorder:

```ts
export interface StreamObservers {
  readonly onRunStarted?: (event: RunStartedEvent) => void | Promise<void>;
  readonly onEvent?: (event: CanonicalEvent) => void | Promise<void>;
  readonly onWarning?: (warning: ProtocolWarning) => void | Promise<void>;
  readonly onError?: (error: AdapterError) => void | Promise<void>;
  readonly onFinish?: (outcome: RunOutcome) => void | Promise<void>;
}

export type RunOutcome =
  | { readonly status: 'completed'; readonly finishReason: CanonicalFinishReason; readonly usage?: TokenUsage }
  | { readonly status: 'failed'; readonly error: AdapterError }
  | { readonly status: 'aborted'; readonly reason?: string };
```

Observer rules: (1) return values are ignored (no `AgentStateMutation`-style control flow); (2) observer exceptions are caught by the driver, wrapped in `ObserverError` (§7), reported to `onError` (if the failing observer is not `onError` itself), and **never break the stream** — a logging hook must not kill a user's chat; (3) observers are awaited in registration order before the event continues downstream only when they return a promise the driver chooses to await — default: fire-and-track (the driver awaits outstanding observer promises at stream end, so persistence hooks complete before `onFinish` returns). LangChain's callbacks (`onFinal` awaited in the pump) and `createUIMessageStream`'s `onEnd` persistence model are the precedents; AG-UI's mutating subscribers are the contrast.

**Where middleware sits:** on the canonical layer, after the inbound dialect and core translator, before the AI SDK outbound dialect (Mastra precedent: transforms apply to Mastra chunks before AI SDK conversion). Users therefore write middleware against one stable vocabulary (canonical events) regardless of which Strands/AgentCore dialect produced them — the entire point of the pluggable contract layer. Dialect-specific hooks (e.g. raw-frame inspection) belong to dialect options, not canonical middleware.

**Onion escape hatch:** users who need run-level wrapping (retry a whole run, fan out to two agents) wrap the `CanonicalEventSource` port (§3.4) — that is the correct onion seam, at run granularity, without contaminating event middleware. Document this explicitly so nobody builds a Koa clone on top of transforms.

---

## 7. Error taxonomy

### 7.1 Typed hierarchy

Follow the `AISDKError` pattern (marker symbol + `isInstance` + `cause`), adapted to adapter failure modes:

```ts
export type AdapterErrorCode =
  | 'configuration'
  | 'invalid-input'
  | 'upstream-transport'
  | 'upstream-protocol'
  | 'protocol-violation'
  | 'tool-input-parse'
  | 'tool-input-too-large'
  | 'observer'
  | 'invariant'
  | 'unknown';

export interface AdapterErrorOptions {
  readonly message: string;
  readonly cause?: unknown;
  readonly retryable?: boolean;
}

export declare abstract class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly retryable: boolean;
  readonly cause?: unknown;
  protected constructor(code: AdapterErrorCode, options: AdapterErrorOptions);
  static isInstance(error: unknown): error is AdapterError;
  toSerialized(): SerializedAdapterError;
}

export declare class AdapterConfigurationError extends AdapterError {
  constructor(options: AdapterErrorOptions);
}

export declare class AdapterInputError extends AdapterError {
  readonly issues: readonly InputIssue[];
  constructor(options: AdapterErrorOptions & { readonly issues?: readonly InputIssue[] });
}

export declare class UpstreamTransportError extends AdapterError {
  readonly statusCode?: number;
  constructor(options: AdapterErrorOptions & { readonly statusCode?: number });
}

export declare class UpstreamProtocolError extends AdapterError {
  readonly dialect: string;
  constructor(options: AdapterErrorOptions & { readonly dialect: string });
}

export declare class ProtocolViolationError extends AdapterError {
  readonly warning: ProtocolWarning;
  constructor(options: AdapterErrorOptions & { readonly warning: ProtocolWarning });
}

export declare class ToolInputParseError extends AdapterError {
  readonly toolCallId: string;
  readonly inputText: string;
  constructor(options: AdapterErrorOptions & { readonly toolCallId: string; readonly inputText: string });
}

export declare class ToolInputTooLargeError extends AdapterError {
  readonly toolCallId: string;
  readonly limitBytes: number;
  constructor(options: AdapterErrorOptions & { readonly toolCallId: string; readonly limitBytes: number });
}

export declare class ObserverError extends AdapterError {
  readonly observerName: string;
  constructor(options: AdapterErrorOptions & { readonly observerName: string });
}

export declare class AdapterInvariantError extends AdapterError {
  constructor(options: AdapterErrorOptions);
}
```

Decisions:

- **Codes are string-literal unions, not enums** (same reasoning as §4.1: JSON-native, erasable, switch-friendly). Codes are stable API: renaming a code is a major change; adding one is minor.
- **`cause` chaining everywhere:** every wrap of an upstream failure passes the original as `cause` (ES2022 `Error` cause). `isCausedByAbort`-style chain walking (§8) depends on disciplined chaining. AG-UI's bare `AGUIError` (message only) is the anti-pattern.
- **`retryable` is data, not a subclass:** transport 5xx/timeout → `true`; protocol/parse/configuration → `false`. Retry policy itself is the consumer's (or a transform's) decision; the adapter classifies, it does not silently retry mid-stream (a retried stream cannot un-emit chunks).
- **Marker-symbol `isInstance`:** `AdapterError.isInstance` uses a `Symbol.for('strands-ai-sdk-adapter.AdapterError')` brand check (the `AISDKError.hasMarker` precedent) so errors thrown by a duplicate copy of the adapter still classify correctly. `instanceof` remains available for same-copy checks.
- **Abort is not an `AdapterError`.** Cancellation is a normal outcome (`RunOutcome 'aborted'`, R2 §12.1.5: Strands treats cancellation as `stopReason: 'cancelled'`, not an exception). Abort detection uses signal state + abort-error classification (§8), never `catch (e) { if (e instanceof AdapterError) … }` confusion.

### 7.2 Throw vs emit: the channel policy

Three channels (R1 §5.4), with a strict policy per failure class:

| Failure | When | Channel | Mechanism |
|---|---|---|---|
| Bad options/config (missing transport, invalid limits, conflicting flags) | Factory call, before any request | **Throw synchronously** | `AdapterConfigurationError` from `createRouteHandler`/`createChatStream` factories (Mastra `RangeError` precedent) |
| Invalid request input (malformed JSON body, invalid `UIMessage[]`, unknown trigger) | Request handling, before streaming starts | **Throw → HTTP error response** | Handler shell catches `AdapterInputError`, returns non-2xx JSON `{ error: SerializedAdapterError }` (client surfaces `APICallError`); status 400 for input, 500 for unexpected pre-stream failures |
| Upstream transport failure (AgentCore unreachable, HTTP 5xx, SSE drops mid-run) | After streaming started (or before first chunk but after response committed) | **Emit error event** | Canonical `run-error` → AI SDK `{ type: 'error', errorText }` via serializer (§7.3); open blocks closed first; stream then ends without `finish` (R1 §5.4: `createUIMessageStream` emits only the error chunk then `[DONE]`) |
| Upstream protocol failure (unparseable frame, dialect contract breach beyond repair) | Mid-stream | **Emit error event** | `UpstreamProtocolError` → `run-error`; repairable breaches warn instead (§5.3) |
| Tool input parse failure / oversized input | Mid-stream, tool-scoped | **Emit tool-level event** | `tool-input-error` (canonical) → AI SDK `tool-input-error` chunk; run continues; the model-facing round-trip sees an error tool result |
| Tool execution failure reported by Strands | Mid-stream, tool-scoped | **Emit tool-level event** | `tool-output-error`; never promoted to run error |
| Protocol violation in `'fail'` mode | Mid-stream | **Emit error event** | `ProtocolViolationError` → `run-error` (the stream is already committed; throwing would tear the HTTP response) |
| Adapter invariant violation (our bug) | Any | **Throw in dev/test; emit + report in production** | `AdapterInvariantError`; production path converts to `run-error` with masked text and reports the full error to `onError` observer |
| Observer throws | Mid-stream | **Swallow + report** | Wrapped as `ObserverError`, routed to `onError` observer; stream unaffected (§6.2) |
| Abort (client disconnect, timeout, downstream cancel) | Any | **Abort outcome, no error** | §8: close blocks, emit `run-aborted` canonically; outbound emits AI SDK `abort` chunk only for server-detected cancellation |

The load-bearing rule: **once the first chunk is committed to the wire, nothing throws across the stream boundary** — failures become events. Throws are reserved for setup-time programmer errors and pre-commit request failures, where the caller can still act on them synchronously.

### 7.3 Serialization across the wire

Errors cross two wires: AgentCore→adapter (inbound) and adapter→browser (outbound). Both use one serialized shape:

```ts
export interface SerializedAdapterError {
  readonly name: string;
  readonly code: AdapterErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly statusCode?: number;
}

export declare function serializeAdapterError(error: unknown): SerializedAdapterError;

export type ErrorTextSerializer = (error: unknown) => string;

export interface ErrorHandlingOptions {
  /** Maps any failure to the client-visible error text. Default: masked generic text. */
  readonly onError?: ErrorTextSerializer;
  /** Include upstream status/code detail in client-visible text. Default: false. */
  readonly exposeErrorDetails?: boolean;
}
```

Policy (Mastra allowlist + AI SDK masking precedents):

- `serializeAdapterError` allowlists fields: `name`, `code`, `message`, `retryable`, `statusCode`. It never serializes `stack`, `cause` chains, URLs, request/response payloads, or arbitrary error properties. Non-`AdapterError` values are classified: abort-shaped → handled by §8 (not serialized as errors); `Error` instances → `code: 'unknown'` with their `message` only when `exposeErrorDetails` is on; non-Error throws → wrapped (`new Error(String(value))`, LangChain precedent) then classified.
- Client-visible `errorText` defaults to a masked generic message (AI SDK default `"An error occurred."` precedent — R1 §5.4 verified the masking behavior). Consumers opt into richer text via `onError: (error) => string`, receiving the full typed error server-side. Tool-error text follows the same serializer (AI SDK `redactToolErrors` precedent: tool error text round-trips into model history, so masking choices affect model behavior — document this where the option is defined).
- Inbound AgentCore error payloads (HTTP status + body, SSE error frames) are parsed by the wire dialect into `UpstreamTransportError` with `statusCode` preserved and the raw body kept only in `cause` (server-side), never forwarded verbatim to the browser.

---

## 8. AbortSignal conventions

### 8.1 Threading

One composed signal per run, threaded explicitly through every stage — never read from ambient/global state:

```text
Next.js Request.signal
  └─ handler shell: signal = composeSignals([request.signal, timeoutSignal?, internalController.signal])
       ├─ transport port: AgentCoreInvokeRequest.signal → fetch/AWS call
       ├─ translator driver: RunContext.signal → checked per pull
       ├─ transforms: TransformContext.signal
       └─ stream bridge: downstream cancel → internalController.abort(reason)
```

```ts
export declare function composeSignals(
  signals: readonly (AbortSignal | undefined)[],
  options?: { readonly timeoutMs?: number },
): AbortSignal;

export declare function isAbortError(error: unknown): boolean;

export declare function isCausedByAbort(error: unknown): boolean;
```

`composeSignals` mirrors `ai`'s `mergeAbortSignals`: filter nullish, map `timeoutMs` to `AbortSignal.timeout`, return the single signal unwrapped when only one exists, else `AbortSignal.any(signals)`. The internal `AbortController` exists so downstream cancellation (the `Response` body being cancelled by the runtime when the client disconnects) can abort upstream work even when `request.signal` is unavailable or already consumed. `isCausedByAbort` walks the `cause` chain (depth-capped) because providers wrap aborts (AI SDK precedent); `isAbortError` checks `name === 'AbortError'` or `TimeoutError` on `Error`/`DOMException` shapes (LangChain precedent, extended to timeouts).

### 8.2 Listener and cleanup patterns

- Check `signal.aborted` before registering; register with `{ once: true }`; always `removeEventListener` in `finally` (AI SDK `consumeStream` pattern, verified in shipped code). Every `addEventListener('abort', …)` in our code has a paired removal in the same scope's `finally` — enforced by code review + a lint rule candidate (`no-restricted-syntax` is too blunt; use a shared `onAbort(signal, handler): () => void` helper returning a dispose function, so the pattern is written once):

```ts
export declare function onAbort(
  signal: AbortSignal,
  handler: (reason: unknown) => void,
): () => void;
```

- Generators: `signal.throwIfAborted()` at the top of each loop iteration and immediately after each `await` that could race with abort. The `finally` block performs cleanup in order: remove abort listeners → call `iterator.return()` on the upstream iterator (propagating cancellation into Strands/AgentCore readers) → release reader locks. `for await` already calls `return()` on early exit; manual `iterator.next()` loops (the bridge) must call it explicitly.
- Readers: `reader.cancel(reason)` on abort, `reader.releaseLock()` in `finally` (AI SDK `consumeStream` + `createUIMessageStream` merge-reader patterns). `cancel()` returns a promise — await it where ordering matters (upstream socket teardown), fire-and-forget with `.catch(() => {})` only where teardown is best-effort, with a comment saying so.
- `ReadableStream` bridge: `cancel(reason)` aborts the internal controller with that reason and returns the generator's completion promise (§9). Enqueue-after-cancel is impossible by construction in a pull-based bridge (pull is not called after cancel), which removes the need for `createUIMessageStream`-style `safeEnqueue` guards in our code — but where we write through the AI SDK writer, its `safeEnqueue` already tolerates late writes (R1 §5.5).

### 8.3 What to emit on abort

Canonical layer: on abort, close open blocks (emit `text-end`/`reasoning-end` for open blocks, `step-finished` if a step is open) and emit `run-aborted` as the terminal event; `RunOutcome` resolves `{ status: 'aborted' }`. No `run-error`, no `run-finished`.

Outbound AI SDK mapping (per R1 §5.5 verified client behavior): the `abort` chunk has no case in the client message reducer; its effect is server-side bookkeeping (`isAborted` outcome for persistence callbacks). Therefore:

- **Client-initiated disconnect** (request signal aborted, connection gone): emit nothing further — there is no reader. The outbound stream is cancelled by the runtime; our job is upstream teardown only. (LangChain's behavior of enqueueing an `error` chunk on abort is rejected: it misclassifies cancellation as failure and pollutes error metrics.)
- **Server-detected cancellation while the client is still connected** (timeout, upstream session cancelled out-of-band, downstream `cancel()` from a composed stream): emit `{ type: 'abort', reason }` after closing open blocks, then close. Persistence `onEnd` callbacks observe `isAborted: true` instead of a false completion.
- **Resumable mode is out of scope for v1** (R1 §5.6/§9.6 noted; Mastra's `resumable` flips disconnect semantics so the run continues). The abort policy above assumes non-resumable streams; the options object reserves `resumable?: false` typing so enabling it later is additive. Planner decision flagged in §11.

Timeouts: `timeoutMs` in handler options composes via `AbortSignal.timeout`; a timeout abort is classified by reason (`TimeoutError`) and reported as `run-aborted` with `reason: 'timeout'` canonically, but the handler shell may map pre-first-chunk timeouts to HTTP 504 instead (pre-commit failures throw, §7.2) — the distinction is commit timing, not error kind.

---

## 9. AsyncIterable vs ReadableStream surfaces

### 9.1 Verified platform facts

- **Runtime:** Node v24.22.1 (scratch-verified): `ReadableStream.from(asyncIterable)` exists; `ReadableStream` instances are async-iterable (`Symbol.asyncIterator` present); early exit from `for await` over a stream cancels it (WHATWG Streams Standard, https://streams.spec.whatwg.org/ — `async_iterable` with `preventCancel` option; Node docs https://nodejs.org/api/webstreams.html, `ReadableStream.from` added v20.6.0). `ai@7.1.16` engines require Node ≥22, so every supported runtime has these APIs.
- **Types:** TypeScript 5.9.3 `lib.dom` does **not** declare `ReadableStream.from` or `ReadableStream[Symbol.asyncIterator]` (scratch-verified compile errors). `@types/node@24`'s `node:stream/web` declarations do include `[Symbol.asyncIterator](): ReadableStreamAsyncIterator<T>` and compile the same code. Next.js apps typically include DOM lib types, so consumer code calling `ReadableStream.from` or `for await` over a `ReadableStream` may fail typecheck depending on their lib configuration. **Conclusion: the adapter must not depend on `ReadableStream.from` typing, and must ship its own bridge with structural types.** This is a concrete, verified instance of the brief's "check the latest documentation/types, never memory" rule — the runtime and the type lib disagree.
- **Consumer requirements:** `ChatTransport.sendMessages` must return `Promise<ReadableStream<UIMessageChunk>>` (AI SDK type, §2.1); `createUIMessageStreamResponse({ stream })` requires `ReadableStream<UIMessageChunk>` and returns a `Response` whose body is `ReadableStream<Uint8Array>` (SSE-encoded). Next.js route handlers return `Response` — no Node stream types involved. Nothing in the consumer path requires `AsyncIterable` — but everything in our internal path prefers it.

### 9.2 Surface decision

| Surface | Type | Why |
|---|---|---|
| Canonical core (translators, transforms, sources) | `AsyncIterable<CanonicalEvent>` (async generators) | Zero dependencies; pull-based backpressure (§5.4); `finally` cleanup; works in Node, edge, and browser; matches Strands' `AsyncGenerator` primitive (R2 §12.1.4); trivially testable with array fixtures |
| AI SDK dialect output | `ReadableStream<UIMessageChunk>` | Required by `ChatTransport` and `createUIMessageStreamResponse`; the dialect builds it via `createUIMessageStream` (writer pattern) or our bridge, whichever fits the composition point |
| Handler shell return | `Promise<Response>` | Web-standard; Next.js App Router contract |
| Convenience dual surface | `AsyncIterableStream<T> = AsyncIterable<T> & ReadableStream<T>` (AI SDK precedent) | Offered by the bridge helper for consumers who want `for await` in tests/scripts; runtime streams in Node ≥22 satisfy both natively, but we type the bridge return as `ReadableStream<T>` plus a separate `iterateStream` helper rather than asserting the intersection where lib types disagree |

Bridging helpers shipped in `./core` (structural types, no DOM-lib dependence):

```ts
export interface ReadableStreamLike<T> {
  getReader(): ReadableStreamReaderLike<T>;
  cancel(reason?: unknown): Promise<void>;
}

export interface ReadableStreamReaderLike<T> {
  read(): Promise<{ readonly done: boolean; readonly value?: T }>;
  cancel(reason?: unknown): Promise<void>;
  releaseLock(): void;
}

export declare function toReadableStream<T>(
  source: AsyncIterable<T>,
  options?: { readonly signal?: AbortSignal },
): ReadableStream<T>;

export declare function fromReadableStream<T>(
  source: ReadableStreamLike<T>,
  options?: { readonly signal?: AbortSignal },
): AsyncIterable<T>;
```

`toReadableStream` implementation contract (specified here, implemented by engineering): pull-based — `pull(controller)` performs one `iterator.next()`, enqueues the value, closes on `done`, errors the stream on throw (after classifying aborts: an abort-shaped throw closes silently instead of erroring, §8); `cancel(reason)` calls `iterator.return(reason)` and awaits it; an optional `signal` aborts the iterator via `onAbort` (§8.2). This is ~40 lines, written once, and removes any need for `ReadableStream.from` or push-style pumps anywhere in the codebase. `fromReadableStream` is the reader-loop inverse (LangChain's `getAsyncIterator` fallback pattern, done completely: reader lock release + cancel-on-early-return), used by dialects that receive `ReadableStream` inputs (fetch bodies, `ChatTransport` results in tests).

Backpressure summary: `AsyncIterable` pull (consumer-driven, per-event), `ReadableStream` pull (desiredSize-driven, per-chunk), `TransformStream` (writable-side demand). All three are demand-driven; the bridge preserves demand across the boundary because `pull` is the only place `next()` is called. The rejected alternative (push `start()` loops) is documented in §2.2 with evidence.

Generator return values: Strands' `stream()` returns its `AgentResult` as the generator return value (R2 §12.1.4). Our translators follow the same shape — `AsyncGenerator<CanonicalEvent, RunOutcome>` — but always also yield the terminal event (`run-finished`/`run-error`/`run-aborted`), because `for await` consumers cannot observe return values. The return value is a convenience for manual drivers, never the only channel.

---

## 10. Mapping to the standing code rules

| Standing rule | How the pattern set enforces it |
|---|---|
| Never nest ternaries | Transition functions use `switch` + early returns; options resolution uses named intermediate results (`const sendStart = options.sendStart ?? true;` then branch on the named value). ESLint: `no-nested-ternary` (error). The one sanctioned conditional-expression style is single-level `??` defaults and the AI SDK-style spread-conditional for optional fields (`...(metadata !== undefined && { metadata })` appears in LangChain's output; prefer explicit builder steps in our code for readability). |
| Short focused files, one job per file | Layer/module map in §3.1 + §5.1: one tracker per file, one dialect concern per file, thin barrels. LangChain's 1,989-line bundle and AG-UI's generated mega-types are the counter-examples. Target: no source file over ~300 lines; the transition core is split before it grows. |
| Shared constants/types in shared modules; single-use types colocated | Canonical events + `JsonValue` + error codes live in `src/core/` shared modules; dialect-local types (wire frames, Strands structural shapes) stay in their dialect folders. `CanonicalEventOf`/`CanonicalEventByType` derived types are exported from core, not re-derived per dialect. |
| async/await over `.then()` | All drivers use `for await` / `await iterator.next()`; promise composition uses `await` + `try/finally`. The only `.catch()` allowed is fire-and-forget teardown with a comment (§8.2). ESLint: `promise/prefer-await-to-then` or equivalent. |
| Explicit intermediate results | Transitions return named `TransitionResult` values; serializers build named field objects; no dense chained expressions in translator code. |
| Descriptive naming | Canonical names are full words (`tool-input-available`, `maxToolInputBytes`, `onProtocolViolation`); AI SDK option names are mirrored where semantics match (`sendStart`, `sendFinish`, `sendReasoning`, `sendSources`, `onError`, `messageMetadata`) so AI SDK users need no new vocabulary. |
| Strict TypeScript | `strict: true` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`; exhaustive `never` checks (§4.3); no `any` in public types (Mastra's `=> any` converter is rejected — use `unknown` + guards at boundaries). `verbatimModuleSyntax` so type-only imports of `ai`/SDK types are erased. |
| ESLint-clean, Vitest tests | Test strategy is R5-C's scope; pattern-level requirements: transition tables per tracker, generator integration tests with recorded TypeScript Strands fixtures, bridge tests for pull/cancel/abort, error-serialization allowlist tests, and the QA gate from the brief (production build, typecheck, lint, `npm pack` fresh-install smoke, AI SDK stream-reader acceptance). |
| Zero runtime deps in core | §3.1 import restrictions + bare-Node core import test. Runtime deps overall: none. Peers: `ai` (required for ai-sdk/next subpaths), `@strands-agents/sdk` + AWS SDK (optional, subpath-scoped). |

Additional modern-TS practices verified against the studied codebases: `as const` objects over enums (§4.1); `satisfies` for options-default objects so defaults are checked against their option types without widening; discriminated options unions for mutually exclusive configuration (Mastra `from:`/`version:` precedent; AG-UI `FilterToolCallsConfig` `allowed | disallowed` with `never` fields); `NoInfer` where generic inference must not widen (Mastra `V7CheckedMessages` precedent); template-literal types for namespaced extensions (AI SDK `` `data-${string}` ``, `` kind: `${string}.${string}` `` — our `DataEvent.name` should use `` `${string}.${string}` `` to enforce namespacing at compile time).

---

## 11. Risks and planner decisions

1. **AI SDK major scope.** Recommendation: v1 targets `ai@^7` only (peer), no version option. Cost of the alternative is measured: Mastra's 12-overload matrix + three bundled type copies. Planner must confirm no v5/v6 consumer requirement exists.
2. **Resumable streams.** Out of scope for v1 (§8.3). If required later, abort semantics flip (disconnect must not cancel the run) and `sequence` becomes load-bearing for replay. The canonical design already carries `sequence`; the handler shell would need a run registry. Flagged so v1 does not accidentally promise it (`reconnectToStream` returns `null`).
3. **Tool approval flows.** AI SDK v7 has `tool-approval-request/response` chunks. Canonical v1 vocabulary (§4.2) omits approvals; Strands interrupts (R2 §8.2) map to approvals. Planner/R5-A must decide: add `tool-approval-requested`/`tool-approval-responded` canonical variants in v1 (recommended — interrupts are core Strands behavior) or defer with `data` events. Adding later is a minor release (§4.4) but the round-trip (approval response → resumed run) touches the handler shell, so v1 inclusion is cheaper.
4. **Reasoning signature round-trip.** `ReasoningEndEvent.signature` must survive canonical → `UIMessage` → next-request history → Strands conversion losslessly (some providers reject altered thinking history; AI SDK `redactToolErrors` doc notes Anthropic preserved-thinking sensitivity). History conversion tests (R5-C/QA) must cover this; pattern-wise it is why canonical events are lossless and history conversion is separate pure functions.
5. **`exactOptionalPropertyTypes` friction.** AI SDK chunk types use optional fields liberally; building chunks under `exactOptionalPropertyTypes` requires omitting keys rather than setting `undefined`. Engineering should adopt a small chunk-builder helper per variant in the outbound dialect (explicit intermediate objects) instead of weakening compiler flags.
6. **DOM lib vs `@types/node` in consumer projects.** Our public types reference `ReadableStream`/`AbortSignal` globals. Consumers without DOM lib types (pure Node tsconfigs) get them from `@types/node`'s globals in most setups, but the §9.1 finding shows lib disagreement is real. Mitigation: public signatures use our structural `ReadableStreamLike` where the consumer supplies the stream, and the global `ReadableStream` only where the AI SDK contract demands it (there, `ai`'s own types already require the same globals). Document required lib settings in the README (R5-C scope).
7. **Upstream drift.** Strands TS minors ship weekly (R2 §13). Structural types + `raw` routing + pinned-SDK contract tests in CI are the mitigation; the dialect must treat unknown event shapes as `raw` + warning, never as crashes. Planner should schedule the CI drift job as part of the build, not as an afterthought.
8. **Abort reason fidelity.** `AbortSignal.any` preserves the first aborting signal's reason; timeout vs client-disconnect classification depends on reason inspection (`TimeoutError` name). Edge runtimes vary in reason support; classification must degrade gracefully (unknown reason → generic `run-aborted`).

---

## 12. Evidence index

Scratch: `~/workspace/strands-ai-sdk-adapter/.AGENTS/research/r5-parts/scratch-b/` (installed `ai@7.1.16`, `@ai-sdk/langchain@3.0.207`, `@mastra/ai-sdk@1.12.4`, `@ag-ui/core@1.0.6`, `@ag-ui/client@1.0.6`, `typescript@5.9.3`, `@types/node@24`; Node v24.22.1, npm 10.9.4).

Files read (paths relative to scratch `node_modules/`):

- `ai/dist/parse-partial-json-Dg_Gq8xp.d.ts` — `UIMessageChunk`, `ChatTransport`, `UIMessageStreamWriter`, `createUIMessageStream`, `UIMessageStreamOptions`, `AsyncIterableStream`, `LanguageModelMiddleware` alias.
- `ai/dist/ui-runtime-D6hCUvui.js` — `createUIMessageStream` (masked `onError`, `safeEnqueue`, merge/cancel), `createUIMessageStreamResponse` (SSE framing, `[DONE]`).
- `ai/dist/helpers-BEJBLoQw.js` — `mergeAbortSignals` (`AbortSignal.any`), `consumeStream` (once-listener + finally cleanup), `isCausedByAbort` (cause-chain walk), stitchable-stream pull pattern.
- `ai/dist/ui-message-chunks-CdVPExAk.js` — `uiMessageChunkSchema` runtime validation (loose objects, `data-*` custom check).
- `@ai-sdk/provider/dist/index.d.ts` — `LanguageModelV4Middleware`, `LanguageModelV4StreamPart`, `AISDKError` (unique-symbol brand, `isInstance`, `cause`), `APICallError`.
- `ai/dist/index-D-e56FLz.d.ts` — `wrapLanguageModel` composition-order doc.
- `@ai-sdk/langchain/dist/index.d.ts` — `toUIMessageStream`, `ToUIMessageStreamOptions`, `StreamCallbacks`, `LangSmithDeploymentTransport`.
- `@ai-sdk/langchain/dist/index.js` (1,989 lines) — `toUIMessageStream` pump, `modelState`/`langGraphState` Maps, lifecycle synthesis, `toolCallInfoByIndex`, `isAbortError`, push-style `start()` loop, transport abort omission.
- `@ai-sdk/langchain/package.json` — `ai@7.1.16` regular dependency; LangChain peers.
- `@mastra/ai-sdk/dist/{index,convert-streams,chat-route,transformers,helpers,smooth-stream,middleware,public-types}.d.ts` — 3-tier API, `version` overloads, `TransformStream` factories, `MastraStreamTransform` factory rationale, allowlist `onError` doc, `data-tool-agent` parts, JSON-safe tool errors.
- `@mastra/core/dist/stream/types.d.ts` — `MastraStreamTransform`, `BaseChunkType` (`runId`, `index` resume cursor).
- `@ag-ui/core/dist/index.d.ts` + `version-*.d.ts` — generated `Event` union (31 variants), `EventType` enum, `RunErrorEvent`, `RunFinishedEvent` outcomes, `PROTOCOL_VERSION = "1.0"`, compat aliases, `AGUIError`.
- `@ag-ui/client/dist/index.d.ts` — `AbstractAgent`, `Middleware`/`MiddlewareFunction`, `AgentSubscriber`/`AgentStateMutation`, `FilterToolCallsMiddleware` per-run-state lesson.
- TypeScript lib check: `tsc` 5.9.3 errors for `ReadableStream.from`/`Symbol.asyncIterator` under `lib.dom`; clean under `@types/node@24` `node:stream/web` (commands in §0).

Docs/spec URLs (verbatim from search results):

- https://mastra.ai/reference/ai-sdk/handle-chat-stream
- https://mastra.ai/integrations/agentic-ui/ai-sdk-ui/llms.txt
- https://github.com/mastra-ai/mastra/tree/main/client-sdks/ai-sdk
- https://docs.ag-ui.com/sdk/js/client/abstract-agent
- https://streams.spec.whatwg.org/
- https://nodejs.org/api/webstreams.html

Sibling reports cross-checked: `../R1-vercel-ai-sdk.md` §5.4 (error channels), §5.5 (abort), §5.6 (`createUIMessageStream` behaviors); `../R2-strands-ts-sdk.md` §12 (Strands TS patterns), §13 (structural typing / optional peer); `../R3-agentcore-runtime.md` §6 (transport layering). Manager brief re-read after the TypeScript-only scope update; this report contains no Python dialect material beyond the one-line scope note in the header.
