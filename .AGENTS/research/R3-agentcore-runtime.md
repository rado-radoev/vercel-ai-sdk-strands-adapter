# R3 Research — Amazon Bedrock AgentCore Runtime (transport for useChat ↔ Strands adapter)

Researcher: R3 (AgentCore Runtime). Date: 2026-12-21. All facts verified live on 2026-12-21 against AWS docs, npm registry, installed `.d.ts`/JS in scratch, the Python wheel source, and a locally-run TS `BedrockAgentCoreApp`. Scratch: `~/workspace/strands-ai-sdk-adapter/.AGENTS/research/scratch-r3/`.

## 0. Versions verified (commands + output)

```
$ npm view @aws-sdk/client-bedrock-agentcore version dist-tags.latest time.modified
version = '3.1194.0'  dist-tags.latest = '3.1194.0'  time.modified = '2026-12-18T20:00:23.131Z'
$ npm view bedrock-agentcore version        → 0.6.0   (TypeScript AgentCore SDK, pre-1.0)
$ npm view @strands-agents/sdk version      → 1.29.0
$ npm view @aws-sdk/client-bedrock-agentcore@3.1194.0 engines → { node: '>=20.0.0' }
$ npm view bedrock-agentcore@0.6.0 engines  → { node: '>=20.0.0' }; peers include ai '>=6.0.0-beta', '@strands-agents/sdk' '>=1.5.0'
$ npm view @strands-agents/sdk@1.29.0 engines → { node: '>=22.0.0' }
$ pip download bedrock-agentcore --no-deps → bedrock_agentcore-1.30.0-py3-none-any.whl (Python SDK 1.30.0)
```

Installed in scratch and read directly: `@aws-sdk/client-bedrock-agentcore@3.1194.0`, `bedrock-agentcore@0.6.0`, `@strands-agents/sdk@1.29.0`, `zod`, plus transitive `@smithy/types`, `@fastify/sse`.

## 1. AgentCore Runtime HTTP contract (container side)

Source: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-http-protocol-contract.html (crawled 2026-12-21).

- Container: host `0.0.0.0`, serving port **8080** by default (configurable via `protocolConfiguration.port`; invocation path also configurable), ARM64 by default (x86_64 on platform V2).
- `POST /invocations` — primary endpoint, **JSON input, JSON or SSE output**. The platform passes the `InvokeAgentRuntime` payload bytes through as-is; the request/response body format inside is application-defined (AgentCore does not impose a chat schema).
  - Request example: `Content-Type: application/json` + `{"prompt": "What's the weather today?"}`.
  - Non-streaming response: `Content-Type: application/json`, e.g. `{"response": "...", "status": "success"}`.
  - Streaming response: `Content-Type: text/event-stream`, SSE framing:
    ```
    data: {"event": "partial response 1"}

    data: {"event": "partial response 2"}

    data: {"event": "final response"}
    ```
    i.e. standard SSE: `data: <payload>\n\n` per event (blank line terminates an event). No `[DONE]` sentinel is defined by AgentCore.
