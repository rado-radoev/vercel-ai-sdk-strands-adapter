# R2 Research — Strands Agents TypeScript SDK (streaming surface for the useChat adapter)

- **Researcher:** R2 (Strands Agents SDK, TypeScript)
- **Date verified:** 2026-12-21 (all facts below checked live on this date)
- **Package under study:** `@strands-agents/sdk@1.29.0` (installed and read in `scratch-r2/`)
- **Python comparison baseline:** `strands-agents==1.70.0` (wheel unpacked and read in `scratch-r2/pysrc/`)
- **AgentCore baselines:** Python `bedrock-agentcore==1.30.0` (wheel read in `scratch-r2/pysrc2/`), TypeScript `bedrock-agentcore@0.6.0` (registry metadata)
- **Scope:** evidence for the Strands side of the adapter only. The Vercel AI SDK / `useChat` side is R1's report; UI-chunk names in §11 are therefore labelled "likely UI concept", not verified AI SDK names.

## Method (what was actually run)

1. `npm view @strands-agents/sdk` (+ `--json`, `time`, `versions`, `dist.*`, `sideEffects`, `type`, `engines`, `peerDependencies.zod`).
2. `npm install @strands-agents/sdk@1.29.0` into `~/workspace/strands-ai-sdk-adapter/.AGENTS/research/scratch-r2/`; read the shipped `.d.ts` files under `node_modules/@strands-agents/sdk/dist/src/` and the corresponding `.js` for runtime behaviour (accumulation, `toJSON()`, error paths).
3. Three live probes (`probe.mjs`, `probe2.mjs`, `probe3.mjs` in the scratch dir) driving a real `Agent` with a fake `Model` subclass: full event ordering + wire JSON for a reasoning→text→tool-use→tool-result→text turn; streaming/erroring tools; `cancelSignal` cancellation; interrupts; block serialization round-trips.
4. `pip download strands-agents` (1.70.0) and `bedrock-agentcore` (1.30.0); read `strands/types/_events.py`, `types/streaming.py`, `types/content.py`, `types/tools.py`, `event_loop/`, and `bedrock_agentcore/runtime/app.py` + `utils.py`.
5. Official docs read live: strandsagents.com streaming pages and AWS AgentCore response-streaming page (URLs in Appendix B).

No adapter implementation code was written, per tasking. Probe scripts are research scratch only.

---

## 1. Package identity, version, maintenance

| Fact | Verified value |
|---|---|
| npm name | `@strands-agents/sdk` (the candidate name is correct; `@strands/sdk` → 404; unscoped `strands-agents` is an unrelated 0.0.1 stub) |
| Latest version | **1.29.0**, published **2026-12-15T21:42:53Z** (6 days before this research) |
| Version history | 54 versions; created 2025-11-28; 1.0.0 on 2026-04-30; roughly weekly minors since (1.20→1.29 across Oct–Dec 2026) — actively maintained, fast-moving |
| Repo | `github.com/strands-agents/harness-sdk` (the old `strands-agents/sdk-typescript` repo is archived and points here; TS source under `strands-ts/`) |
| License | Apache-2.0 |
| Module format | **ESM only**: `"type": "module"`, `main`/`module` → `dist/src/index.js`. No CJS build of the main entry (their own `test:package` script exercises ESM + CJS consumers, but the published artifact is ESM; Node ≥22 `require(esm)` is the CJS path) |
| Engines | `node >=22.0.0` |
| Size | unpacked **6,023,750 bytes**, 1,273 files; installed tree with deps ≈ **48 MB** in scratch (22 top-level `node_modules` entries) |
| Runtime deps (9) | `@aws-sdk/client-bedrock-runtime`, `@aws-sdk/credential-provider-node`, `@modelcontextprotocol/ext-tasks`, `@smithy/core`, `@smithy/fetch-http-handler`, `@smithy/signature-v4`, `@types/json-schema`, `uuid`, `yaml` |
| Peers | ~28 peer deps, **almost all optional** (`peerDependenciesMeta.*.optional: true`); the notable non-optional one is **`zod: ^4.5.4`** (needed by the `tool()` factory / Zod tools / structured output) |
| `sideEffects` | `["./dist/src/index.node.js", "./src/index.node.ts"]` — the Node entry registers host defaults (sandbox etc.); the plain entry is side-effect-free and browser-bundle-checked by their CI (`check:browser-bundle` via esbuild `--platform=browser`) |
| Entry points | `.` (node/default split), plus many subpaths: `./models/{bedrock,openai,anthropic,google,vercel,routing}`, `./a2a`, `./multiagent`, `./session/s3-storage`, `./telemetry`, `./vended-tools/*`, `./experimental`, etc. |
| Types | First-class: `types: dist/src/index.d.ts`; strict discriminated unions throughout (see §3) |

**Maintenance verdict:** healthy and fast. The flip side for the adapter: minor releases land weekly and the surface is large (Graph/Swarm, sandbox, memory, decisions, interventions…). The adapter must pin its understanding to a version range and treat new event/block types as expected, not exceptional (see `UnknownBlock`, §5.4).

Official TS streaming docs (read live):
- https://strandsagents.com/docs/user-guide/sdk/streaming/ — "Stream responses"
- https://strandsagents.com/latest/documentation/docs/user-guide/concepts/streaming/async-iterators/ — "Async Iterators for Streaming" (includes the TS Express example: `res.write(JSON.stringify(event) + '\n')` with the note "Events automatically serialize to compact JSON via toJSON()")
- https://strandsagents.com/docs/user-guide/sdk/streaming/events/ — "Stream event types" (Python-tabbed in the text fetch; TS event names there match the `.d.ts` union in §3)
- https://strandsagents.com/docs/api/typescript/AgentStreamEvent/ — generated API reference for the union

---

## 2. The Agent API the adapter touches

Source: `dist/src/agent/agent.d.ts`, `dist/src/types/agent.d.ts`.

### 2.1 Construction

```ts
new Agent(config?: AgentConfig)
```

`AgentConfig` fields relevant to the adapter (full list is long; these are the load-bearing ones):

- `model?: Model | ModelRouter | string` — a string is a Bedrock model ID (creates `BedrockModel`).
- `messages?: Message[] | MessageData[]` — seeds conversation history.
- `tools?: ToolList` — `(Tool | McpClient | Agent | ToolList)[]`, nestable; `Agent` instances auto-wrap as tools.
- `systemPrompt?: SystemPrompt | SystemPromptData` — `string | (TextBlock | CachePointBlock | GuardContentBlock)[]`.
- `printer?: boolean` — **defaults to `true`** (prints to stdout). Any server use must pass `printer: false`.
- `toolExecutor?: 'concurrent' | 'sequential' | executor instance` — **default concurrent** (see §6.3).
- `structuredOutputSchema?: z.ZodSchema` — enables the synthetic structured-output tool (§6.5).
- `sessionManager?`, `conversationManager?` (deprecated, removed in v2.0.0), `contextManager?`, `memoryManager?`, `plugins?`, `interventions?`, `retryStrategy?`, `name?/id?/description?`, `appState?`, `storage?`, `sandbox?`, `checkpointing?` (experimental).

### 2.2 Invocation

```ts
invoke(args: InvokeArgs, options?: InvokeOptions): Promise<AgentResult>
stream(args: InvokeArgs, options?: InvokeOptions): AsyncGenerator<AgentStreamEvent, AgentResult, undefined>
```

- `invoke()` is documented as "a convenience method that consumes the stream() method" — same loop, no events surfaced.
- `stream()` is an **async generator**: it *yields* `AgentStreamEvent`s and its *return value* (only visible via manual `.next()` driving, **not** via `for await`) is the final `AgentResult`. The same result is also yielded as the final `agentResultEvent`, so `for await` consumers lose nothing except the typed return.
- `InvokeArgs = string | ContentBlock[] | ContentBlockData[] | Message[] | MessageData[] | InterruptResponseContent[] | InterruptResponseContentData[] | CheckpointResumeContent`. Semantics (verified in `agent.js` `_messagesFromInput` + `_streamCore`):
  - `string` → one user `Message` with one `TextBlock`.
  - `ContentBlock[]`/`ContentBlockData[]` → one user `Message` wrapping them.
  - `Message[]`/`MessageData[]` → **all appended** to `agent.messages` (append, never replace — see §7.1 for the duplication trap).
  - Interrupt responses → no messages appended; resumes the interrupted execution.
  - Validation: blank user text throws `TypeError`; a user message containing a `toolUse` block throws `TypeError`.
- `InvokeOptions`: `cancelSignal?: AbortSignal`, `invocationState?: Record<string, unknown>`, `structuredOutputSchema?`, `limits?` (`turns`, `outputTokens`, `totalTokens`, `structuredOutputAttempts`), `invocationContext?`.
- One invocation at a time per `Agent` instance: concurrent `invoke`/`stream` throws `ConcurrentInvocationError`. `agent.messages` is mutated in place; after any completed/failed/cancelled stream the array is left "reinvokable" (assistant tool-use messages are only appended after their tool results exist — see ordering in §4).
- `agent.cancel(options?: CancelOptions)` — cooperative cancel; resolves the pending invocation with `stopReason: 'cancelled'`. Options: `message`, `afterCurrentTools`, `cancelBackgroundTasks`.
- Hooks: `agent.addHook(EventClass, cb)` — every stream event is also a hookable event (§3.1). Middleware: `agent.addMiddleware(stage, handler)` with Input/Wrap/Output phases. Both are alternative observation points to consuming `stream()`, but `stream()` is the only one that gives the full ordered sequence to a transport.

### 2.3 `AgentResult`