- `GET /ping` — health. `Content-Type: application/json`, 200 healthy. Body `{"status": "Healthy" | "HealthyBusy", "time_of_last_update": <unix seconds, optional>}`. `HealthyBusy` keeps the session alive past idle timeout (background/async work). Warning from docs: do not advance `time_of_last_update` on every ping or idle timeout never fires. The AgentCore SDKs handle `/ping` automatically.
- `GET /ws` — optional WebSocket on same port 8080 (bidirectional; out of scope for this adapter's v1, but the same session header applies).
- Errors on the HTTP protocol are **native HTTP**, not wrapped: status code + `x-amzn-ErrorType` header. Table (docs): 400 ValidationException, 401 UnauthorizedException (OAuth), 402 ServiceQuotaExceededException, 403 AccessDeniedException, 404 ResourceNotFoundException, 409 ConflictException / RetryableConflictException (transient, retry with backoff; SDKs auto-retry), **424 RuntimeClientError = your container returned 4xx/5xx (check CloudWatch logs)**, 429 ThrottlingException, 500 InternalServerException.
- Session header: **`X-Amzn-Bedrock-AgentCore-Runtime-Session-Id`**. Same session id ⇒ same isolated microVM (CPU/memory/filesystem) for the session's life; new id ⇒ fresh microVM. This is the single most important design fact for chat: the session id *is* the conversation pin.

### Limits (live quotas page)

Source: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html

| Limit | Value | Adjustable |
|---|---|---|
| Synchronous request timeout | **15 minutes** | No |
| Streaming maximum duration | **60 minutes** | No |
| Async job maximum duration | 8 hours (microVM) | No |
| Maximum payload size (request/response) | **100 MB** (`payload` max length 100,000,000 bytes in API model) | No |
| Streaming chunk size | **10 MB** per chunk | No |
| WebSocket frame size | 64 KB | No |
| Idle session timeout | 15 min default (`idleRuntimeSessionTimeout`, max 8h) | Yes |
| Maximum session duration | 8 hours (`maxLifetime`) | Yes |
| Data-plane API rate | 1,000 TPS/account (shared across data-plane APIs incl. InvokeAgentRuntime) | Yes |
| New session creation rate | 25 TPS/account | Yes |
| Session storage | 1 GB | No |
| Hardware per session | 2 vCPU / 8 GB default | No (V2 resource configs up to 8/32) |

Implication for the adapter: a single chat turn must stream (15-min sync cap), chunk events well under 10 MB, and the Next.js route's own platform timeout (e.g. Vercel `maxDuration`) will usually bite long before AgentCore's 60-min streaming cap.

## 2. Calling AgentCore from Next.js server code — `@aws-sdk/client-bedrock-agentcore`

### 2.1 Exact command shape (from installed `.d.ts`, v3.1194.0)

`dist-types/commands/InvokeAgentRuntimeCommand.d.ts`:

```ts
export type InvokeAgentRuntimeCommandInputType = Omit<InvokeAgentRuntimeRequest, "payload"> & {
    payload: BlobPayloadInputTypes;   // Uint8Array | Buffer | string | stream... in practice: new TextEncoder().encode(json) / Buffer.from(json)
};
export interface InvokeAgentRuntimeCommandOutput extends Omit<InvokeAgentRuntimeResponse, "response">, __MetadataBearer {
    response?: StreamingBlobPayloadOutputTypes;
}
```

`InvokeAgentRuntimeRequest` (`dist-types/models/models_0.d.ts:529`, all optional except as noted):

| Field | Type | Notes |
|---|---|---|
| `agentRuntimeArn` | string, **required** | Full ARN, or agent ID **plus** `accountId`. |
| `payload` | bytes, **required** | Max 100,000,000 bytes. Opaque to AgentCore; format must match `contentType`. |
| `contentType` | string | e.g. `application/json`. Length 1–256. |
| `accept` | string | Desired response MIME. **Set `text/event-stream` for streaming** (see §3.2: TS SDK returns 406 without it). Length 1–256. |
| `runtimeSessionId` | string | **Length 33–256.** Sent as `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id` header. A bare UUID (36) passes; a short chat id fails validation. Response-side pattern: `[a-zA-Z0-9][a-zA-Z0-9-_]*`. |
| `qualifier` | string | Endpoint name/version alias; omit ⇒ default endpoint (`DEFAULT`). |
| `accountId` | string | `[0-9]{12}`; required only when `agentRuntimeArn` is an agent ID. |
| `runtimeUserId` | string | Sent as `X-Amzn-Bedrock-AgentCore-Runtime-User-Id`; requires extra IAM action `bedrock-agentcore:InvokeAgentRuntimeForUser` (see §7). Max 1024. |
| `mcpSessionId`, `mcpProtocolVersion`, `mcpMethod`, `mcpName` | string | MCP-protocol only; adapter should not set. |
| `traceId`, `traceParent`, `traceState`, `baggage` | string | Tracing passthrough; optional adapter feature. |

`InvokeAgentRuntimeResponse` (`models_0.d.ts:640`): `contentType: string` (required — branch on this: `text/event-stream` vs `application/json`), `response` (streaming body), `statusCode?: number`, `runtimeSessionId?`, `sessionEndpointUrl?` (only when direct session access configured), plus MCP/trace echoes.

Wire form (API reference, https://docs.aws.amazon.com/bedrock-agentcore/latest/APIReference/API_InvokeAgentRuntime.html):

```
POST /runtimes/{agentRuntimeArn}/invocations?accountId={accountId}&qualifier={qualifier} HTTP/1.1
Host: bedrock-agentcore.{region}.amazonaws.com
Content-Type: {contentType}
Accept: {accept}
X-Amzn-Bedrock-AgentCore-Runtime-Session-Id: {runtimeSessionId}
X-Amzn-Bedrock-AgentCore-Runtime-User-Id: {runtimeUserId}
<payload bytes>
```

Errors: AccessDenied 403, InternalServer 500, ResourceNotFound 404, RetryableConflict 409, RuntimeClientError 424, ServiceQuotaExceeded 402, Throttling 429, Validation 400 — surfaced by the JS SDK as typed exceptions on `client.send()` rejection (before/without a stream) — adapter must map these to a UI-stream error, not crash the route.

### 2.2 How to iterate the response stream in Node/Next

`StreamingBlobPayloadOutputTypes` (`@smithy/types/dist-types/streaming-payload/streaming-blob-payload-output-types.d.ts`):

```ts
export type StreamingBlobPayloadOutputTypes =
  NodeJsRuntimeStreamingBlobPayloadOutputTypes | BrowserRuntimeStreamingBlobPayloadOutputTypes;
export type NodeJsRuntimeStreamingBlobPayloadOutputTypes = SdkStream<IncomingMessage | Readable>;
```

So in Node (Next.js **Node runtime** route), `output.response` is a Node `Readable`/`IncomingMessage` augmented with the Smithy `SdkStreamMixin` (`transformToString()`, `transformToByteArray()`, `transformToWebStream()`). Correct consumption for streaming:

- `for await (const chunk of output.response)` yields `Buffer`/`Uint8Array` chunks at **arbitrary byte boundaries** — a chunk is *not* an SSE event. The adapter must run an incremental UTF-8 decoder (`TextDecoder` with `{stream:true}`) + an SSE parser that buffers partial lines/events across chunks. Never `transformToString()` on a streaming response (buffers everything, defeats streaming, and the SDK docs warn to consume or destroy the stream to free the socket).
- Check `output.contentType` first: `text/event-stream` ⇒ SSE-parse; `application/json` ⇒ collect and JSON-parse as a single non-streaming result (agent returned a value, not a generator); anything else ⇒ treat as text/opaque and surface per adapter policy.
- Check `output.statusCode` when present; non-200 with a body should be read (bounded) for diagnostics.
- Always destroy/cancel the stream on downstream abort or parse-fatal error (`response.destroy?.()` in Node) so sockets don't leak — an unread stream pins the connection.

Next.js constraints: the route **must** use the Node.js runtime (`export const runtime = 'nodejs'`); the AWS SDK Node stream + SigV4 signing are not Edge-compatible in this shape. Set `maxDuration` appropriately; remember Vercel/platform caps are typically far below AgentCore's 60-min streaming ceiling.

### 2.3 Minimal correct call shape (reference for implementers, not adapter code)

```ts
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } from '@aws-sdk/client-bedrock-agentcore';

const client = new BedrockAgentCoreClient({ region }); // module-scope singleton
const out = await client.send(
  new InvokeAgentRuntimeCommand({
    agentRuntimeArn,
    qualifier,                       // optional
    runtimeSessionId,                // 33–256 chars, stable per conversation
    contentType: 'application/json',
    accept: 'text/event-stream',     // REQUIRED for TS-SDK agents (406 otherwise)
    payload: new TextEncoder().encode(JSON.stringify(payloadObject)),
  }),
  { abortSignal },                   // see §4
);
// out.contentType, out.statusCode, out.response (async-iterable bytes)
```

## 3. What a Strands-in-AgentCore entrypoint yields, and how it is serialized

There are **two** first-party `BedrockAgentCoreApp` SDKs, and they serialize yields **differently**. This divergence is the #1 wire-format risk for the adapter. Both were read from source and the TS one was run locally.

### 3.1 Python — `bedrock-agentcore` 1.30.0 (wheel source: `bedrock_agentcore/runtime/app.py`)

- `@app.entrypoint` handler receives parsed JSON `payload` (invalid JSON ⇒ 400 `{"error":"Invalid JSON"}`) and optionally a context (`context.session_id` etc.).
- If the handler returns a generator/async-generator ⇒ `StreamingResponse(..., media_type="text/event-stream")`; otherwise the return value is JSON-serialized as `application/json`. A returned Starlette `Response` passes through (custom status codes).
- Serialization (`_convert_to_sse`, app.py:1289): **every yielded value is JSON-encoded**, then framed:
  ```py
  json_string = self._safe_serialize_to_json_string(obj)  # json.dumps(obj, ensure_ascii=False), with fallbacks
  sse_data = f"data: {json_string}\n\n"
  ```
  Consequences (verified by simulating the extracted logic):
  - `yield {"text": "hi"}` → `data: {"text": "hi"}\n\n`
  - `yield "plain"` → `data: "plain"\n\n`  ← string yields arrive **JSON-quoted**
  - `yield {"data": {"text": "hi"}}` → `data: {"data": {"text": "hi"}}\n\n` ← no unwrapping
  - Yielding a pre-encoded JSON string double-encodes it (known trap; yield raw objects).
- Mid-stream exception ⇒ one final event `data: {"error": "...", "error_type": "TypeName", "message": "An error occurred during streaming"}` (no `event:` line), then stream ends.
- Python ignores the `Accept` header for the streaming decision (generator ⇒ SSE regardless).

Canonical AWS sample (https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/response-streaming.html):

```py
from strands import Agent
from bedrock_agentcore import BedrockAgentCoreApp
app = BedrockAgentCoreApp()
agent = Agent()
@app.entrypoint
async def agent_invocation(payload):
    user_message = payload.get("prompt", "")
    if not isinstance(user_message, str) or not user_message.strip():
        yield {"error": "Invalid input: 'prompt' must be a non-empty string"}
        return
    stream = agent.stream_async(user_message)
    async for event in stream:
        print(event)
        yield (event)          # ← yields RAW Strands events
app.run()
```

Strands Python `stream_async` events are dicts such as `{"data": "<text chunk>", "event": {...raw model event...}, "current_tool_use": {...}, ...}` plus lifecycle keys (`init_event_loop`, `start`, `start_event_loop`, `message`, `result`, `force_stop`, …). Yielding them raw means the wire carries `data: {"data": "chunk", "event": {...}}` — the adapter's normalizer must understand this shape for "works with the AWS sample unchanged" compatibility. Other common samples filter: `if "data" in event: yield event["data"]` ⇒ wire `data: "chunk"` (JSON-quoted string).

### 3.2 TypeScript — `bedrock-agentcore` 0.6.0 (`bedrock-agentcore/runtime`, Fastify-based)

From installed `dist/src/runtime/types.d.ts` + `app.js` (read directly):

- `new BedrockAgentCoreApp({ invocationHandler: { requestSchema?: ZodSchema, process }, websocketHandler?, pingHandler?, warmupHook? })`; `app.run({port=8080, host='0.0.0.0'})`.
- `process(request, context)` returns a value (⇒ JSON) or an **async generator** (⇒ SSE). `InvocationHandler<T> = (request, context: RequestContext) => Promise<unknown> | unknown | AsyncGenerator<SSESource, void, unknown>`.
- `RequestContext`: `{ sessionId: string, headers, workloadAccessToken?, requestId?, oauth2CallbackUrl?, log }`. `sessionId` comes from the session header or a `sessionId` body field; **missing sessionId ⇒ HTTP 400**; Zod `requestSchema` failure ⇒ HTTP 400 `{error, details}`.
- **Streaming requires `Accept: text/event-stream`**: an async-generator result without SSE negotiated ⇒ **HTTP 406** `{"error":"Streaming response requires Accept: text/event-stream header..."}`. (Verified locally, §5.) Hence `accept: 'text/event-stream'` on `InvokeAgentRuntimeCommand` is mandatory for TS agents, and harmless for Python agents.
- SSE serialization via `@fastify/sse`: default serializer `JSON.stringify`; framing `data: <line>\n` per line of the serialized data, optional `id:`/`event:`/`retry:` lines, blank line terminates. `_normalizeSSEChunk` in `app.js`:
  - `string`/`Buffer` yields pass through **raw** (not JSON-quoted): `yield "plain"` → `data: plain\n\n`
  - object **with a `data` property** is treated as an `SSEMessage` and **unwrapped one level**: `yield {data: {text: "hi"}}` → `data: {"text":"hi"}\n\n`; `yield {event: "custom", data: {x:1}}` → `event: custom\ndata: {"x":1}\n\n`
  - plain object without `data` is wrapped: `yield {text: "hi"}` → `data: {"text":"hi"}\n\n`
  - numbers/booleans/null ⇒ `{data: chunk}` ⇒ JSON-serialized.
- Mid-stream throw ⇒ `event: error\ndata: {"error":"<message>"}\n\n`, then close. Pre-stream throw ⇒ HTTP 500 `{"error": "..."}`.
- Disconnect: `_handleStreamingResponse` checks `reply.sse.isConnected` before each chunk and breaks the `for await` (which calls the generator's `return()`), then closes. Heartbeat comments may appear on the wire (`@fastify/sse` heartbeat, default 30s) — parser must ignore `:` comment lines.

Canonical TS Strands sample shape (verified compiling/running against 0.6.0 + Strands TS 1.28/1.29 in guides; event type names from `@strands-agents/sdk`):

```ts
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime';
import { Agent, BedrockModel } from '@strands-agents/sdk';
import { z } from 'zod';

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema: z.object({ prompt: z.string().min(1) }),
    process: async function* (request, context) {
      const agent = agentFor(context.sessionId); // one Agent per session
      for await (const event of agent.stream(request.prompt)) {
        if (event.type === 'modelStreamUpdateEvent' &&
            event.event.type === 'modelContentBlockDeltaEvent' &&
            event.event.delta.type === 'textDelta') {
          yield { data: { text: event.event.delta.text } };  // wire: data: {"text":"..."}
        }
      }
    },
  },
});
app.run(); // 0.0.0.0:8080
```

Note the sample yields only text deltas and drops tool/reasoning/lifecycle events — a real adapter contract must define how tool calls/results, reasoning, usage, and finish reasons cross the wire (see §6), or `useChat` tool UI will have nothing to render.

### 3.3 TS vs Python wire divergence (adapter must absorb all of these)

| Agent-side yield | Python wire `data:` payload | TS wire `data:` payload |
|---|---|---|
| `"hello"` | `"hello"` (JSON string) | `hello` (raw text) |
| `{text: "hello"}` | `{"text": "hello"}` | `{"text":"hello"}` |
| `{data: {text: "hello"}}` | `{"data": {"text": "hello"}}` | `{"text":"hello"}` (unwrapped) |
| `{data: "hello"}` | `{"data": "hello"}` | `"hello"` (data serialized) |
| raw Strands event | whole event dict as JSON | whole event object as JSON (if yielded as plain object) |
| mid-stream error | `{"error":..,"error_type":..,"message":..}` as plain `data:` | `event: error` + `{"error":..}` |

Also: JSON whitespace differs (`json.dumps` default separators vs `JSON.stringify`) — parsers must not care. Multi-line string yields: TS splits on `\n` into multiple `data:` lines (SSE joins them with `\n`); Python JSON-encodes newlines as `\n` escapes inside the JSON string. A spec-correct SSE parser + tolerant JSON-or-text payload decoding handles both.

## 4. Abort / cancellation propagation

Verified layers:

1. **Browser → Next.js**: `useChat` stop / navigation closes the fetch; Next.js exposes this as `request.signal` (AbortSignal) in the route handler. The adapter's route helper must accept/forward that signal.
2. **Next.js → AWS SDK**: `client.send(command, { abortSignal })` is typed and supported — `BedrockAgentCoreClient extends __Client<__HttpHandlerOptions, ...>` and `HttpHandlerOptions.abortSignal?: AbortSignal | DeprecatedAbortSignal` (`@smithy/types/dist-types/http.d.ts:104`). AWS SDK v3 semantics: already-aborted signal ⇒ request never created; abort before response ⇒ request destroyed. For a **streaming** response already in flight, aborting destroys the underlying HTTP request/socket; the adapter should *also* explicitly destroy the response stream (`response.destroy?.()` / cancel the web stream) and stop iterating, because the SDK promise has already resolved by then.
3. **AgentCore platform → container**: **not contractually documented.** There is no per-invocation cancel API. `StopRuntimeSession` exists but terminates the whole session/microVM — far too blunt as a per-turn cancel (it would nuke conversation state); do not use it for stop-button semantics by default.
4. **Container behavior on disconnect** (from SDK sources): TS app checks `isConnected` per chunk and breaks, triggering generator `return()`/`finally` — so a Strands `agent.stream()` loop being `for await`-ed gets its iterator returned, which is the agent loop's chance to stop. Python Starlette `StreamingResponse` cancels the streaming task on disconnect, closing the async generator (`aclose()` ⇒ `GeneratorExit` at the yield point). In both cases cancellation is **cooperative and only observed at the next yield/await boundary**: a long model call or tool execution already in progress may run to completion (and bill) before the loop notices. If the platform buffers or the container is between yields, the agent may keep working until the next chunk, the 60-min streaming cap, or session idle timeout (15 min default; `HealthyBusy` extends it).

Adapter requirements from this: wire `request.signal` → SDK `abortSignal` + stream destroy + downstream UI-stream close, in a `finally`; treat abort as a clean terminal state (no error part, or a deliberate abort finish reason — planner decision); document that server-side stop is best-effort/cooperative, never guaranteed; consider an explicit in-band cancel convention (e.g. payload `cancel` turn or a control event) as a future protocol extension — AgentCore itself offers none on the HTTP/SSE path (WebSocket `/ws` would allow bidirectional cancel frames, but that is a different transport).

## 5. Local dev path — `fetch` to `localhost:8080/invocations` (no AWS SDK)

The container contract is plain HTTP, so local dev needs no AWS credentials: run the agent (`python main.py` / `npx tsx main.ts`, both serve 8080), then:

```http
POST http://localhost:8080/invocations
Content-Type: application/json
Accept: text/event-stream
X-Amzn-Bedrock-AgentCore-Runtime-Session-Id: local-session-0000000000000000000001

{"prompt": "Where is order ORD-7?"}
```

Locally verified against TS `bedrock-agentcore@0.6.0` (server on port 18080 in scratch; same code path):

```
GET /ping → {"status":"Healthy","time_of_last_update":1797840132}
POST /invocations (no Accept) → HTTP 406 {"error":"Streaming response requires Accept: text/event-stream header..."}
POST /invocations (Accept: text/event-stream) →
  data: plain-string

  data: {"text":"obj-no-data"}

  data: {"text":"obj-with-data"}

  event: custom
  data: {"x":1}
```

Parsing needs for the fetch transport (identical parser to the SDK transport — bytes are bytes):

- `fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal })` — pass the route's abort signal straight through; `fetch` abort rejects and closes the socket, which is the cleanest local cancel.
- Read `response.body` (web `ReadableStream<Uint8Array>`) with a reader; incremental `TextDecoder` + SSE parser (handle `\n` and `\r\n`, multi-`data:`-line events, `event:`/`id:`/`retry:` fields, `:` comments/heartbeats, events split across chunks, final event without trailing blank line at EOF).
- Branch on `response.headers.get('content-type')` and `response.ok` exactly as with the SDK path; non-2xx ⇒ read bounded body text for the error message (TS: 400 session/schema, 406 accept, 500 handler; Python: 400 invalid JSON, 500 handler).
- Always send **both** `Accept: text/event-stream` and a ≥33-char session header locally: TS requires both; Python tolerates them. One code path for local + deployed is then possible.
- Deployed-over-HTTPS variant (OAuth/JWT runtimes, §7): same fetch shape against `https://bedrock-agentcore.{region}.amazonaws.com/runtimes/{urlEncodedArn}/invocations?qualifier=DEFAULT` with `Authorization: Bearer <jwt>` instead of SigV4. The fetch transport therefore doubles as the OAuth transport — design it as a first-class transport, not a dev hack.

## 6. Recommended adapter surface for AgentCore

### 6.1 Transport layer (pluggable, two built-ins + bring-your-own)

Recommend a small transport abstraction whose job is *only* bytes-in/bytes-out + metadata, so the contract layer (§6.3) and the Strands-event mapper stay transport-agnostic:

```ts
interface AgentCoreTransport {
  invoke(req: {
    payload: unknown;                 // serialized by transport (JSON)
    sessionId: string;                // already normalized to 33–256 chars
    signal?: AbortSignal;
    headers?: Record<string, string>; // e.g. runtimeUserId passthrough where supported
  }): Promise<{
    status: number;
    contentType: string | null;
    sessionId?: string;               // echoed runtimeSessionId, if any
    body: AsyncIterable<Uint8Array>;  // raw bytes; SDK Readable and fetch body both adapt to this
    destroy?: () => void;             // socket/stream teardown on abort
  }>;
}
```

Built-ins:
1. `agentCoreSdkTransport({ client?, region, agentRuntimeArn, qualifier?, runtimeUserId?, credentials? })` — wraps `BedrockAgentCoreClient` + `InvokeAgentRuntimeCommand` with `contentType: 'application/json'`, `accept: 'text/event-stream'`, `payload: TextEncoder.encode(JSON.stringify(payload))`, `{ abortSignal: signal }`; maps typed SDK exceptions to a normalized `AgentCoreTransportError { status?, code, message, retryable }` (RetryableConflict/Throttling/InternalServer = retryable, but **never auto-retry a streaming turn after bytes were emitted**).
2. `agentCoreHttpTransport({ url, headers? | getHeaders?, fetch? })` — plain `fetch` POST; serves local dev (`http://localhost:8080/invocations`) and OAuth/JWT deployed runtimes (Bearer header via `getHeaders` callback so tokens can refresh per request).
3. BYO: any object satisfying the interface (tests, custom signing, proxies). Also accept a pre-obtained `InvokeAgentRuntimeCommandOutput` or fetch `Response` via small `fromSdkOutput()` / `fromFetchResponse()` adapters for users who already made the call.

Above the transport, one shared pipeline: `bytes → SSE parser → raw AgentCore events {event?, data: string, id?} → payload decoder (JSON-if-parseable else text) → envelope normalizer → canonical Strands-ish events → contract middleware chain → UI stream parts`. The SSE parser and normalizer are pure and unit-testable with recorded byte fixtures (including split-chunk and `\r\n` cases).

### 6.2 Envelope normalizer (absorb §3.3 divergence)

Canonical internal event = the Strands stream event space (owned by the Strands research/planning, not redefined here). The normalizer maps wire payloads to it tolerantly, in this order:

1. `event: error` (TS) or payload object with `error` + `error_type` (Python) ⇒ canonical error event.
2. Payload parses as JSON:
   - string ⇒ text delta with that string (Python `yield "x"`, TS `{data:"x"}`).
   - object with Strands-event markers (`type` in TS event space, or Python keys like `data`/`event`/`current_tool_use`/`message`/`result`) ⇒ pass through as a Strands event (unwrap Python `{"data": "..."}` text chunks to text deltas while preserving the raw event for middleware).
   - `{text: string}` ⇒ text delta.
   - `{data: ...}` (Python nested form) ⇒ recurse into `data`.
   - adapter-canonical events (§6.3) ⇒ pass through.
3. Payload does not parse as JSON ⇒ raw text delta (TS `yield "x"`).
4. `application/json` (non-streaming) body ⇒ single terminal result event (extract text from string / `{response}` / `{result}` / `{text}` / canonical shapes; otherwise JSON-stringify as a data part — planner to finalize).

Strict mode (opt-in): reject unknown envelopes with a descriptive error instead of best-effort mapping — useful in CI against the canonical contract.

### 6.3 Payload contract (request direction) — recommendation

**Primary contract (versioned, canonical, dual-written for compatibility):**

```jsonc
{
  "version": 1,
  "messages": [ /* canonical chat history: [{role, parts:[{type:"text",text} | {type:"tool-call",...} | ...]}] */ ],
  "prompt": "<text of the latest user message>",   // mirror for legacy {prompt} agents
  "messageId": "<useChat message id of latest user turn>",
  "chatId": "<useChat chat id>",
  "metadata": { /* optional app passthrough */ }
}
```

Reasoning:
- `useChat` sends full history every turn; sending canonical `messages` makes the agent side **stateless-capable** (rebuild/seed agent history from `messages`), which survives microVM recycling (idle 15 min / max 8 h) and session-id mistakes. History is the source of truth; the microVM is a cache.
- Mirroring `prompt` (latest user text) means **existing agents written against the AWS samples (`payload.get("prompt")` / `z.object({prompt})`) work with zero agent-side changes** — the adapter's headline "just npm install and use it" promise. Cost is a few duplicated bytes against a 100 MB payload budget.
- `messageId` enables dedupe for sessionful agents that append turns (same turn retried ⇒ ignore duplicate).
- `version` lets the contract evolve; agent-side reference handlers (ship TS + Python snippets in README/examples) switch on it.
- Session handling: derive `runtimeSessionId` deterministically from `chatId` (stable per conversation ⇒ warm microVM + agent-side session state when present), normalized to 33–256 chars matching `[a-zA-Z0-9][a-zA-Z0-9-_]*` (e.g. prefix + sanitized id, padded/hashed when short). Allow explicit override. Document: new session id per request = cold start + lost agent-side state every turn.
- Agent-side guidance to ship with the contract: prefer treating `messages` as authoritative (seed Strands history from it, run only the last user turn); if the agent keeps per-session state instead, use `messageId` dedupe and accept that history may diverge after session recycling — the adapter cannot fix that from the Next.js side.

**Legacy fallback:** `payloadMode: 'prompt-only'` sends exactly `{"prompt": "..."}` for agents with strict Zod schemas (`z.object({prompt})` rejects unknown keys only if `.strict()` — default Zod strips unknowns, so dual-write is usually safe; prompt-only covers the strict case and minimal-payload preferences). Also support a `buildPayload(messages, ctx)` hook as the pluggable escape hatch (the user's "contract layer in the middle" requirement), and a symmetric `parseEvent` hook on the response side.

**Response-side canonical contract (agent → adapter), recommended:** agents that adopt the adapter's reference entrypoint yield canonical events mirroring Strands semantics — text deltas, tool call start/input/result, reasoning deltas, usage, finish — as plain JSON objects (TS: `yield {type: ..., ...}`; Python: `yield {...}`; both land as `data: {...}` after their SDKs' serialization, given the normalizer's unwrapping rules). The normalizer (§6.2) keeps non-canonical agents (raw Strands yields, text-only yields) working, so the canonical contract is an upgrade path, not a prerequisite.

### 6.4 Error mapping (transport → UI stream)

- Pre-stream SDK/HTTP failure (403/404/400/424/429/402/500, fetch non-2xx): emit a single UI error part with a safe message; include `x-amzn-ErrorType`/SDK exception name in server logs, not necessarily to the browser. 424 ⇒ "agent container error — check CloudWatch logs" hint server-side.
- Mid-stream error event ⇒ UI error part, then close stream cleanly.
- Abort ⇒ close stream without error part (or with abort finish reason — planner decision); always run transport `destroy()`.
- Malformed SSE/JSON ⇒ strict mode: error part; lenient mode: skip event, count/log.

## 7. Auth / credentials — Next.js route design notes (brief)

- **Server-only, always.** The AWS SDK transport and any credentials live exclusively in the `/api/agent` route (Node runtime). Nothing AgentCore-related may be imported by client components; never `NEXT_PUBLIC_*` for ARN/region/credentials (ARN/region are not secrets but keeping them server-side avoids leaking infra shape; credentials are secrets).
- **SigV4 (default, `AWS_IAM` authorizer):** caller needs `bedrock-agentcore:InvokeAgentRuntime` on the runtime ARN. Credentials via the standard provider chain: IAM role (Vercel OIDC → AWS role assumption is the clean hosted path), env keys for local dev, `~/.aws` profile locally. `runtimeUserId` additionally requires `bedrock-agentcore:InvokeAgentRuntimeForUser` — only set it from a server-authenticated user identity, never from client-supplied input (it is an impersonation lever for Identity token vaults).
- **OAuth/JWT (`CUSTOM_JWT` authorizer):** the AWS SDK **cannot** call `InvokeAgentRuntime` (docs explicit); use the HTTP transport with `Authorization: Bearer <jwt>` to `https://bedrock-agentcore.{region}.amazonaws.com/runtimes/{urlEncodedArn}/invocations?qualifier=DEFAULT`. Missing auth ⇒ 401 + `WWW-Authenticate` with resource-metadata URL. Adapter must therefore treat HTTP transport as production-grade, and `getHeaders` must support per-request token minting/refresh.
- Custom headers to the container: only `Authorization` and allowlisted `X-Amzn-Bedrock-AgentCore-Runtime-Custom-*` headers are forwardable (TS `RequestContext.headers`); arbitrary Next.js headers do not reach the agent — pass app data in the payload `metadata` instead.
- Route hardening the adapter docs should prescribe: authenticate the browser user before invoking (anyone who can POST `/api/agent` spends your Bedrock budget), rate-limit, cap payload size well under 100 MB, validate `messages` shape before forwarding.

## 8. Risks & traps (evidence-backed)

1. **TS/Python serialization divergence** (§3.3) — string quoting and `{data}` unwrapping differ; a naive `JSON.parse(data)` breaks on TS raw-text yields, a naive text passthrough breaks on Python quoted strings. Mitigated by §6.2 normalizer + fixtures from both SDKs.
2. **406 trap** — forgetting `accept: 'text/event-stream'` works against Python agents and fails against TS agents. Always send it.
3. **Session-id validation** — <33 chars ⇒ ValidationException; unstable ids ⇒ cold microVM + lost state per turn; over-sharing ids across users ⇒ cross-user state bleed inside one microVM. Derive per-conversation, server-side.
4. **Chunk ≠ event** — SDK/fetch byte chunks split SSE events arbitrarily (and split multi-byte UTF-8). Incremental decoder + buffered parser are mandatory; test with 1-byte chunk fixtures.
5. **Double-encoding** — agents that `json.dumps` before yielding (Python) or yield `{data: JSON.stringify(...)}` (TS) produce stringified JSON; normalizer should optionally attempt one extra JSON decode for string payloads that look like JSON objects (lenient mode), and docs must tell agent authors to yield raw objects.
6. **Silent event dropping in samples** — AWS samples yield only text deltas; tool calls/results never cross the wire, so `useChat` tool UI stays empty. The canonical response contract (§6.3) must define tool/reasoning/usage/finish events, and the README's reference entrypoints must yield them.
7. **Best-effort cancellation** (§4) — stop button stops the browser stream reliably, but the agent/model may keep running (and billing) until its next yield boundary. Document; do not promise hard cancellation.
8. **Timeout stacking** — AgentCore streaming 60 min > typical Next.js/Vercel function limits > model latency. The binding constraint is the Next.js platform; docs must cover `maxDuration` and note that long tool runs need the stream kept alive (heartbeats from `@fastify/sse` help; Python Starlette sends none by default — proxies may idle-timeout quiet streams; adapter may need its own keepalive on the UI-stream side).
9. **Retry hazards** — SDK auto-retries RetryableConflict etc. pre-stream (fine); retrying after partial UI output duplicates text. Adapter-level retries only before first emitted part, and only for retryable codes.
10. **Pre-1.0 TS SDK** — `bedrock-agentcore@0.6.0` may break between minors (its Strands integrations live under `experimental/`; known peer conflict: `@a2a-js/sdk >=1.0.0` vs Strands A2A's 0.3.x can `ERESOLVE`-fail installs that pull both). The adapter should depend only on `@aws-sdk/client-bedrock-agentcore` (stable v3 line) for its SDK transport — **not** on `bedrock-agentcore` — and treat the TS AgentCore SDK as agent-side only.
11. **Sessionful-agent history divergence** — if the agent appends turns to in-microVM state while the adapter also sends full `messages`, naive entrypoints double-append history. Reference entrypoints must pick one authority (§6.3) and dedupe by `messageId`.
12. **Payload size** — full-history dual-write grows quadratically over long chats; 100 MB cap is generous but Next.js request body limits and model context windows bite first. Offer history-window options in the contract hook.

## 9. Planner must decide

1. Canonical event vocabulary on the wire (response direction): adopt Strands TS event shapes verbatim, Strands Python dict shapes, or an adapter-owned neutral vocabulary with mappers from both? (R3 recommends adapter-owned neutral + normalizer, but this is a cross-research decision with R1/R2.)
2. Payload contract final shape: confirm dual-write `{version, messages, prompt, messageId, chatId, metadata}` as primary and `prompt-only` as legacy mode; define canonical `messages` part types (text, tool-call, tool-result, reasoning, file/image?) and how non-text parts degrade for `prompt`.
3. History authority: stateless (messages authoritative) as the documented default vs sessionful (microVM state authoritative) — and whether the adapter ships reference entrypoints (TS + Python) in-package, in examples, or docs-only.
4. Session-id derivation: exact algorithm (prefix/sanitize/pad/hash), whether `chatId` is required or a session id may be generated server-side and returned to the client (and via which UI-stream mechanism).
5. Abort semantics: silent close vs explicit abort finish/error part; whether to offer an opt-in `StopRuntimeSession` "hard stop" (with its state-loss warning).
6. Error surfacing: how much AgentCore error detail (ErrorType, status, container message) reaches the browser vs server logs only.
7. Retry policy: pre-first-byte retries for 409/429/500 — built-in, opt-in, or none (relying on SDK defaults)?
8. Non-streaming JSON responses: support as a first-class path (single-result mapping) or error telling the user to make the agent stream?
9. Keepalive strategy for quiet streams (adapter-emitted UI-stream pings vs none) given Python agents emit no heartbeats.
10. Whether v1 includes the OAuth/HTTP transport as production-supported or dev-only, and the `getHeaders` token-refresh API shape.
11. Package structure: single package with subpath exports (`/agentcore` transport, `/contract`, core) vs separate transport package — and peer-dependency policy for `@aws-sdk/client-bedrock-agentcore` (peer + optional, recommended, so fetch-only users don't install the AWS SDK).
12. Tool-call round-tripping: `useChat` client-side tools require the stream to pause for tool results and resume with a new request — confirm the payload contract's tool-result parts cover resume, since AgentCore has no in-stream client-tool channel on HTTP/SSE (each resume is a new invocation, possibly to a recycled microVM — another reason `messages` must be authoritative).

## Sources

- HTTP protocol contract: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-http-protocol-contract.html
- InvokeAgentRuntime API reference: https://docs.aws.amazon.com/bedrock-agentcore/latest/APIReference/API_InvokeAgentRuntime.html
- Quotas: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html
- Stream agent responses (Strands samples): https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/response-streaming.html
- TS SDK reference: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-typescript-sdk-reference.html
- AWS SDK JS v3 AbortController: https://aws.amazon.com/blogs/developer/abortcontroller-in-modular-aws-sdk-for-javascript/
- Installed sources read in scratch: `@aws-sdk/client-bedrock-agentcore@3.1194.0` (`InvokeAgentRuntimeCommand.d.ts`, `models_0.d.ts`, `BedrockAgentCoreClient.d.ts`), `@smithy/types` (`streaming-blob-payload-output-types.d.ts`, `http.d.ts:104`), `bedrock-agentcore@0.6.0` (`dist/src/runtime/types.d.ts`, `app.d.ts`, `app.js`), `@fastify/sse` (`types/index.d.ts`, `index.js` `formatSSEMessage`), Python wheel `bedrock_agentcore-1.30.0` (`runtime/app.py` `_handle_invocation`/`_convert_to_sse`).
- Local run evidence: TS `BedrockAgentCoreApp` on :18080 — `/ping` body, 406 without Accept, SSE bytes for string/object/`{data}`/`{event,data}` yields (§5).