```ts
class AgentResult {
  readonly type: "agentResult";
  readonly stopReason: StopReason;
  readonly lastMessage: Message;
  readonly structuredOutput?: z.output<z.ZodType>;
  readonly metrics?: AgentMetrics;        // in-process only, see below
  readonly traces?: AgentTrace[];         // in-process only
  readonly interrupts?: Interrupt[];      // in-process only on the result (see below)
  readonly checkpoint?: Checkpoint;       // experimental
  readonly invocationState: InvocationState;
  readonly invocationContext?: InvocationContext;
  get contextSize(): number | undefined;
  get projectedContextSize(): number | undefined;
  toJSON(): object; toString(): string;
}
```

`StopReason` (open union, `(string & {})` tail): `'cancelled' | 'checkpoint' | 'contentFiltered' | 'endTurn' | 'guardrailIntervened' | 'interrupt' | 'maxTokens' | 'limitOutputTokens' | 'limitStructuredOutputAttempts' | 'limitTotalTokens' | 'limitTurns' | 'pauseTurn' | 'refusal' | 'stopSequence' | 'toolUse' | 'modelContextWindowExceeded'`.

**Wire trap (verified in `types/agent.js`):** `AgentResult.toJSON()` returns only `{ type, stopReason, lastMessage, structuredOutput?, checkpoint? }`. It deliberately **excludes `metrics`, `traces`, `invocationContext`, `invocationState` — and also `interrupts`**. A wire consumer that only reads `agentResultEvent` therefore gets **no token usage and no interrupt list**; usage must be harvested from `modelMetadataEvent` / message `metadata`, interrupts from `interruptEvent` (§9).

---

## 3. Streaming events — the two-layer model

This is the single most important structural fact for the adapter: **there are two event layers**, and `agent.stream()` yields the outer one.

### 3.1 Outer layer: `AgentStreamEvent` (what `agent.stream()` yields)

```ts
export type AgentStreamEvent =
  | ModelStreamUpdateEvent | ContentBlockEvent | ModelMessageEvent
  | ToolStreamUpdateEvent | ToolResultEvent
  | BeforeInvocationEvent | AfterInvocationEvent
  | BeforeModelCallEvent | AfterModelCallEvent
  | BeforeToolsEvent | AfterToolsEvent
  | BeforeToolCallEvent | AfterToolCallEvent
  | MessageAddedEvent | InterruptEvent | AgentResultEvent;
```

Every member is a class extending `HookableEvent extends StreamEvent`, with a camelCase `readonly type` discriminator equal to the class name with a lowercase first letter. In-process each carries `agent: LocalAgent` and (except `InitializedEvent`, which is hook-only and **not** in the stream union) `invocationState`. Wire form via `toJSON()` is catalogued in §9.

| `type` | Payload fields (in-process) | Meaning |
|---|---|---|
| `beforeInvocationEvent` | `messages: Message[]` (mutable), `cancel: boolean \| string` (hook-set) | Invocation starting; input messages about to be appended |
| `messageAddedEvent` | `message: Message` | A message was appended to history (user input, assistant turn, tool-result turn). Does **not** fire for constructor-seeded or manually pushed messages |
| `beforeModelCallEvent` | `model`, `projectedInputTokens?`, `cancel` (hook-set), `interrupt()` | About to call the model (once per loop cycle, plus retries) |
| `modelStreamUpdateEvent` | `event: ModelStreamEvent` | Wrapper for one raw model-stream event (§3.2) |
| `contentBlockEvent` | `contentBlock: ContentBlock` | One **fully assembled** content block (text / reasoning / toolUse / citations) after its deltas completed |
| `modelMessageEvent` | `message: Message`, `stopReason: StopReason` | The model finished a message (assembled, with usage/metrics in `message.metadata`) |
| `afterModelCallEvent` | `stopData?: { message, stopReason, redaction? }`, `error?: Error`, `attemptCount: number`, `retry?` (hook-set) | Model call ended (success or failure); `attemptCount` is 1-based per turn |
| `beforeToolsEvent` | `message: Message` (the assistant tool-use message), `cancel`, `interrupt()` | Tool batch about to run |
| `beforeToolCallEvent` | `toolUse: { name, toolUseId, input }` (mutable), `tool?: Tool`, `cancel`, `selectedTool?`, `interrupt()` | One tool call about to execute (post-lookup, pre-execution) |
| `toolStreamUpdateEvent` | `event: ToolStreamEvent` (`{ type: 'toolStreamEvent', data?: unknown }`) | One progress event yielded by a running tool. **Carries no toolUseId** (see §6.4) |
| `afterToolCallEvent` | `toolUse`, `result: ToolResultBlock` (mutable), `error?: Error`, `retry?` | One tool call finished |
| `toolResultEvent` | `result: ToolResultBlock` | The tool result, finalized (after `afterToolCallEvent` hooks may have rewritten it) |
| `afterToolsEvent` | `message: Message` (the user tool-result message), `endTurn` (hook-set) | Whole tool batch finished |
| `interruptEvent` | `interrupt: Interrupt` | Agent paused for human input; one per unanswered interrupt |
| `afterInvocationEvent` | `resume?: InvokeArgs` (hook-set) | Invocation ending; hooks may trigger a follow-up pass |
| `agentResultEvent` | `result: AgentResult` | Final event of the stream |

### 3.2 Inner layer: `ModelStreamEvent` (what a `Model` yields; wrapped in `modelStreamUpdateEvent`)

Source: `dist/src/models/streaming.d.ts`. This is also the direct output of `model.stream(messages, options): AsyncIterable<ModelStreamEvent>`.

```ts
export type ModelStreamEvent =
  | ModelMessageStartEventData      // { type: 'modelMessageStartEvent', role: Role }
  | ModelContentBlockStartEventData // { type: 'modelContentBlockStartEvent', start?: ContentBlockStart }
  | ModelContentBlockDeltaEventData // { type: 'modelContentBlockDeltaEvent', delta: ContentBlockDelta }
  | ModelContentBlockStopEventData  // { type: 'modelContentBlockStopEvent' }
  | ModelMessageStopEventData       // { type: 'modelMessageStopEvent', stopReason, additionalModelResponseFields? }
  | ModelMetadataEventData          // { type: 'modelMetadataEvent', usage?, metrics?, trace? }
  | ModelRedactionEventData;        // { type: 'modelRedactionEvent', inputRedaction?, outputRedaction? }
```

- `ContentBlockStart = ToolUseStart = { type: 'toolUseStart', name: string, toolUseId: string, reasoningSignature?: string }`. **Only tool-use blocks announce themselves at start.** Text and reasoning blocks start anonymously (`start` absent); their kind is only known from the first delta's type. There is no block index on start/stop events (see below).
- `ContentBlockDelta = TextDelta | ToolUseInputDelta | ReasoningContentDelta | CitationsDelta`:
  - `{ type: 'textDelta', text: string }`
  - `{ type: 'toolUseInputDelta', input: string }` — a **partial JSON fragment**, not parsed JSON (§6.2).
  - `{ type: 'reasoningContentDelta', text?: string, signature?: string, redactedContent?: Uint8Array, providerData?: ReasoningProviderData }`
  - `{ type: 'citationsDelta', citations: Citation[], content: CitationGeneratedContent[] }` (§5.3)
- `Usage = { inputTokens, outputTokens, totalTokens, cacheReadInputTokens?, cacheWriteInputTokens? }` — with a documented provider quirk: some providers fold cache tokens into `inputTokens`, others don't; `totalTokens` always includes them. `Metrics = { latencyMs, timeToFirstByteMs? }`.
- `ModelRedactionEvent`: guardrail redaction — `inputRedaction: { replaceContent }` / `outputRedaction: { redactedContent?, replaceContent }`. Arrives after `modelMessageStopEvent` and overwrites the assembled message.

**`contentBlockIndex` trap (verified in `models/streaming.js` + probe):** `ModelContentBlockDeltaEvent` declares a `contentBlockIndex?: number` field, but its constructor ignores it (`this.delta = data.delta` only) and `toJSON()` omits it. In 1.29.0 it is **always `undefined`** in-process and absent on the wire. The adapter therefore **cannot key blocks by index**; it must track block boundaries positionally (start → deltas → stop) and mint its own block ids. (Python's raw chunks do carry an optional `contentBlockIndex` — §10.)

### 3.3 How the layers interleave (aggregation semantics)

`Model.streamAggregated()` (in `models/model.js`) consumes the provider's raw `ModelStreamEvent`s, **passes each through immediately**, and additionally yields a completed `ContentBlock` at each `modelContentBlockStopEvent`. The agent wraps pass-throughs in `modelStreamUpdateEvent` and completed blocks in `contentBlockEvent`. Consequences:

- **The same content arrives up to three times**: as deltas (`modelStreamUpdateEvent`), as an assembled block (`contentBlockEvent`), and inside the assembled message (`modelMessageEvent`, then again in `afterModelCallEvent.stopData`, `beforeToolsEvent.message`, `messageAddedEvent`). The adapter must pick **one source of truth per concern** (deltas for live text/reasoning/tool-input streaming; assembled blocks/messages only for finalization, citations, usage) or it will double-render.
- Aggregation rules (verified): text concatenates; tool input concatenates then `JSON.parse` at block stop (empty → `{}`; parse failure → `ModelError('unable to parse tool input JSON')` thrown after the stream, with a `{}` placeholder kept only for the maxTokens partial message); reasoning accumulates `text`, last `signature`/`redactedContent`/`providerData` wins, and a new reasoning payload **after** a signature closes the current block and starts another (so one model "thinking" span can become multiple `ReasoningBlock`s); citations accumulate across deltas, falling back to the accumulated text as cited content when a delta carries none.
- Whitespace-only text blocks are filtered out of the final message but a `contentBlockEvent` may still carry them; empty assistant messages are possible (e.g. limit stops synthesize an empty assistant `lastMessage`).
- `modelMetadataEvent` is stored (last one wins) and attached to the assembled message as `message.metadata = { usage, metrics }`.

### 3.4 A documentation trap to avoid

Some Strands examples check raw model event types directly on `agent.stream()` events — e.g. the `VercelModel` JSDoc in `models/vercel.d.ts` (`event.type === 'modelContentBlockDeltaEvent'`) and older blog posts. **That pattern does not match 1.29.0 runtime behaviour**: `agent.stream()` yields `modelStreamUpdateEvent` wrappers, and the delta lives at `event.event.delta`. The current strandsagents.com streaming page uses the correct triple check (`modelStreamUpdateEvent` → `modelContentBlockDeltaEvent` → `textDelta`), as does the SDK's own `AgentPrinter` (`agent/printer.js`). The adapter's tests should encode the wrapper shape, and the README should warn against the stale pattern.

---

## 4. Observed event ordering (live probe evidence)

Probe 1 (`probe.mjs`): fake model emitting reasoning → text → toolUse in turn 1, text in turn 2; one Zod `calculator` tool. Observed `type` sequence (44 events):

```
beforeInvocationEvent → messageAddedEvent(user) → beforeModelCallEvent
→ [modelStreamUpdateEvent ×N interleaved with contentBlockEvent per block]
→ modelMessageEvent → afterModelCallEvent
→ beforeToolsEvent → beforeToolCallEvent → afterToolCallEvent → toolResultEvent → afterToolsEvent
→ messageAddedEvent(assistant tool-use) → messageAddedEvent(user tool-result)
→ beforeModelCallEvent → [model stream…] → modelMessageEvent → afterModelCallEvent
→ messageAddedEvent(assistant) → afterInvocationEvent → agentResultEvent
→ (generator return: AgentResult, stopReason 'endTurn')
```

Ordering facts the adapter must encode:

1. **Tool calls are visible long before they are "in history".** `contentBlockEvent` (assembled `ToolUseBlock` with parsed input) and `modelMessageEvent` fire before tools run; `messageAddedEvent` for that assistant message fires only **after** `afterToolsEvent`. A UI adapter must render tool calls from the streaming/content-block events, not wait for `messageAddedEvent`.
2. **Per-tool order** is `beforeToolCallEvent → toolStreamUpdateEvent* → afterToolCallEvent → toolResultEvent`. In the default concurrent executor, events from different tools **interleave**, but per-tool order is preserved. `toolResultEvent` is the finalized result (post-hook rewrite); `afterToolCallEvent.result` is pre-rewrite. Prefer `toolResultEvent` as the UI source.
3. `afterInvocationEvent` fires even on error/cancellation paths (hooks run in a finally-style path), then `agentResultEvent` on success paths. On thrown errors (§8.3) there is **no** `agentResultEvent` — the generator throws.
4. Retries re-emit `beforeModelCallEvent`/`afterModelCallEvent` pairs with increasing `attemptCount`; a UI adapter should treat a new `beforeModelCallEvent` after a failed attempt as a new step attempt, and be prepared for partially streamed text from a failed attempt to be superseded.
5. With `AfterInvocationEvent.resume` (hook-driven continuation), a fresh `beforeInvocationEvent`…`afterInvocationEvent` cycle repeats inside the same `stream()` call, with `agentResultEvent` only at the very end. Rare, but a state machine keyed on "one invocation = one stream" would break; key on `agentResultEvent`/generator completion instead.

---

## 5. Messages and content blocks

Source: `dist/src/types/messages.d.ts`, `types/media.d.ts`, `types/citations.d.ts`. The SDK uses a **Data/class duality** everywhere: a `*Data` interface (plain JSON-ish shape) and a class with the same fields plus a `type` discriminator and `toJSON()`/`fromJSON()`. In-process code sees classes; the wire sees Data shapes. The adapter must handle both (§9, §12).

### 5.1 Message

```ts
type Role = 'user' | 'assistant';   // no 'system' role; system prompt is separate (§7.2)

class Message {
  readonly type: "message";
  readonly role: Role;
  readonly content: ContentBlock[];
  readonly trackingId: string;       // durable UUID, minted if absent; survives save/restore
  metadata?: { usage?: Usage; metrics?: Metrics; custom?: Record<string, JSONValue> };
  toJSON(): MessageData;             // { role, content: ContentBlockData[], trackingId?, metadata? }
  static fromMessageData(data): Message;  // throws on unknown block type
  static fromJSON(data): Message;         // tolerates unknown blocks as UnknownBlock
}
```

`trackingId` is a stable per-message UUID — useful as a UI message id seed, but note it is minted fresh when a `MessageData` without one is converted, so round-tripping UI history through `MessageData` without preserving ids re-keys messages.

### 5.2 Content block union

In-process `ContentBlock` (class union, discriminated by `block.type`); wire `ContentBlockData` (discriminated by **which key is present**):

| Class (`type`) | Wire shape (`toJSON()`) | Fields |
|---|---|---|
| `TextBlock` (`textBlock`) | `{ text: string }` | `text` |
| `ToolUseBlock` (`toolUseBlock`) | `{ toolUse: { name, toolUseId, input: JSONValue, reasoningSignature? } }` | `input` is **parsed JSON value** |
| `ToolResultBlock` (`toolResultBlock`) | `{ toolResult: { toolUseId, status: 'success'\|'error', content: ToolResultContentData[] } }` | in-process also `error?: Error` — **not serialized** |
| `ReasoningBlock` (`reasoningBlock`) | `{ reasoning: { text?, signature?, redactedContent? (base64), providerData? } }` | `providerData: { provider, modelId, data }` is provider-private replay data |
| `CitationsBlock` (`citationsBlock`) | `{ citations: { citations: Citation[], content: {text}[] } }` | output-only (§5.3) |
| `ImageBlock` (`imageBlock`) | `{ image: { format, source, detail? } }` | `format: 'png'\|'jpg'\|'jpeg'\|'gif'\|'webp'`; `source: {bytes} \| {location:{type:'s3',uri,bucketOwner?}} \| {url}` (bytes → base64 on wire) |
| `DocumentBlock` (`documentBlock`) | `{ document: { name, format, source, citations?: {enabled}, context? } }` | `format: 'pdf'\|'csv'\|'doc'\|'docx'\|'xls'\|'xlsx'\|'html'\|'txt'\|'md'\|'json'\|'xml'`; `source: {bytes}\|{text}\|{content: TextBlockData[]}\|{location}` |
| `AudioBlock` (`audioBlock`) | `{ audio: { format, source } }` | 15 audio formats; source bytes/S3 only (no URL) |
| `VideoBlock` (`videoBlock`) | `{ video: { format, source } }` | `format: 'mkv'\|'mov'\|'mp4'\|'webm'\|'flv'\|'mpeg'\|'mpg'\|'wmv'\|'3gp'`; bytes/S3 |
| `CachePointBlock` (`cachePointBlock`) | `{ cachePoint: { cacheType: 'default', ttl? } }` | prompt-cache marker; meaningful in system prompt / messages |
| `GuardContentBlock` (`guardContentBlock`) | `{ guardContent: { text?: {qualifiers, text}, image?: {format, source:{bytes}} } }` | Bedrock guardrail evaluation content |
| `InjectedBlock` (`injectedBlock`) | `{ injected: { text, source } }` | app-injected user-turn text (e.g. context injector); readers may skip |
| `SummaryBlock` (`summaryBlock`) | `{ summary: { text, provider?, signature? } }` | server-side conversation summary replacing history |
| `OffloadedBlock` (`textBlock`, extends `TextBlock`) | `{ text, offloaded: { method, ref?, tokens? } }` | context-manager placeholder text (experimental) |
| `UnknownBlock` (`unknownBlock`) | raw object, unchanged | forward-compat bucket from `fromJSON` |

Tool-result inner content (`ToolResultContent`): `TextBlock | JsonBlock ({ json: JSONValue }) | ImageBlock | VideoBlock | DocumentBlock | ToolReferenceBlock ({ toolReference: { name } }) | UnknownBlock`. Note: **no audio** in tool results; `JsonBlock` exists only inside tool results (and as a standalone class), not as a top-level message block in `ContentBlockData`.

### 5.3 Citations

```ts
interface Citation {
  location: { type: 'documentChar'|'documentPage'|'documentChunk', documentIndex, start, end }
          | { type: 'searchResult', searchResultIndex, start, end }
          | { type: 'web', url, domain? };
  source: string;
  sourceContent: { text: string }[];
  title: string;
}
```

Citations stream as `citationsDelta` (arrays, not per-citation deltas) and assemble into a `CitationsBlock` whose `content` is the generated text being cited. This maps naturally to UI "source" parts, but locations are document-index-based, not URL-based except for `web` — the adapter needs a document registry decision (§14).

### 5.4 Forward compatibility

`Message.fromJSON` / `contentBlockFromSavedData` preserve unrecognized blocks as `UnknownBlock` (raw data round-trips unchanged; model providers skip them), while `contentBlockFromData` / `Message.fromMessageData` **throw** on unknown types. For an adapter receiving wire data from a possibly-newer agent, the tolerant path is the right model: unknown blocks/events must degrade to "skip or surface as data", never crash the stream.

---

## 6. Tool execution model

### 6.1 The agent executes tools itself

The Strands agent loop is self-contained: model emits `ToolUseBlock`s → agent executes the registered tools → results are appended as a user-role tool-result message → model is called again. **Tool calls are not surfaced for the host to execute** in the normal loop. For the adapter this means:

- Inbound (UI → Strands): there is no "client tool result" channel in the core loop. Client-executed tools (a common `useChat` pattern) would require either (a) registering a Strands tool whose callback bridges back to the browser (custom work, e.g. via interrupt/HITL or a pending-promise registry), or (b) treating the UI's tool-result messages as history only when seeding a fresh agent (§7.1). The adapter must decide how much of this to support (§14).
- Outbound (Strands → UI): tool calls arrive as model output (`toolUseStart` + input deltas + assembled `ToolUseBlock`), execution progress as `toolStreamUpdateEvent`, results as `toolResultEvent`. The UI renders them; it does not execute them.

### 6.2 Tool-use input: fragments in, parsed value out

- Streaming: `toolUseStart { name, toolUseId, reasoningSignature? }` opens the block; each `toolUseInputDelta.input` is a **raw JSON text fragment** (`'{"a": 5,'`, `' "b": 3}'` in probe 1). Fragments are provider-chunked arbitrarily — not token-aligned, not valid JSON individually.
- Assembled: `ToolUseBlock.input: JSONValue` is `JSON.parse(accumulated)` (empty accumulation → `{}`). Parse failure throws `ModelError` (see §3.3).
- Adapter implication: forward fragments as partial tool-input streaming, but the **authoritative** input is the assembled block's parsed value; on parse failure there may be fragments with no valid final input (maxTokens partial path keeps `input: {}`).
- `reasoningSignature` (e.g. Gemini thinking signatures) must round-trip back to the model in multi-turn tool use. If the adapter round-trips history through UI messages, it must preserve this field (likely in provider metadata) or multi-turn tool use with thinking models breaks.

### 6.3 Execution semantics

- Executors: `ConcurrentToolExecutor` (default) runs a turn's tool calls in parallel; `SequentialToolExecutor` one at a time. Cross-tool event interleaving under concurrency is normal (§4).
- Tool definition: `tool({ name, description, inputSchema (Zod), callback })` factory, `ZodTool`, `FunctionTool`, raw `Tool` subclass (`stream(ctx): AsyncGenerator<ToolStreamEvent, ToolResultBlock>`), `McpClient` tools, agents-as-tools. `ToolSpec = { name, description, inputSchema?: JSONSchema, outputSchema?, annotations? }`. Tool names: 1–64 chars, `[A-Za-z0-9_-]` (`isValidToolName`).
- `ToolContext`: `{ toolUse: { name, toolUseId, input }, agent, invocationState, cancelSignal: AbortSignal, interrupt(params), invocationContext? }`.
- Callback return coercion (`FunctionTool._wrapInToolResult`): string → `TextBlock`; other JSON-serializable values → `JsonBlock`; `ToolResultBlock` passes through; async-generator callbacks yield progress values and their return value is wrapped the same way.
- Unknown tool name → error `ToolResultBlock` (`"Tool '<name>' not found in registry"`), not a throw. Tool returning nothing → error result (`"did not return a result"`).

### 6.4 Tool progress events

Tools yield progress via async generators. Two authoring styles exist and produce **different wire nesting** (verified in probes 2–3):

- Documented style — yield raw values (`yield { progress: 50 }`, `yield 'halfway'`): `FunctionTool` wraps each in `ToolStreamEvent({ data: value })`. Wire: `{"type":"toolStreamUpdateEvent","event":{"type":"toolStreamEvent","data":{"progress":50}}}`.
- Yielding `new ToolStreamEvent({ data })` instances from a function-tool callback double-wraps: `data` becomes `{ type: 'toolStreamEvent', data: {...} }`. (Raw `Tool` subclasses yield `ToolStreamEvent` directly and do not double-wrap.)

Adapter implication: `toolStreamUpdateEvent.event.data` is `unknown` and possibly double-wrapped; normalize defensively (unwrap one level if `data` itself looks like a `ToolStreamEvent`). Also, **`ToolStreamUpdateEvent` carries no `toolUseId`** in either layer — with concurrent tools, progress cannot be attributed to a specific call from the event alone. The adapter must attribute by "currently open tool call(s)" heuristics or surface progress as unattributed data; this is a genuine SDK gap to document (§14).

### 6.5 Errors, structured output, direct calls

- Tool throws → `createErrorResult`: `ToolResultBlock { status: 'error', content: [TextBlock('Error: <msg>')], error: <Error> }` (probe 2: content text `"Error: tool exploded"`). The loop **continues** — the model sees the error result and typically recovers; `stopReason` stays `endTurn`. Wire: `toolResultEvent` loses the `Error` object (only content survives); `afterToolCallEvent.toJSON()` adds `error: { message }`. An adapter wanting structured tool-error text on the wire should read `afterToolCallEvent` or parse the content text.
- Structured output: with a Zod schema configured, the SDK registers a synthetic tool named **`strands_structured_output`** and forces it on retry turns; the validated value lands on `AgentResult.structuredOutput` (and **does** survive `toJSON()`). The synthetic tool's `ToolUseBlock`s/results appear in the stream like any tool — the adapter should hide or specially mark `strands_structured_output` calls rather than render them as user tools.
- `agent.tool.<name>.invoke()/stream()` runs tools directly outside a model turn (recorded in history by default). Out of scope for the chat adapter, but it is the mechanism a "client tool" bridge could build on.

---

## 7. History, system prompt, sessions

### 7.1 Multi-turn history

- State lives in `agent.messages: Message[]`, mutated in place. Seeding: `new Agent({ messages })` or passing `Message[]`/`MessageData[]` to `stream()`/`invoke()` — **both append**; there is no "replace history" call (assigning `agent.messages = [...]` directly works since the field is public and mutable, but fires no `messageAddedEvent`).
- **Duplication trap:** a stateless Next.js route that constructs one long-lived `Agent` and passes the full UI history on every request will duplicate history every turn. Correct patterns: (a) fresh `Agent` per request seeded with the converted UI history, then `stream(lastUserMessage)` or `stream([])`-style continuation; or (b) long-lived agent + only the new message per request. The adapter's server helper should make (a) the default path because `useChat` is history-owning by design.
- History invariants the adapter must respect when converting UI history → Strands: roles strictly `user`/`assistant`; every assistant `toolUse` must be followed by a user message with matching `toolResult`(s) (the loop guarantees reinvokability; hand-built histories that break pairing can fail at the model provider); user messages must not contain `toolUse` blocks; blank user text throws.
- Conversion must be lossless for: text, reasoning (`text`/`signature`/`redactedContent`/`providerData`), toolUse (`input`, `reasoningSignature`), toolResult (`status`, content incl. JSON/media), media (bytes vs URL vs S3), citations, and message `metadata`/`trackingId` if the adapter wants stable ids. UI-side parts with no Strands equivalent (e.g. UI-only data parts) need a documented drop-or-metadata policy (§14).

### 7.2 System prompt

`SystemPrompt = string | SystemContentBlock[]` where blocks are `TextBlock | CachePointBlock | GuardContentBlock`. Set at construction (`systemPrompt`) or mutated via `agent.systemPrompt`. There is no system *message* in history. If the UI history contains a system message, the adapter must lift it into `systemPrompt` (concatenating text; cache points only if explicitly modelled).

### 7.3 Conversation/session management (at a glance)

- `ConversationManager` (abstract) with `SlidingWindowConversationManager` (default, window 40, preserves tool pairs, truncates large results) and `SummarizingConversationManager`; **deprecated** in favour of `contextManager` strategies (`'auto' | 'agentic' | config | ContextManager | false`), removal slated for v2.0.0. Either way, history sent to the model may be reduced/summarized behind the adapter's back — the UI-visible history and the model-visible history can diverge. The adapter should not assume `agent.messages` after a run equals what the UI sent.
- `SessionManager` + storage (`FileStorage`, S3 storage subpath, unified `Storage`) persist snapshots (`snapshot_latest` + immutable snapshots; `saveLatestOn: 'invocation' | 'message' | 'trigger'`). `agent.takeSnapshot()`/`loadSnapshot()` expose the same machinery manually. For AgentCore-hosted agents, session continuity is typically AgentCore's session id + the agent's own session manager; the Next.js adapter should treat the agent as the history owner in that topology and send only new input + session id (§10.3).

---

## 8. Cancellation, interrupts, errors

### 8.1 Cancellation

Three cooperating mechanisms, all verified:

1. `InvokeOptions.cancelSignal: AbortSignal` — external signal (client disconnect, timeout). Composed with the agent's internal controller. Probe 2: aborting mid-stream resolved (did not throw) with `stopReason: 'cancelled'` and `lastMessage` = assistant `"Cancelled by user"` text block.
2. `agent.cancel({ message?, afterCurrentTools?, cancelBackgroundTasks? })` — same outcome, callable from hooks/tools.
3. `agent.cancelSignal` / `ToolContext.cancelSignal` — cooperative: checked between cycles, during model streaming, and between sequential tool calls. A running tool that ignores its signal runs to completion; cancellation applies after it returns. In concurrent mode, prompt batch cancellation requires every in-flight tool to honour the signal.

Adapter implications: thread the HTTP request's `AbortSignal` into `cancelSignal` (in-process topology) and propagate client disconnects to the AgentCore call (remote topology). On `cancelled`, still emit a well-formed stream termination (finish with the cancelled stop reason + the partial text already streamed); do not treat it as an error. Note the cancelled `lastMessage` may be synthetic text not present in the delta stream — reconcile rather than duplicate.

### 8.2 Interrupts (human-in-the-loop)

- Raised via `context.interrupt({ name, reason?, response? })` in tools, or `event.interrupt(...)` in `BeforeToolCallEvent`/`BeforeModelCallEvent`/`BeforeToolsEvent` hooks and middleware. First raise throws `InterruptError` internally; the loop stops with `stopReason: 'interrupt'`, emits one `interruptEvent` per unanswered interrupt, and `AgentResult.interrupts` lists them (in-process; **not** in `AgentResult.toJSON()` — wire consumers must use `interruptEvent`).
- `Interrupt` wire shape: `{ id, name, reason?: JSONValue, response?: JSONValue, source: 'tool'|'hook'|'middleware'|'multiagent-hook' }`. Tool-raised ids look like `tool:<toolUseId>:<name>` (probe 3: `"tool:tu1:approval"`).
- Resume: invoke again with `InterruptResponseContent[]` (`{ interruptResponse: { interruptId, response } }`). Pending tool execution is preserved (`PendingToolExecution`), so resume continues the interrupted tool batch without re-calling the model. Probe 3 ordering note: on interrupt, an `afterToolsEvent` with a synthetic `"Tool execution interrupted"` error result fires **before** `interruptEvent`, and the assistant tool-use message is **not** added to history (`agent.messages` still ends at the user message) — the adapter must not render that synthetic result as a real tool output, and must keep the pending tool call visible as "awaiting input".
- UI mapping: interrupts are the natural bridge to `useChat` tool-approval / human-input patterns, but they are agent-initiated pauses, not model tool calls. The adapter needs an explicit policy (§14): surface as data part + resume endpoint, or map onto tool-approval chunks when the interrupt is tool-scoped.

### 8.3 Errors thrown by `stream()`

Model/tool-loop failures **throw** out of the generator (they are not yielded as events), after an `afterModelCallEvent` carrying `error` is yielded and retry hooks get their chance. Error taxonomy (`errors.d.ts`, all exported): `ModelError` (base), `ContextWindowOverflowError`, `MaxTokensError` (carries `partialMessage`; the agent pre-appends a sanitized partial to history), `ModelThrottledError`, `ModelNetworkError`, `JsonValidationError`, `ConcurrentInvocationError`, `ToolValidationError`, `StructuredOutputError`, `ToolNotFoundError`, `StorageError`, `InterruptError` (internal control flow — converted to `stopReason: 'interrupt'`, not thrown to the consumer). Default retry strategy retries throttling/network errors with backoff before throwing.

Adapter implication: the stream translator must wrap generator iteration in try/catch and convert a throw into a terminal error chunk **after** flushing any open text/reasoning/tool parts into a consistent state (e.g. close or error them). `MaxTokensError` deserves special handling: partial text already streamed is valid; finish with a length-style finish reason rather than a hard error, if the UI protocol distinguishes them.

---

## 9. Wire format: JSON-serialized Strands events (TypeScript)

Every stream event, message, block, and `AgentResult` implements `toJSON()`, so `JSON.stringify(event)` produces compact, agent-free JSON. This is the documented server pattern (Express example writes `JSON.stringify(event) + '\n'` per event). Verified wire catalogue (from `hooks/events.js`, `models/streaming.js`, `types/*.js`, confirmed by probes):

| Event | Wire JSON |
|---|---|
| `beforeInvocationEvent` | `{"type":"beforeInvocationEvent"}` (messages excluded) |
| `messageAddedEvent` | `{"type":"messageAddedEvent","message":<MessageData>}` |
| `beforeModelCallEvent` | `{"type":"beforeModelCallEvent","projectedInputTokens":<n>?}` |
| `modelStreamUpdateEvent` | `{"type":"modelStreamUpdateEvent","event":<ModelStreamEvent JSON>}` |
| `contentBlockEvent` | `{"type":"contentBlockEvent","contentBlock":<ContentBlockData>}` |
| `modelMessageEvent` | `{"type":"modelMessageEvent","message":<MessageData>,"stopReason":"…"}` |
| `afterModelCallEvent` | `{"type":"afterModelCallEvent","attemptCount":<n>,"stopData"?,"error":{"message"}?}` |
| `beforeToolsEvent` / `afterToolsEvent` | `{"type":"…","message":<MessageData>}` |
| `beforeToolCallEvent` | `{"type":"beforeToolCallEvent","toolUse":{"name","toolUseId","input"}}` |
| `toolStreamUpdateEvent` | `{"type":"toolStreamUpdateEvent","event":{"type":"toolStreamEvent","data":<unknown>}}` |
| `afterToolCallEvent` | `{"type":"afterToolCallEvent","toolUse":{…},"result":<ToolResult wire>,"error":{"message"}?}` |
| `toolResultEvent` | `{"type":"toolResultEvent","result":{"toolResult":{"toolUseId","status","content":[…]}}}` |
| `interruptEvent` | `{"type":"interruptEvent","interrupt":{"id","name","reason"?,"response"?,"source"}}` |
| `afterInvocationEvent` | `{"type":"afterInvocationEvent"}` |
| `agentResultEvent` | `{"type":"agentResultEvent","result":{"type":"agentResult","stopReason","lastMessage":<MessageData>,"structuredOutput"?,"checkpoint"?}}` |

Inner `ModelStreamEvent` wire examples (probe 1, verbatim):

```json
{"type":"modelMessageStartEvent","role":"assistant"}
{"type":"modelContentBlockStartEvent","start":{"type":"toolUseStart","name":"calculator","toolUseId":"tooluse_1"}}
{"type":"modelContentBlockDeltaEvent","delta":{"type":"textDelta","text":"Hel"}}
{"type":"modelContentBlockDeltaEvent","delta":{"type":"toolUseInputDelta","input":"{\"a\": 5,"}}
{"type":"modelContentBlockDeltaEvent","delta":{"type":"reasoningContentDelta","text":"hard","signature":"sig123"}}
{"type":"modelContentBlockStopEvent"}
{"type":"modelMessageStopEvent","stopReason":"toolUse"}
{"type":"modelMetadataEvent","usage":{"inputTokens":10,"outputTokens":5,"totalTokens":15},"metrics":{"latencyMs":42}}
```

Block wire examples (probes 1–2):

```json
{"text":"Hello "}
{"reasoning":{"text":"thinking hard","signature":"sig123"}}
{"toolUse":{"name":"calculator","toolUseId":"tooluse_1","input":{"a":5,"b":3}}}
{"toolResult":{"toolUseId":"tooluse_1","status":"success","content":[{"text":"8"}]}}
{"image":{"format":"png","source":{"url":"https://example.com/a.png"}}}
{"image":{"format":"png","source":{"bytes":"iVBORw=="}}}
{"document":{"name":"spec","format":"pdf","source":{"text":"hello"},"citations":{"enabled":true}}}
{"role":"user","content":[{"text":"add 5+3"}],"trackingId":"eaade871-…"}
```

Binary handling: `Uint8Array` fields (media `bytes`, reasoning `redactedContent`, guard image bytes) serialize as **base64 strings**; `fromJSON` accepts string or bytes. `ModelContentBlockDeltaEvent.toJSON()` special-cases reasoning `redactedContent` the same way.

What the wire loses vs in-process (adapter must not assume these remotely): `agent`/`invocationState`/`invocationContext` (stripped everywhere), `Tool` instances, hook-mutable flags (`cancel`/`retry`/`selectedTool`/`endTurn`/`resume`), `ToolResultBlock.error` object (only `afterToolCallEvent.error.message` survives), `AgentResult.metrics/traces/interrupts`, `Message` class identity (plain `MessageData`), block `type` discriminators (replaced by key-presence shapes), and `contentBlockIndex` (never present).

Deserialization helpers exported for the receiving side: `Message.fromJSON`, `Message.fromMessageData`, `contentBlockFromData`, `toolResultContentFromData`, per-class `fromJSON`, `isModelStreamEvent`. There is **no exported "event from JSON" reconstructor** for `AgentStreamEvent`s — a remote consumer parses plain objects and switches on `type`. That is precisely the gap the adapter fills; its input types should model the wire shapes as first-class citizens, not require class instances.

---

## 10. Python Strands SDK vs TypeScript — wire differences

The user's AgentCore agent may be Python (the majority of AgentCore examples are Python) or TypeScript. **The two SDKs do not emit the same wire events.** Verified against `strands-agents==1.70.0` source (`strands/types/_events.py`, `types/streaming.py`, `types/content.py`).

### 10.1 Python event model

`agent.stream_async(prompt, *, invocation_state, structured_output_model, limits, cancel_signal: threading.Event, …)` yields **plain dicts** (`TypedEvent` is a `dict` subclass). Most events are discriminated by **key presence**, not a `type` field:

| Python event (dict shape) | Meaning |
|---|---|
| `{"init_event_loop": True}` | invocation init |
| `{"start": True}` (deprecated) / `{"start_event_loop": True}` | cycle start |
| `{"event": <StreamEvent chunk>}` | raw Bedrock-Converse-shaped model chunk (see §10.2) |
| `{"data": "<text>", "delta": <ContentBlockDelta>}` | text delta |
| `{"type": "tool_use_stream", "delta": …, "current_tool_use": {toolUseId, name, input, reasoningSignature?}}` | tool-input streaming; `input` is the **accumulated JSON string so far**, parsed to a dict only at block stop |
| `{"reasoningText": …, "delta": …, "reasoning": True}` / `{"reasoning_signature": …}` / `{"reasoningRedactedContent": <bytes>}` | reasoning deltas (three separate event shapes) |
| `{"citation": <Citation>, "delta": …}` | citation delta (single citation per event) |
| `{"message": <Message>}` | model message completed **and** tool-result message (same key, two event classes) |
| `{"type": "tool_stream", "tool_stream_event": {"tool_use": <ToolUse>, "data": <unknown>}}` | tool progress — **includes the tool use** (unlike TS) |
| `{"tool_cancel_event": {"tool_use", "message"}}`, `{"tool_interrupt_event": {"tool_use", "interrupts"}}` | tool cancel/interrupt |
| `{"structured_output": <BaseModel>}` | structured output detected |
| `{"event_loop_throttled_delay": <seconds>}` | retry backoff notice |
| `{"force_stop": True, "force_stop_reason": "<str>"}` | forced stop (exceptions converted to this event rather than thrown in many paths) |
| `{"result": <AgentResult>}` | final result (**object, not JSON**) |
| `{"stop": (stop_reason, message, metrics, request_state, interrupts, structured_output, checkpoint)}` | internal loop-stop event (`is_callback_event = False`; still yielded by `stream_async` consumers in some paths — must be filtered) |
| `{"type": "multiagent_node_start"\|"multiagent_node_stream"\|"multiagent_node_stop"\|"multiagent_handoff"\|"multiagent_result", …}` | Graph/Swarm coordination |

Python `Agent.__init__` mirrors TS (`model, messages, tools, system_prompt, structured_output_model, callback_handler, conversation_manager, session_manager, …`). `callback_handler=None` is required when consuming `stream_async` yourself, else the default handler also prints.

### 10.2 Python raw model chunks (`event` key)

Bedrock-Converse-shaped, key-discriminated: `{"messageStart": {"role"}}`, `{"contentBlockStart": {"contentBlockIndex"?, "start": {"toolUse": {toolUseId, name, reasoningSignature?}}}}`, `{"contentBlockDelta": {"contentBlockIndex"?, "delta": {"text"} | {"toolUse": {"input", toolUseId?, name?}} | {"reasoningContent": {text?, signature?, redactedContent?: bytes, providerData?}} | {"citation": …}}}`, `{"contentBlockStop": {…}}`, `{"messageStop": {"stopReason", …}}`, `{"metadata": {"usage", "metrics", "trace"}}`, plus exception keys (`throttlingException`, `modelStreamErrorException`, …) and `redactContent`. Note `contentBlockIndex` **can** be present here, and tool deltas may carry `toolUseId`/`name` directly (some providers emit them in the delta instead of the start event).

### 10.3 Content-block wire differences (Python dicts vs TS JSON)

Both derive from Bedrock Converse shapes, but they diverge in names the adapter would trip over:

| Concept | TypeScript wire | Python dict |
|---|---|---|
| Reasoning block | `{"reasoning": {"text", "signature", "redactedContent"(b64), "providerData"}}` | `{"reasoningContent": {"reasoningText": {"text", "signature"}, "redactedContent": <bytes>, "providerData"}}` |
| Citations block | `{"citations": {"citations": [...], "content": [...]}}` | `{"citationsContent": …}` (plus a Python-only `searchResult` block) |
| Cache point | `{"cachePoint": {"cacheType": "default", "ttl"?}}` | `{"cachePoint": {"type": "default", "ttl"?}}` |
| Tool use / result | `{"toolUse": {name, toolUseId, input, reasoningSignature?}}` / `{"toolResult": {toolUseId, status, content}}` | same keys/shapes (`ToolUse`, `ToolResult` TypedDicts; status `"success"\|"error"`) |
| Text / image / document / audio / video | `{text}`, `{image:{format, source}}`, … | same key style; Python media sources use `{"bytes": <bytes>}` / `{"s3Location": {uri}}` variants — byte fields are raw `bytes` in-process |
| Message | `{role, content, trackingId?, metadata?}` | `{role, content, trackingId?, metadata?}` (TypedDict; same idea) |
| Final result | `agentResultEvent.result` JSON (no metrics/interrupts) | `{"result": AgentResult}` object: `stop_reason`, `message`, `metrics`, `state`, `interrupts`, `structured_output` (snake_case fields, Pydantic `structured_output`) |

### 10.4 Mapping table (Python event → TypeScript counterpart)

| Python | TypeScript | Notes |
|---|---|---|
| `init_event_loop` | `beforeInvocationEvent` | TS also has `messageAddedEvent` for the input; Python has no input-echo event |
| `start_event_loop` | `beforeModelCallEvent` (approx.) | TS splits cycle start into beforeModelCall + `modelMessageStartEvent` |
| `event: {messageStart}` | `modelStreamUpdateEvent`→`modelMessageStartEvent` | |
| `event: {contentBlockStart}` | `modelStreamUpdateEvent`→`modelContentBlockStartEvent` | Python start nests `start.toolUse`; TS flattens to `start: {type:'toolUseStart',…}` |
| `data` + `delta` | `modelStreamUpdateEvent`→`modelContentBlockDeltaEvent`→`textDelta` | Python duplicates the text in `data`; TS only in the delta |
| `tool_use_stream` (`current_tool_use.input` = accumulated string) | `toolUseStart` + `toolUseInputDelta` fragments + `contentBlockEvent` (parsed) | **Semantics differ**: Python gives cumulative string each event; TS gives fragments. An adapter normalizing both must accumulate TS fragments and can take Python's cumulative value (or diff it) |
| `reasoningText` / `reasoning_signature` / `reasoningRedactedContent` | `reasoningContentDelta` (all fields in one delta type) | Python splits by field; TS combines |
| `citation` | `citationsDelta` | Python: one citation/event; TS: arrays |
| `message` (model) | `modelMessageEvent` (+ `messageAddedEvent`) | TS distinguishes assembled vs appended; Python uses one key for model and tool-result messages |
| `message` (tool results) | `afterToolsEvent` + `messageAddedEvent` | per-tool results: TS `toolResultEvent`; Python has no per-tool result event in the stream (results appear inside the tool-result message; `ToolResultEvent` exists in `types/events.py` for hooks) |
| `tool_stream` | `toolStreamUpdateEvent` | Python includes `tool_use`; TS does not |
| `tool_cancel_event` / `tool_interrupt_event` | `interruptEvent` (+ synthetic error result) | TS cancel surfaces as error `toolResultEvent` + `cancelled` stop |
| `structured_output` | `AgentResult.structuredOutput` (no dedicated stream event; synthetic tool events visible) | |
| `event_loop_throttled_delay` | — (no TS stream event; retry is visible only via repeated `before/afterModelCallEvent` with `attemptCount`) | |
| `force_stop` | thrown error from `stream()` (or `cancelled`/`contentFiltered` stop reasons) | **Failure channel differs**: Python often yields `force_stop`; TS throws |
| `result` | `agentResultEvent` + generator return | Python `result` is an object; over AgentCore it is `asdict()`-converted (below) |
| `multiagent_*` | TS Graph/Swarm have their own stream events under `@strands-agents/sdk/multiagent` (not in `AgentStreamEvent`) | out of scope unless multi-agent support is required |

### 10.5 What actually arrives from AgentCore

AgentCore Runtime serves an async-generator entrypoint as SSE (`text/event-stream`), one `data: <json>\n\n` per `yield` (AWS docs example yields each `stream_async` event verbatim). The Python runtime (`bedrock-agentcore==1.30.0`, `runtime/app.py`) serializes each yielded object with `json.dumps`, falling back to `convert_complex_objects` (Pydantic `model_dump()`, dataclass `asdict()`, recursive dict/list handling; anything else passes through and may still fail, degrading to `str(obj)`). Practical consequences for the Next.js adapter consuming a Python AgentCore agent:

- Events arrive as the Python dict shapes above, JSON-encoded. `bytes` fields (reasoning `redactedContent`, media bytes) are **not** JSON-serializable: `json.dumps` fails → `convert_complex_objects` leaves `bytes` as-is → dumps fails again → the event degrades to a JSON **string** of `str(obj)`. Redacted-reasoning and inline-media events can therefore arrive mangled unless the agent code pre-encodes them. The adapter should tolerate a bare-string SSE payload as a degraded event.
- `{"result": AgentResult}` becomes `{"result": {stop_reason, message, metrics:{…}, state, interrupts, structured_output, checkpoint, invocation_context}}` via `asdict` — field names are snake_case, `metrics` is a deep dataclass dump (large), `structured_output` a Pydantic model becomes a dict only if `model_dump` path is hit through recursion (dataclass `asdict` recurses into nested dataclasses/dicts but leaves Pydantic objects to the fallback chain — treat `result` payloads defensively).
- The internal `{"stop": (tuple)}` event, if yielded through, becomes a JSON array under `stop`. Filter it.
- Streaming errors inside the entrypoint are converted by the runtime to `{"error": …, "error_type": …, "message": "An error occurred during streaming"}` SSE events — the adapter must recognize this AgentCore-level error shape in addition to Strands-level failures.
- A TypeScript AgentCore agent (`bedrock-agentcore@0.6.0` TS SDK exists) would instead yield TS events; if it `JSON.stringify`s them, the §9 wire catalogue applies. The adapter cannot assume which language is behind AgentCore — **dialect detection/normalization is required** (e.g. `type: 'modelStreamUpdateEvent'` ⇒ TS dialect; `data`/`current_tool_use`/`init_event_loop` keys ⇒ Python dialect). This is the strongest argument for the canonical contract layer: two Strands dialects in, one canonical stream out.

---

## 11. Event-mapping raw material (Strands → likely UI concept)

Raw material for the planner; exact UI chunk names/fields are R1's to confirm. "Step" = one model call (+ its tool batch) within the agent loop.

| Strands signal (TS / Python) | Likely UI concept | Notes |
|---|---|---|
| `beforeInvocationEvent` / `init_event_loop` | stream start (message start) | Mint UI message id here (or from first `messageAddedEvent.trackingId`) |
| `beforeModelCallEvent` / `start_event_loop` | step start | Each loop cycle = one UI step; retries (`attemptCount > 1`) = step retry |
| `modelMessageStartEvent` | (internal) step content start | Role is always `assistant` in practice |
| `modelContentBlockStartEvent` (no `start`) | text/reasoning part start (kind TBD by first delta) | Adapter must buffer the start until first delta reveals kind, or open optimistically and correct |
| `textDelta` / Python `data` | text delta | Forward verbatim; empty deltas possible |
| `reasoningContentDelta.text` / `reasoningText` | reasoning delta | Signature/redacted/providerData deltas carry no visible text — accumulate into part metadata, don't render |
| `toolUseStart` | tool-call start (id + name known, input streaming begins) | `toolUseId` is the correlation id end-to-end |
| `toolUseInputDelta` fragments / Python cumulative `current_tool_use.input` | tool-input delta (partial JSON) | TS: forward fragments; Python: forward cumulative or diff. Final authoritative input from assembled block |
| `modelContentBlockStopEvent` + `contentBlockEvent` | part end (text/reasoning/tool-input complete) | Use assembled `ToolUseBlock.input` to finalize tool input; assembled text should equal concatenated deltas (assert/reconcile, prefer deltas for display) |
| `citationsDelta` / `CitationsBlock` / Python `citation` | source parts | Map `web` locations directly; document locations need a doc-id registry (§14) |
| `modelMetadataEvent.usage` / message `metadata.usage` | step finish usage | Per-model-call usage; UI finish usage = sum across steps (mind the cache-token counting quirk, §3.2) |
| `modelMessageStopEvent.stopReason` | step finish reason (intermediate) | `toolUse` ⇒ tools follow; `endTurn` ⇒ final step |
| `modelMessageEvent` / Python `message` | step assembled message (reconciliation) | Source for final part states if deltas were dropped/coalesced |
| `beforeToolCallEvent` | tool-call executing (input final, post-hook) | `toolUse.input` here is post-hook-rewrite — if it differs from streamed input, UI should update |
| `toolStreamUpdateEvent` / Python `tool_stream` | tool progress → data part (preliminary) | `data: unknown`; TS lacks toolUseId attribution (§6.4); Python includes it |
| `toolResultEvent` (status success) | tool output available | Content: text/JSON/media — JSON → structured output; media → file parts |
| `toolResultEvent` (status error) | tool output error | Error text in content; richer message in `afterToolCallEvent.error.message` (TS wire) |
| `afterToolsEvent` / tool-result `message` | step tool-batch complete | Next `beforeModelCallEvent` starts the next step |
| `messageAddedEvent` | (internal) history bookkeeping | Do not drive rendering from this (§4) |
| `interruptEvent` / Python `tool_interrupt_event` | human-input request (approval/data part + pause) | Stream ends with `stopReason: 'interrupt'`; resume via interrupt responses (§8.2) |
| `modelRedactionEvent` | redaction: replace streamed output/input text | Rare; must overwrite already-streamed text for correctness |
| `agentResultEvent` / Python `result` | stream finish (finish reason + final usage) | Map `stopReason`: `endTurn`→stop, `maxTokens`/`limit*`→length, `toolUse` shouldn't be final, `cancelled`→abort, `contentFiltered`/`refusal`/`guardrailIntervened`→content-filter, `interrupt`→paused |
| thrown error / Python `force_stop` / AgentCore `{"error":…}` | stream error | Close open parts first (§8.3) |
| `AgentResult.structuredOutput` | structured data part / object output | Hide synthetic `strands_structured_output` tool calls |
| lifecycle/hook-only events (`before/afterInvocation`, `afterModelCall`, …) | optionally data parts (debug/observability) | Default: drop; expose via adapter options/hooks for the contract layer |

Inbound direction (UI history → Strands), raw material:

| UI-side input | Strands target |
|---|---|
| system message | `AgentConfig.systemPrompt` (string; cache points only if modelled) |
| user text part | `TextBlock` in a user `Message` |
| user file/image part | `ImageBlock`/`DocumentBlock`/`AudioBlock`/`VideoBlock` — format from media type; source: bytes (base64 decode) or URL (images only) or S3; unsupported media types need a policy (drop with warning vs error) |
| assistant text part | `TextBlock` in an assistant `Message` |
| assistant reasoning part | `ReasoningBlock` — must restore `signature`/`redactedContent`/`providerData` from part metadata if preserved |
| assistant tool-call part | `ToolUseBlock { name, toolUseId, input, reasoningSignature? }` |
| tool-result part | user `Message` with `ToolResultBlock { toolUseId, status, content }` — text → `TextBlock`, JSON → `JsonBlock`, files → media blocks; error state → `status: 'error'` |
| source parts | generally not re-sent to the model (citations are output-only); drop or fold into text per policy |
| data parts | no Strands equivalent; drop or map to `InjectedBlock`/message `metadata.custom` per policy |
| approvals / interrupt responses | `InterruptResponseContent[]` invocation (not messages) |
| message ids | `trackingId` if UUID-shaped and stable; else mint and keep a mapping |

---

## 12. Code-style / API-design implications of the Strands TS surface

(Strands-specific only, per manager steering; general TS standards are R5's brief. Checked against `MANAGER-BRIEF.md` quality bar.)

### 12.1 Patterns Strands uses that the adapter should mirror

1. **Discriminated unions with a literal `type` on every event/block.** `AgentStreamEvent`, `ModelStreamEvent`, `ContentBlockDelta`, block classes — all switch-friendly with exhaustive narrowing. Mirror: the canonical contract layer should be a discriminated union with exhaustive `switch` + `never` checks (brief-mandated pattern; Strands proves it scales to 16+ event types).
2. **Data/class duality with `toJSON()`/`fromJSON()`** (`MessageData`↔`Message`, `*BlockData`↔`*Block`). Mirror the *idea* (plain-data wire types separate from rich in-process types) but not the mechanism (see §12.2.1): our wire types should be plain interfaces + standalone parse/serialize functions, because adapter inputs arrive as parsed JSON, not class instances.
3. **Options-object APIs** (`AgentConfig`, `InvokeOptions`, `CancelOptions`) with documented defaults. Mirror: adapter entry points take a single options object; no positional boolean soup.
4. **Async generators as the streaming primitive** (`stream(): AsyncGenerator<Event, Result>`), with the final result both yielded (as an event) and returned. Mirror: translator functions should be `AsyncGenerator<UiChunk, FinalResult>` so consumers can `for await` or drive manually; always emit the terminal chunk as a yielded value too (never only as a return value, which `for await` consumers can't see).
5. **AbortSignal threading** (`InvokeOptions.cancelSignal`, `ToolContext.cancelSignal`, `StreamOptions.cancelSignal`). Mirror: every adapter stage accepts and forwards an `AbortSignal`; cancellation is a normal outcome (`stopReason: 'cancelled'`), not an exception.
6. **Typed error classes** (`ModelError` hierarchy with `cause` chaining). Mirror: adapter errors as typed classes (`StrandsStreamError`, `TranslationError`, …) with `cause`, converted to UI error chunks at the boundary — never stringly-typed.
7. **Forward-compatible unknown handling** (`UnknownBlock`, open `StopReason` union with `(string & {})`). Mirror: unknown Strands events/blocks/deltas degrade to a canonical "unknown/data" representation or a skip-with-hook, never a throw. Given weekly SDK minors, this is load-bearing.
8. **`isModelStreamEvent` type guard + `contentBlockFromData` converters exported.** Mirror: export type guards and parsers for the wire shapes so contract-layer authors can validate untrusted SSE payloads.
9. **Subpath exports + optional peers** (`./models/vercel`, `./multiagent`, …; 28 mostly-optional peers). Mirror: adapter subpath exports per dialect (`/strands-ts`, `/strands-python`, `/agentcore`) so consumers only pull what they use; keep the core dependency-free (brief: dependency inversion).
10. **Hook/middleware extensibility points with mutable event fields** (`cancel`, `retry`, `selectedTool`, `resume`). Mirror in spirit for the pluggable contract layer: named transform hooks with explicit, typed mutation points — but prefer returning new values over mutating shared event objects (see §12.2.3).

### 12.2 Patterns to deliberately not mirror (with reasons)

1. **Class instances as the primary data model.** Strands messages/blocks/events are classes; identity checks (`instanceof`) and methods (`toJSON`) are load-bearing in-process. The adapter's inputs are JSON from SSE or another process boundary, where classes don't survive. Use plain data + functions; accept class instances opportunistically via structural checks (duck-typing on `type`/keys), never `instanceof` against Strands classes (which would also force a runtime dependency — §13).
2. **Wrapper-event indirection as a public API.** `modelStreamUpdateEvent.event.delta` triple-nesting, plus the same content re-emitted at three granularities, is the SDK's biggest ergonomic tax (and its docs got it wrong once — §3.4). The canonical layer should flatten to one event per fact; the Strands-dialect adapter absorbs the nesting and the duplication so contract-layer authors never see it.
3. **Mutable shared state as an API surface** (`agent.messages` mutated in place, hook-mutated `toolUse`/`result`, `invocationState` bag shared by reference). Fine inside an agent loop; wrong for a stream translator. The adapter should be a pure-ish state machine: input events in, canonical events out, state explicit and keyed (block tracker, tool-call registry), no mutation of input objects.
4. **Declared-but-dead fields** (`contentBlockIndex` always `undefined`). Do not mirror: every field in our types must be populated or absent from the type. Where Strands lacks a field we need (block index, toolUseId on progress events), the adapter mints/derives it and documents the derivation.
5. **Silent information loss on serialization** (`AgentResult.toJSON()` dropping metrics/interrupts; `ToolResultBlock` dropping `error`). Our wire/canonical types must be lossless for everything the UI needs; where Strands drops data, harvest it from the event that still carries it (`modelMetadataEvent`, `interruptEvent`, `afterToolCallEvent`) and document the harvest.
6. **Default-on side effects** (`printer: true` default prints to stdout). Adapter defaults must be silent and side-effect-free; logging behind an explicit option.
7. **Stringly-typed open unions without guards** (`StopReason` is `(string & {})`-tailed with no runtime guard). Mirror the openness, but ship runtime guards/normalizers (e.g. `normalizeStopReason`) so unknown reasons map to a safe default instead of leaking through.
8. **One giant entry module.** `index.d.ts` re-exports hundreds of symbols from one barrel. Our package should use small focused modules + subpath exports (brief: short focused files), with the barrel kept thin.

### 12.3 Net API-shape guidance for the planner

- Core translator: `AsyncGenerator` in/out, explicit state machine (block pairing, partial-JSON accumulation keyed by `toolUseId`, step tracking), options object, `AbortSignal` throughout, typed errors, exhaustive switches with `never` checks, zero runtime deps in the core.
- Two Strands dialect front-ends (TS wire/in-process, Python wire) normalizing into the canonical union; dialect auto-detection as a convenience, explicit selection as the reliable path.
- History conversion as pure functions (`uiMessagesToStrandsMessages`, `strandsMessageToUiParts`) separate from stream translation, with lossless round-trip tests for reasoning signatures and tool pairing.

---

## 13. Dependency strategy: peer on `@strands-agents/sdk` vs structural typing

Evidence:

- The SDK is **6.0 MB unpacked / ~48 MB installed tree**, ESM-only, Node ≥22, with AWS SDK + Smithy + MCP deps and a hard `zod@^4.5.4` peer. Forcing it as a peer of a Next.js adapter means every consumer installs the full agent runtime even when their agent lives remotely in AgentCore and the Next.js side only translates JSON. That contradicts "npm install it and just use it" for the remote topology, and risks version-skew friction (weekly minors).
- Everything the adapter needs from Strands is **data shapes**: event/block/message JSON and (in-process) structurally identical class instances. No adapter behaviour requires calling SDK methods, except optionally constructing `Message`/`ContentBlock` instances for in-process history seeding — and `Agent` accepts `MessageData[]`/`ContentBlockData[]` plain data, so even that needs no SDK import.
- The wire shapes are stable, documented by `toJSON()` contracts, and versioned by the SDK's semver. Structural types copied into the adapter (with `type`-discriminated unions) capture them fully; runtime validation can be hand-rolled guards (no zod needed in core).
- Risks of structural typing: drift when the SDK adds fields (mitigated by open unions + unknown-tolerant parsing, §5.4/§12.1.7) and no compile-time link to SDK types for in-process users who pass `agent.stream()` directly (mitigated by structural compatibility: class instances satisfy the structural types; an optional `/strands` subpath can re-export SDK-typed helpers for those who do install the SDK).

**Recommendation: zero runtime dependency + structural typing in the core; optional peer only on a thin subpath** (e.g. `@scope/adapter/strands-sdk` exporting `fromAgentStream(agent)` typed against the real SDK). Concretely:

- `dependencies`: none (core). `peerDependencies`: `@strands-agents/sdk` marked **optional** via `peerDependenciesMeta`, used only by the optional subpath's types. Same treatment for the AI SDK side if R1's findings allow (types-only peer).
- Dev-depend on pinned `@strands-agents/sdk@1.29.0` (and track latest in CI) for contract tests that run the real SDK's fake-model probes against the adapter — drift detection without consumer cost.
- Support range to declare: structural types modelled on 1.29.0; document "verified against @strands-agents/sdk 1.29.0; wire-compatible with 1.x `toJSON()` shapes" and re-verify per minor in CI.

---

## 14. Risks and planner decisions

### Risks

1. **Two Strands dialects, one name.** TS and Python wire events differ structurally (§10). An adapter that assumes TS shapes will silently misread a Python AgentCore agent (the likeliest deployment). Dialect handling is not optional.
2. **Triple-emission duplication.** Deltas + assembled blocks + assembled messages (§3.3). Naive forwarding double-renders text and tool calls.
3. **No block index, anonymous block starts.** Text vs reasoning is unknowable until the first delta; block identity must be synthesized positionally (§3.2). Interleaved blocks from one model call are sequential in practice, but the state machine must not assume more than start/stop pairing.
4. **Tool progress unattributable in TS** (no `toolUseId` on `toolStreamUpdateEvent`) under concurrent execution (§6.4).
5. **Lossy wire corners:** `AgentResult` JSON drops usage/interrupts; tool errors lose structure; Python `bytes` fields degrade over AgentCore SSE; AgentCore wraps stream failures in its own error shape (§8–§10).
6. **History ownership ambiguity:** `useChat` owns history client-side; a sessionful AgentCore agent owns it server-side. Sending full history to a sessionful agent duplicates; sending only deltas to a stateless agent loses context. The adapter must make topology explicit.
7. **Reasoning round-trip fragility:** signatures/`providerData`/`reasoningSignature` must survive UI history round-trips or thinking-model multi-turn breaks (§5, §6.2). If the UI protocol can't carry them, document the degradation.
8. **Fast-moving SDK:** weekly minors, deprecated `ConversationManager` removal in v2.0.0, experimental checkpointing. Pin, contract-test, tolerate unknowns.
9. **Stale third-party examples** (§3.4) will mislead implementers; encode the wrapper shape in tests and docs.
10. **Structured-output synthetic tool** (`strands_structured_output`) leaking into the UI as a fake tool call (§6.5).
11. **Interrupt synthetic tool result** (`"Tool execution interrupted"`) rendered as a real output (§8.2).
12. **Retry re-streaming:** a failed model attempt may have streamed partial text that a retry supersedes; UI must handle step retry without duplicating text.

### Planner must decide

1. **Topology matrix:** which of (a) in-process TS `Agent` in the Next.js route, (b) remote TS AgentCore agent, (c) remote Python AgentCore agent are first-class? (R2 recommendation: all three, via dialect front-ends over one canonical core; (c) is the documented AgentCore path and must not be an afterthought.)
2. **History ownership per topology:** stateless (UI history → fresh agent per request) vs sessionful (session id + new message only). How does the API force the caller to choose?
3. **Canonical contract design:** event union granularity (mirror UI chunks vs neutral agent events), where usage/finish aggregation happens, and how the contract layer exposes hooks (transform/filter/observe) without mutating shared objects.
4. **Tool model scope:** server-executed tools only (Strands default), or also client-executed tools via interrupt/bridge? If client tools are supported, what is the resume protocol?
5. **Interrupt/approval mapping:** data-part + resume endpoint vs UI tool-approval chunks; how pending tool calls render while paused.
6. **Citations:** document registry for `documentIndex` locations; whether sources stream incrementally or finalize at block stop.
7. **Media policy:** which UI file types map to which Strands blocks; bytes vs URL vs S3 sourcing; size limits; unsupported-type behaviour (drop+warn vs error). Python-dialect `bytes` degradation handling.
8. **Reasoning fidelity:** preserve `signature`/`redactedContent`/`providerData`/`reasoningSignature` through UI parts (metadata) or accept lossy round-trip with documented limits?
9. **Error/finish mapping:** full `StopReason` → finish-reason table incl. limits, refusals, redactions; `MaxTokensError` partial handling; retry-step presentation.
10. **Dependency posture:** confirm zero-dep core + optional-peer subpath (§13); supported Strands version range and CI drift checks.
11. **Dialect detection:** auto-detect TS vs Python wire, explicit option, or both (auto with override)?
12. **Multi-agent scope:** Graph/Swarm streams in v1 or explicitly out (with unknown-event tolerance so they don't crash the adapter)?

---

## Appendix A — Commands run (evidence index)

- `npm view @strands-agents/sdk` / `--json` / `time --json` / `versions --json` / `dist.unpackedSize dist.fileCount` / `sideEffects type engines` / `peerDependencies.zod` → §1.
- `npm view @strands/sdk` (404), `npm view strands-agents` (0.0.1 stub), `npm view bedrock-agentcore` (0.6.0, 2026-12-01) → §1, §10.5.
- `npm install @strands-agents/sdk@1.29.0` in `scratch-r2/` → `dist/src/**/*.d.ts` + `.js` read for §2–§9; `du -sh` → 9.1 MB package, 48 MB tree.
- `node probe.mjs` → §4 ordering, §9 wire examples. `node probe2.mjs` → §5–§8 (serialization, error tool, cancellation, seeding). `node probe3.mjs` → §6.4 progress wrapping, §8.2 interrupts. Scripts preserved in `scratch-r2/`.
- `pip index versions strands-agents` (1.70.0 latest), `pip download strands-agents bedrock-agentcore --no-deps`, wheel unpack + source reads → §10.

## Appendix B — Sources

- npm registry: `@strands-agents/sdk@1.29.0` metadata + installed `dist/src` types/runtime (primary source for §1–§9).
- https://strandsagents.com/docs/user-guide/sdk/streaming/
- https://strandsagents.com/latest/documentation/docs/user-guide/concepts/streaming/async-iterators/
- https://strandsagents.com/docs/user-guide/sdk/streaming/events/
- https://strandsagents.com/docs/api/typescript/AgentStreamEvent/
- https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/response-streaming.html
- PyPI wheels: `strands-agents==1.70.0`, `bedrock-agentcore==1.30.0` (source read directly).
- Manager brief: `~/workspace/strands-ai-sdk-adapter/.AGENTS/MANAGER-BRIEF.md` (quality bar for §12).
