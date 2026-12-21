# SPEC — strands-ai-sdk-adapter v0.1.0

Lead Architect P1, planning swarm. Date: 2026-12-21.
Inputs: MANAGER-BRIEF.md; R1 (Vercel AI SDK), R2 (Strands TS SDK),
R3 (AgentCore Runtime), R4 (prior art + packaging), R5 (code quality,
ES-01…ES-40), plus direct inspection of the user's existing app at
`~/workspace/strands-nextjs-agentcore/` (package.json, app/api/chat/route.ts,
lib/wire.ts, agentcore/server.ts). Companion file: DECISIONS.md resolves
every "Planner must decide" item from R1–R5.

This spec is normative. Engineers implement exactly these signatures,
names, and behaviors. Where this spec and a research recommendation
disagree, this spec wins and DECISIONS.md records why.

**Revision (2026-12-21):** architect rulings folded in — RC-1…RC-17
from `ARCH-REVIEW-SPEC.md` applied; `ARCHITECTURE.md`
(ADR-001…ADR-031) binds. See §14 and `SPEC-REVISION-NOTES.md`.

---

## 1. Package identity

| Field | Value |
|---|---|
| Name | `strands-ai-sdk-adapter` (unscoped; verified free on npm 2026-12-21, R4 §3) |
| Version | `0.1.0` |
| License | MIT |
| Description | "Adapter between Strands Agents (Amazon Bedrock AgentCore) streams and the Vercel AI SDK UI message stream (useChat). Community project, not affiliated with AWS or Vercel." |
| Module format | ESM only (`"type": "module"`), `sideEffects: false` |
| Engines | `node >=22` |
| Keywords | strands, strands-agents, bedrock, agentcore, vercel, ai-sdk, usechat, ai, chat, streaming, nextjs, typescript |
| Runtime dependencies | **none** (`dependencies` absent) |

### 1.1 Peer dependencies (exact)

```jsonc
"peerDependencies": {
  "ai": "^6.0.0 || ^7.0.0",
  "@strands-agents/sdk": ">=1.0.0 <2.0.0",
  "@aws-sdk/client-bedrock-agentcore": "^3.0.0"
},
"peerDependenciesMeta": {
  "ai": { "optional": true },
  "@strands-agents/sdk": { "optional": true },
  "@aws-sdk/client-bedrock-agentcore": { "optional": true }
}
```

Rationale (deviation from R5 ES-17 / R4 blueprint, see DECISIONS D-R5-1):
the user's app runs `ai@^6.0.289` + `@ai-sdk/react@^3.0.292`
(verified in `~/workspace/strands-nextjs-agentcore/package.json`).
An `ai@^7`-only peer would make the package uninstallable in her app —
the exact "hacky install" outcome the brief forbids (R1 §11). R1 verified
the wire protocol and the chunk subset this adapter emits are identical
across v6 and v7. Therefore:

- The adapter emits **only the v6∩v7 chunk subset**. v7-only chunks
  (`custom`, `reasoning-file`, `reset-step`, `steering-message`,
  `tool-approval-response`, `text-end.citations`, `file.filename`) are
  never emitted in v1. Approvals are in scope (present since v6).
- Runtime emission uses a raw `ReadableStream<UIMessageChunk>` +
  `createUIMessageStreamResponse` (stable across v6/v7), **not**
  `createUIMessageStream` callbacks — this sidesteps the v6/v7
  `onFinish`/`onEnd` split entirely (R1 §10.3, §11 mitigation 2).
  Message-id injection and finish accumulation are implemented in the
  adapter (§7.3).
- Dev types compile against `ai@7.1.16`; CI typechecks the `ai-sdk` and
  `next` modules against **both** `ai@6.0.351` and `ai@7.1.16`
  (two typecheck jobs; oracle tests run on both majors, §11 AC-31).
  Code must only use `ai` types present in v6 (no v7-only type members
  in public signatures).
- `ai` is an *optional* peer so `./core`, `./strands`, and `./agentcore`
  consumers install without it; `./ai-sdk` and `./next` require it
  (documented; static import — a missing peer surfaces as a module
  resolution error naming `ai`, which is acceptable and standard).
- `@strands-agents/sdk` is types-only for `./strands-sdk` (R2 §13).
  Structural types in `./strands` are modelled on 1.29.0 wire shapes;
  contract tests run against 1.29.0 and 1.19.0 (the user's pinned range
  `^1.19.0`) — AC-32.
- `@aws-sdk/client-bedrock-agentcore` is used only by the SDK transport,
  loaded via dynamic `import()` on first invoke (§6.4) so `./agentcore`
  imports cleanly without it.
- No `@ag-ui/core` peer; AG-UI is out of v1 scope (DECISIONS D-R4-1/3).
- No `zod` peer; the core validates with hand-written guards (R4 §4.2).

### 1.2 Subpath exports

```jsonc
"exports": {
  ".":             { "types": "./dist/index.d.ts",             "import": "./dist/index.js" },
  "./core":        { "types": "./dist/core/index.d.ts",        "import": "./dist/core/index.js" },
  "./ai-sdk":      { "types": "./dist/ai-sdk/index.d.ts",      "import": "./dist/ai-sdk/index.js" },
  "./strands":     { "types": "./dist/strands/index.d.ts",     "import": "./dist/strands/index.js" },
  "./strands-sdk": { "types": "./dist/strands-sdk/index.d.ts", "import": "./dist/strands-sdk/index.js" },
  "./agentcore":   { "types": "./dist/agentcore/index.d.ts",   "import": "./dist/agentcore/index.js" },
  "./next":        { "types": "./dist/next/index.d.ts",        "import": "./dist/next/index.js" },
  "./testing":     { "types": "./dist/testing/index.d.ts",     "import": "./dist/testing/index.js" },
  "./package.json": "./package.json"
},
"files": [
  "dist",
  "!dist/.tsbuildinfo",
  "!dist/**/*.js.map",
  "src",
  "!src/**/*.test.ts",
  "!src/**/*.test-d.ts",
  "!src/**/fixtures/**",
  "!src/test-utils/**",
  "README.md",
  "LICENSE",
  "CHANGELOG.md"
]
```

`src` ships for declaration-map resolution, with tests, fixtures
(test data, never shipped — ADR-046.5), and internal test utilities
excluded by the exact `files` negations above (RC-17; no `prepack`
mutation of the tree). `dist/.tsbuildinfo` and `dist/**/*.js.map` are excluded
(ADR-051): declaration files ship with full TSDoc prose and
declaration maps so editor hover and go-to-definition resolve
into the shipped, commented `src`; JS maps are excluded
(per-file emit is readable; `src` is the source reference).
PK2 budgets (ADR-051): tarball ≤ 550 KB, unpacked ≤ 2.6 MB.
QA asserts the tarball file list against this array and
records tarball size (ES-35). `types` condition first in every entry
(R5 ES-35).

### 1.3 Build and tsconfig (adopt R5 §1 verbatim)

- Compiler: TypeScript 7.1.2 via the two-alias setup
  (`@typescript/native: npm:typescript@^7.1.2`,
  `typescript: npm:@typescript/typescript6@^6.0.2`) — R5 §1.2.
- Build: **per-file `tsc` emit** (`tsc -b tsconfig.build.json --force`
  with `tsBuildInfoFile: "./dist/.tsbuildinfo"` and a post-build
  `dist/index.d.ts` assertion — ADR-046.4 build freshness), not a
  bundler (R5 §7.2 reconciliation; deviation from R4's tsdown recorded
  in DECISIONS D-R4-9). Revisit trigger: entrypoint count grows beyond
  ~12 or a bundling need appears. `removeComments: true` in the build
  config; a post-build pass strips JS comments and `.js.map`
  files only — declaration files ship with full TSDoc prose and
  declaration maps (ADR-051), so IDE hover shows the prose and
  go-to-definition resolves into the shipped, commented `src`;
  TypeDoc is generated from `src`).
- tsconfigs: solution root + `tsconfig.build.json` + `tsconfig.test.json`
  exactly as R5 §1.5. Flags per R5 §1.3 table (all listed flags `true`,
  incl. `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`, `isolatedDeclarations` (build only),
  `erasableSyntaxOnly`). `module`/`moduleResolution: NodeNext`,
  `target: ES2022`, `lib: [ES2022, DOM, DOM.Iterable]`, `types: []`
  (test config adds `types: ["node"]`), `rootDir: "src"`,
  `declaration` + `declarationMap` + `sourceMap` true.
- Lint/format: ESLint 10.17 flat + typescript-eslint 8.76
  `strictTypeChecked` + `stylisticTypeChecked` + Prettier 3.10.3,
  rules per R5 §2.2 (incl. `max-lines: 300`, boundaries, `.then` ban
  with allowlist file `src/core/promise-interop.ts` created empty-but-
  present with the policy comment, DECISIONS D-R5-10).
- Scripts: the verify contract per ADR-046.1 (`verify` chains
  format:check, lint, build, check:libcheck, typecheck, test,
  test:types, test:coverage, check:warnings, check:api,
  check:package, check:docs, test:smoke, check:examples; root
  typecheck excludes `examples/`, which `check:examples` installs
  and typechecks; `test:e2e` remains a separate required gate).
  `check:libcheck` is the ADR-046.3 diagnostics-filtered check over
  `dist`; `check:docs` is TypeDoc with warnings-as-errors and
  `excludeInternal`. A fresh clone + `npm ci` + `npm run verify`
  must exit 0 (`npm run clean-verify` scripts the proof).
  Changesets 3.2.0 for versioning (ES-39).
- `publishConfig: { "access": "public", "provenance": true }` is
  declared for future publishing; **no publish or name-placeholder
  publish happens in this project** (local tarball delivery per brief;
  DECISIONS D-R4-6).

---

## 2. Layered architecture (ports and adapters)

Adopt R5 §3.1 layout and dependency rules without change:

```text
src/
  core/            # canonical contract layer — ZERO runtime dependencies
    events.ts            # CanonicalEvent union + guards + version const
    messages.ts          # CanonicalMessage + parts + JsonValue
    ports.ts             # CanonicalEventSource / CanonicalEventSink
    errors.ts            # AdapterError hierarchy + serialization
    warnings.ts          # AdapterWarning codes
    abort.ts             # composeSignals, onAbort, isCausedByAbort
    bridge.ts            # toReadableStream / fromReadableStream (pull-based)
    accumulate.ts        # canonical events -> CanonicalMessage[] history form (pure; redaction, §3.6)
    transforms.ts        # CanonicalEventTransform, mapEvents, compose
    observers.ts         # StreamObservers + safe invocation
    json.ts              # toJsonValue sanitizer + isJsonValue guard
    translator/          # pure transition core, split per concern
      state.ts           # TranslatorState + initial state factory
      text-tracker.ts    # text/reasoning block pairing
      tool-tracker.ts    # tool-call lifecycle + partial-JSON accumulation
      step-tracker.ts    # step/run lifecycle + terminal handling
      transition.ts      # transition(state, event, options)
      driver.ts          # async-generator driver over transition()
    index.ts
  strands/         # Strands TS inbound dialect (structural, no SDK import)
    types.ts             # structural wire types (events, blocks, messages)
    guards.ts            # isStrandsStreamEvent etc. over unknown
    events.ts            # Strands events -> canonical (state machine input)
    messages.ts          # canonical <-> Strands MessageData conversion
    stop-reason.ts       # StopReason -> CanonicalFinishReason normalizer
    source.ts            # strandsEventSource(), strandsAgentSource()
    index.ts
  agentcore/       # AgentCore wire dialect
    transport.ts         # AgentCoreTransport port + invoke types
    sdk-transport.ts     # InvokeAgentRuntime transport (dynamic AWS import)
    http-transport.ts    # fetch transport (localhost + JWT runtimes)
    sse.ts               # incremental SSE parser (pure, 100% branch)
    normalize.ts         # envelope normalizer (TS envelopes + legacy wire)
    legacy-wire.ts       # legacy WireEvent dialect mapper (§6.5)
    payload.ts           # payload v1 builder + session-id derivation
    source.ts            # agentCoreSource()
    index.ts
  ai-sdk/          # AI SDK dialects (imports `ai` types + response helper)
    messages-in.ts       # UIMessage[] -> CanonicalMessage[]
    messages-out.ts      # CanonicalMessage[] -> UIMessage[]
    chunks.ts            # canonical events -> UIMessageChunk (translator)
    chunk-builders.ts    # per-variant chunk builders (exactOptional-safe)
    request.ts           # parseChatRequest + classifyTurn
    metadata.ts          # providerMetadata stash/restore (reasoning fidelity)
    index.ts
  next/            # handler shell (web-standard only, no `next` import)
    route-handler.ts     # createRouteHandler, createChatStream
    index.ts
  strands-sdk/     # optional-peer helpers typed against @strands-agents/sdk
    index.ts             # agentSource(agent), toStrandsSdkMessages()
  testing/         # shipped consumer test utilities
    index.ts             # fake sources, collect helpers, mock transport
  test-utils/      # internal only; excluded from build + coverage
  index.ts         # root barrel: re-exports + compositions, no logic
```

Dependency rules (enforced by `boundaries`, ES-14): `core` → `core`
only. `strands`, `agentcore`, `ai-sdk` → `core` + own folder.
`strands-sdk` → `core` + `strands` + SDK types. `next` → `core` +
`ai-sdk` + `agentcore` + `strands` (composition shell). `testing` →
`core` + `ai-sdk` types. Dialects never import each other; cross-dialect
compositions live only in `next/` and the root barrel.

File-size discipline: ES-13 limits apply; the translator is split into
trackers precisely so no file approaches 300 lines.

### 2.1 Ports (exact)

```ts
// src/core/ports.ts
export interface CanonicalEventSource {
  run(input: CanonicalRunInput, context: RunContext): AsyncIterable<CanonicalEvent>;
}

export interface CanonicalEventSink {
  consume(
    events: AsyncIterable<CanonicalEvent>,
    context: RunContext,
  ): Promise<RunOutcome>;
}

export type CanonicalRunInput = {
  readonly messages: readonly CanonicalMessage[];
  readonly systemPrompt?: string | undefined;
  readonly turn: TurnClassification;
  readonly chatId?: string | undefined;
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
};

export type RunContext = {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly generateId: () => string;
  /** The inbound HTTP request, when the run originates from one (§7.3).
   *  Sources derive server-side identity from it (ADR-026); it is never
   *  serialized into payloads. */
  readonly request?: Request | undefined;
};

export type RunOutcome = {
  readonly status: "completed" | "error" | "aborted";
  readonly finishReason?: CanonicalFinishReason | undefined;
  readonly usage?: TokenUsage | undefined;
  /** The run's accumulated messages in canonical history form (§4.3),
   *  set by `accumulateMessage`. A sequence, not one assistant message:
   *  tool results live in following `tool` messages (ADR-030, R-INT-07). */
  readonly messages?: readonly CanonicalMessage[] | undefined;
  readonly error?: SerializedAdapterError | undefined;
};

/** Options for the Strands dialect seam (ADR-037). Mirrors the dialect
 *  options plus run-identity forwarding; the host re-stamps
 *  `runId`/`sequence` on emitted events regardless. */
export type StrandsDialectOptions = {
  readonly documents?: Readonly<Record<number, DocumentRegistryEntry>> | undefined;
  readonly maxToolInputBytes?: number | undefined;
  readonly showStructuredOutputTool?: boolean | undefined;  // default false
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  readonly runId?: string | undefined;
  readonly messageId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
};

/** The Strands dialect seam port (ADR-037): the core-owned contract
 *  between the AgentCore envelope normalizer (consumer) and the Strands
 *  dialect (implementer), so neither edge imports the other (FF-1). */
export interface StrandsDialectPort {
  isEvent(value: unknown): boolean;
  translate(
    events: AsyncIterable<unknown>,
    options?: StrandsDialectOptions,
  ): AsyncGenerator<CanonicalEvent, RunOutcome>;
}
```

`RunOutcome.messages` (plural) is the ratified shape (R-INT-07,
Q-E2-1): ADR-030's accumulation returns the canonical-history
sequence `{ messages, outcome }`, which a singular `message` cannot
hold. There is no `RunOutcome.message`.

`interface` is used for the port contracts (`CanonicalEventSource`,
`CanonicalEventSink`, `StrandsDialectPort`, `AgentCoreTransport`) and
`CanonicalEventBase` only; everything else is `type`
(DECISIONS D-R5-4; lint rule configured with these named exceptions).

`TurnClassification` lives in core (it is dialect-neutral):

```ts
export type TurnClassification =
  | { readonly kind: "submit" }
  | { readonly kind: "regenerate"; readonly messageId?: string | undefined }
  | { readonly kind: "tool-continuation"; readonly toolCallIds: readonly string[] }
  | { readonly kind: "approval-continuation"; readonly approvalIds: readonly string[] }
  | { readonly kind: "interrupt-resume"; readonly interruptIds: readonly string[] };
```

---

## 3. Canonical contract layer

### 3.1 JSON values

```ts
// src/core/messages.ts (JsonValue also re-exported from events)
export type JsonValue =
  | string | number | boolean | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
```

Every canonical payload field is `JsonValue` (or a struct of JsonValues).
Canonical events and messages are **JSON-serializable by construction**:
no `undefined` in required positions, no functions, no class instances,
no `Uint8Array` (binary is base64 `string`), no `Date`. Serializing a
canonical event with `JSON.stringify` and parsing it back yields a
deep-equal value (property-tested, AC-14). Optional fields are *absent*
when unset (never present-as-`undefined` in emitted objects;
`exactOptionalPropertyTypes` + chunk-builder discipline, R5 §1.3).

Sanitization (`toJsonValue`, §10.2) happens at dialect edges only.
Coerce mode converts `bigint` → string, `Date` → ISO string,
`Map` → object, `Set` → array, `undefined`/function/symbol object
fields → dropped; **every conversion warns `json-lossy-conversion`**
(§3.5). Circular structures are never stringified (architect
modification of D-R1-15): sanitizing a tool input/output that contains
a cycle takes the tool-error path (`tool-input-error` /
`tool-output-error` with `ToolInputParseError` serialization);
sanitizing non-tool data (e.g. message metadata) drops the cyclic
field with `json-lossy-conversion`. Strict mode throws
`ProtocolViolationError` on any non-JSON value.

### 3.2 Canonical messages

```ts
export type CanonicalRole = "system" | "user" | "assistant" | "tool";

export type CanonicalMessage = {
  readonly id?: string | undefined;
  readonly role: CanonicalRole;
  readonly parts: readonly CanonicalPart[];
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
};

export type CanonicalPart =
  | CanonicalTextPart
  | CanonicalReasoningPart
  | CanonicalToolCallPart
  | CanonicalToolResultPart
  | CanonicalFilePart
  | CanonicalSourcePart
  | CanonicalDataPart
  | CanonicalStepStartPart;

export type CanonicalTextPart = {
  readonly type: "text";
  readonly text: string;
  readonly citations?: readonly CanonicalCitation[] | undefined;
};

export type CanonicalReasoningPart = {
  readonly type: "reasoning";
  readonly text: string;
  readonly signature?: string | undefined;
  /** Base64-encoded redacted reasoning content (Bedrock redactedContent). */
  readonly redactedContent?: string | undefined;
  readonly providerData?: ReasoningProviderData | undefined;
};

export type ReasoningProviderData = {
  readonly provider: string;
  readonly modelId: string;
  readonly data: JsonValue;
};

export type CanonicalToolCallPart = {
  readonly type: "tool-call";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: JsonValue;
  readonly reasoningSignature?: string | undefined;
  readonly providerExecuted?: boolean | undefined;
  readonly approval?: ToolApprovalState | undefined;
};

export type ToolApprovalState = {
  readonly approvalId: string;
  readonly status: "requested" | "approved" | "denied";
  readonly reason?: string | undefined;
  readonly interruptId?: string | undefined;
};

export type CanonicalToolResultPart = {
  readonly type: "tool-result";
  readonly toolCallId: string;
  readonly toolName?: string | undefined;
  readonly status: "success" | "error" | "denied";
  readonly content: readonly CanonicalToolResultContent[];
  readonly errorText?: string | undefined;
};

export type CanonicalToolResultContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "json"; readonly value: JsonValue }
  | { readonly type: "file"; readonly file: CanonicalFile };

export type CanonicalFileLocation = {
  readonly kind: "s3";
  readonly bucket: string;
  readonly key: string;
  readonly region?: string | undefined;
};

export type CanonicalFile = {
  readonly mediaType: string;
  readonly url?: string | undefined;
  /** Base64-encoded bytes. Mutually exclusive with url in practice. */
  readonly data?: string | undefined;
  readonly filename?: string | undefined;
  /** Out-of-band storage location (S3, ADR-034). A location-only file
   *  has neither `url` nor `data`; the location is its durable
   *  identity and round-trips losslessly (§4.6, §5.6). */
  readonly location?: CanonicalFileLocation | undefined;
};

export type CanonicalFilePart = {
  readonly type: "file";
  readonly file: CanonicalFile;
};

export type CanonicalSource =
  | { readonly kind: "url"; readonly url: string; readonly title?: string | undefined }
  | {
      readonly kind: "document";
      readonly title: string;
      readonly mediaType: string;
      readonly filename?: string | undefined;
      readonly url?: string | undefined;
    };

export type CanonicalSourcePart = {
  readonly type: "source";
  readonly sourceId: string;
  readonly source: CanonicalSource;
};

export type CanonicalCitation = {
  readonly sourceId: string;
  readonly title?: string | undefined;
  readonly location: CanonicalCitationLocation;
  readonly citedText?: readonly string[] | undefined;
};

export type CanonicalCitationLocation =
  | { readonly kind: "web"; readonly url: string; readonly domain?: string | undefined }
  | {
      readonly kind: "document";
      readonly documentIndex: number;
      readonly start?: number | undefined;
      readonly end?: number | undefined;
    }
  | { readonly kind: "search-result"; readonly searchResultIndex: number };

export type CanonicalDataPart = {
  readonly type: "data";
  /** Dash-form name, e.g. "strands-usage". Maps to AI SDK data-* parts (§3.2 rules). */
  readonly name: string;
  readonly data: JsonValue;
  readonly id?: string | undefined;
};

export type CanonicalStepStartPart = { readonly type: "step-start" };
```

Rules:

- A `tool` role message contains only `tool-result` parts. An assistant
  message contains `text`/`reasoning`/`tool-call`/`source`/`file`/
  `data`/`step-start` parts. A user message contains `text`/`file`/
  `data` parts (and, in canonical form before Strands conversion,
  never `tool-call`).
- `step-start` parts are preserved through conversions so multi-step
  assistant turns round-trip (R1 §7.2 step reconstruction).
- Message `id` is preserved end-to-end (UI id ↔ canonical id ↔ Strands
  `trackingId` when present, §4.4).
- **Data names are dash form** (ADR-025): a canonical data `name` is
  exactly the suffix after `data-` in the AI SDK part/chunk type
  (`strands-usage` ↔ `data-strands-usage`). Valid names match
  `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`. An invalid name is sanitized by
  replacing each invalid character with `-` (collapsing repeats) and
  warned `data-name-invalid`; a name empty after sanitization drops
  the event/part with the same warning. No dot→dash conversion exists
  anywhere (it caused round-trip name drift). Names beginning
  `strands-` are reserved for the adapter; the registered reserved
  names are `strands-usage`, `strands-lifecycle`,
  `strands-tool-progress`, `strands-structured-output`,
  `strands-citation`, `strands-redaction`, `strands-interrupt`,
  `strands-interrupt-response`, `strands-file-location`,
  `strands-checkpoint`, `strands-response`. `strands-checkpoint`
  carries the Strands durable-execution resume token (ADR-035,
  §5.3); it is a persistent data part, never transient. A custom source/transform emitting an
  unregistered `strands-*` name is forwarded with a
  `data-name-reserved` warning.

### 3.3 Canonical stream events

`CANONICAL_PROTOCOL_VERSION = "1"` (exported const). Discriminator:
kebab-case string-literal `type`. Base fields written once (R5-B §4.2):

```ts
export interface CanonicalEventBase {
  readonly runId: string;
  /** Monotonic per-run sequence, assigned by the emitting dialect;
   *  re-stamped gapless by the pipeline after transforms (§3.4). */
  readonly sequence: number;
  readonly traceId?: string | undefined;
}

export type CanonicalEvent =
  | RunStartedEvent | RunFinishedEvent | RunErrorEvent | RunAbortedEvent
  | StepStartedEvent | StepFinishedEvent
  | TextStartEvent | TextDeltaEvent | TextEndEvent
  | ReasoningStartEvent | ReasoningDeltaEvent | ReasoningEndEvent
  | ToolInputStartEvent | ToolInputDeltaEvent
  | ToolInputAvailableEvent | ToolInputErrorEvent
  | ToolOutputAvailableEvent | ToolOutputErrorEvent | ToolOutputDeniedEvent
  | ToolApprovalRequestedEvent | ToolApprovalRespondedEvent
  | ToolProgressEvent
  | SourceEvent | FileEvent
  | InterruptRequestedEvent
  | DataEvent | RawEvent;

export type RunStartedEvent = CanonicalEventBase & {
  readonly type: "run-started";
  readonly protocolVersion: typeof CANONICAL_PROTOCOL_VERSION;
  readonly threadId?: string | undefined;
  readonly messageId?: string | undefined;
};

export type RunFinishedEvent = CanonicalEventBase & {
  readonly type: "run-finished";
  readonly finishReason: CanonicalFinishReason;
  readonly usage?: TokenUsage | undefined;
};

export type RunErrorEvent = CanonicalEventBase & {
  readonly type: "run-error";
  readonly error: SerializedAdapterError;
  readonly usage?: TokenUsage | undefined;
};

export type RunAbortedEvent = CanonicalEventBase & {
  readonly type: "run-aborted";
  readonly reason?: string | undefined;
  readonly usage?: TokenUsage | undefined;
};

export type CanonicalFinishReason =
  | "stop" | "length" | "content-filter" | "tool-calls"
  | "error" | "interrupted" | "other" | (string & {});

export type TokenUsage = {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly totalTokens?: number | undefined;
  readonly cacheReadInputTokens?: number | undefined;
  readonly cacheWriteInputTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
};

export type StepStartedEvent = CanonicalEventBase & {
  readonly type: "step-started";
  readonly stepId: string;
  /** 1-based model-call attempt within the step cycle; >1 = retry. */
  readonly attempt?: number | undefined;
};

export type StepFinishedEvent = CanonicalEventBase & {
  readonly type: "step-finished";
  readonly stepId: string;
  readonly finishReason?: CanonicalFinishReason | undefined;
  readonly usage?: TokenUsage | undefined;
};

export type TextStartEvent = CanonicalEventBase & {
  readonly type: "text-start";
  readonly blockId: string;
};
export type TextDeltaEvent = CanonicalEventBase & {
  readonly type: "text-delta";
  readonly blockId: string;
  readonly delta: string;
};
export type TextEndEvent = CanonicalEventBase & {
  readonly type: "text-end";
  readonly blockId: string;
  readonly citations?: readonly CanonicalCitation[] | undefined;
};

export type ReasoningStartEvent = CanonicalEventBase & {
  readonly type: "reasoning-start";
  readonly blockId: string;
};
export type ReasoningDeltaEvent = CanonicalEventBase & {
  readonly type: "reasoning-delta";
  readonly blockId: string;
  readonly delta: string;
};
export type ReasoningEndEvent = CanonicalEventBase & {
  readonly type: "reasoning-end";
  readonly blockId: string;
  readonly signature?: string | undefined;
  readonly redactedContent?: string | undefined;
  readonly providerData?: ReasoningProviderData | undefined;
};

export type ToolInputStartEvent = CanonicalEventBase & {
  readonly type: "tool-input-start";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly reasoningSignature?: string | undefined;
  /** Same semantics as on `ToolInputAvailableEvent` (RC-3): sources
   *  that execute the tool set `true` (the Strands dialect does, at
   *  start). The `tool-input-start` chunk needs the value before the
   *  available event exists, so the field lives on both events. */
  readonly providerExecuted?: boolean | undefined;
};
export type ToolInputDeltaEvent = CanonicalEventBase & {
  readonly type: "tool-input-delta";
  readonly toolCallId: string;
  readonly inputTextDelta: string;
};
export type ToolInputAvailableEvent = CanonicalEventBase & {
  readonly type: "tool-input-available";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: JsonValue;
  readonly reasoningSignature?: string | undefined;
  /** True when the emitting source executes this tool itself (the
   *  Strands dialect always sets `true`). Drives the chunk-layer
   *  `providerExecuted` rule (§5.6, ADR-009). */
  readonly providerExecuted?: boolean | undefined;
};
export type ToolInputErrorEvent = CanonicalEventBase & {
  readonly type: "tool-input-error";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly inputText: string;
  readonly error: SerializedAdapterError;
};
export type ToolOutputAvailableEvent = CanonicalEventBase & {
  readonly type: "tool-output-available";
  readonly toolCallId: string;
  readonly content: readonly CanonicalToolResultContent[];
  readonly preliminary?: boolean | undefined;
  /** Tool name when the source knows it; used only by the
   *  output-without-input repair (§5.5, RC-15). */
  readonly toolName?: string | undefined;
};
export type ToolOutputErrorEvent = CanonicalEventBase & {
  readonly type: "tool-output-error";
  readonly toolCallId: string;
  readonly errorText: string;
};
export type ToolOutputDeniedEvent = CanonicalEventBase & {
  readonly type: "tool-output-denied";
  readonly toolCallId: string;
  readonly reason?: string | undefined;
};

export type ToolApprovalRequestedEvent = CanonicalEventBase & {
  readonly type: "tool-approval-requested";
  readonly approvalId: string;
  readonly toolCallId?: string | undefined;
  readonly interruptId?: string | undefined;
  readonly name?: string | undefined;
  readonly reason?: JsonValue | undefined;
  readonly input?: JsonValue | undefined;
};
export type ToolApprovalRespondedEvent = CanonicalEventBase & {
  readonly type: "tool-approval-responded";
  readonly approvalId: string;
  readonly toolCallId?: string | undefined;
  readonly approved: boolean;
  readonly reason?: string | undefined;
};

export type ToolProgressEvent = CanonicalEventBase & {
  readonly type: "tool-progress";
  /** Absent when progress cannot be attributed to one call (§5.4). */
  readonly toolCallId?: string | undefined;
  readonly data: JsonValue;
};

export type SourceEvent = CanonicalEventBase & {
  readonly type: "source";
  readonly sourceId: string;
  readonly source: CanonicalSource;
};
export type FileEvent = CanonicalEventBase & {
  readonly type: "file";
  readonly file: CanonicalFile;
};

export type InterruptRequestedEvent = CanonicalEventBase & {
  readonly type: "interrupt-requested";
  readonly interruptId: string;
  readonly name: string;
  readonly reason?: JsonValue | undefined;
  readonly source?: string | undefined;
};

export type DataEvent = CanonicalEventBase & {
  readonly type: "data";
  readonly name: string;
  readonly data: JsonValue;
  readonly id?: string | undefined;
  readonly transient?: boolean | undefined;
};

export type RawEvent = CanonicalEventBase & {
  readonly type: "raw";
  readonly dialect: string;
  readonly payload: unknown;
};
```

`RawEvent.payload` is the single non-JSON-guaranteed field (unrecognized
upstream payloads; dropped by the AI SDK outbound dialect by default,
§5.6). All other variants are JSON-serializable.

Also exported: `CanonicalEventType`, `CanonicalEventOf<T>`,
`CanonicalEventByType`, `isCanonicalEvent(value: unknown): value is
CanonicalEvent` (structural guard used by the AgentCore normalizer;
requires the base fields `runId: string` and `sequence: number`
**plus** the variant's required fields — a bare `type` match is never
sufficient, §6.5),
`assertNever(value: never, context: string): never`.

### 3.4 Invariants

1. **Sequencing.** Dialects assign **real monotonic sequences at
   emission** (per-source counter from 0; RC-16) — transforms may
   legitimately order and correlate by `sequence` and never observe
   placeholder zeros. Pre-transform sequences are monotonic but may
   gap (dropped/repaired events). The pipeline (`createChatStream`,
   §7.2) re-stamps `sequence` gaplessly from 0 per run **after**
   transforms, so downstream consumers always see a gapless cursor.
   `runId` is minted once per run (`generateId()`), `threadId` = chat
   id when known.
2. **Framing.** A well-formed canonical stream is:
   `run-started` → (`step-started` … `step-finished`)+ → exactly one
   terminal event (`run-finished` | `run-error` | `run-aborted`).
   Events after a terminal event are dropped with a warning
   (`event-after-terminal`); first terminal wins (R5-B §5.3).
3. **Block pairing.** `text-delta`/`text-end` require an open
   `text-start` with the same `blockId`; same for reasoning. Ids are
   unique per run (dialects mint `${kind}-${n}` counters or upstream
   ids). The translator engine repairs violations per §5.5 rather than
   emitting them. A start whose id collides with an already-open
   block (including a `generateId()` collision) is repaired by
   suffixing the new block's chunk id (`-2`, `-3`, …) with an
   `id-collision` warning (§5.5).
4. **Tool pairing.** `tool-input-delta` requires `tool-input-start`;
   `tool-output-*` require a prior `tool-input-available` (or
   `tool-input-error` suppresses output) — with one repair: an output
   arriving without any prior input synthesizes a `tool-input-start`
   only, never an input (§5.5, RC-15). Terminal tool events
   (`tool-output-available` non-preliminary, `tool-output-error`,
   `tool-output-denied`, `tool-input-error`) occur at most once per
   `toolCallId`; a second terminal for the same call is dropped with
   `event-after-terminal`.
5. **Immutability.** Events are facts; no stage mutates an event object
   (tests assert input non-mutation, ES-18). State lives in tracker
   values, never on shared instances; every run gets fresh state via
   factory (ES-19).
6. **Versioning.** Minor: new variants, new optional fields, new `data`
   names. Major: removing/renaming variants or fields, changing field
   meaning or ordering guarantees (R5-B §4.4). `type` strings are the
   serialized wire format and follow the same policy.

### 3.5 Warnings

```ts
export type AdapterWarningCode =
  | "duplicate-block-start"
  | "block-not-open"
  | "delta-without-start"
  | "event-after-terminal"
  | "unknown-event"
  | "unknown-envelope"
  | "double-encoded-payload"
  | "non-streaming-response"
  | "assembled-text-mismatch"
  | "tool-input-reconciled"
  | "tool-input-truncated"
  | "tool-input-unparseable"
  | "incomplete-tool-call-dropped"
  | "history-repaired"
  | "unsupported-media-dropped"
  | "unsupported-part-dropped"
  | "citation-document-unresolved"
  | "unattributed-tool-progress"
  | "id-collision"
  | "data-name-invalid"
  | "data-name-reserved"
  | "json-lossy-conversion"
  | "output-redacted"
  | "input-redacted"
  | "source-deduped"
  | "model-retry-restream"
  | "text-truncated"
  | "system-prompt-overridden"
  | "step-id-mismatch"
  | "repair-synthesized-start"
  | "event-restamped";

export type AdapterWarning = {
  readonly code: AdapterWarningCode;
  readonly message: string;
  readonly eventType?: string | undefined;
};
```

Warnings go to `observers.onWarning` and `TransformContext.warn`.
They are never thrown and never reach the browser. The registry holds
**31 codes** and is public API (RC-7; amended from 25 to 27 codes by
ADR-029, to 30 by ADR-046, and to 31 by ADR-048). The tracked snapshot
`etc/warning-codes.json` is the mechanical mirror of this table; the
`check:warnings` gate compares the code registry against the snapshot and
asserts every code has at least one emit site. Changing the registry
requires updating this table, the snapshot (`npm run warnings:update`),
and a changeset in the same change. Every warning named anywhere
in this SPEC or the TEST-PLAN exists in `AdapterWarningCode`
(fitness function FF-10 greps for this). New-code meanings:
`system-prompt-overridden` — a server-authored system prompt replaced
client-supplied system messages; `step-id-mismatch` — a `step-finished`
event named a step other than the open step; `repair-synthesized-start`
— a block start was synthesized to repair a stream that emitted content
without a start; `event-restamped` — a canonical event arrived with a
foreign `runId` or a non-advancing `sequence` and was restamped onto
the run's cursor (§5.5). By-design re-stamping (the AgentCore
normalizer's passthrough adoption, §6.5, and post-transform
`restampSequences`) does not warn. Meanings: `block-not-open`
— an end/output referenced a block or tool call that is not open
(after repair attempts); `text-truncated` — a text/reasoning block
was force-closed by an abnormal terminal (error/abort) mid-block;
`tool-input-reconciled` — authoritative tool input replaced the
locally parsed input (§5.4); `tool-input-truncated` — tool-input
fragments dropped after the size cap (§5.4); `tool-input-unparseable` — streamed tool-input
fragments could not be parsed as JSON; when an authoritative
input exists it is forwarded, otherwise a tool-input error is
emitted (§5.4); `source-deduped` — a
duplicate `sourceId` was dropped (§5.6); `input-redacted` — upstream
input redaction (`modelRedactionEvent.inputRedaction`) was applied to
input content; history-side concern, no stream content changed
(§5.3, ADR-029); `model-retry-restream` — a model-call retry
re-streamed after the failed attempt had already emitted content; the
draft content is retained and the retry's content concatenates (no
retraction under the v6∩v7 subset) (§5.2, ADR-029).

### 3.6 Message accumulation

`accumulateMessage` (§10.2) folds a canonical event stream into the
final message sequence in canonical history form (§4.3) +
`RunOutcome` (pure; used by `onFinish` and persistence; ADR-030).
Rules beyond the obvious part assembly:

- **Splitting rule (normative, mirrors §4.3):** accumulation folds
  parts in stream order into a current assistant segment. A pending
  tool message collects `tool-result` parts. Flush the pending tool
  message (emit it after the current segment, start a fresh segment)
  when a non-`tool-result` part arrives and every tool call in the
  current segment has a result, or at `step-finished` / run
  terminal. Results are ordered by their calls' order in the
  segment. Calls still unpaired at terminal stay in their segment
  (honest frontier state; §4.3 frontier rules govern re-entry).
  `run-started.messageId` goes on the first assistant segment only;
  later segments carry no `id`. `step-start` parts stay in the
  segment where they occurred. Redaction (below) is unchanged and
  applies within segments.

- **Redaction applies here** (ADR-024, RC-5): a `data` event named
  `strands-redaction` whose payload carries `replaceContent: string`
  replaces the text of the text block open at that point (or, if none
  is open, the most recent text block in the current step) in the
  accumulated message sequence. The streamed deltas are unchanged
  (they cannot be retracted under the v6∩v7 subset, L-8), but the
  final message sequence delivered to `onFinish`/persistence never
  retains redacted content.
- Tool parts assemble from `tool-input-available` + terminal output
  events: accumulation assembles canonical content **directly from
  the canonical events** — descriptors appear only at the §5.6/§4.2
  UI boundary and are never "inverted" during accumulation (F2.3).
  The accumulated tool-call part carries `providerExecuted` from the
  `tool-input-available` event, else from the `tool-input-start`
  event when no available event exists (completes RC-3 through
  persistence). An output-without-input repair (§5.5) accumulates as
  a tool-call part with `input: {}` **only in the accumulated
  assistant segment** — the wire repair never synthesizes input, but
  the persisted sequence must merge (§4.2) to a valid `UIMessage`
  (documented);
  that part's `toolName` source is `event.toolName ?? "unknown"`
  (mirroring §5.5), and its `providerExecuted` stays unset (no
  input event exists to carry it from).
- `raw` events are skipped; `data` events become `data` parts unless
  `transient: true`.

---

## 4. Message translation (both directions)

All message converters are pure functions. None of them calls
`convertToModelMessages` (DECISIONS D-R1-10): conversion is direct,
mirroring its edge-case behavior (R1 §7.2), because delegating would
require a `ToolSet` and bake AI-SDK model semantics into the canonical
layer. `convertToModelMessages` output is used in tests as an oracle
where shapes overlap (AC-15).

### 4.1 `UIMessage[] → CanonicalMessage[]` (`src/ai-sdk/messages-in.ts`)

```ts
export type UiToCanonicalOptions = {
  /** Map a UI data part to canonical parts; default: preserve as data part. */
  readonly convertDataPart?: (part: UiDataPartLike) => readonly CanonicalPart[] | undefined;
  readonly onWarning?: (warning: AdapterWarning) => void;
};

export function uiMessagesToCanonical(
  messages: readonly UIMessage[],
  options?: UiToCanonicalOptions,
): CanonicalMessage[];
```

Mapping (per part; exhaustive switch over `part.type`):

| UI part | Canonical |
|---|---|
| `text` | `text` (verbatim; never trimmed; empty text parts dropped) |
| `reasoning` | `reasoning` + signature/redacted/providerData restored from `providerMetadata["strands-ai-sdk-adapter"]` (§4.5) |
| `tool-{name}` / `dynamic-tool`, state `output-available` | `tool-call` + `tool-result` (success) in a following `tool` message (§4.3 splitting) |
| tool part, state `output-error` | `tool-call` + `tool-result` (error, `errorText`) |
| tool part, state `output-denied` | `tool-call` (approval denied) + `tool-result` (denied) |
| tool part, state `approval-responded` | `tool-call` with `approval.status` approved/denied; no result yet |
| tool part, state `approval-requested` | `tool-call` with `approval.status: "requested"` |
| tool part, state `input-available` / `input-streaming` | `tool-call` with `input` = part input if present, else parsed `rawInput` best-effort, else `{}`; incomplete-call policy §4.3 |
| `source-url` / `source-document` | `source` part |
| `file` | `file` part (data URL → `data` base64 + mediaType split; http(s) URL → `url`) |
| `data-{name}` | `data` part (name = suffix), or `convertDataPart` result |
| `step-start` | `step-start` part |
| v7-only parts (`custom`, `reasoning-file`, `steering-message`) | dropped with `unsupported-part-dropped` warning (v6 peer floor) |

Tool output → canonical content inverts the §5.6 descriptor mapping
exactly (RC-2, ADR-023): string → `[{type:"text", text}]`; an array
whose every element is a descriptor → one content item per
descriptor (file descriptors become `{type:"file",
file:{mediaType,url,data,filename}}`, carrying whatever of
`url`/`data`/`filename` the descriptor carries, verbatim — F2.3);
`[]` → `[]`; any other JSON value → `[{type:"json", value}]`;
`undefined` → `[]`. Descriptor recognition is **exact-key** (F2.2):
text — keys exactly `{type,text}` with `text: string`; json — keys
exactly `{type,value}`; file — keys `{type,mediaType}` plus any
subset of `{url,data,filename}`, all string-typed, no other keys.
Anything else is a JSON value, not a descriptor. This makes the
§5.6 collision wrap round-trip exactly: a one-element descriptor
array `[{type:"json",value}]` reconstructs to
`[{type:"json",value}]` content (F2.1). A single JSON **string**
value also wraps in descriptor form outbound (§5.6): a bare string
re-reads as a text item, so `[{json:"hi"}]` must not degrade to
`[{text:"hi"}]` (QA2-D19). File descriptors require a non-empty
`mediaType` and non-empty `url`/`data` when present; anything else
is a JSON value, not a descriptor. Circular JSON on tool
input/output paths throws (`circular:"throw"`, §3.1) and settles
as a tool error with `json-lossy-conversion` — never a stripped
success (QA1-D11).
`providerExecuted` and `reasoningSignature` (from
`callProviderMetadata` stash, §4.5) are preserved on the `tool-call`
part. **Approval linkage (ADR-038.1):** `ToolApprovalState.interruptId`
is recorded only from an explicit linkage — a
`data-strands-interrupt` part in the same assistant message carrying
`{approvalId, interruptId, toolCallId}` with a non-empty
`interruptId` (and matching `toolCallId` when present). The UI
approval id is never promoted to an interrupt id, and an approval
part without an approval id fabricates none: its approval state
drops with `history-repaired` (QA2-D20). File and source parts
missing required fields (`mediaType`, `url`, `sourceId`, `title`)
drop with `unsupported-part-dropped`; no `application/octet-stream`
or empty-string defaults are fabricated. Every lossy JSON
conversion on this path warns `json-lossy-conversion` (QA2-D24). Message `id` and JSON-safe `metadata` are preserved (metadata
sanitized via `toJsonValue`, §3.1). A tool part inside a `user`
message is corrupt history → `AdapterInputError` (ADR-028).

### 4.2 `CanonicalMessage[] → UIMessage[]` (`src/ai-sdk/messages-out.ts`)

```ts
export type CanonicalToUiOptions = {
  /** Tool names the client declares statically; others render dynamic. */
  readonly staticTools?: readonly string[];
  readonly generateId?: () => string;
};

export function canonicalToUIMessages(
  messages: readonly CanonicalMessage[],
  options?: CanonicalToUiOptions,
): UIMessage[];
```

Inverse mapping: `tool` role messages fold their `tool-result` parts
into the preceding assistant message's matching tool parts (state
`output-available`/`output-error`/`output-denied`), with the part
`output` built by the §5.6 descriptor mapping (single text → string;
single json → the bare value **unless** the value is `[]` or a
descriptor-shaped array under §4.1's exact-key recognition, in which
case the one-element descriptor array `[{type:"json",value}]` is
emitted so §4.1 reconstructs it exactly — F2.1; empty content `[]`
emits `[]`; otherwise descriptor array — RC-2). `tool-call`
parts become `tool-{name}` when `toolName ∈ staticTools`, else
`dynamic-tool` (R1 §9.2; DECISIONS D-R1-7); the part's
`providerExecuted` is carried from the canonical part when set
(RC-3). Reasoning fidelity fields are stashed into
`providerMetadata` (§4.5).

**Merge rule (ADR-030):** consecutive assistant segments separated
only by `tool` messages merge into one UI message: results fold
into matching tool parts, segment parts concatenate in order,
`step-start` parts are preserved, the merged `id` is the first
segment's `id` (else `generateId()`), metadata from the first
segment. This is how the accumulated sequence (§3.6) becomes the
single finish message. `system` messages pass through as UI system
messages. Data parts become `data-{name}` using the dash-form name
verbatim (§3.2); invalid names are sanitized + `data-name-invalid`
(drop only when empty after sanitization). File parts with `url` or
`data` become UI `file` parts; a **location-only** canonical file
(`location` set, no `url`/`data`, ADR-034) degrades to a persistent
`data-strands-file-location` part carrying `{ mediaType, uri:
"s3://bucket/key", bucket, key, region?, filename? }` — this
conversion has no `resolveFileUrl` hook (resolution is a chunk-edge
concern, §5.6), and the location identity is preserved rather than
dropped. Tool-result file content follows the §5.6 descriptor
mapping, including the additive `location` field. A tool call whose
approval records an `interruptId` also emits a persistent
`data-strands-interrupt` linkage part
`{approvalId, interruptId, toolCallId}` immediately after its tool
part (ADR-038.1), so §4.1 can record the linkage back. A denied
result whose call carries no approval state renders as
`output-error` with the denial text and a `history-repaired`
warning — an approval id is never fabricated from the `toolCallId`
(QA2-D20; the UI `output-denied` shape requires a real approval
id). Used for persistence rehydration and by the route handler's
`onFinish`.

### 4.3 Splitting and incomplete calls

Canonical form keeps one assistant message per UI assistant message,
with `tool-result` parts in a separate following `tool` message. The
splitter: walking an assistant message's parts, each maximal run of
`tool-call` parts followed by their results (from the same UI message's
tool parts) emits assistant parts, then one `tool` message containing
all results for that run.

**Corrupt history fails fast; frontier incompleteness repairs**
(ADR-028, RC-10). After conversion:

- A duplicate `toolCallId` anywhere in the history →
  `AdapterInputError`.
- The **frontier** is the set of unresulted tool calls in the last
  assistant message containing tool calls, regardless of trailing
  user or tool messages (ADR-038.9; one shared definition,
  `findFrontierToolCalls`). A `tool-call` outside the frontier with
  no matching `tool-result` → `AdapterInputError` (the history is
  corrupt, not incomplete).
- An incomplete frontier call on a continuation turn (turn
  classification `tool-continuation` / `approval-continuation` /
  `interrupt-resume`) is kept as `tool-call` without result — it is
  the call the run is resuming. An approved frontier call is never
  seeded into a fresh agent unpaired; stateless resume executes it
  first (§5.7, RC-1).
- An incomplete frontier call **without** a continuation
  classification is dropped, with the warning split by call state
  (R-INT-09 Q-E3-4, ADR-028 as amended): an `input-streaming`
  frontier call (its input never completed) warns
  `incomplete-tool-call-dropped` (mirroring
  `ignoreIncompleteToolCalls` semantics, R1 §7.2); an
  `input-available` or approval-state frontier call (complete but
  unpaired in submitted history) warns `history-repaired` —
  dropping it repairs submitted history rather than discarding an
  unfinished input. An abandoned frontier call followed by a fresh
  user turn therefore repairs on submit instead of bricking the
  chat (QA2-D18). Both codes are in the 30-code registry (§3.5);
  no new code.

Pairing invariant after conversion: every `tool-call` outside the
frontier has a matching `tool-result` in the next `tool` message
(AC-13). `AdapterInputError` from conversion is a pre-stream
failure → HTTP 400 (§8).

### 4.4 `CanonicalMessage[] → Strands` (`src/strands/messages.ts`)

```ts
export type StrandsHistory = {
  readonly messages: StrandsMessageData[];
  readonly systemPrompt?: string | undefined;
};

export type CanonicalToStrandsOptions = {
  readonly onUnsupportedMedia?: "drop" | "error";   // default "error" (inbound, RC-10)
  readonly maxFileBytes?: number;                    // default 10_000_000
  readonly onWarning?: (warning: AdapterWarning) => void;
};

export function canonicalToStrandsMessages(
  messages: readonly CanonicalMessage[],
  options?: CanonicalToStrandsOptions,
): StrandsHistory;

export function strandsMessagesToCanonical(
  messages: readonly StrandsMessageData[],
  options?: {
    readonly documents?: Readonly<Record<number, DocumentRegistryEntry>>;
    readonly onWarning?: (warning: AdapterWarning) => void;
  },
): CanonicalMessage[];
```

Conversion rules:

- System messages are accepted only as a leading block, before the
  first non-system message; multiple leading system messages
  concatenate with `"\n\n"` into `systemPrompt`. A system message
  appearing after user, assistant, or tool turns is an
  `AdapterInputError` (pre-stream 400) — history reshaping must
  never become a prompt-injection channel. When a server-authored
  `systemPrompt` is configured, it takes precedence: client system
  messages are dropped with a `system-prompt-overridden` warning.
  Non-text system parts dropped with warning. No system message →
  `systemPrompt` absent (agent keeps its configured prompt).
- `user` → Strands user `MessageData` with `TextBlock`/`ImageBlock`/
  `DocumentBlock`/`AudioBlock`/`VideoBlock` per §4.6 media table.
  Blank user messages split by position (RC-10): a blank **latest**
  user turn (the most recent user message — the one this run answers)
  → `AdapterInputError` (silently dropping it would make the model
  answer without content the user sent); blank **historical** user
  messages are dropped with `history-repaired` (Strands throws on
  blank user text, R2 §2.2).
- `assistant` → assistant `MessageData`: text→`TextBlock`,
  reasoning→`ReasoningBlock` (text/signature/redactedContent base64/
  providerData restored), tool-call→`ToolUseBlock` (`input` parsed
  JsonValue, `reasoningSignature` preserved), file→media blocks,
  source/data/step-start parts dropped (sources are output-only, R2
  §11; data parts have no Strands equivalent — dropped, documented).
- A `tool-result` part inside an `assistant` message is corrupt
  canonical history → `AdapterInputError` (ADR-028, ADR-030).
  Converters assume the §4.3 invariant (results live in `tool`
  messages) and fail fast rather than dropping results silently.
- `tool` → user `MessageData` with `ToolResultBlock`s: content text→
  `TextBlock`, json→`JsonBlock`, file→media block; status error→
  `status:"error"` (errorText becomes a leading `TextBlock` when content
  is empty); denied→`status:"error"` with text
  `"Tool execution denied by user"` (Strands has no denied status;
  documented lossy seam L-3, §4.7).
- `trackingId`: canonical `id` is used as `trackingId` when present;
  reverse conversion reads `trackingId` back into `id` (R2 §5.1).
- Reverse (`strandsMessagesToCanonical`): inverse mapping; unknown
  blocks (`UnknownBlock` shapes, unrecognized keys) are skipped with
  `unknown-event` warning — never throw (R2 §5.4 tolerant path).
  `InjectedBlock` → text part. `CachePointBlock`/`GuardContentBlock`
  dropped (prompt-construction concerns, not history). CitationsBlock →
  `source` parts + citations on the preceding text part (§5.3 mapping);
  a document citation with no registry entry becomes a `data` part
  named `strands-citation` + `citation-document-unresolved` (RC-9) —
  reverse conversion needs the same `documents` registry option as
  §5.2, accepted via `strandsMessagesToCanonical` options.

### 4.5 Reasoning fidelity stash (AI SDK edge)

The UI protocol cannot carry reasoning signatures natively (R1 §9.5,
R2 §6.2). The AI SDK edge stashes them in `providerMetadata` under the
single namespaced key `"strands-ai-sdk-adapter"`:

```ts
// providerMetadata["strands-ai-sdk-adapter"] =
{
  "signature"?: string,
  "redactedContent"?: string,          // base64
  "providerData"?: { "provider": string, "modelId": string, "data": JsonValue },
  "reasoningSignature"?: string        // on tool chunks (callProviderMetadata)
}
```

Outbound: `reasoning-end` chunk carries the stash in
`providerMetadata`; `tool-input-available` carries `reasoningSignature`
in `providerMetadata`. Inbound: `uiMessagesToCanonical` restores them
into canonical fields. All stash values are JSON-safe and contain no
secrets (signatures are opaque model-continuation tokens the client
already transports in its own history; documented in README security
notes). Lossless round-trip is a v1 requirement (AC-16; DECISIONS
D-R5-6). If a consumer's `UIMessage` generic or metadata schema rejects
the stash, the documented degradation is: signatures lost → thinking-
model multi-turn tool use may fail at the provider; the adapter warns
(`history-repaired`) when it detects a reasoning part whose stash is
missing but whose sibling tool calls carry `reasoningSignature`
expectations. It never fabricates signatures.

### 4.6 Media mapping

| Canonical `mediaType` | Strands block | Source rule |
|---|---|---|
| `image/png|jpg|jpeg|gif|webp` | `ImageBlock` | `url` → `{url}`; `data` → `{bytes: base64}` |
| `application/pdf`, `text/csv`, `text/plain`, `text/markdown`, `application/json`, `application/xml`, `text/html`, doc/docx/xls/xlsx mimes | `DocumentBlock` (format from mime; `name` = filename sans extension or `"document"`) | `data` → `{bytes}`; `url` → fetch is **not** performed — URL documents are unsupported media inbound (Strands document sources have no URL variant, R2 §5.2): `AdapterInputError` under the default `"error"` policy, dropped + `unsupported-media-dropped` under `"drop"` |
| `audio/*` (Strands' 15 formats) | `AudioBlock` | `data` only |
| `video/*` (Strands' 9 formats) | `VideoBlock` | `data` only |
| anything else | — | `onUnsupportedMedia` policy (inbound default `"error"`, RC-10) |

**S3 locations (ADR-034).** A Strands media source of the form
`{ location: { bucket, key, region? } }` becomes a canonical file
carrying `location: { kind: "s3", bucket, key, region? }` (§3.2).
The canonical `mediaType` derives **only** through the Strands
format table (`mediaTypeForFormat`: docx → the Office Open XML
media type, csv → `text/csv`, jpg → `image/jpeg`, …); naive
`` `${kind}/${format}` `` synthesis is forbidden. An unmapped
format yields no media type and fabricates nothing: standalone
media degrades to a `strands-file-location` data event carrying
`{ bucket, key, region?, format }` + `unsupported-media-dropped`;
tool-result media drops the item + `unsupported-media-dropped`.
Media-representation drops warn `unsupported-media-dropped`, never
`history-repaired`. In the reverse direction, `file.location`
(s3) reconstructs the Strands media source
`{ location: { bucket, key, region? } }` for
image/audio/video/document (document `filename` → `name`); an
unmappable media type with a location drops +
`unsupported-media-dropped`. S3 rows in the table above therefore
read: source rule `location` → `{ location: { bucket, key,
region? } }` in both directions.

Direction asymmetry (ADR-010): **inbound** (history → Strands)
unsupported media fails fast by default — the request is invalid.
**Outbound** (Strands → canonical → UI) degrades: media bytes →
`file` chunk with data URL; URL source → `file` chunk with URL.
Standalone S3 media (known format) emits a canonical `file` event
carrying the `location`; the chunk edge owns resolve/degrade
(§5.6): `resolveFileUrl(file)` (the file carries `location`) →
`file` chunk when it returns a URL, else a persistent
`data-strands-file-location` chunk with `{ mediaType, uri:
"s3://bucket/key", bucket, key, region?, filename? }` +
`unsupported-media-dropped`. `canonicalToUIMessages` applies the
same degrade for location-only file parts (§4.2). Tool-result
media is exempt from the `file`-chunk path: it stays inside the
tool result via the descriptor mapping (§5.6, RC-2), whose file
descriptor carries the `location` additively and is **not**
URL-resolved in v1; standalone `file` chunks are emitted only for
canonical `file` events. `maxFileBytes` (default 10 MB, the
AgentCore chunk cap, R3 §1) applies both directions; outbound
over-cap files degrade to the data-event path with
`unsupported-media-dropped`; inbound over-cap files follow
`onUnsupportedMedia` (DECISIONS D-R1-13, amended by RC-10).

### 4.7 Lossy seams (named, with chosen behavior)

- **L-1 Reasoning signatures through UI history:** lossless via §4.5
  stash; lossy only if the consumer strips `providerMetadata`.
- **L-2 Redacted reasoning:** carried as base64 in canonical + stash;
  rendered as an empty reasoning part (start/end, no delta). Providers
  that require redacted blocks for continuation get them back verbatim.
- **L-3 Tool denial:** Strands has no `denied` tool-result status;
  denied → error result with fixed text (§4.4). Reverse conversion maps
  that exact text back to `denied` only when the canonical part came
  from our own conversion (status field present); foreign histories
  read it as a plain error (documented).
- **L-4 Citations on text:** v7 `text-end.citations` is not emitted
  (v6 peer floor); citations surface as `source` parts/events only.
- **L-5 Data parts → Strands:** dropped in Strands conversion (no
  equivalent); preserved in canonical and UI round-trips.
- **L-6 Step boundaries → Strands:** `step-start` parts do not become
  Strands blocks; step structure is reconstructed from tool-result
  message boundaries on the way back.
- **L-7 Message metadata → Strands:** canonical `metadata` maps to
  Strands `Message.metadata.custom` when JSON-safe; UI metadata keys
  the consumer's schema rejects are the consumer's contract (R1 §9.4).
- **L-8 Mid-stream redaction:** `modelRedactionEvent` cannot retract
  already-streamed text under the v6∩v7 chunk subset (no
  `reset-step`). The accumulated message sequence applies
  `replaceContent` (§3.6, ADR-024), so server-side persistence never
  retains redacted content; the residual loss is client-held history
  (`useChat` resubmits what it rendered) — documented in README
  security notes with the buffering-transform recipe for consumers
  needing hard redaction (§11.4).
- **L-9 Tool progress attribution:** TS `toolStreamUpdateEvent` carries
  no `toolUseId` (R2 §6.4); heuristic attribution in §5.4.
- **L-10 Usage cache-token semantics:** providers differ on whether
  cache tokens fold into `inputTokens` (R2 §3.2); canonical usage
  forwards provider numbers verbatim, summed per §5.3, never recomputed.

---

## 5. Stream translation

### 5.1 Strands structural types (`src/strands/types.ts`)

The dialect models the **wire shapes** of `@strands-agents/sdk@1.29.0`
(R2 §9 catalogue) as plain discriminated types. In-process class
instances satisfy them structurally (duck-typing on `type`/keys);
`instanceof` against SDK classes is forbidden (R2 §12.2.1).

```ts
export type StrandsStreamEvent =
  | { readonly type: "beforeInvocationEvent" }
  | { readonly type: "messageAddedEvent"; readonly message: StrandsMessageData }
  | { readonly type: "beforeModelCallEvent"; readonly projectedInputTokens?: number | undefined }
  | { readonly type: "modelStreamUpdateEvent"; readonly event: StrandsModelStreamEvent }
  | { readonly type: "contentBlockEvent"; readonly contentBlock: StrandsContentBlockData }
  | { readonly type: "modelMessageEvent"; readonly message: StrandsMessageData; readonly stopReason: string }
  | { readonly type: "afterModelCallEvent"; readonly attemptCount: number; readonly stopData?: unknown; readonly error?: { readonly message: string } | undefined }
  | { readonly type: "beforeToolsEvent"; readonly message: StrandsMessageData }
  | { readonly type: "beforeToolCallEvent"; readonly toolUse: StrandsToolUseData }
  | { readonly type: "toolStreamUpdateEvent"; readonly event: { readonly type: "toolStreamEvent"; readonly data?: unknown } }
  | { readonly type: "afterToolCallEvent"; readonly toolUse: StrandsToolUseData; readonly result: StrandsToolResultData; readonly error?: { readonly message: string } | undefined }
  | { readonly type: "toolResultEvent"; readonly result: StrandsToolResultData }
  | { readonly type: "afterToolsEvent"; readonly message: StrandsMessageData }
  | { readonly type: "interruptEvent"; readonly interrupt: StrandsInterruptData }
  | { readonly type: "afterInvocationEvent" }
  | { readonly type: "agentResultEvent"; readonly result: StrandsAgentResultData };

export type StrandsModelStreamEvent =
  | { readonly type: "modelMessageStartEvent"; readonly role: string }
  | { readonly type: "modelContentBlockStartEvent"; readonly start?: StrandsToolUseStart | undefined }
  | { readonly type: "modelContentBlockDeltaEvent"; readonly delta: StrandsContentBlockDelta }
  | { readonly type: "modelContentBlockStopEvent" }
  | { readonly type: "modelMessageStopEvent"; readonly stopReason: string }
  | { readonly type: "modelMetadataEvent"; readonly usage?: StrandsUsage | undefined; readonly metrics?: unknown }
  | { readonly type: "modelRedactionEvent"; readonly inputRedaction?: unknown; readonly outputRedaction?: { readonly replaceContent?: string | undefined; readonly redactedContent?: string | undefined } | undefined };

export type StrandsToolUseStart = {
  readonly type: "toolUseStart";
  readonly name: string;
  readonly toolUseId: string;
  readonly reasoningSignature?: string | undefined;
};

export type StrandsContentBlockDelta =
  | { readonly type: "textDelta"; readonly text: string }
  | { readonly type: "toolUseInputDelta"; readonly input: string }
  | { readonly type: "reasoningContentDelta"; readonly text?: string | undefined; readonly signature?: string | undefined; readonly redactedContent?: string | undefined; readonly providerData?: ReasoningProviderData | undefined }
  | { readonly type: "citationsDelta"; readonly citations: readonly StrandsCitation[]; readonly content: readonly { readonly text: string }[] };
```

Content-block data uses Strands' key-presence wire shapes (R2 §5.2):
`{text}`, `{toolUse:{…}}`, `{toolResult:{…}}`, `{reasoning:{…}}`,
`{citations:{…}}`, `{image:{…}}`, `{document:{…}}`, `{audio:{…}}`,
`{video:{…}}`, `{cachePoint:{…}}`, `{guardContent:{…}}`,
`{injected:{…}}`, `{summary:{…}}`, plus an open fallback
`{ readonly [key: string]: unknown }` classified as unknown by guards.
Guards (`src/strands/guards.ts`): `isStrandsStreamEvent`,
`isStrandsModelStreamEvent`, `classifyContentBlockData(data):
StrandsBlockKind` — all over `unknown`, never throwing.

In-process inputs differ from wire in three ways the dialect absorbs:
(1) events are class instances with extra fields (`agent`,
`invocationState`) — ignored by structural reads; (2) `contentBlock`
values are block class instances discriminated by `block.type`
(`textBlock`, `toolUseBlock`, …) — `classifyContentBlockData` accepts
both class-shaped (`{type:"textBlock", text}`) and wire-shaped
(`{text}`) inputs; (3) `redactedContent`/media `bytes` may be
`Uint8Array` in-process vs base64 on the wire — normalized to base64
at the dialect edge. `ToolResultBlock.error` (in-process only) is read
for error text when present.

### 5.2 Strands → canonical state machine (`src/strands/events.ts`)

```ts
export type StrandsToCanonicalOptions = {
  readonly runId?: string | undefined;              // default: generated
  readonly messageId?: string | undefined;          // carried on run-started
  readonly maxToolInputBytes?: number;              // default 1_048_576
  readonly showStructuredOutputTool?: boolean;      // default false
  readonly documents?: Readonly<Record<number, DocumentRegistryEntry>>;
  readonly onWarning?: (warning: AdapterWarning) => void;
  readonly signal?: AbortSignal | undefined;       // abort settles run-aborted
};

export type DocumentRegistryEntry = {
  readonly title: string;
  readonly mediaType: string;
  readonly filename?: string | undefined;
  readonly url?: string | undefined;
};

export function strandsEventsToCanonical(
  events: AsyncIterable<unknown>,
  options?: StrandsToCanonicalOptions,
): AsyncGenerator<CanonicalEvent, void>;
```

Unknown Strands events/blocks/deltas always route to canonical
`raw` + `unknown-event` warning and never crash (P7); there is no
`onUnknownEvent` option in v1 as built (the seam options
`StrandsDialectOptions`, §2.1, likewise carry none). The
generator's return value is `void`; the `RunOutcome` is derived
from the terminal canonical event by the seam implementation
`strandsDialectTranslator` (§10.4, ADR-037). `DocumentRegistryEntry`
is defined in core (`src/core/documents.ts`, §10.2); `./strands`
re-exports it.

Input is `AsyncIterable<unknown>` deliberately: wire JSON and
in-process instances both arrive untrusted; every event is
guard-validated. Unrecognized shapes → `raw` event + `unknown-event`
warning (default), dropped (`"ignore"`), or `UpstreamProtocolError`
(`"error"`). Emitted canonical events carry real monotonic
`sequence` values from a per-run counter (RC-16).

**Source-of-truth rules (3× duplication suppression, R2 §3.3):**

- Text/reasoning/tool-input streaming: **deltas only**
  (`modelStreamUpdateEvent` inner deltas).
- `contentBlockEvent`: used to (a) finalize tool input with the
  authoritative parsed `ToolUseBlock.input`, (b) capture reasoning
  signature/redacted/providerData, (c) emit citations from
  `CitationsBlock`, (d) **emit block-only text** (RC-6): when a text
  `contentBlockEvent` arrives for a block with **no prior deltas**
  (block-only models that never stream deltas), emit synthesized
  `text-start`/`text-delta`/`text-end` from the assembled text — no
  warning; this is a legitimate model path, not a repair. Reasoning
  blocks follow the same rule, with three precision requirements
  (completion (b)): (i) the synthesized `reasoning-start` is emitted
  **explicitly before** the delta — reasoning start is lazy (see
  block tracking below) and may not exist yet; (ii) the delta is
  emitted only when the assembled reasoning text is non-empty —
  redacted-only and signature-only blocks emit start+end with the
  §4.5 stash and **no delta** (L-2, §5.6); (iii) the deltas-exist
  comparison below applies to reasoning exactly as to text (deltas
  win + `assembled-text-mismatch`, including the maxTokens
  assembled-suffix rule), so reasoning and text follow one rule.
  When deltas
  **do** exist, assembled text is compared against their
  concatenation; mismatch → `assembled-text-mismatch` warning, deltas
  win (display truth) — except the maxTokens partial path where the
  assembled block is the only complete text (then assembled wins and
  the missing suffix is emitted as a final delta).
- `modelMessageEvent`: usage harvest (`message.metadata.usage`) +
  step finish reason; content ignored for rendering.
- `messageAddedEvent`, `beforeToolsEvent`, `afterToolsEvent`,
  `beforeInvocationEvent`, `afterInvocationEvent`: lifecycle only
  (no canonical content events; `beforeInvocationEvent` triggers
  `run-started` if not yet emitted).
- `beforeToolCallEvent`: if `toolUse.input` differs (deep-equal) from
  the streamed parsed input, emit a corrective
  `tool-input-available` with the post-hook input (R2 §11).
- `toolResultEvent` is the authoritative tool result;
  `afterToolCallEvent` is cached per `toolCallId` only to enrich error
  text (`error.message`) and is never emitted as a result itself.
  Emitted `tool-output-available` events carry `toolName` from the
  cached `beforeToolCallEvent`/`afterToolCallEvent` record when known
  (feeds the §5.5 output-without-input repair, RC-15).
- `agentResultEvent`: terminal; `stopReason` mapped per §5.3;
  `structuredOutput` → `data` event `strands-structured-output`
  (non-transient) before `run-finished`.

**Block tracking (positional; no block index exists, R2 §3.2):**
state = `currentBlock: { kind: "unknown" | "text" | "reasoning" |
"tool" | "citations", blockId, toolCallId? } | undefined`, plus
per-tool-call records in a `Map<string, ToolCallRecord>`.

- `modelContentBlockStartEvent` with `start` (toolUseStart): open tool
  block; emit `tool-input-start` immediately (id + name known) with
  `providerExecuted: true` (RC-3).
- Start without `start`: open an *anonymous* block; kind is decided by
  the first delta (`textDelta` → text, `reasoningContentDelta` →
  reasoning, `citationsDelta` → citations). The canonical
  `text-start`/`reasoning-start` is emitted lazily on that first delta
  (empty blocks produce no canonical events — R1 §9.9 empty-part rule).
  Block ids minted as `text-${n}` / `reasoning-${n}` per run.
- `modelContentBlockStopEvent`: close current block. For tool blocks:
  parse accumulated input (§5.4) → `tool-input-available` with
  `providerExecuted: true` (Strands executes its own tools, RC-3) (or
  `tool-input-error` on parse failure); the subsequent
  `contentBlockEvent` may replace input with the authoritative parsed
  value (emit a second `tool-input-available` only if different, with
  `tool-input-reconciled`).
  For reasoning: `reasoning-end` carries accumulated
  signature/redacted/providerData. A reasoning payload arriving after a
  signature closes the current reasoning block and opens a new one
  (mirrors Strands aggregation, R2 §3.3).
- Defensive pairing: delta with no open block → synthesize block start
  (repair, §5.5); stop with no open block → warning + ignore.

**Steps:** `beforeModelCallEvent` → `step-started`
(`stepId: step-${n}`, `attempt: attemptCount` tracked from
`afterModelCallEvent`; first attempt of a cycle is 1). Retry
(`attemptCount > 1` on the following `afterModelCallEvent`, or a new
`beforeModelCallEvent` after a failed attempt): close open blocks,
emit `step-finished` for the failed attempt with
`finishReason: "error"`, then a new `step-started` with
`attempt: 2`. Partial text from the failed attempt is **not** retracted
(v6 chunk subset has no `reset-step`; L-8 family) — documented in
README with a buffering-middleware recipe. The retry transition emits
a `model-retry-restream` warning (ADR-029) **only when the failed
attempt emitted at least one canonical content event** (text,
reasoning, or tool delta, or a `tool-input-available`) that remains
in the stream; a retry after a content-free failure emits no
warning. The warning carries `eventType: "step-finished"`. `modelMessageStopEvent` +
`modelMessageEvent` → `step-finished` with mapped finish reason and
per-step usage. If events arrive without any `beforeModelCallEvent`
(shorthand dialects, §6.5), a single implicit step is synthesized.

**Interrupts:** `interruptEvent` → if `interrupt.id` matches
`tool:<toolUseId>:<name>` or a tool call with that id is pending:
`tool-approval-requested` (`approvalId` = interrupt id,
`toolCallId` extracted, `name`, `reason`); else
`interrupt-requested`. The event's `input` is set **only when the
interrupt payload itself carries the tool input** — the dialect never
fabricates one (RC-4). The synthetic `"Tool execution interrupted"`
error result that precedes it (R2 §8.2) is suppressed via one-event
lookahead: an error `toolResultEvent` whose content text is exactly
`"Tool execution interrupted"` is buffered; if the next event is an
`interruptEvent` for that tool, the buffered result is discarded and
the tool call stays input-available; otherwise it is emitted normally.
After all interrupts, `agentResultEvent` with `stopReason:
"interrupt"` → `run-finished` with `finishReason: "interrupted"`.

**Cancellation:** `stopReason: "cancelled"` → `run-aborted` (the
synthetic `"Cancelled by user"` lastMessage text is *not* emitted as
new text; already-streamed deltas stand — R2 §8.1 reconciliation).

**Thrown errors:** the generator is wrapped in try/catch. A throw →
close open blocks (emit ends), then `run-error` with the typed error
classified per §8. `MaxTokensError`-shaped throws (name check +
`partialMessage` presence) → `run-finished` with
`finishReason: "length"` after closing blocks (R2 §8.3). Abort-shaped
throws (signal aborted) → `run-aborted`. No `agentResultEvent` is
expected on throw paths.

**Structured-output tool:** tool calls named `strands_structured_output`
are hidden (no canonical tool events) unless
`showStructuredOutputTool: true`; their results are likewise hidden.
The final `structuredOutput` value is emitted as the data event above.

### 5.3 Finish-reason and usage mapping

`normalizeStopReason(stopReason: string): NormalizedStopReason`
(`src/strands/stop-reason.ts`), where `NormalizedStopReason` is
`{ kind: "finished", finishReason } | { kind: "aborted" } |
{ kind: "interrupted" }`:

| Strands `StopReason` | Canonical |
|---|---|
| `endTurn`, `stopSequence` | `stop` |
| `maxTokens`, `limitOutputTokens`, `limitTotalTokens`, `limitTurns`, `modelContextWindowExceeded` | `length` |
| `contentFiltered`, `refusal`, `guardrailIntervened` | `content-filter` |
| `toolUse` (final, awaiting client tools) | `tool-calls` |
| `interrupt`, `checkpoint` | `interrupted` |
| `cancelled` | (run-aborted, not a finish) |
| `limitStructuredOutputAttempts` | `error` |
| `pauseTurn`, unknown strings | `other` |

**Checkpoint stops (ADR-035, R-INT-03).** `checkpoint` is a
durable-execution pause, so it finishes `interrupted` — and the
resume token must not be discarded. `StrandsAgentResultData`
carries `checkpoint?: JsonValue` (parsed only when the raw
payload is a JSON object; in-process checkpoint objects serialize
through `toJSON()`). On a checkpoint stop with a valid payload
the dialect emits a persistent canonical `data` event
`{ name: "strands-checkpoint", data: <checkpoint JSON>,
transient: false }` immediately before
`run-finished{interrupted}`, so the token persists in accumulated
UI history as a `data-strands-checkpoint` part. A
malformed/non-object payload warns `unknown-event` and still
finishes `interrupted`; an absent payload finishes `interrupted`
and fabricates nothing; payloads on non-checkpoint stops are
ignored. v1 does **not** auto-resume checkpoints (payload
contract v1 has no resume mode; the SDK feature is experimental):
the data part is an opaque agent-side resume token for manual
`checkpointResume` use. Automatic resume plumbing requires a new
architect ruling. `limitStructuredOutputAttempts → error` is
normative (structured-output exhaustion is a failure to produce
valid output, not token-length exhaustion).

Usage: per-step usage from `modelMetadataEvent` (last wins per model
call, R2 §3.3) attached to `step-finished`; run usage = sum across
steps (fields summed only when present in every contributing step;
otherwise the field is omitted rather than under-reported — L-10).
`AgentResult` wire JSON carries no metrics (R2 §2.3), so metadata
harvesting is the only usage source; absence stays `undefined`.

Citations: `citationsDelta`/`CitationsBlock` → one `source` event per
citation (deduped by `sourceId` = `citation-${documentIndex}-${start}`
or URL; a dropped duplicate warns `source-deduped`). `web` location →
`kind:"url"`. Document/search-result locations → `kind:"document"`
**only** when `documents[documentIndex]` is registered (the registry
supplies the real `mediaType`); otherwise → `data` event
`strands-citation` carrying the full citation JSON (title preserved
inside the payload) + `citation-document-unresolved` warning. No
mediaType is ever invented (RC-9, ADR-010; the previous title +
`"text/plain"` fallback is deleted). Citations also accumulate onto
the open text block's `citations` for `text-end` (canonical fidelity;
the AI SDK edge does not emit them as chunk fields, L-4). Known
limitation (B2, recorded at B7): malformed-citation warnings are
wired on the delta path only; the assembled-block classify path has
no warning sink, so a malformed citation inside an assembled
`CitationsBlock` drops silently instead of warning. The citation
itself is still dropped either way — only the warning is missing.

Redaction: `modelRedactionEvent` with `outputRedaction` → `data`
event `strands-redaction` with payload `{replaceContent,
redactedContent?}` + `output-redacted` warning. The accumulator
applies `replaceContent` to the affected text block in the final
message (§3.6, ADR-024); already-streamed deltas stand (L-8).
`inputRedaction` → `input-redacted` warning (ADR-029), emitted once
per `modelRedactionEvent` carrying `inputRedaction`; **no data event**
is emitted for input redaction (the `strands-redaction` data event
remains output-only), and the warning message must not embed
redacted or replacement content (history-side concern; no stream
content changed).

### 5.4 Partial tool JSON

- Fragments accumulate per `toolCallId` in a `Map` (never plain
  objects — `__proto__` hygiene, R5-B §5.2). Fragments are forwarded
  verbatim as `tool-input-delta` (never re-serialized, R1 §9.1).
- **(a) Dialect leg — parse once at block stop:** empty accumulation
  → `{}`. At block stop, if an assembled `ToolUseBlock.input`
  exists, the dialect emits `tool-input-available` with it (the core
  reconciles per (b)). If none exists and the fragments fail
  `JSON.parse`, the dialect emits `tool-input-error` with
  `inputText` = accumulated text and a `ToolInputParseError`
  serialization, and emits `tool-input-unparseable` through the
  source's `onWarning`; the run continues. Warning ownership rule:
  whichever layer detects the parse failure emits the warning, once.
- **(b) Core reconciliation at `tool-input-available`** (Q-E1-3,
  ARCH-CONSULT-E1; TC-T07a): no fragments accumulated →
  forward `input`, no warning. Fragments parse and deep-equal →
  forward, no warning. Fragments parse and differ → forward +
  `tool-input-reconciled` (authoritative wins). Fragments fail
  parse → **forward the authoritative `input` +
  `tool-input-unparseable`** (message: "…could not be parsed;
  authoritative input forwarded") — fragments are the streaming
  representation, the assembled input is the fact (P2); discarding
  it would destroy a fact the adapter holds.
- Cap: accumulated bytes > `maxToolInputBytes` (default 1 MiB) →
  `tool-input-error` with `ToolInputTooLargeError` +
  `tool-input-truncated` warning (once); further deltas for that call
  are dropped. The cap is a safety bound on authoritative input too:
  if the assembled input's serialized size exceeds
  `maxToolInputBytes`, the dialect emits `tool-input-error`
  (`ToolInputTooLargeError`) + `tool-input-truncated` instead of
  `tool-input-available`. Once the cap has tripped the call is
  `input-error`; a later `tool-input-available` for it is
  `event-after-terminal` and ignored (TC-T07c).
- The cap is terminal in every path: once accumulated fragment bytes
  exceed `maxToolInputBytes`, the call settles `tool-input-error`; a
  later assembled or hook-supplied input never resurrects it, and the
  assembled path applies the same byte cap to its serialized form. An
  empty accumulation parses as `{}`.
- Tool progress (`toolStreamUpdateEvent`): normalize double-wrapping
  (if `event.data` is itself `{type:"toolStreamEvent", data}` unwrap
  once, R2 §6.4); sanitize via `toJsonValue`; attribute to the single
  currently-executing tool call when exactly one is open
  (input-available without terminal output); otherwise emit
  unattributed with `unattributed-tool-progress` warning (L-9).

### 5.5 Translator engine (core) and repair policy

The canonical→chunk direction and any canonical re-validation run
through the pure transition core (R5-B §5.1):

```ts
export type TranslatorState = {
  readonly phase: "idle" | "running" | "terminal";
  readonly openTextBlocks: ReadonlyMap<string, TextBlockState>;
  readonly openReasoningBlocks: ReadonlyMap<string, ReasoningBlockState>;
  readonly toolCalls: ReadonlyMap<string, ToolCallState>;
  readonly openStepId?: string | undefined;
  readonly emittedToolTerminals: ReadonlySet<string>;
};

export type TextBlockState = { readonly status: "open" | "closed" };
export type ToolCallState =
  | { readonly status: "input-streaming"; readonly toolName: string; readonly inputText: string }
  | { readonly status: "input-available"; readonly toolName: string }
  | { readonly status: "input-error"; readonly toolName: string }
  | { readonly status: "output-available"; readonly toolName: string }
  | { readonly status: "output-error"; readonly toolName: string }
  | { readonly status: "output-denied"; readonly toolName: string };

export type TransitionResult<Output> = {
  readonly state: TranslatorState;
  readonly outputs: readonly Output[];
  readonly warnings: readonly AdapterWarning[];
};

export function transition<Output>(
  state: TranslatorState,
  event: CanonicalEvent,
  emit: ChunkEmitter<Output>,
  options: TranslatorOptions,
): TransitionResult<Output>;
```

`ChunkEmitter` is the per-dialect output strategy (AI SDK chunks in
`src/ai-sdk/chunks.ts`); the trackers own pairing/dedup logic once.
Emitter warnings are **values on the transition result**, never a
side-channel callback (ADR-031):

```ts
/** A repaired canonical event with output ids resolved — the
 *  emitter's input vocabulary is the canonical union itself (P3). */
export type TranslatorIntent = CanonicalEvent;

export type ChunkEmitterResult<Output> = {
  readonly outputs: readonly Output[];
  readonly warnings: readonly AdapterWarning[];
};
export type ChunkEmitter<Output> = (
  intent: TranslatorIntent,
) => ChunkEmitterResult<Output> | undefined; // undefined = no outputs, no warnings
```

Emitter contract (normative):

- Intents satisfy the §3.4 pairing invariants; the emitter may
  assume start-before-delta and first-terminal-wins.
- The emitter is exhaustive over the union, total, and
  non-throwing for well-formed intents. `undefined` means "no
  chunk representation" (e.g. `raw`, which drops silently — TC-T16
  governs).
- Emitter instances are per-run (factory-created, e.g.
  `createChunkEmitter(options)` in `src/ai-sdk/chunks.ts`) and may
  hold closure state (source-dedup set). Never shared across runs.
- Core owns `providerExecuted` resolution and locking; intents
  carry the locked value. The emitter forwards it verbatim and
  never re-resolves from `clientTools` (§5.6, ADR-031).
- The emitter owns the §5.6 mapping: ADR-023 descriptor mapping,
  source dedup, data-name validation, framing chunks from step/run
  intents (`start.messageId` = intent `messageId` ??
  factory `generateId()`).
- `transition` aggregates tracker warnings, then emitter warnings
  in intent order, into `TransitionResult.warnings` — one warning
  channel (TC-T26). `canonicalToUIMessageChunks` wires the driver's
  `hooks.onWarning` to `options.onWarning` so tracker and emitter
  warnings reach one sink.

Driver: `driveTranslator(events, options)` async generator owning
abort checks, listener cleanup, and `iterator.return()` on upstream
in `finally` (ES-23). Pull-based only; no push loops. The driver
wraps the `transition` call: any throw (including an emitter throw,
e.g. `AdapterInvariantError`) settles via the synthetic `run-error`
terminal — the generator never throws across the boundary once
streaming has started (P4; TC-T27).

Repair regimes (R5-B §5.3, ES-22):

- Inbound dialects: tolerant-repair (synthesize starts, close blocks,
  route unknowns to `raw`, warn).
- **Output without input** (RC-15): a `tool-output-available` with no
  prior `tool-input-start`/`tool-input-available` for its
  `toolCallId` is repaired by synthesizing a `tool-input-start`
  (toolName from `event.toolName`, else `"unknown"`), then emitting
  the output. Input is **never** synthesized. The synthesized
  `tool-input-start` chunk's `providerExecuted` derivation is
  `toolName ∉ clientTools` (F3.3) — an emitted output implies
  provider execution, and `"unknown"` resolves `true` under the
  default empty `clientTools`. This repair is
  contingent on QA oracle proof that both AI SDK majors accept
  start+output (AC-03); if either major rejects it, the repair
  becomes drop + `block-not-open` warning. `tool-output-error` /
  `tool-output-denied` without prior input follow the same repair
  (toolName `"unknown"` — those events carry no name).
- **Id collisions** (RC-15): a start whose chunk id is already open
  (duplicate canonical id, or a `generateId()` collision) gets a
  suffixed chunk id (`-2`, `-3`, …) + `id-collision` warning;
  subsequent delta/end events for that canonical id route to the most
  recently opened instance (LIFO). A second start for an id that is
  open but *identical* (same kind, no intervening delta) is dropped
  with `duplicate-block-start`. An end for a block that is not open
  warns `block-not-open`; a delta for a block that is not open
  synthesizes its start and warns `delta-without-start`. Force-closing
  an open text/reasoning block at an abnormal terminal (error/abort)
  warns `text-truncated`.
- **UI step deferral (ADR-033):** the translator state carries
  `pendingToolCallIds` (calls that reached `tool-input-available`
  in the current step and have not settled) and
  `deferredStepFinish?: DeferredStepFinish`; a
  `step-finished(tool-calls)` intent with pending calls is stored
  rather than emitted, per the §5.6 deferral rule. Settling
  includes `tool-input-error` after availability (a terminal call
  status); a second `step-finished` during a pending deferral
  flushes the stored finish and drops the duplicate with a
  `block-not-open` warning.
- Core: `onProtocolViolation: "repair" | "fail"` (default `"repair"`).
  `"fail"` converts violations to `run-error` with
  `ProtocolViolationError` (stream already committed → error event,
  never a throw across the boundary).
- Outbound (canonical → chunks): strict — invariant violations are
  adapter bugs: `AdapterInvariantError` thrown in dev/test
  (`NODE_ENV !== "production"` or explicit option), defensively
  repaired + reported via `onError` in production. The client never
  sees an invalid chunk (oracle-tested, AC-20).
- Programmer errors (bad options, invalid `UIMessage[]`): synchronous
  throw from factories / `AdapterInputError` before any stream exists.

### 5.6 Canonical → `UIMessageChunk` (`src/ai-sdk/chunks.ts`)

```ts
export type CanonicalToChunkOptions<UI_MESSAGE extends UIMessage = UIMessage> = {
  readonly sendReasoning?: boolean;        // default true
  readonly sendSources?: boolean;          // default true
  readonly sendUsage?: boolean;            // default false
  readonly sendLifecycleData?: boolean;    // default false
  readonly staticTools?: readonly string[];      // default []
  readonly clientTools?: readonly string[];      // default []
  readonly generateId?: () => string;            // default: core defaultGenerateId
  readonly formatError?: (error: AdapterError) => string;  // default: masked "An error occurred."
  readonly redactToolErrors?: boolean;     // default false
  readonly resolveFileUrl?: (file: CanonicalFile) => string | undefined;
  readonly messageMetadata?: (event: CanonicalEvent) => InferUIMessageMetadata<UI_MESSAGE> | undefined;
  readonly onWarning?: (warning: AdapterWarning) => void;
  /** Translator repair policy passthrough (§5.5). Default "repair". */
  readonly onProtocolViolation?: "repair" | "fail" | undefined;
  /** Partial tool-input byte cap passthrough (§9.4). Default 1_048_576. */
  readonly maxToolInputBytes?: number | undefined;
  /** Run abort signal; checked before each upstream pull. Aborting
   *  settles the run as aborted (the driver never throws across the
   *  boundary once streaming starts, P4). */
  readonly signal?: AbortSignal | undefined;
  /** Continuation message id: when set, `start.messageId` uses it
   *  ahead of `run-started.messageId` (§7.3 continuation semantics). */
  readonly messageId?: string | undefined;
  /** Outbound file byte cap; over-cap files degrade (§4.6).
   *  Default 10_000_000. */
  readonly maxFileBytes?: number | undefined;
  /** Advanced: observes each repaired translator intent (the
   *  accumulation input, ADR-031) as it is emitted. Observation
   *  only — intents are immutable; consumers needing to change the
   *  stream use transforms (§9.1). */
  readonly onIntent?: (intent: TranslatorIntent) => void;
  /** Finish reason emitted for interrupted terminals (aborts,
   *  approval pauses). Default: the ADR-032 capability probe of the
   *  installed `uiMessageChunkSchema` ("interrupted" on ai@7,
   *  "other" on ai@6, whose schema rejects "interrupted"). Set
   *  explicitly to pin it (split installs, below). */
  readonly interruptedFinishReason?: FinishReason | undefined;
};

export function canonicalToUIMessageChunks<UI_MESSAGE extends UIMessage = UIMessage>(
  events: AsyncIterable<CanonicalEvent>,
  options?: CanonicalToChunkOptions<UI_MESSAGE>,
): AsyncGenerator<InferUIMessageChunk<UI_MESSAGE>, RunOutcome>;
```

Framing (always the full frame, R1 §5.3):

```text
start{messageId} → (start-step … finish-step)+ → finish{finishReason, messageMetadata?}
```

- `start.messageId`: from `options.messageId` when set, else
  `run-started.messageId` when the source provides one
  (continuation), else `generateId()`. Exactly one `start`, first.
  `start` is always emitted, including before pre-content
  terminals; terminal data chunks follow it (ADR-041.4). A stream
  that reaches content or a terminal without `run-started` gets a
  synthesized start with a `repair-synthesized-start` warning. A
  repair-synthesized `tool-input-start` carries unresolved
  `providerExecuted`; resolution happens at
  `tool-input-available` as `event.providerExecuted ??
  !clientTools.has(event.toolName)` and then locks. A genuine start
  resolves and locks at start (ADR-041.1–.3).
- Step mapping: `step-started` → `start-step`; `step-finished` →
  close open blocks, then `finish-step`. Canonical events outside a
  step (shorthand sources) get one implicit step.
- **Step deferral (ADR-033, R-INT-01).** Canonical steps are model
  calls, so `step-finished(tool-calls)` canonically precedes tool
  execution; UI steps are part groupings, so the `finish-step`
  chunk must follow the step's tool outputs. The core translator
  therefore defers the `step-finished(tool-calls)` intent while
  input-available calls from that step are unsettled: outputs
  (`tool-output-available` non-preliminary, `tool-output-error`,
  `tool-output-denied`, and `tool-input-error` after availability)
  emit inside the still-open UI step, and the deferred finish
  (original usage) emits immediately after the last settling
  output. `tool-progress` and `tool-approval-requested` emit
  inside the step without settling. Flush rules: before the next
  `step-started`; at `run-finished` (including `interrupted`
  approval pauses) as `tool-calls`; at `run-error` as
  `step-finished{error}`; never at `run-aborted` (F14 framing).
  A second `step-finished` during a pending deferral flushes the
  stored finish and drops the duplicate with a `block-not-open`
  warning. Net chunk order for a tool round is `…
  tool-output-available → finish-step → start-step → …` (F04),
  with `finish-step` after the **last** output for parallel tools
  (F05). Canonical observers still see true canonical timing;
  lifecycle step data moves with the deferred finish.
- Text: `text-start/delta/end` map 1:1 with `blockId` as chunk `id`.
  Zero-delta text blocks are suppressed (start withheld until first
  non-empty delta; R1 §9.9). Whitespace deltas are content.
- Reasoning: 1:1 when `sendReasoning`; `reasoning-end` chunk carries
  the §4.5 stash in `providerMetadata` when signature/redacted/
  providerData present. Redacted-only reasoning emits start+end with
  stash and no delta (L-2).
- Tools: `tool-input-start` → chunk with `dynamic: true` unless
  `toolName ∈ staticTools`; `providerExecuted` resolution is owned
  by the core translator (ADR-041): a genuine start resolves and
  locks at start (`start.providerExecuted ??
  (toolName ∉ clientTools)`); a repair-synthesized start carries it
  unresolved, and resolution happens at `tool-input-available` as
  `event.providerExecuted ?? !clientTools.has(event.toolName)`,
  then locks. The chunk edge forwards intent values verbatim and
  never re-resolves from `clientTools`. A resolution conflicting
  with a locked value warns `tool-input-reconciled` and the locked
  value stands, so a part's `providerExecuted` never changes after
  it locks. The
  Strands dialect sets `providerExecuted: true` at start, so
  `clientTools` is honored only for sources that park execution
  (custom sources); marking a server-executed Strands tool
  `providerExecuted: false` would fire client `onToolCall` and
  double-execute (R1 §5.3). Deltas forwarded
  verbatim. `tool-input-available` → chunk with parsed `input` +
  stash + the resolved `providerExecuted`. `tool-output-available` →
  `output` derived from content by the descriptor mapping (RC-2,
  ADR-023): single text → string; single json → the bare value
  **unless** the value is a string, is `[]`, or is a
  descriptor-shaped array under §4.1's exact-key recognition, in
  which case the one-element descriptor array
  `[{type:"json",value}]` is emitted so the value round-trips
  exactly (F2.1 — a bare descriptor-shaped array would be re-read
  as descriptors by §4.1, and a bare string would be re-read as
  text, QA2-D19); empty content `[]` → `[]`;
  otherwise an
  array of descriptors (`{type:"text",text}` / `{type:"json",value}`
  / `{type:"file",mediaType,url?,data?,filename?,location?}` — the
  file descriptor carries whatever the canonical file carries,
  **both** `url` and `data` when both are present; neither is
  dropped, F2.3; and the S3 `location:{kind:"s3",bucket,key,
  region?}` additively when the canonical file carries one,
  ADR-034). Tool-result descriptors are **not** passed through
  `resolveFileUrl` in v1: the location is the durable identity
  (a signed URL persisted in history would expire and lose it);
  resolution applies to standalone `file` events only. Inbound
  exact-key recognition (§4.1) accepts the location-bearing shape
  exactly (`location` an exact-key `{kind:"s3",bucket,key,
  region?}` object) and reconstructs `CanonicalFile.location`;
  any other extra key still makes the value JSON, not a
  descriptor.
  Tool-result files
  stay inside the result — they are **never** split into separate
  `file` chunks (splitting loses the tool-result association on
  round-trip). `preliminary` passthrough. `tool-output-error` →
  chunk with `errorText` (masked to `"Tool execution failed."` when
  `redactToolErrors`). `tool-output-denied` → chunk.
- Approvals: `tool-approval-requested` → `tool-approval-request`
  chunk (`approvalId`, `toolCallId`). The chunk requires the tool
  invocation to exist: if no `tool-input-available` was emitted for
  the call, the translator synthesizes one **only when the event
  carries `input`** (RC-4) — input is never fabricated. When no input
  is available, the request degrades to a persistent
  `data-strands-interrupt` chunk (`id: approvalId`, payload carries
  `approvalId`/`toolCallId`/`name`/`reason`) so the UI can still
  render the pending decision. `tool-approval-responded` approved →
  no chunk (agent output follows); denied → `tool-output-denied`.
- Interrupts (non-tool): `interrupt-requested` → persistent data chunk
  `data-strands-interrupt` with `id: interruptId`.
- Sources: `source` → `source-url`/`source-document` when
  `sendSources`; deduped by `sourceId` (append-only, R1 §9.7) with
  `source-deduped` on a dropped duplicate; the `source-deduped`
  warning flows through the emitter result (§5.5).
- Files: `file` → `file` chunk (`url` = url or data URL from
  base64). A location-only file (ADR-034) is offered to
  `resolveFileUrl(file)` with its `location` attached: a returned
  URL → `file` chunk; no resolution → persistent
  `data-strands-file-location` chunk with `{ mediaType, uri:
  "s3://bucket/key", bucket, key, region?, filename? }` +
  `unsupported-media-dropped`. Canonical files carrying an `s3://`
  URL instead of a `location` keep the same resolve-or-degrade
  handling. Over-cap files (`maxFileBytes`) degrade the same way.
- Data: `data` → `data-{name}` chunk using the dash-form `name`
  verbatim (§3.2; no dot conversion — RC-8). Names are validated per
  §3.2 (`data-name-invalid` / `data-name-reserved`). `transient`
  passthrough. `raw` → dropped silently (the ingress
  `unknown-event` warning is the recorded one; TC-T16; never
  forwarded).
- Tool progress: `tool-progress` → transient data chunk
  `data-strands-tool-progress`, `id: toolCallId` when attributed.
- Usage: `sendUsage` → transient `data-strands-usage` chunk at
  `run-finished`/`run-error`/`run-aborted`.
- Lifecycle: `sendLifecycleData` → transient `data-strands-lifecycle`
  chunks for run/step boundaries. Default off (R1 R-8 schema safety;
  DECISIONS D-R1-11). All adapter-emitted data names are namespaced
  `strands-*` and documented for `dataPartSchemas` consumers.
- Errors: `run-error` → close open blocks (ends), then `error` chunk
  with `formatError(error)` text (default masked
  `"An error occurred."`, R1 §5.4), then stream ends **without**
  `finish` (mirrors `createUIMessageStream` behavior). Tool-level
  errors never become `error` chunks. An emitter throw settles the
  same way — the driver converts it to the `run-error` terminal
  (§5.5, TC-T27); nothing throws across the boundary (P4).
- Abort: `run-aborted` → close open blocks; if the abort was
  server-detected (source emitted `run-aborted` while the client is
  connected) emit `abort` chunk `{reason?}` then `finish` with the
  interrupted finish reason (probe, below); client-disconnect
  aborts never reach chunk emission (bridge cancelled). The driver
  distinguishes via abort provenance (§7.2): a signal abort with a
  `TimeoutError` reason is server provenance (ADR-050 — a server
  time limit; `AbortSignal.any` propagates the first-firing
  reason, so a timeout winning the composition race is a server
  limit by construction) and the driver-synthesized `run-aborted`
  carries the fixed reason `"The run exceeded its time limit."`;
  other signal aborts are client provenance and emit no `abort`
  chunk. Source-emitted abort reasons pass through untouched.
  No `finish-step` is emitted for an aborted run (ADR-033: a
  pending deferral never flushes on abort).
- Finish: `run-finished` → close blocks, `finish-step` if a step is
  open (flushing any ADR-033 deferral first), `finish` with
  normalized `finishReason` (unknown canonical reasons → `"other"`)
  and `messageMetadata` when the option returns a value.
  `finishReason: "tool-calls"` is emitted only when the run ends
  with client-tool calls awaiting results.
- **Interrupted finish reason (ADR-032, R-INT-02).** Interrupted
  terminals (`run-aborted`, and `run-finished{interrupted}` from
  approval pauses and checkpoint stops) emit `finish{interrupted}`
  only when the installed AI SDK accepts it: ai@7.1.16 does;
  ai@6.0.351's `uiMessageChunkSchema` rejects it and its chat
  transport throws (R1's identical-`FinishReason` claim is
  superseded by installed-package evidence). The pipeline probes
  the installed `uiMessageChunkSchema` once per process, before
  the session starts; probe failure falls back to `"other"`. The
  canonical outcome keeps `"interrupted"` on both majors, and the
  `abort` chunk is emitted on both. `normalizeFinishReason` stays
  subset-safe (`interrupted → "other"`) for synchronous callers;
  only the pipeline emits the probed value. **Split-install
  caveat:** the probe reads the server-installed `ai`; if the
  server and client majors differ, pin `interruptedFinishReason`
  to the client's capability.

Chunk construction uses per-variant builders in `chunk-builders.ts`
that conditionally assign optional fields with named intermediates
(`exactOptionalPropertyTypes` discipline, DECISIONS D-R5-5). Every
emitted chunk is validated in tests against `uiMessageChunkSchema`
and the `readUIMessageStream` oracle (AC-20).

### 5.7 Reverse stream direction (canonical → Strands-side expectations)

The adapter's "vice versa" obligations on the request path:

- `canonicalToStrandsMessages` (§4.4) produces the `MessageData[]` an
  in-process agent seeds from, or the `messages` field of the AgentCore
  payload (§6.3).
- Interrupt/approval continuations produce `InterruptResponseContent`
  data: `{ interruptResponse: { interruptId, response } }` items,
  extracted from canonical history by
  `extractInterruptResponses(messages): StrandsInterruptResponseData[]`
  (approval-responded parts with `interruptId` → response by id
  grammar, ADR-052: `tool:<toolUseId>:<name>` →
  `{ approved, reason? }`; `hook:beforeToolCall:<toolUseId>:<name>`
  → bare boolean `true`/`false`, the SDK interventions
  `defaultEvaluate` contract — denial reasons are not forwarded to
  hooks; interrupt-resume data parts named
  `strands-interrupt-response` → their `data`). In-process source
  passes these as `InvokeArgs`; AgentCore payload carries them as
  `interruptResponses` (§6.3).
- Client-tool results in history become Strands `ToolResultBlock`s via
  §4.4 (the agent loop continues from seeded history; the adapter does
  not execute client tools — DECISIONS D-R1-8, amended by ADR-009:
  the continuation loop is v1-supported, mid-run bridging defers).

**Frontier.** The approval frontier is the set of unresulted tool calls in
the last assistant message containing tool calls, regardless of trailing
user or tool messages. One shared definition
(`findFrontierToolCalls`) serves message conversion, approval execution,
payload building, and interrupt-response extraction. Extraction is
frontier-scoped: interrupt responses are produced only for unresulted
frontier calls, and `strands-interrupt-response` data parts pass through
only from the new-turn region (after the last assistant message), so a
resolved approval is never re-extracted (ADR-038.7). A sessionful run
whose history carries both a decided interrupt-linked frontier call and
a trailing user turn completes both: the resume stream relays first,
then the new user turn streams as the same canonical sequence
(ADR-038.8).

**Linkage.** `ToolApprovalState.interruptId` records a Strands interrupt
linkage only when one was recorded (accumulated history or a
`data-strands-interrupt` part with explicit `interruptId`). The UI
approval id is never promoted to an interrupt id. The chunk emitter
persists a `data-strands-interrupt` linkage part whenever an approval
request carries an interrupt id.

**Execution by topology.** Stateless sources execute every approved
frontier call with the history-recorded input, regardless of linkage, and
send no interrupt responses. Sessionful sources resume
interrupt-linked frontier calls natively via interrupt responses and
execute unlinked approved frontier calls statelessly. Statelessly,
`approvalId` is not validated; an approval matching no input-available
history call is inert with a `history-repaired` warning.

**Interrupt correlation.** A Strands interrupt becomes a tool approval
request only when its id names a tracked tool call; `reason` never
supplies tool input. Approval requires the tracked tool's finalized
input; otherwise the interrupt degrades to `interrupt-requested`.
Tool-linked interrupts correlate to approval requests by
`toolCallId` under two id grammars (ADR-052): tool-source
`tool:<toolUseId>:<name>` and hook-source
`hook:beforeToolCall:<toolUseId>:<name>`. Both require the tracked
tool's finalized input; `reason` never supplies input.
`beforeModelCall`, `beforeTools`, and multi-agent hook interrupts
carry no single tool call and surface as generic
`interrupt-requested` events.

**Stateless approval resume must execute** (RC-1, ADR-008). An
approved `toolUse` seeded unpaired into a fresh agent cannot run —
providers reject unpaired history (R2 §7.1) — so stateless resume
executes the approved call *before* seeding, in both topologies:

1. Detect: turn classification `approval-continuation` with an
   approved `ToolApprovalState` whose `toolCallId` matches a
   `tool-call` part in history. The executed input is that history
   part's recorded `input` — never a client-supplied substitute
   (approval integrity, ADR-008). An approval response matching no
   history tool call is inert: no execution, `history-repaired`
   warning. Statelessly, `approvalId` itself is **not validated**
   (nothing exists to validate against); integrity rests on the
   history-recorded input and agent-side execution authority
   (ADR-008, F1.5).
2. Execute agent-side: AgentCore path — the reference entrypoint
   (§11.5) invokes the tool directly
   (`agent.tool.<name>.invoke(input, { recordDirectToolCall: false })`,
   F1.1) on receipt of `interruptResponses`; in-process path — the
   source calls the `invokeTool` port (§10.4). The adapter itself
   never executes tools; it only routes the execution to the agent
   side. **Multiple approved frontier calls execute sequentially in
   history order** (F1.5). Tool progress during direct execution is
   **dropped in v1** — the SDK's `invoke()` discards
   `ToolStreamEvent`s; this is a known limitation, documented here
   and in §11.5, not a silent gap (F1.4). The run signal is checked
   before each sequential execution and passed to `invokeTool`
   (§10.4); an abort between executions stops further executions,
   discards results produced after the abort, and settles the run
   `run-aborted` (ADR-039.6).
3. Append the resulting tool results to the canonical history —
   **all results in one `tool` message** immediately after the last
   existing tool-result message for the frontier assistant turn (or
   directly after the assistant message when none exists; trailing
   user messages stay after the results, ADR-038.2) — then seed
   the fresh agent with the completed history and continue the model
   loop. A tool-level failure, including an `invokeTool` rejection,
   appends a `status:"error"` tool-result and the loop continues;
   it never becomes a run failure (§10.4, F1.3). **The direct
   execution is also emitted to the client stream** (F1.4): the
   in-process source emits `tool-output-available` /
   `tool-output-error` canonical events for each direct execution
   after `run-started` and before forwarding agent stream events
   (the chunk layer assigns the implicit step, §5.6 — the same
   shape native sessionful resume produces, so the client's tool
   part leaves `approval-responded`/`input-available`); the AgentCore
   entrypoint yields a `toolResultEvent`-shaped frame before its
   `agent.stream()` events (§11.5).
4. Denied approvals need no execution: the denied tool-result (§4.4,
   L-3) is seeded directly.
5. In-process stateless approval-continuation **without** an
   `invokeTool` port → the run fails **before any canonical content
   event**, as `run-error` carrying `AdapterConfigurationError`
   naming the remedy (implement `invokeTool`, or use a sessionful
   topology); the unpaired seed never happens (F1.6). This is not an
   HTTP 500: under ADR-020 the route handler has already returned
   the `Response` before the source runs, so the failure surfaces as
   a masked `error` chunk (HTTP 200) with server-side detail.
   Sessionful topologies resume via native pending execution
   (`interruptResponses` passed as invoke args, §10.4).

---

## 6. AgentCore transport

### 6.1 Transport port (`src/agentcore/transport.ts`)

```ts
export interface AgentCoreTransport {
  invoke(request: AgentCoreInvokeRequest): Promise<AgentCoreInvokeResult>;
}

export type AgentCoreInvokeRequest = {
  readonly payload: JsonValue;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Server-derived end-user id for AgentCore identity scoping
   *  (ADR-026). Set by the source from `AgentCoreSourceOptions`;
   *  never taken from client input. */
  readonly runtimeUserId?: string | undefined;
};

export type AgentCoreInvokeResult = {
  readonly status: number;
  readonly contentType: string | null;
  readonly body: AsyncIterable<Uint8Array>;
  readonly sessionId?: string | undefined;
  readonly destroy?: (() => void) | undefined;
};
```

The port returns status/contentType/body (R3 §6.1 shape) rather than a
bare frame iterable, because content-type branching (SSE vs JSON) and
pre-stream error mapping are transport-level facts the pipeline needs
(deviation from R5-B's simplified sketch; DECISIONS D-R3-11).

### 6.2 SDK transport

```ts
export type AgentCoreSdkTransportOptions = {
  readonly agentRuntimeArn: string;
  readonly region?: string | undefined;
  readonly qualifier?: string | undefined;
  readonly accountId?: string | undefined;
  readonly runtimeUserId?: string | undefined;
  /** Pre-built client; structural — anything with send(command, opts). */
  readonly client?: AgentCoreSdkClientLike | undefined;
};

export type AgentCoreSdkClientLike = {
  send(command: unknown, options?: { readonly abortSignal?: AbortSignal }): Promise<unknown>;
};

export function createAgentCoreSdkTransport(
  options: AgentCoreSdkTransportOptions,
): AgentCoreTransport;
```

Behavior: on first `invoke`, dynamically imports
`@aws-sdk/client-bedrock-agentcore` (cached); missing peer →
`AdapterConfigurationError` naming the install command. Builds
`InvokeAgentRuntimeCommand` with `contentType: "application/json"`,
**`accept: "text/event-stream"` (mandatory — TS agents 406 without
it, R3 §3.2)**, `payload: TextEncoder.encode(JSON.stringify(payload))`,
`runtimeSessionId: sessionId`; sets the command's `runtimeUserId`
from `request.runtimeUserId` when present, else the transport-level
`runtimeUserId` option (RC-14); sends with `{ abortSignal: signal }`.
Response body adapted to `AsyncIterable<Uint8Array>` (Node Readable /
SdkStream async iteration; `transformToWebStream` fallback). SDK
exceptions → `UpstreamTransportError` with `statusCode` from
`$metadata.httpStatusCode`, `code: "upstream-transport"`,
`retryable` true for 409/429/500/402. `destroy()` destroys the
response stream. Client singleton: created once per transport (module
scope in consumer code recommended in docs).

### 6.3 HTTP transport + payload contract

```ts
export type AgentCoreHttpTransportOptions = {
  readonly url: string;   // e.g. http://localhost:8080/invocations or the JWT runtime URL
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly getHeaders?: (context: { readonly sessionId: string }) =>
    Promise<Readonly<Record<string, string>>>;
  readonly fetch?: typeof fetch | undefined;
};

export function createAgentCoreHttpTransport(
  options: AgentCoreHttpTransportOptions,
): AgentCoreTransport;
```

POSTs JSON with `Accept: text/event-stream`, session header
`X-Amzn-Bedrock-AgentCore-Runtime-Session-Id`, merged headers
(`getHeaders` per request for JWT refresh, R3 §7), `signal` passed to
fetch. Non-2xx → result with status + bounded body (pipeline maps to
error, §6.6). This transport is production-supported for JWT runtimes
and local dev (DECISIONS D-R3-10).

**Payload contract v1** (`src/agentcore/payload.ts`):

```ts
export type AgentCorePayloadV1 = {
  readonly version: 1;
  readonly messages: readonly CanonicalMessage[];
  readonly prompt: string;
  readonly messageId?: string | undefined;
  readonly chatId?: string | undefined;
  readonly sessionId: string;
  readonly trigger: "submit-message" | "regenerate-message";
  readonly interruptResponses?: readonly StrandsInterruptResponseData[] | undefined;
  readonly approvals?: readonly ApprovalResponseData[] | undefined;
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
};

export type ApprovalResponseData = {
  readonly approvalId: string;
  readonly toolCallId?: string | undefined;
  readonly approved: boolean;
  readonly reason?: string | undefined;
};

export type PayloadMode = "canonical" | "prompt-only";
export type PromptMirror = "latest" | "transcript";

export type BuildPayloadOptions = {
  readonly mode?: PayloadMode;              // default "canonical"
  readonly promptMirror?: PromptMirror;     // default "latest"
  readonly history?: "stateless" | "sessionful";  // default "stateless"
};
```

- `canonical` mode sends the full v1 object. `prompt` mirrors the
  latest user text (`"latest"`, R3 §6.3) or the transcript format
  below (`"transcript"`). Dual-write keeps existing `{prompt}` agents
  working unchanged (Zod strips unknown keys by default).
- **Transcript format (exact, RC-11 / ADR-013):** one line per
  user/assistant message with non-empty extracted text —
  `User: {text}` / `Assistant: {text}` — joined by `\n`. System
  messages and empty-text messages are skipped; text parts only
  (non-text parts contribute nothing). Byte-compatible with the
  user's current route flattening.
- `prompt-only` mode sends exactly `{ "prompt": <transcript> }` for
  strict-schema agents.
- **Legacy-agent guidance (normative for README):** prompt-only
  agents (including the user's current `server.ts`) must use
  `prompt-only` mode or `promptMirror: "transcript"`; canonical mode
  with `"latest"` gives them no multi-turn context.
- `history: "stateless"` (default): `messages` is authoritative; the
  agent seeds from it every turn (survives microVM recycling, R3 §6.3).
  `"sessionful"`: `messages` contains the leading system message
  (when present) plus only the new turn's messages (last user
  message + any tool/approval continuations); `messageId` dedupe is
  the agent's responsibility (documented). A server `systemPrompt`
  on the run input wins over client system messages in the payload
  (dropped, never merged). Continuation payloads (tool/approval/
  interrupt turns) carry the frontier assistant message's id as
  `messageId`; approvals and interrupt responses extract only from
  the approval frontier (§5.7) while no user turn has moved past
  it. Serialized payloads over the 100 MB runtime cap throw
  `AdapterInputError` before invocation.
- `buildPayload?: (input: CanonicalRunInput, context) => JsonValue`
  option on `agentCoreSource` replaces the builder entirely (the
  pluggable escape hatch, R3 §6.3).

**Session-id derivation** (`deriveSessionId(chatId: string): string`):
sanitize to `[A-Za-z0-9-_]` (other chars → `-`), prefix `chat-`,
and always append `-` + FNV-1a-64 hex of the original chatId (the
unconditional hash suffix keeps crafted chatIds from colliding with
another chat's derived id); pad by repeating the hash to reach ≥33;
if > 256, truncate the sanitized middle keeping prefix + hash
suffix (total 256). Explicit `sessionId` overrides are validated
against the same pattern (CRLF rejected). Result
always matches `^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$`. Deterministic per
chat (warm microVM), server-derived only (never client-supplied
verbatim; R3 §8.3). Explicit `sessionId` option overrides. When no
chatId exists, behavior splits by history mode (R-INT-09 Q-E3-3):
**stateless** (default) mints a fresh id per run from
`generateId()` padded by the same algorithm — history is
authoritative (ADR-012), so the session id is only a warm-microVM
pin and a per-run mint is safe (TC-N07a: 33–256 chars, valid
charset, distinct across runs); **sessionful** with no chatId and
no explicit `sessionId` override throws
`AdapterConfigurationError` at run start, before the transport is
invoked — minting a fresh session every run would silently defeat
session pinning and agent-side dedupe (TC-N07b). An explicit
invalid `sessionId` remains a configuration error (TC-N05).
`chatId` is per-run input, so the guard is a run-start failure,
never a factory-time one.

### 6.4 SSE pipeline

`src/agentcore/sse.ts` — pure incremental parser:

```ts
export type SseFrame = {
  readonly event?: string | undefined;
  readonly data: string;
  readonly id?: string | undefined;
  /** Reconnection delay hint from a `retry:` field, when present. */
  readonly retry?: number | undefined;
};

export type SseParserOptions = {
  readonly maxFrameBytes?: number;   // default 10_000_000
  readonly onWarning?: (warning: AdapterWarning) => void;
  readonly signal?: AbortSignal | undefined;  // pulls race abort
};

export function parseSseStream(
  bytes: AsyncIterable<Uint8Array>,
  options?: SseParserOptions,
): AsyncGenerator<SseFrame>;
```

The parser stays spec-pure SSE; NDJSON tolerance lives in the source
layer (§6.6, ADR-027), never here. Rules: incremental `TextDecoder`
(`{stream: true}`); frames split on
blank lines; `\n` and `\r\n` line endings; multiple `data:` lines
joined with `\n`; `event:`/`id:`/`retry:` fields parsed (`retry` surfaced as
`SseFrame.retry`, R-INT-10; the adapter itself does not reconnect
on it); `:` comment lines ignored (heartbeats); a final frame
without trailing blank line is flushed at EOF; frame byte cap →
`UpstreamProtocolError`. Byte-split invariance is property-tested
(AC-22). Content-type branching happens in the source (§6.6), not the
parser.

### 6.5 Envelope normalizer (`src/agentcore/normalize.ts`)

Maps `SseFrame`s to canonical events for **TypeScript agents only**
(brief scope). Order (first match wins):

1. `frame.event === "error"` → `run-error` (`upstream-protocol`).
2. `data` JSON-parses (one extra decode attempt when the result is a
   string that itself parses as a JSON object/array — double-encoding
   tolerance, R3 §8.5; a successful extra decode warns
   `double-encoded-payload`):
   - string → text shorthand (§6.5.1).
   - object accepted by the injected seam's `isEvent`
     (`StrandsDialectPort`, §2.1; the dialect's
     `isStrandsStreamEvent`) → Strands translator (seam
     `translate`, with the normalizer's runId/signal forwarded;
     emitted runId/sequence are re-stamped by the normalizer
     regardless). **Without a translator** (`./agentcore` used
     unwrapped with no `strandsTranslator`), an object whose
     `type` is a Strands wire discriminator (`modelStreamUpdateEvent`,
     `contentBlockEvent`, `modelMessageEvent`,
     `toolStreamUpdateEvent`, `toolResultEvent`,
     `beforeInvocationEvent`, `afterInvocationEvent`,
     `beforeModelCallEvent`, `afterModelCallEvent`,
     `beforeToolsEvent`, `afterToolsEvent`, `beforeToolCallEvent`,
     `afterToolCallEvent`, `messageAddedEvent`, `interruptEvent`,
     `agentResultEvent`) fails the run with a configuration error
     naming the missing wiring (ADR-037): recognition is by
     discriminator name only — no dialect logic lives in
     `agentcore` (FF-1) — and the run never silently completes
     empty. The root `agentCoreSource` is pre-wired (§10.1), so
     this failure is reachable only from the unwrapped subpath.
   - object passing `isCanonicalEvent` — which requires the base
     fields `runId: string` + `sequence: number` **plus** variant
     fields (RC-12) → canonical passthrough, re-stamped with the
     run's `runId` and gapless `sequence` at the normalizer (RC-16);
     wire run identity never leaks into the pipeline.
   - object passing the field-based legacy guard (§6.5.2) → legacy
     mapper. Discrimination is by **fields**, never by `type` string
     alone: type strings collide across dialects (canonical
     `text-delta` is `{blockId, delta, runId, sequence}`; legacy
     `text-delta` is `{text}`).
   - `{ text: string }` → text shorthand.
   - `{ data: X }` → recurse into `X` (one level; guards the
     `{data: WireEvent}` double-wrap from `bedrock-agentcore` TS
     serialization, R3 §3.2).
   - `{ error: string }` → `run-error`.
   - otherwise → `raw` + `unknown-envelope` warning (strict mode:
     throw `UpstreamProtocolError`).
3. `data` does not parse → raw text shorthand (TS raw string yields).
4. `data: [DONE]` is *not* an AgentCore sentinel; if seen, ignore with
   `unknown-envelope` warning.

The normalizer owns a per-run sequence counter: every canonical
event it emits (shorthand, legacy, Strands-translated, and canonical
passthrough) carries the run's `runId` and a real monotonic
`sequence` (RC-16); passthrough frames are re-stamped, never
forwarded with wire identity.

A stream that ends without terminal evidence (`agentResultEvent` at
the dialect layer; a canonical terminal at the source layer) settles
`run-error` with code `upstream-protocol` after flushing partial
content. EOF is never synthesized into a successful finish. A
pending model-step failure at EOF settles `run-error` classified
from that failure. Text shorthand (§6.5.1) is the one dialect that
completes at EOF: non-empty shorthand text closes its block and
finishes `stop`; an empty or zero-frame stream is not shorthand and
settles `run-error`. Frame pulls race the abort signal; abort
settlement closes open shorthand/legacy/canonical blocks before
`run-aborted` and never emits `step-finished` for the dropped step.
Warnings flow through a single sink per run
(`context.warn ?? options.onWarning ?? strands.onWarning`), so one
handler registered in two places still receives each warning once.

#### 6.5.1 Text shorthand

Bare text payloads (agents yielding strings or `{text}`) are normalized
to explicit canonical framing: the normalizer maintains one open text
block + implicit step; first text opens `run-started`/`step-started`/
`text-start` as needed; stream end closes them and emits
`run-finished {finishReason: "stop"}`. Shorthand never mixes with
Strands-event framing in one stream: if a Strands/canonical event
arrives after shorthand text, open shorthand blocks close first.

#### 6.5.2 Legacy WireEvent dialect

The user's existing agent (`lib/wire.ts` in her app) yields
`{data: WireEvent}` where WireEvent types are: `text-delta`,
`reasoning-delta`, `tool-input-start`, `tool-input-delta`, `tool-call`,
`tool-output`, `tool-output-error`, `tool-progress`, `citation`,
`usage`, `error`, `done`. The legacy guard is field-based (RC-12):
`type` in the legacy set **and** the legacy field shape present
(e.g. `text-delta`/`reasoning-delta` carry `text: string` and no
`delta`; `tool-call` carries the assembled input) **and** the
canonical base fields absent — a frame with `runId`/`sequence` is
canonical, never legacy. The mapper translates: text/reasoning deltas
→ shorthand-framed canonical deltas (block ids `text-0`/`reasoning-0`,
switching closes the other — mirroring her route's behavior);
`tool-input-start` → canonical `tool-input-start` with
`providerExecuted: true` (same server-executed source, RC-3, F3.2);
`tool-call` → `tool-input-available` with `providerExecuted: true`
(server-executed, RC-3); `tool-output` →
`tool-output-available` (content via §4.1 output rules, files via
the §5.6 descriptor mapping — RC-2);
`tool-progress` → `tool-progress` with its `toolCallId`; `citation` →
citation mapping (§5.3) from the raw citation object, with the
documents registry threaded from `options.strands.documents`
(ADR-036): web citations dedupe by url+title → `source` (url);
document citations resolve via `documentIndex` → registry →
`source` (document); unresolved → `strands-citation` data +
`citation-document-unresolved`; `usage` → held
for the terminal event; `done` → `run-finished` with the
stopReason mapped by the amended §5.3 table (`endTurn→stop`,
`maxTokens→length`, `toolUse→tool-calls`,
`contentFiltered|refusal→content-filter`,
`interrupt|checkpoint→interrupted`, `cancelled→aborted`,
`limitStructuredOutputAttempts→error`, `pauseTurn`/unknown→
`other`; absent `stopReason` → `stop`); `error` → `run-error`.
Terminal framing: a finished terminal (`done`) closes the implicit
step with the terminal reason (`step-finished` then
`run-finished`); error and cancelled terminals emit **no**
`step-finished` (open blocks close, then `run-error`/`run-aborted`
— F33/F14 framing). The guard and mapper are the single legacy
implementation in `src/agentcore/legacy-*.ts` (ADR-036);
`isLegacyWireEvent`/`LegacyWireEvent` export from `./agentcore`
at `@beta` (§10.6). This makes her current deployed
agent work with zero agent-side changes (AC-27).

### 6.6 Source assembly and error mapping (`src/agentcore/source.ts`)

```ts
export type AgentCoreSourceOptions = {
  readonly transport: AgentCoreTransport;
  readonly sessionId?: string | ((input: CanonicalRunInput) => string) | undefined;
  /** Server-derived end-user id (ADR-026, RC-14). A function receives
   *  the run input + context (incl. `context.request` for session
   *  lookup). Never derived from client-supplied body fields. */
  readonly runtimeUserId?: string | ((input: CanonicalRunInput, context: RunContext) => string | undefined) | undefined;
  readonly payload?: BuildPayloadOptions | undefined;
  readonly buildPayload?: ((input: CanonicalRunInput, context: RunContext) => JsonValue) | undefined;
  readonly parseEvent?: ((frame: SseFrame) => CanonicalEvent | readonly CanonicalEvent[] | undefined) | undefined;
  readonly strictEnvelopes?: boolean;   // default false
  /** Warning sink; precedence `context.warn ?? onWarning ??
   *  strands.onWarning` (one sink per run). */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Per-frame byte cap for SSE/NDJSON bodies (default 10 MB). */
  readonly maxFrameBytes?: number | undefined;
  readonly strands?: StrandsDialectOptions | undefined;
  readonly retry?: { readonly maxAttempts?: number; readonly baseDelayMs?: number } | undefined;
  /** Strands dialect seam (ADR-037). The root `agentCoreSource`
   *  defaults this to `strandsDialectTranslator`; the `./agentcore`
   *  subpath export leaves it unset (§6.5 missing-translator
   *  behavior). */
  readonly strandsTranslator?: StrandsDialectPort | undefined;
};

export function agentCoreSource(options: AgentCoreSourceOptions): CanonicalEventSource;
```

Pipeline: build payload (resolving `runtimeUserId` into the invoke
request) → `transport.invoke` → branch on result:
`status >= 400` → read bounded body (≤ 64 KB) → `UpstreamTransportError`
→ `run-error` (the handler commits the `Response` before the source
runs, so transport failures surface as masked `error` chunks with
full detail in server logs via `onError` — ADR-020; there is no 502
path). Framing: `contentType` includes `text/event-stream` → SSE
pipeline (§6.4). **NDJSON tolerance** (ADR-027, RC-12): content-type
`application/x-ndjson`, or a body whose first non-empty line starts
with `{` and contains no `data:` framing → each line is one frame
(`{data: line}`) fed to §6.5; detection peeks the first line
(bounded) before committing to a framing. `application/json` →
collect body (cap 10 MB), parse once: string → text shorthand
terminal; object → normalize as a single frame through §6.5 rules,
then `run-finished` — **except** an object that normalizes to `raw`
becomes a `strands-response` data event carrying the JSON +
`non-streaming-response` warning, then `run-finished` (RC-13; no
assistant text is fabricated from unknown JSON). Unparseable →
`run-error`. Other content types → NDJSON detection, else text
shorthand.

Retries: **opt-in only** (`retry.maxAttempts`, default 1 = no retry;
`maxAttempts`/`baseDelayMs` must be positive integers, validated at
the factory). Retries apply only to retryable transport errors
(408/409/425/429/500/502/503/504) that occur **before the first
canonical event is emitted** — including retryable response-body
failures before the first event, which the stream layer rethrows to
the retry policy; exponential backoff `baseDelayMs * 2^(attempt-1)`
(default base 250 ms), abort interrupts the wait. Never retry after
bytes were emitted (R3 §8.9).

A stream that ends without terminal evidence (`agentResultEvent` at
the dialect layer; a canonical terminal at the source layer) settles
`run-error` with code `upstream-protocol` after flushing partial
content. EOF is never synthesized into a successful finish. A
pending model-step failure at EOF settles `run-error` classified
from that failure. Body/parse failures settle `run-started` +
`run-error`, never a bare terminal. Transport and status errors
serialize fixed adapter text (status code plus adapter-authored
hints); upstream body excerpts and SDK exception text travel only
in `cause`. `parseEvent` output is re-stamped through the run
stamper and its terminal ends the run. A pre-aborted signal settles
`run-started` + `run-aborted` with zero transport invokes.

Abort: `context.signal` → transport request signal + `destroy()` in
`finally`; downstream cancel stops iteration and destroys the stream.
Server-side stop is best-effort/cooperative (documented, R3 §4);
`StopRuntimeSession` is never called by the adapter (DECISIONS
D-R3-5).

Also exported: `fromSdkOutput(output, options?)` and
`fromFetchResponse(response)` adapters producing `AgentCoreInvokeResult`
for consumers who already made the call (R3 §6.1).

---

## 7. Next.js integration

### 7.1 Route handler factory (`src/next/route-handler.ts`)

```ts
export type RouteHandlerOptions<UI_MESSAGE extends UIMessage = UIMessage> = {
  readonly source: CanonicalEventSource;
  readonly transforms?: readonly CanonicalEventTransform[] | undefined;
  readonly observers?: StreamObservers | undefined;
  readonly generateId?: (() => string) | undefined;
  readonly formatError?: ((error: AdapterError) => string) | undefined;
  readonly sendReasoning?: boolean | undefined;
  readonly sendSources?: boolean | undefined;
  readonly sendUsage?: boolean | undefined;
  readonly sendLifecycleData?: boolean | undefined;
  readonly staticTools?: readonly string[] | undefined;
  readonly clientTools?: readonly string[] | undefined;
  /** Server system prompt (ADR-044): wins over client system
   *  messages, dropped with a `system-prompt-overridden` warning. */
  readonly systemPrompt?: string | undefined;
  /** Chunk-translation passthroughs (§5.6 option shapes). */
  readonly redactToolErrors?: boolean | undefined;
  readonly resolveFileUrl?: ((file: CanonicalFile) => string | undefined) | undefined;
  readonly onProtocolViolation?: "repair" | "fail" | undefined;
  readonly maxFileBytes?: number | undefined;
  readonly interruptedFinishReason?: FinishReason | undefined;
  readonly tools?: ToolSet | undefined;
  readonly dataSchemas?: DataPartSchemas | undefined;
  readonly metadataSchema?: StandardSchemaV1 | undefined;
  readonly maxBodyBytes?: number | undefined;
  readonly maxToolInputBytes?: number | undefined;
  readonly messageMetadata?: ((event: CanonicalEvent) => InferUIMessageMetadata<UI_MESSAGE> | undefined) | undefined;
  readonly onFinish?: ((event: RouteFinishEvent<UI_MESSAGE>) => void | Promise<void>) | undefined;
  readonly keepAliveMs?: number | undefined;
  readonly headers?: HeadersInit | undefined;
};

export type RouteFinishEvent<UI_MESSAGE extends UIMessage = UIMessage> = {
  readonly message: UI_MESSAGE;
  readonly messages: readonly UI_MESSAGE[];
  readonly outcome: RunOutcome;
  readonly chatId?: string | undefined;
};

export function createRouteHandler<UI_MESSAGE extends UIMessage = UIMessage>(
  options: RouteHandlerOptions<UI_MESSAGE>,
): (request: Request) => Promise<Response>;
```

`ToolSet`/`DataPartSchemas`/`StandardSchemaV1` are `ai` types (v6
surface). The factory validates options synchronously (missing
`source` → `AdapterConfigurationError`). The returned handler is
method-aware (RC-14): `POST` runs the chat flow; **`GET` answers
`204` with an empty body** (the `reconnectToStream` contract: 204 =
no resumable stream — resumable streams are out of v1, ADR-020
companion ruling D-R5-3 as modified); any other method → `405`.
Identity for AgentCore (`runtimeUserId`) is **not** a handler option:
it lives on `AgentCoreSourceOptions` (§6.6) and derives from
`RunContext.request` (ADR-026).

The consumer's route file (the <10-line happy path):

```ts
import { createRouteHandler } from "strands-ai-sdk-adapter/next";
import { agentCoreSource, createAgentCoreSdkTransport } from "strands-ai-sdk-adapter/agentcore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const POST = createRouteHandler({
  source: agentCoreSource({
    transport: createAgentCoreSdkTransport({
      agentRuntimeArn: process.env.AGENTCORE_RUNTIME_ARN!,
      region: process.env.AWS_REGION,
    }),
  }),
});
export const GET = POST; // answers 204 (no resumable stream in v1)
```

### 7.2 `createChatStream` (mid tier)

```ts
export type ChatStreamOptions<UI_MESSAGE extends UIMessage = UIMessage> =
  Omit<RouteHandlerOptions<UI_MESSAGE>, "tools" | "dataSchemas" | "metadataSchema" | "maxBodyBytes" | "headers" | "keepAliveMs"> & {
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
    /** Inbound request, placed on `RunContext.request` (ADR-026). */
    readonly request?: Request | undefined;
  };

export function createChatStream<UI_MESSAGE extends UIMessage = UIMessage>(
  input: CanonicalRunInput,
  options: ChatStreamOptions<UI_MESSAGE>,
): ReadableStream<InferUIMessageChunk<UI_MESSAGE>>;
```

Pipeline inside: compose signal (`request.signal`/`options.signal` +
timeout via `AbortSignal.any`); build the `RunContext` (including
`request` when provided — the route handler always passes it, §7.3);
`source.run(input, context)` →
transforms (array order; they observe real dialect sequences, §3.4)
→ sequence re-stamping (gapless) → observers tap →
canonical→chunks translator → pull-based `ReadableStream` bridge
(§3.1 `bridge.ts`: one `iterator.next()` per `pull`, `cancel` →
`iterator.return()` + abort internal controller). `onFinish` fires
after the stream settles, with the accumulated messages built by
`accumulate.ts` (redaction applied, §3.6) merged by
`canonicalToUIMessages` into the single finish message (§4.2 merge
rule, ADR-030); observer/onFinish promise
rejections are caught and routed to `observers.onError` (never break
the stream, ES-24).

The finish message is selected boundary-aware: content produced or
changed by this run only. A run that produced no assistant content
finishes with an empty assistant message under the run's message id
and leaves history unchanged; a previous assistant answer is never
re-issued as the finish message. A continuation merge keeps the
frontier assistant's id.

`ChatStreamOptions` inherits the §7.1 `systemPrompt` and
chunk-translation passthroughs; a server `systemPrompt` differing
from the run input's overrides it with a `system-prompt-overridden`
warning. `timeoutMs` must be a positive integer (factory throws
`AdapterConfigurationError`). Canonical events are frozen (shallow)
before transforms and observers see them; observer `onFinish` runs
after pending `onEvent`/`onError` promises settle. `generateId`
results are repaired per run: empty/non-string results fall back to
the default generator, duplicates are suffixed, both with an
`id-collision` warning. The `RunContext` carries a `warn` sink so
sources emit run warnings to the run's observers exactly once.

### 7.3 Request handling

`parseChatRequest` (`src/ai-sdk/request.ts`):

```ts
export type ParsedChatRequest<UI_MESSAGE extends UIMessage = UIMessage> = {
  readonly chatId?: string | undefined;
  readonly messages: readonly UI_MESSAGE[];
  readonly trigger: "submit-message" | "regenerate-message";
  readonly messageId?: string | undefined;
  readonly extra: Readonly<Record<string, JsonValue>>;
  readonly turn: TurnClassification;
};

export type ParseChatRequestOptions = {
  readonly maxBodyBytes?: number | undefined;   // default 10_000_000
  readonly tools?: ToolSet | undefined;
  readonly dataSchemas?: DataPartSchemas | undefined;
  readonly metadataSchema?: StandardSchemaV1 | undefined;
};

export async function parseChatRequest<UI_MESSAGE extends UIMessage = UIMessage>(
  request: Request,
  options?: ParseChatRequestOptions,
): Promise<ParsedChatRequest<UI_MESSAGE>>;

export function classifyTurn(
  messages: readonly UIMessage[],
  trigger: "submit-message" | "regenerate-message",
): TurnClassification;
```

Behavior: content-type must be `application/json` (else
`AdapterInputError` 415); body read with byte cap (413 over cap);
JSON parse (400 on failure); structural validation (`messages` array
of `{id, role, parts}` — 400 with `issues`); when `tools`/schemas are
provided, `validateUIMessages` from `ai` runs and its failure → 400.
History-conversion failures (`AdapterInputError` from §4.3/§4.4
strictness — duplicate toolCallIds, unpaired non-final tool calls,
blank latest user turn, unsupported inbound media) are likewise
pre-stream → 400.
Unknown extra body fields are preserved in `extra` (custom
`prepareSendMessagesRequest` bodies are supported by handing
`messages` to lower tiers directly, R1 §2.1). `classifyTurn`:
`trigger: "regenerate-message"` → `regenerate`; else last message
assistant with terminal tool parts awaiting continuation →
`tool-continuation`; last assistant with `approval-responded` parts →
`approval-continuation`; last assistant with a
`data-strands-interrupt` part + a following user data part
`data-strands-interrupt-response` → `interrupt-resume`; else
`submit`. Uses the exported AI SDK predicates where they exist
(`lastAssistantMessageIsCompleteWithToolCalls`, …) rather than
reimplementing (R1 §7.3).

Handler flow: `GET` → `204` (RC-14); `POST` → parse (pre-stream
errors → JSON `{error: {code, message, issues?}}` with mapped
status, §8) → build `CanonicalRunInput`
(`uiMessagesToCanonical` + system lift + `chatId` + `metadata` from
`extra.metadata` when it is a JSON object) → `createChatStream`
(with `request` set, so `RunContext.request` reaches sources) →
`createUIMessageStreamResponse({
stream, headers, keepAliveMs })`. Response headers come from the AI
SDK helper (the five `UI_MESSAGE_STREAM_HEADERS`, R1 §2.2); consumer
`headers` merge over them. The `Response` returns immediately; the
stream pumps lazily via `pull`.

Continuation message-id: when `turn` is `tool-continuation` or
`approval-continuation`, `start.messageId` reuses the last assistant
message's id (continuation semantics, R1 §5.6); otherwise a fresh id
is minted. Persistence is the consumer's: `onFinish` delivers the
final message (the §4.2 merge of the accumulated sequence);
README documents the save pattern (DECISIONS D-R1-16).

Example routes must set `export const runtime = "nodejs"`,
`export const dynamic = "force-dynamic"`, and a `maxDuration` sized to
the longest agent run (R4 §5). The library itself never imports `next`.

---

## 8. Errors

Typed hierarchy per R5-B §7 (ES-25):

```ts
export type AdapterErrorCode =
  | "configuration" | "invalid-input" | "upstream-transport"
  | "upstream-protocol" | "protocol-violation" | "tool-input-parse"
  | "tool-input-too-large" | "observer" | "invariant" | "unknown";

export abstract class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly retryable: boolean;
  readonly statusCode?: number | undefined;
  // cause via Error options; marker: Symbol.for("strands-ai-sdk-adapter.AdapterError")
  static isInstance(value: unknown): value is AdapterError;
  toJSON(): SerializedAdapterError;
}

export class AdapterConfigurationError extends AdapterError {}  // code configuration
export class AdapterInputError extends AdapterError {           // invalid-input
  readonly issues?: readonly string[] | undefined;
}
export class UpstreamTransportError extends AdapterError {}     // upstream-transport
export class UpstreamProtocolError extends AdapterError {}      // upstream-protocol
export class ProtocolViolationError extends AdapterError {}     // protocol-violation
export class ToolInputParseError extends AdapterError {}        // tool-input-parse
export class ToolInputTooLargeError extends AdapterError {}     // tool-input-too-large
export class ObserverError extends AdapterError {}              // observer
export class AdapterInvariantError extends AdapterError {}      // invariant

export type SerializedAdapterError = {
  readonly name: string;
  readonly code: AdapterErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly statusCode?: number | undefined;
};

export function serializeError(error: unknown): SerializedAdapterError;
export function toAdapterError(error: unknown): AdapterError;
```

Channel policy (R5-B §7.2; the load-bearing rule: **once the first
chunk is committed, nothing throws across the stream boundary**):

| Failure | Channel |
|---|---|
| Bad options/config | Synchronous throw from factory |
| Source-detected configuration failure after the `Response` is returned (e.g. missing `invokeTool` port, §5.7) | `run-error` carrying `AdapterConfigurationError` → masked `error` chunk (HTTP 200); never HTTP 500 — the `Response` already left (ADR-020, F1.6) |
| Invalid request (pre-stream) | `AdapterInputError` → HTTP 400/413/415 JSON body |
| Upstream transport/protocol failure mid-stream | `run-error` → `error` chunk (masked by default); open blocks closed first; no `finish` |
| Tool input parse / oversized | `tool-input-error`; run continues |
| Tool execution failure | `tool-output-error`; never promoted |
| Protocol violation, `fail` mode | `run-error` |
| Adapter invariant violation | Throw in dev/test; masked `run-error` + `onError` report in production |
| Observer/onFinish throws | Caught → `ObserverError` → `observers.onError`; stream unaffected |
| Abort | `run-aborted` outcome; never an error chunk (§5.6) |

Serialization allowlist: `name`, `code`, `message`, `retryable`,
`statusCode` — never `stack`, `cause` chains, URLs, payloads, ARNs.
Client-visible `errorText` defaults to `"An error occurred."`;
`formatError` opts into richer text and receives the full typed error
server-side. Non-`Error` throws are wrapped then classified
(`toAdapterError`). HTTP status mapping (pre-`Response` failures
only): `invalid-input` → 400 (413
for body-cap, 415 for content-type, carried on `statusCode`),
`configuration` → 500, everything else pre-stream → 500.

Serialized error messages are adapter-authored fixed text; foreign or
upstream text (exception messages, response bodies, ARNs, URLs) appears
only in `cause`. Server-side observers receive the live `AdapterError`
with its cause chain intact (detail registry keyed by the serialized
object); the wire and client channels carry only the allowlisted shape.
Tool-result error text is content and passes through; adapter-synthesized
tool errors use fixed text.
Source-run configuration failures follow the `run-error` row above,
not this mapping (F1.6).

---

## 9. Pluggability

### 9.1 Transform pipeline (primary)

```ts
export type CanonicalEventTransform = (
  events: AsyncIterable<CanonicalEvent>,
  context: TransformContext,
) => AsyncIterable<CanonicalEvent>;

export type TransformContext = {
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly input: CanonicalRunInput;
  readonly warn: (warning: AdapterWarning) => void;
};

export type CanonicalEventTransformFactory = () => CanonicalEventTransform;

export function composeTransforms(
  transforms: readonly (CanonicalEventTransform | CanonicalEventTransformFactory)[],
): CanonicalEventTransform;

export function mapEvents(
  map: (event: CanonicalEvent, context: TransformContext) =>
    CanonicalEvent | readonly CanonicalEvent[] | undefined,
): CanonicalEventTransform;

export function toTransformStream(
  transform: CanonicalEventTransform,
  context: TransformContext,
): TransformStream<CanonicalEvent, CanonicalEvent>;
```

Semantics: transforms apply in array order (`transforms[0]` sees
inbound events first). A transform may drop, synthesize, buffer/
coalesce, or fail the stream by throwing an `AdapterError` (driver
converts to `run-error`). Per-run state lives in the generator frame.
Factory form exists because `TransformStream` instances are single-use
(Mastra precedent, R5-B §6.2). Transforms observe real monotonic
dialect sequences and may order/correlate by them (RC-16); they never
need to *manage* sequencing — the pipeline re-stamps gaplessly after
all transforms (§3.4). Synthesized events should carry the sequence
of the event that prompted them (or the last seen sequence);
re-stamping makes the choice safe.

### 9.2 Observers (secondary, cannot mutate)

```ts
export type StreamObservers = {
  readonly onRunStarted?: (event: RunStartedEvent) => void | Promise<void>;
  readonly onEvent?: (event: CanonicalEvent) => void | Promise<void>;
  readonly onWarning?: (warning: AdapterWarning) => void | Promise<void>;
  readonly onError?: (error: AdapterError) => void | Promise<void>;
  readonly onFinish?: (outcome: RunOutcome) => void | Promise<void>;
};
```

Return values ignored; exceptions caught → `ObserverError` →
`onError`; outstanding observer promises are awaited at stream end
before `onFinish` resolves (persistence hooks complete). Observers
cannot drop/reorder/mutate events (the AG-UI blur is rejected, R5-B
§6.2).

### 9.3 Worked mini-example (normative shape; full version in examples/)

```ts
import { mapEvents, type CanonicalEventTransform } from "strands-ai-sdk-adapter/core";

// Redact email addresses from streamed text before they reach the browser.
export const redactEmails: CanonicalEventTransform = mapEvents((event) => {
  if (event.type !== "text-delta") return event;
  const redacted = event.delta.replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    "[redacted]",
  );
  return { ...event, delta: redacted };
});
```

Inserted via `createRouteHandler({ source, transforms: [redactEmails] })`
— neither SDK's code is touched; the transform sees only canonical
events. Transforms that emit `data` events use dash-form names
(§3.2); the `strands-*` namespace is reserved for the adapter
(`data-name-reserved` otherwise). (Note: delta-level redaction can miss addresses split across
deltas; the shipped example buffers per block — spec requires the
example to be correct, this mini-example shows the shape.)

### 9.4 Registration points and non-pluggable surface

Pluggable in v1:

- **Sources:** any `CanonicalEventSource` (custom dialect = write a
  source; the canonical union is the contract).
- **Transforms/observers:** §9.1/§9.2.
- **Transports:** any `AgentCoreTransport`; `buildPayload` and
  `parseEvent` hooks on `agentCoreSource`.
- **Message conversion:** `convertDataPart`, `documents` registry,
  `resolveFileUrl`, `staticTools`/`clientTools` declarations
  (`clientTools` honored only for sources that park execution —
  core resolves and locks `providerExecuted` at start and the
  chunk edge forwards the locked value, §5.6/ADR-031).
- **Sinks:** `canonicalToUIMessageChunks` and `accumulate` are exported
  primitives; a custom sink implements `CanonicalEventSink`.
- **Identity/time:** `generateId` injection everywhere ids are minted;
  `AbortSignal` injection on every run.

Not pluggable in v1 (and why):

- **Chunk-level remapping** (canonical → non-AI-SDK wire formats):
  transforms operate on canonical events, which covers remapping
  needs; a second wire dialect would need its own sink subpath
  (additive later, e.g. AG-UI out).
- **AI SDK major selection:** one code path emits the v6∩v7 subset;
  there is no `version` option (R4's Mastra-style flag is rejected —
  DECISIONS D-R4-2). A future v8-only feature set ships as a new major.
- **Resumable streams:** no stream store in v1; the handler answers
  `GET` with `204` so `reconnectToStream` semantics hold at HTTP
  level (RC-14). `createChatStream` chunk production is
  connection-independent, so resumption can be added additively.
- **Client-tool execution bridging:** history conversion + turn
  classification ship; executing browser tools mid-run via interrupts
  is v1.1 (canonical approval/interrupt variants already exist).

### 9.5 Run-level wrapping

Retry-a-whole-run, fan-out, and caching wrap the
`CanonicalEventSource` port (run granularity), documented explicitly
so nobody builds an onion on transforms (R5-B §6.2).

---

## 10. Public API surface (complete)

Every export carries TSDoc + a release tag (`@public` for the surface
below; `@beta` for `strands-sdk` helpers until a real consumer
validates them, R5 §5.1). API Extractor golden (`etc/*.api.md`) is
the tripwire (ES-36).

### 10.1 `.` (root barrel — re-exports + compositions only)

`src/index.ts` is re-exports plus the `src/compose.ts` compositions
only — no logic beyond wiring, no blanket `export *` from subpaths
(name-collision and surface-control reasons; the wrapped/unwrapped
`agentCoreSource` distinction stays explicit, ADR-037). The root
import must not hard-require optional peers at module load (the AWS
SDK stays lazily imported inside the SDK transport).

Compositions (root-only, `src/compose.ts`):

```ts
/** Pre-wired: defaults `strandsTranslator` to
 *  `strandsDialectTranslator` unless overridden (ADR-037). */
export function agentCoreSource(options: AgentCoreSourceOptions): CanonicalEventSource;

export type TranslateStrandsStreamOptions<UI_MESSAGE extends UIMessage = UIMessage> =
  CanonicalToChunkOptions<UI_MESSAGE> & {
    readonly strands?: StrandsToCanonicalOptions | undefined;
    readonly observers?: StreamObservers | undefined;
  };

/** `canonicalToUIMessageChunks(strandsEventsToCanonical(events,
 *  options?.strands), options)`; `observers.onWarning` is mapped
 *  onto the chunk `onWarning` sink (both fire; observer failures
 *  never break the stream). */
export function translateStrandsStream<UI_MESSAGE extends UIMessage = UIMessage>(
  events: AsyncIterable<unknown>,
  options?: TranslateStrandsStreamOptions<UI_MESSAGE>,
): AsyncGenerator<InferUIMessageChunk<UI_MESSAGE>, RunOutcome>;

/** `canonicalToStrandsMessages(uiMessagesToCanonical(messages,
 *  options).messages, options)`. */
export function toStrandsInput(
  messages: readonly UIMessage[],
  options?: UiToCanonicalOptions & CanonicalToStrandsOptions,
): StrandsHistory;
```

Curated re-exports (the complete root surface as built; every name
below appears in `etc/strands-ai-sdk-adapter.api.md`):

- Next edge: `createRouteHandler`, `createChatStream`,
  `RouteHandlerOptions`, `ChatStreamOptions`, `RouteFinishEvent`.
- AgentCore: `agentCoreSource` (the wrapped composition above),
  `createAgentCoreHttpTransport`, `createAgentCoreSdkTransport`,
  `AgentCoreSourceOptions`, `AgentCoreHttpTransportOptions`,
  `AgentCoreSdkTransportOptions`, `AgentCoreTransport`.
- Strands dialect: `strandsAgentSource`, `strandsEventSource`,
  `StrandsAgentSourceOptions`, `StrandsAgentCreateContext`,
  `strandsDialectTranslator`, `strandsEventsToCanonical`,
  `StrandsToCanonicalOptions`, `isStrandsStreamEvent`,
  `canonicalToStrandsMessages`, `CanonicalToStrandsOptions`,
  `StrandsHistory`, `strandsMessagesToCanonical`.
- AI SDK converters: `uiMessagesToCanonical`,
  `UiToCanonicalOptions`, `canonicalToUIMessages`,
  `CanonicalToUiOptions`, `canonicalToUIMessageChunks`,
  `CanonicalToChunkOptions`, `normalizeFinishReason`.
- Canonical core: `CANONICAL_PROTOCOL_VERSION`, `isCanonicalEvent`,
  `CanonicalEvent`, `CanonicalEventType`, `CanonicalFinishReason`,
  `TokenUsage`, `CanonicalCitation`, `CanonicalDataPart`,
  `CanonicalFile`, `CanonicalFileLocation`, `CanonicalFilePart`,
  `CanonicalMessage`, `CanonicalPart`, `CanonicalReasoningPart`,
  `CanonicalRole`, `CanonicalSource`, `CanonicalSourcePart`,
  `CanonicalStepStartPart`, `CanonicalTextPart`,
  `CanonicalToolCallPart`, `CanonicalToolResultContent`,
  `CanonicalToolResultPart`, `JsonValue`, `ToolApprovalState`,
  `DocumentRegistryEntry`, `CanonicalEventSink`,
  `CanonicalEventSource`, `CanonicalRunInput`, `RunContext`,
  `RunOutcome`, `StrandsDialectOptions`, `StrandsDialectPort`,
  `TurnClassification`, `composeTransforms`, `mapEvents`,
  `CanonicalEventTransform`, `CanonicalEventTransformFactory`,
  `TransformContext`, `StreamObservers`, `AdapterWarning`,
  `AdapterWarningCode`, `accumulateMessage`,
  `AccumulateMessageResult`.
- Errors: `AdapterError`, `AdapterConfigurationError`,
  `AdapterInputError`, `AdapterInvariantError`, `ObserverError`,
  `ProtocolViolationError`, `ToolInputParseError`,
  `ToolInputTooLargeError`, `UpstreamProtocolError`,
  `UpstreamTransportError`, `isAdapterError`, `AdapterErrorCode`,
  `SerializedAdapterError`.

Root compositions return the built shapes: `translateStrandsStream`
is an `AsyncGenerator<chunk, RunOutcome>` (not a `ReadableStream`;
wrap with `toReadableStream`/`createChatStream` for HTTP), and
`toStrandsInput` returns `StrandsHistory`.

### 10.2 `./core`

The complete `./core` surface as built (every name appears in
`etc/strands-ai-sdk-adapter.core.api.md`):

Types: `JsonValue`, `ToJsonValueOptions`, `CanonicalMessage`,
`CanonicalPart`, `CanonicalTextPart`, `CanonicalReasoningPart`,
`ReasoningProviderData`, `CanonicalToolCallPart`,
`ToolApprovalState`, `CanonicalToolResultPart`,
`CanonicalToolResultContent`, `CanonicalFile`,
`CanonicalFileLocation`, `CanonicalFilePart`, `CanonicalSource`,
`CanonicalSourcePart`, `CanonicalCitation`,
`CanonicalCitationLocation`, `CanonicalDataPart`,
`CanonicalStepStartPart`, `CanonicalRole`, `CanonicalEvent`,
`CanonicalEventBase`, `CanonicalEventType`, `CanonicalEventOf`,
`CanonicalEventByType`, `CanonicalFinishReason`, `TokenUsage`,
`RunStartedEvent`, `RunFinishedEvent`, `RunErrorEvent`,
`RunAbortedEvent`, `StepStartedEvent`, `StepFinishedEvent`,
`TextStartEvent`, `TextDeltaEvent`, `TextEndEvent`,
`ReasoningStartEvent`, `ReasoningDeltaEvent`, `ReasoningEndEvent`,
`ToolInputStartEvent`, `ToolInputDeltaEvent`,
`ToolInputAvailableEvent`, `ToolInputErrorEvent`,
`ToolOutputAvailableEvent`, `ToolOutputErrorEvent`,
`ToolOutputDeniedEvent`, `ToolApprovalRequestedEvent`,
`ToolApprovalRespondedEvent`, `ToolProgressEvent`, `SourceEvent`,
`FileEvent`, `InterruptRequestedEvent`, `DataEvent`, `RawEvent`,
`CanonicalRunInput`, `RunContext`, `RunOutcome`,
`TurnClassification`, `CanonicalEventSource`, `CanonicalEventSink`,
`StrandsDialectPort`, `StrandsDialectOptions`,
`DocumentRegistryEntry`, `AdapterWarning`, `AdapterWarningCode`,
`AdapterErrorCode`, `AdapterErrorOptions`, `SerializedAdapterError`,
`CanonicalEventTransform`, `CanonicalEventTransformFactory`,
`TransformContext`, `StreamObservers`, `TranslatorState`,
`TranslatorPhase`, `TranslatorOptions`, `TransitionResult`,
`ChunkEmitter`, `ChunkEmitterResult`, `TranslatorIntent`,
`TranslatorDriverHooks`, `DeferredStepFinish`, `TextBlockState`,
`ReasoningBlockState`, `ToolCallState`, `ToolCallStatus`,
`DataNameValidation`, `ReadableStreamLike<T>`,
`ToReadableStreamOptions`, `AccumulateMessageResult`.

Values: `CANONICAL_PROTOCOL_VERSION`, `isCanonicalEvent`,
`assertNever`, `AdapterError` + 9 subclasses
(`AdapterConfigurationError`, `AdapterInputError`,
`AdapterInvariantError`, `ObserverError`, `ProtocolViolationError`,
`ToolInputParseError`, `ToolInputTooLargeError`,
`UpstreamProtocolError`, `UpstreamTransportError`),
`isAdapterError`, `isAdapterErrorCode`, `serializeError`,
`toAdapterError`, `ADAPTER_WARNING_CODES`, `isAdapterWarningCode`,
`DATA_NAME_PATTERN`, `RESERVED_DATA_NAMES`, `isValidDataName`,
`isReservedDataName`, `sanitizeDataName`, `validateDataName`,
`defaultGenerateId`, `DEFAULT_MAX_TOOL_INPUT_BYTES`,
`composeSignals(signals: readonly (AbortSignal | number |
undefined)[]): AbortSignal`, `onAbort(signal, handler): () =>
void`, `isCausedByAbort(error: unknown): boolean`,
`toReadableStream<T>(events: AsyncIterable<T>, options?:
ToReadableStreamOptions): ReadableStream<T>`,
`fromReadableStream<T>(stream: ReadableStream<T> |
ReadableStreamLike<T>): AsyncGenerator<T>`,
`toJsonValue(value: unknown, options?: ToJsonValueOptions):
JsonValue`, `isJsonValue(value: unknown): value is JsonValue`,
`composeTransforms`, `mapEvents`, `toTransformStream`,
`restampSequences`, `accumulateMessage(events:
AsyncIterable<CanonicalEvent>): Promise<AccumulateMessageResult>`
(canonical history form `{ messages, outcome }`, ADR-030),
`createTranslatorState`, `transition`, `driveTranslator` (driver
over `transition`, generic over output).

Integration additions to this list: `DocumentRegistryEntry` (moved
to core, ADR-036), `StrandsDialectPort` + `StrandsDialectOptions`
(core seam, ADR-037), `CanonicalFileLocation` (ADR-034), and
`DeferredStepFinish` (ADR-033). Trimmed at integration and **not**
public API: `createObserverRunner`/`ObserverRunner` and
`isJsonDeepEqual` remain internal helpers only (absent from the
golden; consumers use `StreamObservers` and the JSON guards
above).

### 10.3 `./ai-sdk`

The complete `./ai-sdk` surface as built (every name appears in
`etc/strands-ai-sdk-adapter.ai-sdk.api.md`):

`uiMessagesToCanonical`, `canonicalToUIMessages`,
`canonicalToUIMessageChunks`, `parseChatRequest`, `classifyTurn`,
`createUiMessageStreamResponse`, `normalizeFinishReason(reason:
string): FinishReason` (AI SDK `FinishReason`; subset-safe —
`interrupted → "other"`, ADR-032), and the types
`UiToCanonicalOptions`, `CanonicalToUiOptions`,
`CanonicalToChunkOptions` (§5.6), `ParseChatRequestOptions`,
`ParsedChatRequest`, `UiMessageStreamResponseOptions`,
`UiDataPartLike`, `DataPartSchemas`, `StandardSchemaV1`.

```ts
export type UiMessageStreamResponseOptions = {
  readonly headers?: HeadersInit | undefined;
  readonly keepAliveMs?: number | undefined;
  readonly status?: number | undefined;
};

/** Thin wrapper over the AI SDK `createUIMessageStreamResponse`
 *  (the `Ui` prefix avoids shadowing the SDK name, R-INT-10). */
export function createUiMessageStreamResponse<UI_MESSAGE extends UIMessage = UIMessage>(
  stream: ReadableStream<InferUIMessageChunk<UI_MESSAGE>>,
  options?: UiMessageStreamResponseOptions,
): Response;
```

Supporting types in public signatures: `UiDataPartLike` (the
`convertDataPart` input shape in `UiToCanonicalOptions`),
`DataPartSchemas` (= the AI SDK `UIDataPartSchemas`), and
`StandardSchemaV1` (the metadata-schema contract) are exported so
consumers can name them without importing `ai` internals.

### 10.4 `./strands`

The complete `./strands` surface as built (every name appears in
`etc/strands-ai-sdk-adapter.strands.api.md`). The legacy WireEvent
exports are **removed** from this subpath (ADR-036): no
`legacyEventsToCanonical`, `isLegacyWireEvent`, or `LegacyWireEvent`
here — see §10.6.

Structural types (§5.1): `StrandsRole`, `StrandsUsage`,
`StrandsCitation`, `StrandsCitationLocation`, `StrandsToolUseData`,
`StrandsS3Location`, `StrandsImageBlockData`,
`StrandsAudioBlockData`, `StrandsVideoBlockData`,
`StrandsDocumentBlockData`, `StrandsToolResultContentData`,
`StrandsToolResultData`, `StrandsReasoningBlockData`,
`StrandsContentBlockData`, `StrandsMessageData`,
`StrandsInterruptResponseData`, `StrandsToolUseStart`,
`StrandsContentBlockDelta`, `StrandsModelStreamEvent`,
`StrandsInterruptData`, `StrandsAgentResultData` (incl.
`checkpoint?: JsonValue`, ADR-035), `StrandsStreamEvent`,
`StrandsHistory`, `DocumentRegistryEntry` (core type, re-exported
for compatibility, ADR-036).

Guards and classifiers: `isStrandsStreamEvent`,
`isStrandsModelStreamEvent`, `classifyContentBlockData` →
`ClassifiedContentBlock`, `classifyToolResultContent` →
`ClassifiedToolResultContent`, `ClassifiedToolResult`.

Converters and helpers: `canonicalToStrandsMessages` →
`StrandsHistory` (the pre-1.0 clean rename of
`CanonicalToStrandsResult`; no alias), `CanonicalToStrandsOptions`,
`strandsMessagesToCanonical`, `StrandsMessagesToCanonicalOptions`,
`extractInterruptResponses`, `normalizeStopReason` →
`NormalizedStopReason` (§5.3), `strandsEventsToCanonical`,
`StrandsToCanonicalOptions` (§5.2), `strandsDialectTranslator`
(the `StrandsDialectPort` implementation, ADR-037).

Sources:

```ts
export function strandsEventSource(
  events: AsyncIterable<unknown> | (() => AsyncIterable<unknown>),
  options?: StrandsToCanonicalOptions,
): CanonicalEventSource;

export type StrandsAgentRunOptions = {
  readonly signal: AbortSignal;
  readonly sessionId?: string | undefined;
  readonly systemPrompt?: string | undefined;
  readonly interruptResponses: readonly StrandsInterruptResponseData[];
};

/** Direct tool execution, used ONLY for stateless approval resume
 *  (§5.7, RC-1). Receives the history-recorded input; returns the
 *  tool result in Strands wire shape. Implementations must reject
 *  for unknown tools rather than executing a normalized-name
 *  match; the source converts any rejection into an error result,
 *  so a rejection never fails the run (F1.3). The optional third
 *  parameter carries the run signal (ADR-039.6); implementations
 *  that can cancel an in-flight execution should honor it. */
export type InvokeToolFn = (
  toolName: string,
  input: JsonValue,
  signal?: AbortSignal,
) => Promise<StrandsToolResultData>;

export type StrandsAgentLike = {
  stream(
    messages: readonly StrandsMessageData[],
    options: StrandsAgentRunOptions,
  ): AsyncIterable<unknown>;
  readonly invokeTool?: InvokeToolFn | undefined;
};

export type StrandsAgentCreateContext = {
  /** `input.chatId ?? context.generateId()`. */
  readonly sessionId: string;
  readonly input: CanonicalRunInput;
};

export type StrandsAgentSourceOptions = {
  readonly createAgent: (
    context: StrandsAgentCreateContext,
  ) => StrandsAgentLike | Promise<StrandsAgentLike>;
  readonly history?: "stateless" | "sessionful" | undefined;  // default "stateless"
  /** Dialect options plus history-conversion passthroughs
   *  (`onUnsupportedMedia`, `maxFileBytes`); per-run `runId` and
   *  `signal` are always overridden by the run context. Nested to
   *  match `AgentCoreSourceOptions.strands` (R-INT-08). */
  readonly strands?: (StrandsToCanonicalOptions & CanonicalToStrandsOptions) | undefined;
};

export function strandsAgentSource(options: StrandsAgentSourceOptions): CanonicalEventSource;
```

`strandsAgentSource` stateless mode: fresh agent per run via
`createAgent`, seeded with `canonicalToStrandsMessages(input.messages)`
passed as `stream(messages, { signal, sessionId, systemPrompt,
interruptResponses })` (append semantics are safe on a fresh
agent, R2 §7.1). **Stateless approval-continuation** (RC-1):
before seeding, each approved frontier tool call is executed via
`agent.invokeTool(toolName, historyInput)` — **sequentially, in
history order** when several are approved (F1.5) — under this
port contract:

- `invokeTool` resolves with a `status:"error"`
  `StrandsToolResultData` for tool-level failures. The SDK's own
  tools already convert throws to error blocks, but custom `Tool`
  subclasses and the unknown-name path can reject; the source
  therefore **catches any `invokeTool` rejection** (and any
  malformed result) and appends a canonical tool-result with
  `status:"error"` and the fixed `errorText` `"Tool execution
  failed"` — adapter-synthesized tool errors never carry foreign
  detail on the wire (ADR-045.4); the classified error name rides a
  `history-repaired` warning — then continues the model loop —
  mirroring agent-loop semantics (tool errors are results; the loop
  continues) and preserving pairing. A rejection never becomes a
  run failure (F1.3).
- The source **re-keys the returned
  `StrandsToolResultData.toolUseId` to the history `toolCallId`
  unconditionally** before appending (F1.2) — the port takes no
  `toolCallId` parameter, so re-keying is the source's duty
  (the SDK's direct invocation mints its own id; §10.5).
- All results append in **one `tool` message** immediately after
  the last existing tool-result message for the frontier assistant
  turn (or directly after the assistant message when none exists;
  trailing user messages stay after the results — ADR-038.2);
  only then is the fresh agent seeded (§5.7 flow).
- Each direct execution is **emitted to the client stream** (F1.4):
  after `run-started` and before forwarding agent stream events,
  the source emits `tool-output-available` (content converted by
  the same mapping §5.2 applies to `toolResultEvent` results) or
  `tool-output-error` (`errorText` from the error result) canonical
  events; the chunk layer assigns the implicit step (§5.6) — the
  same shape native sessionful resume produces. Tool progress
  during direct execution is dropped in v1 (`invoke()` discards
  `ToolStreamEvent`s; known limitation, §5.7).

If the agent lacks `invokeTool`, the run fails **before any
canonical content event**, as `run-error` carrying
`AdapterConfigurationError` naming the remedy (implement
`invokeTool` — `./strands-sdk`'s `toStrandsAgentLike` does — or use
`history: "sessionful"`); the unpaired seed never happens. This
surfaces as a masked `error` chunk (HTTP 200), never HTTP 500
(ADR-020, F1.6). Denied approvals seed
their denied result directly, no execution. Sessionful mode:
`createAgent` is called per run but the consumer's factory returns
the session's agent; only the new turn (converted messages after
the last assistant message) is passed. Interrupt-resume turns pass
`extractInterruptResponses(...)` in `StrandsAgentRunOptions`
(native pending execution resumes) — frontier-scoped, so resolved
approvals never re-extract (ADR-038.7). Unlinked approved frontier
calls execute statelessly and their results seed inside the
new-turn slice; denied unlinked calls seed their denied result the
same way, while denied interrupt-linked calls resume natively with
`approved: false`. A mixed turn (decided interrupt-linked frontier
call plus a trailing user turn) relays the resume stream first,
then streams the new user turn as one canonical sequence
(ADR-038.8). Stateless mode never sends interrupt responses:
interrupt-linked approvals execute through `invokeTool` like any
other approved frontier call (ADR-038.3).

### 10.5 `./strands-sdk` (@beta)

The complete `./strands-sdk` surface as built (every name appears
in `etc/strands-ai-sdk-adapter.strands-sdk.api.md`):
`agentSource`, `toStrandsAgentLike`, `toStrandsSdkMessages`,
`StrandsSdkAgent`, `StrandsSdkAgentSourceOptions`,
`StrandsSdkMessagesResult`.

**Zero runtime SDK import (ADR-047.1).** This subpath imports
`@strands-agents/sdk` types only (`import type`); no runtime value
from the SDK is loaded. Importing `./strands-sdk` therefore
succeeds when the optional peer is not installed (PK9a) — the peer
is needed to construct real `Agent` instances and for type-level
compatibility, not to load the module. History seeding passes
structural `MessageData[]` (`StrandsMessageData[]`) directly to
`agent.stream(...)`; the SDK accepts `MessageData` in `InvokeArgs`
and constructs `Message` instances internally, so the adapter
never constructs SDK classes. The structural message shape may
differ from the SDK's nominal `MessageData` in `readonly` and
unknown-block corners; runtime acceptance is the contract, and
the SDK validates blocks it consumes.

```ts
/** The structural surface of a `@strands-agents/sdk` `Agent` that
 *  this adapter drives, declared structurally (not as the SDK's
 *  nominal `Agent` class) so an agent created from any installed
 *  copy of the SDK satisfies it — nominal class types would reject
 *  cross-copy agents when a consumer's dependency tree holds two
 *  SDK copies. A real `Agent` satisfies it. */
export type StrandsSdkAgent = {
  stream(
    args: unknown,
    options?: { readonly cancelSignal?: AbortSignal | undefined },
  ): AsyncIterable<unknown>;
  readonly toolRegistry: { get(toolName: string): unknown };
  readonly tool: Readonly<Record<string, {
    invoke(
      input: unknown,
      options?: { readonly recordDirectToolCall?: boolean | undefined },
    ): Promise<{ toJSON(): unknown }>;
  } | undefined>>;
  /** The SDK's public writable per-agent system prompt. The
   *  adapter assigns the resolved per-run prompt before streaming
   *  (ADR-044.5). */
  systemPrompt?: string | readonly unknown[] | undefined;
};

/** Options for `agentSource`: the `strandsAgentSource` options
 *  minus the agent factory (supplied positionally). */
export type StrandsSdkAgentSourceOptions = {
  readonly history?: "stateless" | "sessionful" | undefined;  // default "stateless"
  readonly strands?: (StrandsToCanonicalOptions & CanonicalToStrandsOptions) | undefined;
};

/** Factory-based (ADR-047.2): `createAgent` is called per run and
 *  must return a fresh `Agent` for stateless runs — a reused
 *  stateless agent would duplicate seeded history every run
 *  (QA2-D10). Sessionful consumers return the session's instance;
 *  the factory context carries the session id. A non-function
 *  factory throws `AdapterConfigurationError` synchronously with
 *  the migration hint. */
export function agentSource(
  createAgent: (context: StrandsAgentCreateContext) => StrandsSdkAgent | Promise<StrandsSdkAgent>,
  options?: StrandsSdkAgentSourceOptions,
): CanonicalEventSource;

export function toStrandsAgentLike(agentLike: StrandsSdkAgent): StrandsAgentLike;
  // adapts a real Agent to the structural port, implementing
  // invokeTool via the SDK's direct tool invocation
  // (agent.tool.<name>.invoke, R2 §6.5) for stateless approval
  // resume (RC-1). agentSource is built on it. The implementation
  // MUST (spot-review F1.1–F1.3):
  // - call invoke(input, { recordDirectToolCall: false }) — the SDK
  //   default (true) mints a new toolUseId and records three history
  //   messages including fabricated assistant text, which would
  //   duplicate the call under a mismatched id and inject fabricated
  //   text into model context; the adapter's append-then-seed (§5.7)
  //   is the only recording;
  // - guard the name exactly first: agent.toolRegistry.get(toolName)
  //   absent → reject (the agent.tool proxy resolves names with
  //   underscore→hyphen and case-insensitive normalization; executing
  //   a normalized-match tool when the exact history name is absent
  //   would execute a tool the model did not call). The source turns
  //   the rejection into a status:"error" result (§10.4);
  // - convert the returned ToolResultBlock instance to
  //   StrandsToolResultData via its toJSON() wire shape
  //   ({toolResult:{…}} unwrapped), preserving status and content
  //   blocks (the source re-keys toolUseId, §10.4).
  // invoke() discards ToolStreamEvents: tool progress during direct
  // execution is dropped in v1 (known limitation, §5.7). The SDK's
  // direct invocation accepts no cancellation signal, so the run
  // signal is honored between executions, not during one.
  // Interrupt responses, when present, are passed alone (never
  // mixed with messages), as the SDK requires. The resolved
  // per-run system prompt is assigned to `agent.systemPrompt`
  // before streaming and is authoritative for the run (ADR-044.5).
  // The agent argument is shape-validated (`stream` callable,
  // `toolRegistry.get` callable, `tool` record present); a
  // non-agent value raises `AdapterConfigurationError` naming the
  // missing member — never a raw module-resolution error
  // (ADR-047.3, QA1-D18).

export type StrandsSdkMessagesResult = {
  readonly messages: readonly StrandsMessageData[];   // structural MessageData
  readonly systemPrompt?: string | undefined;
};

export function toStrandsSdkMessages(
  messages: readonly CanonicalMessage[],
  options?: CanonicalToStrandsOptions,
): StrandsSdkMessagesResult;
```

`agentSource` history handling defaults to **stateless** (full
converted history per run, so stateless approval execution through
`invokeTool` applies); pass `history: "sessionful"` with a factory
that returns the session's agent for native interrupt resume.
Migration from the pre-ADR-047 form: `agentSource(agent, options)`
becomes `agentSource(() => new Agent(...), options)` — construct
the agent inside the factory (see the changeset).

### 10.6 `./agentcore`

The complete `./agentcore` surface as built (every name appears in
`etc/strands-ai-sdk-adapter.agentcore.api.md`):

Transports: `AgentCoreTransport`, `AgentCoreInvokeRequest`,
`AgentCoreInvokeResult`, `createAgentCoreSdkTransport`,
`AgentCoreSdkTransportOptions`, `AgentCoreSdkClientLike`,
`createAgentCoreHttpTransport`, `AgentCoreHttpTransportOptions`,
`fromSdkOutput`, `fromFetchResponse`.

Source and payload: `agentCoreSource` (unwrapped — see §10.1 for
the pre-wired root form), `AgentCoreSourceOptions` (§6.6, incl.
`strandsTranslator?: StrandsDialectPort`),
`AgentCorePayloadV1`, `AgentCoreInterruptResponseData`,
`ApprovalResponseData`, `PayloadMode`, `PromptMirror`,
`BuildPayloadOptions`, `buildAgentCorePayload(input, context,
options?): JsonValue`, `deriveSessionId(chatId)`.

SSE and normalization: `parseSseStream`, `SseFrame` (incl.
`retry?`, §6.4), `SseParserOptions`,
`normalizeAgentCoreFrames(frames, options?):
AsyncGenerator<CanonicalEvent, RunOutcome>`,
`NormalizeAgentCoreFramesOptions`, and the seam re-exports
`StrandsDialectPort` + `StrandsDialectOptions` (core types,
ADR-037; the pre-integration `StrandsDialectTranslator` name is
removed, and `StrandsDialectOptions` carries no
`onUnknownEvent`).

Legacy dialect (@beta, ADR-036): `isLegacyWireEvent` +
`LegacyWireEvent`, exported from `./agentcore` (the sole legacy
implementation, `src/agentcore/legacy-*.ts`). No standalone legacy
translator is exported; `normalizeAgentCoreFrames` /
`agentCoreSource` are the public paths.

### 10.7 `./next`

`createRouteHandler`, `createChatStream`, `RouteHandlerOptions`,
`ChatStreamOptions`, `RouteFinishEvent` (the complete surface;
every name appears in `etc/strands-ai-sdk-adapter.next.api.md`).

```ts
export type RouteFinishEvent<UI_MESSAGE extends UIMessage = UIMessage> = {
  readonly message: UI_MESSAGE;             // §4.2 merge of `messages`
  readonly messages: readonly UI_MESSAGE[]; // full converted sequence
  readonly outcome: RunOutcome;             // outcome.messages: canonical sequence
  readonly chatId?: string | undefined;
};
```

`RouteFinishEvent.messages` (R-INT-10) carries the full converted
sequence alongside the merged `message`, so persistence consumers
can store the sequence (ADR-030) without re-deriving it.
`ChatStreamOptions` is `RouteHandlerOptions` minus request-parsing
and response concerns (`tools`, `dataSchemas`, `metadataSchema`,
`maxBodyBytes`, `headers`, `keepAliveMs`), plus `signal?`,
`timeoutMs?`, `request?`, and two advanced fields:
`messageId?` (continuation plumbing — `start.messageId` and the
finish message reuse it, §7.3) and `initialWarnings?` (warnings
collected before the stream starts, e.g. history conversion in
the route handler, replayed to observers first so they are never
dropped — loud degradation, P6). Warnings flow to
`observers.onWarning` at route level and `onWarning` at chunk
level; there is no duplicate top-level route `onWarning`
(R-INT-10).

### 10.8 `./testing`

The complete `./testing` surface as built (every name appears in
`etc/strands-ai-sdk-adapter.testing.api.md`; the superset is
ratified, R-INT-11 Q-E4-1). Every export carries TSDoc + a release
tag. Scenario scripts are shared with the mock AgentCore server
(§11.2) so unit, integration, and E2E tests exercise identical
event sequences.

- Scripted sources: `scriptedCanonicalSource(events, options?:
  ScriptedSourceOptions): CanonicalEventSource`,
  `createRecordingScriptedSource(events, options?)` →
  `RecordingScriptedSource` (records pulls/cancellation),
  `ScriptedSourceOptions`.
- Mock scenarios: `MockScenario` (`"text" | "tool" | "reasoning" |
  "error" | "slow" | "approval"`), `MOCK_SCENARIOS`,
  `scriptedStrandsEvents(scenario, options?:
  ScriptedStrandsEventsOptions)`, `strandsScenarioEvents(scenario)`,
  `mockAgentCoreTransport(scenario, options?:
  MockAgentCoreTransportOptions)` → `MockAgentCoreTransport`,
  `MockAgentCoreInvokeRequest`, `MockAgentCoreInvokeResult`.
- Factories: `createCanonicalEventFactory(options?:
  CanonicalEventFactoryOptions)` → `CanonicalEventFactory`,
  `canonicalTextRun(deltas, options?)`,
  `createStrandsWireFactory()` → `StrandsWireFactory`,
  `StrandsWireMessage`, `StrandsWireToolResult`.
- Fixture parsers: `parseJsonFixture`, `parseCanonicalEventsFixture`,
  `parseStrandsEventsFixture`, `parseSseFixture`.
- Deterministic ids: `deterministicGenerateId(options?:
  DeterministicIdOptions)`, `scriptedGenerateId(ids, options?)`.
- SSE helpers: `jsonSseFrame`, `sseFixtureToText`,
  `sseFixtureToBytes`, `SseFixtureFrame`.
- Collection helpers: `collect`, `collectChunks`, `iterateValues`.
- Oracle helpers: `readFinalUIMessage(stream, options?:
  ReadFinalUIMessageOptions)` → `UIMessageOracleResult`,
  `assertValidUIMessageStream(stream, options?)`. The oracle
  helpers import the `ai` peer **lazily**: importing `./testing`
  never requires the peer; calling an oracle helper does.

**Reconciliation note (§10 as a whole).** The eight API Extractor
reports under `etc/*.api.md` (root plus `./core`, `./ai-sdk`,
`./strands`, `./strands-sdk`, `./agentcore`, `./next`,
`./testing`) are the mechanical source of truth for the public
surface. This §10 was reconciled against them at integration:
every golden export is listed in its subsection above, and no
name listed here is absent from its golden. Where prose elsewhere
in this SPEC sketches a signature, the golden (and the code it
was generated from) wins on any conflict. `check:api` runs all
eight reports; a golden diff without a matching SPEC §10 update
(and changeset) is a kickback.

### 10.9 Defaults summary

| Option | Default |
|---|---|
| `sendReasoning` | `true` |
| `sendSources` | `true` |
| `sendUsage` | `false` |
| `sendLifecycleData` | `false` |
| `formatError` | masked `"An error occurred."` |
| `redactToolErrors` | `false` |
| `maxToolInputBytes` | `1_048_576` |
| `maxBodyBytes` | `10_000_000` |
| `maxFileBytes` | `10_000_000` |
| `onProtocolViolation` | `"repair"` |
| `interruptedFinishReason` | capability probe (ADR-032): `"interrupted"` on ai@7, `"other"` on ai@6 |
| `onUnsupportedMedia` | `"error"` (inbound; outbound degrades, §4.6) |
| `history` | `"stateless"` |
| `payload.mode` / `promptMirror` | `"canonical"` / `"latest"` |
| `generateId` | `crypto.randomUUID` wrapper (core-safe) |
| retry | off (`maxAttempts: 1`) |

---

## 11. Examples plan

All examples TypeScript, typechecked in CI (`check:examples`), README
snippets copied from example files (ES-38). Examples live outside the
published tarball (`files` excludes `examples/`). The package README
must include security notes covering: error masking defaults;
server-only AgentCore credentials and server-derived `runtimeUserId`
(never client input); approval integrity (agent-side execution
authority, history-recorded inputs, ADR-008); the
`providerMetadata` reasoning stash visibility (§4.5); and the
redaction client-held-history limitation with the buffering-transform
recipe (§3.6/L-8, RC-5).

### 11.1 `examples/nextjs-agentcore`

```text
examples/nextjs-agentcore/
  package.json            # next 16.5.3, react 19.3.1, ai ^6, @ai-sdk/react ^3,
                          # strands-ai-sdk-adapter (file: tarball in CI)
  next.config.ts
  tsconfig.json           # Next-generated
  app/
    layout.tsx
    page.tsx              # useChat UI: renders text/reasoning/tool/data parts,
                          # stop button, approval UI, scenario picker
                          # (text/tool/reason/error/slow/approval); forwards
                          # ?scenario= as body metadata.scenario
    api/agent/route.ts    # createRouteHandler; transport chosen by env
  lib/
    transport.ts          # AGENTCORE_MODE=mock|http|sdk switch
  agentcore-entrypoint/   # §11.5 reference entrypoint (docs-grade)
  README.md               # run instructions + real-runtime switch

examples/mock-agentcore/  # standalone package (R-INT-11 Q-E4-2):
                          # user-facing local-dev infra + E2E infra
  package.json
  src/
    server.ts             # node:http POST /invocations + GET /ping (TS, no deps)
    scenarios.ts          # scripted Strands TS wire-event sequences
    payload.ts            # payload v1 parsing for scenario selection
    server.test.ts        # mock tests, runnable without the browser harness
```

The mock is its own example package at `examples/mock-agentcore/`
(not nested under `examples/nextjs-agentcore/`): it is both
user-facing local-development infrastructure (run the example
without AWS) and E2E infrastructure, and the standalone package
keeps its tests runnable without the browser harness. Its
scenarios import the shared builders from
`strands-ai-sdk-adapter/testing`. The Playwright E2E suite lives
at the repo root (`e2e/`) and drives this example against the
mock (TEST-PLAN §6).

Env vars: `AGENTCORE_MODE` (`mock` default | `http` | `sdk`; any
other value throws at startup — a typo must not silently fall back
to HTTP), `AGENTCORE_URL` (`http` mode base URL),
`AGENTCORE_RUNTIME_ARN`, `AWS_REGION`, `MOCK_AGENTCORE_URL`
(default `http://localhost:8080`), `MOCK_AGENTCORE_PORT` (default 8080).
The route file is the §7.1 happy path with the transport switch in
`lib/transport.ts`; it exports `maxDuration = 300`, builds the
source lazily inside the request so configuration failures return a
JSON 500 body (never a bare module-scope 500), and wires
`observers.onError` to a server-side log line carrying the typed
error code and cause chain (the library itself never logs). The
parts renderer covers every part type the adapter emits, including
`step-start` (framing marker, renders nothing) and `file`. `useChat` uses
`new DefaultChatTransport({ api: "/api/agent" })` and
`@ai-sdk/react@^3` (matching the user's app; CI also builds the
example against `ai@7`/`@ai-sdk/react@4` as a second leg — AC-31).

### 11.2 Mock AgentCore server behavior

`examples/mock-agentcore/src/server.ts`: `node:http` server on 8080.
`GET /ping` → `{"status":"Healthy"}`. `POST /invocations`: requires
`Accept: text/event-stream` (else 406, mirroring TS agents) and a
≥33-char session header (else 400); parses payload v1 (reads `prompt`
+ last user text from `messages`); **selects the scenario from
payload `metadata.scenario` (primary), falling back to keywords in
the latest user text** (RC-17); streams SSE `data: {json}\n\n` frames of raw Strands
TS wire events (the §5.1 shapes, incl. `modelStreamUpdateEvent`
wrappers) with small delays (30–80 ms) so streaming is observable;
honors client disconnect (stops yielding). Request bodies are
capped (default 10 MB, `maxBodyBytes` option; oversized → 413).
`GET /__log` returns full recorded request payloads — a local
development aid; the server must not be exposed beyond localhost.
The approval scenario's denied resume emits the shared denied text
`"Tool execution denied by user"` (no trailing period) so the
dialect renders `tool-output-denied`. Scenarios
(`examples/mock-agentcore/src/scenarios.ts`, built on the shared
`./testing` builders):

- `text` (default): reasoning-free text stream in ≥5 deltas.
- `tool`: text → `toolUseStart` → input fragments split mid-string →
  assembled toolUse → tool result success → final text.
- `reasoning`: reasoning deltas + signature → text.
- `error`: two text deltas → `event: error` frame mid-stream.
- `slow`: 20 text deltas at 300 ms intervals (abort target).
- `approval`: tool call → `interruptEvent` (`tool:<id>:approval`) →
  result `stopReason: "interrupt"`; on a follow-up payload carrying
  `interruptResponses`, **direct-executes the approved tool
  mock-side** (mirroring the §11.5 entrypoint, RC-1), then emits the
  tool result + final text. The mock is stateless-capable: it
  executes from the payload's history-recorded input, keyed by
  session id only for correlation. This scenario backs E2E E11
  (TEST-PLAN T-5/T-14).

### 11.3 `examples/in-process-strands`

```text
examples/in-process-strands/
  package.json            # @strands-agents/sdk ^1.29, ai ^6, adapter
  src/
    scripted-model.ts     # Strands Model subclass yielding scripted events (offline)
    agent.ts              # createAgent(): Agent({ model, tools: [calculator], printer: false })
    route.ts              # createRouteHandler({ source: agentSource(createAgent) })
    main.ts               # drives the handler with a fake Request, prints chunks
  README.md               # swap ScriptedModel -> BedrockModel for live AWS
```

Runs fully offline (`npx tsx src/main.ts`); `printer: false` is set
(R2 §2.1 default-on trap). The README shows the two-line Bedrock swap.
Imports are extensionless with Bundler module resolution in the
example tsconfigs (this example and §11.4), so the snippets drop
into a Next.js route verbatim; the root NodeNext test program
excludes both examples (they are typechecked by `check:examples`
under their own configs). The entrypoint (§11.5) keeps `.js`
specifiers — it runs standalone under NodeNext.

### 11.4 `examples/custom-contract-layer`

```text
examples/custom-contract-layer/
  package.json
  src/
    redact.ts             # block-buffering email/phone redaction (text + reasoning)
    citations.ts          # factory transform: source events -> data parts w/ per-run numbering
    usage-logger.ts       # observer: logs per-run usage + onError with cause
    route.ts              # in-process handler wiring all three
    route-agentcore.ts    # AgentCore handler wiring the same three
    redact.test.ts        # transform unit tests (run in CI)
  README.md               # explains the contract layer with the §9.3 shape;
                          # includes the hard-redaction buffering recipe
                          # (buffer text blocks until block end, redact,
                          # then emit — the L-8 escape hatch)
```

### 11.5 Agent-side reference entrypoint

`examples/nextjs-agentcore/agentcore-entrypoint/` (docs-grade code,
typechecked): a `BedrockAgentCoreApp` handler that parses payload v1,
seeds a Strands `Agent` from `messages` via
`canonicalToStrandsMessages` + `Message.fromJSON`-equivalent plain
data, yields raw `agent.stream()` events as `{ data: event }`, and
handles `interruptResponses`. **Stateless approval resume (RC-1):**
the entrypoint matches `interruptResponses` to history tool calls
by `approval.interruptId === interruptId` (the history tool-call
part's `ToolApprovalState.interruptId` against the response's
`interruptId`), executes **only** when the response approves —
both resume shapes accepted (ADR-052): `response === true` (the
hook-source bare boolean) or `response.approved === true` (the
tool-source object) —
using the input recorded in the payload history, and treats a
non-matching response as inert (mirroring §5.7.1; F1.5). Multiple
approved calls execute sequentially in history order, all results
appending in one `tool` message. Execution is direct invocation
with the same discipline as §10.5 (F1.1–F1.3):
`agent.tool.<name>.invoke(input, { recordDirectToolCall: false })`
(the adapter-side append-then-seed is the only recording); an
exact-name guard via `agent.toolRegistry.get(toolName)` first
(absent → no execution of a normalized-match tool); the returned
`ToolResultBlock` converted via its `toJSON()` wire shape
(`{toolResult:{…}}` unwrapped) and **re-keyed** to the history
`toolCallId`; and any rejection converted agent-side into a
`status:"error"` tool result that is appended before the model
loop continues (never a run failure). The entrypoint then appends
the tool results to the seeded messages and only then continues
the model loop — an unpaired approved `toolUse` is never seeded.
**Emission (F1.4):** before yielding `agent.stream()` events, the
entrypoint yields a `toolResultEvent`-shaped frame —
`{ data: { type: "toolResultEvent", result } }` with the re-keyed
result — for each direct execution, so the client's tool part
receives its output. Tool progress during direct execution is
dropped in v1 (`invoke()` discards `ToolStreamEvent`s) — a known
limitation, documented here and in §5.7. Denied approvals
append the denial error result without executing; its text is the
shared constant `"Tool execution denied by user"` (no trailing
period), which the dialect maps to `tool-output-denied`. System
prompt precedence (ADR-044.4): the agent's configured
`systemPrompt` wins; the payload's client-derived prompt applies
only when the agent has none. The turn checks an abort signal
before each approved execution and forwards it as `cancelSignal`;
the `bedrock-agentcore` runtime exposes no disconnect signal, so
there disconnect surfaces as generator `return()` at a yield
point, which likewise stops further executions. The turn logic
lives in `turn.ts` (wired by `index.ts`) with unit tests using a
fake agent: frame shapes asserted against `isStrandsStreamEvent`,
denied/unknown-tool/abort/prompt-precedence legs, and canonical
legs through the adapter under `strictEnvelopes` (single-encoded
frames; `tool-output-available` / `tool-output-denied`). Ships in the
example, not the package (DECISIONS D-R3-3). README links it as the
recommended agent-side contract.

---

## 12. Acceptance criteria

Each criterion is testable and cites its research basis. QA evidence
follows ES-40 (commands + outputs; no bare claims).

**Protocol correctness (AI SDK side)**

- AC-01 Every emitted chunk validates against `uiMessageChunkSchema`
  and every fixture stream passes `readUIMessageStream({
  terminateOnError: true })` with zero `onError` firings and the
  expected final `UIMessage`. (R1 §8; ES-31)
- AC-02 Framing: exactly one leading `start`, balanced
  `start-step`/`finish-step`, terminal `finish` with a
  `finishReason` on success; open text/reasoning parts closed before
  `finish-step`, `error`, and `finish`. (R1 §5.3)
- AC-03 Delta/end without start and other invariant violations are
  never emitted, including on upstream failure paths. Output without
  input is repaired per §5.5 (synthesized `tool-input-start` only);
  the oracle legs must prove start+output acceptance on ai@6 and
  ai@7, else the repair falls back to drop + `block-not-open`
  (RC-15). Id collisions suffix + `id-collision`. (R1 §5.1; ES-20)
- AC-04 SSE wire bytes + the five `UI_MESSAGE_STREAM_HEADERS` verified
  via `createUIMessageStreamResponse`; `DefaultChatTransport`
  fake-fetch round-trip parses the adapter's `Response`; handler
  `GET` → `204` empty body, other non-POST methods → `405`.
  (R1 §2.2, §8; RC-14)
- AC-05 Mid-stream upstream error → blocks closed, masked `error`
  chunk, no `finish`; `formatError` opt-in changes only the text.
  Tool exception → `tool-output-error`, stream continues. (R1 §5.4)
- AC-06 Abort before/mid/after stream: upstream `finally` runs,
  pre-aborted signal = zero upstream pulls, no enqueue-after-cancel
  throw, outcome `aborted`, no `error` chunk. (R1 §5.5; ES-26)

**Strands translation**

- AC-07 Golden fixtures (recorded TS wire events) for: plain text,
  block-only text (no deltas, RC-6), block-only reasoning (explicit
  synthesized `reasoning-start`; redacted-only/signature-only blocks
  emit start+end with stash and no delta; deltas-exist mismatch →
  deltas win + `assembled-text-mismatch` — completion (b)),
  reasoning+text, single tool
  call, parallel tool calls, tool error, tool-result files
  (descriptor round-trip, RC-2), citations (web + document +
  unresolved-document data fallback, RC-9), structured output,
  interrupt/approval (incl. no-input approval degradation, RC-4),
  retry-after-failure (`model-retry-restream` emitted only when the
  failed attempt emitted canonical content; content-free retry emits
  none — ADR-029), redaction (output: streamed text retained **and**
  final accumulated text replaced, RC-5; input: `input-redacted`
  exactly once per `inputRedaction` event, no data event, no content
  in the warning message — ADR-029), cancelled run. Explicit
  `toEqual` chunk sequences; no snapshots. (R2 §4, §11; ES-28/29)
- AC-08 3× duplication suppressed: deltas + `contentBlockEvent` +
  `modelMessageEvent` produce each text/tool fact exactly once.
  (R2 §3.3)
- AC-09 Partial tool JSON: split-invariance property (any split points
  → same parsed input, incl. splits inside strings/escapes); parse
  failure → `tool-input-error`; >1 MiB → `tool-input-error` with
  `tool-input-too-large`; fragments forwarded verbatim. (R1 §9.1;
  R2 §6.2; ES-21/30)
- AC-10 Anonymous block starts resolved by first delta; block ids
  stable and unique; reasoning signature closes/opens blocks per
  Strands aggregation. (R2 §3.2/§3.3)
- AC-11 Synthetic interrupt tool result suppressed; pending tool call
  renders as approval-requested; resume payload carries
  `interruptResponses`. Stateless approval resume **executes**:
  AgentCore mock entrypoint direct-executes and the tool result
  reaches the final message; in-process stateless without
  `invokeTool` → `run-error` carrying `AdapterConfigurationError`
  before any canonical content event (masked `error` chunk, HTTP
  200 — never HTTP 500, F1.6); with a fake
  `invokeTool` → executed once with the history input, result
  seeded, run completes; denied approval executes nothing; forged
  approvalId is inert. Direct execution is emitted to the client
  stream (the oracle final message's tool part is
  `output-available`/`output-error`, F1.4); `recordDirectToolCall:
  false` is passed (no duplicate call, no fabricated history text,
  F1.1); returned results are re-keyed to the history `toolCallId`
  (F1.2); an exact-name miss executes nothing and an `invokeTool`
  rejection becomes a `status:"error"` result with the loop
  continuing (F1.3); parallel approvals execute sequentially in
  history order with all results in one `tool` message (F1.5).
  (R2 §8.2; RC-1)
- AC-12 `strands_structured_output` hidden by default; final value
  surfaces as `data-strands-structured-output`. (R2 §6.5)
- AC-13 History pairing invariant holds after every conversion
  (tool-call ↔ tool-result). Corrupt history fails fast: duplicate
  `toolCallId`, unpaired non-final tool call, tool part in a user
  message, blank latest user turn, unsupported inbound media →
  `AdapterInputError`; frontier incompleteness kept, end-of-history
  incompleteness dropped + `incomplete-tool-call-dropped`, blank
  historical user messages dropped + `history-repaired`.
  (R2 §7.1; RC-10)
- AC-14 Canonical JSON round-trip property: stringify/parse deep-equal
  for all variants except `raw`. Dialect sequences are real and
  monotonic at emission; pipeline output sequences are gapless after
  transforms that drop/synthesize (property). (R5-B §4.2; RC-16)
- AC-15 Message round-trips UI ⇄ canonical ⇄ Strands preserve text,
  tool pairing, media, and ids — including tool-result files via the
  descriptor mapping in both directions (RC-2), the single-json
  collision cases (a tool returning `[{type:"text",text:"x"}]` or
  `[]` as its JSON value round-trips as json content via the
  one-element descriptor wrap; empty content `[]` round-trips as
  `[]` — F2.1), exact-key descriptor recognition (extra keys or
  wrong-typed fields make a value JSON, not a descriptor — F2.2),
  and a file descriptor carrying both `url` and `data` (F2.3);
  `convertToModelMessages` oracle agrees on overlapping shapes.
  (R1 §7.2; R2 §7.1)
- AC-16 Reasoning fidelity: signature/redacted/providerData +
  toolUse `reasoningSignature` survive UI → canonical → Strands
  round-trip byte-identical. (R1 §9.5; R2 §6.2)
- AC-17 Unknown Strands events/blocks/deltas degrade to `raw` +
  warning, never crash (no `onUnknownEvent` option in v1 as
  built, §5.2). (R2 §5.4)
- AC-18 StopReason table (§5.3) fully covered; `MaxTokensError` →
  `length` finish with partial text; usage summed per §5.3 with
  absent fields omitted. (R2 §2.3, §8.3)

**Engine, middleware, errors**

- AC-19 Translator state machine + SSE parser at 100% branch coverage;
  illegal transitions (duplicate start, end for a block not open, events
  after terminal) each have explicit tests. Every warning named in
  this SPEC exists in `AdapterWarningCode` (FF-10 grep gate, RC-7).
  (ES-32)
- AC-20 Outbound strictness: no fixture, including repaired malformed
  inputs, produces an oracle-rejected chunk. (ES-22)
- AC-21 Middleware: transform order, filter, synthesize, async
  transform, transform-throws → `run-error`, observer-throws → stream
  completes, concurrent runs isolated. `providerExecuted` locking
  resolution (`start.providerExecuted ??
  available.providerExecuted ?? (toolName ∉ clientTools)`, computed
  once in the core translator at start, locked on the intents, and
  forwarded verbatim by the chunk edge (ADR-031) — start explicit `false` with available
  explicit `true` yields `false` on both chunks, F3.1; legacy
  `tool-input-start` sets `true`, F3.2; repaired starts derive
  `toolName ∉ clientTools`, F3.3) tested for
  Strands (always true) and custom parked sources. (ES-24; RC-3)
- AC-22 SSE parser byte-split invariance property (incl. mid-UTF8,
  CRLF/LF, multi-`data:` frames, EOF flush, heartbeat comments).
  (R3 §2.2; ES-30)
- AC-23 Error taxonomy: every channel-policy row (§8) has a test;
  serialized errors contain no `stack`/`cause`/URL/ARN; `isInstance`
  works across duplicated module copies. (ES-25)
- AC-24 Backpressure: slow consumer does not pull ahead (bounded
  queue); downstream cancel stops upstream within one event. (ES-23)

**AgentCore transport**

- AC-25 SDK transport sends `accept: "text/event-stream"`, session id
  33–256 chars, JSON payload; `runtimeUserId` reaches the command
  from `AgentCoreSourceOptions` (server-derived via
  `RunContext.request`; client-supplied ids ignored); typed SDK
  exceptions map to `UpstreamTransportError` with correct
  `retryable`. (R3 §2; RC-14)
- AC-26 `deriveSessionId` property: deterministic, matches
  `^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$` for arbitrary chat ids
  (fast-check). (R3 §2.1)
- AC-27 Envelope normalizer handles: raw Strands events, canonical
  events, `{data:…}` wraps, `{text}`, raw strings, JSON-quoted
  strings, double-encoded JSON, `event: error`, `{error}`, legacy
  WireEvents (§6.5.2), NDJSON bodies, non-streaming JSON bodies
  (unknown JSON → `strands-response` data event, RC-13).
  Discrimination is field-based: a canonical-shaped frame missing
  `sequence` does not pass `isCanonicalEvent`; legacy `text-delta
  {text}` never routes canonical. Fixtures per shape.
  (R3 §3.3, §6.2; RC-12)
- AC-28 Retries: only pre-first-event, only retryable codes, abort
  interrupts backoff; no retry after emission. (R3 §8.9)
- AC-29 Payload v1 shape snapshot-tested; `prompt-only` sends exactly
  `{prompt}` with transcript bytes equal to the §6.3 format for a
  3-turn history (system-skip + empty-skip cases); canonical
  `promptMirror: "transcript"` likewise; sessionful mode sends new
  turn only; `buildPayload` override honored. (R3 §6.3; RC-11)

**Packaging, examples, E2E**

- AC-30 `npm run verify` green: format, lint (incl. ES-09/ES-10 probe
  files failing as designed), typecheck, tests, type tests, coverage
  thresholds (90/90/90/85 + per-file 100% branch), build,
  `publint --strict`, `attw --pack`, API Extractor golden, TSDoc
  gates. (ES-08…ES-15, ES-27…ES-39)
- AC-31 Fresh-install smoke on Node 22 + 24: tarball installs into a
  clean project with `ai@6` and with `ai@7`; every subpath imports;
  core imports with no peers installed; scripted stream reaches the
  oracle; consumer `tsc` passes; handler headers asserted. Example
  app builds under both `ai` majors. (ES-33; R1 §11)
- AC-32 Strands contract tests pass against `@strands-agents/sdk`
  1.29.0 and 1.19.0 (real `Agent` + fake `Model` probes, R2 method).
- AC-33 In-environment E2E (ES-34): mock AgentCore + tarball-installed
  adapter + real Next.js example built and run; Playwright drives
  `useChat`: incremental text observed (≥3 DOM updates), tool call +
  result rendered, reasoning rendered, mid-stream error settles to
  error state, abort settles cleanly (`finishReason: "interrupted"`
  reaches `onFinish`), approval flow (request renders → approve →
  tool executes → final answer, E11); scenarios selected via
  `metadata.scenario`; screenshots + counts/durations in evidence.
  Live AWS labelled not-verified with the exact first real-runtime
  test documented.
- AC-34 Examples typecheck + build; README snippets diff-clean against
  example sources; route happy path ≤10 lines. (ES-38)
- AC-35 Scope hygiene: no Python anywhere (ES-01 grep gate); no
  `process`/`Buffer`/`node:` imports under `src/core` (ES-06); zero
  runtime dependencies; tarball file list + size recorded.

**Scope exclusions (explicit, v1):** Python Strands dialect (brief);
resumable streams (the handler answers `GET` with `204`, RC-14);
live AWS verification
(brief — local test suffices); AG-UI input/output dialects (R4,
deferred); client-tool mid-run execution bridging (v1.1; the continuation loop
is v1-supported, ADR-009); edge runtime
support (Node only); WebSocket AgentCore transport; multi-agent
Graph/Swarm streams (unknown-event tolerance only, R2 §14.12);
`bedrock-agentcore` TS SDK as a dependency (agent-side only, R3 §8.10).

---

## 13. Risks and open questions for engineering

Only genuine unknowns; each has a fallback the engineer may take
without re-planning, recording the choice in the PR description.

1. **Q1 — `ai@6` type surface drift.** Public signatures use v6-present
   types, but a v7-only optional field may sneak in via
   `InferUIMessageChunk`. *Fallback:* narrow the emitted chunk type to
   an adapter-owned subset type in `ai-sdk/chunks.ts` and cast at the
   `createUIMessageStreamResponse` boundary (single justified cast,
   commented). The dual-major typecheck job (AC-31) decides.
2. **Q2 — `validateUIMessages` cost/behavior with dynamic tools.** If
   validation rejects dynamic tool parts without a `ToolSet` in some
   major, *fallback:* run validation only when `tools` is provided;
   structural validation otherwise (already the design default).
3. **Q3 — Strands 1.19 wire differences.** Contract tests (AC-32) may
   find 1.19 shapes differing from 1.29 (e.g. missing fields).
   *Fallback:* widen guards (fields optional), never special-case by
   version string; document the verified floor in README. If 1.19
   proves incompatible, raise the documented floor to the lowest
   passing 1.x and note it in DECISIONS follow-up — peer range stays
   `>=1.0.0 <2.0.0` only if tests pass.
4. **Q4 — `eslint-plugin-boundaries` v7 option spellings.** Verify at
   install; *fallback* pre-approved: `import-x/no-restricted-paths`
   zones (R5 §7.8). Policy unchanged.
5. **Q5 — Playwright availability in sandbox.** If browser download is
   blocked, *fallback:* drive the built app with the sandbox's
   available headless Chromium via CDP/`puppeteer-core`-style harness;
   ES-34 observations (counts/durations/screenshots) are unchanged.
6. **Q6 — `BedrockAgentCoreApp` requestSchema strictness in the
   reference entrypoint.** Zod v4 `z.object` strips unknown keys by
   default; if the installed `bedrock-agentcore@0.6.0` validates
   differently, *fallback:* entrypoint schema uses `.passthrough()`-
   equivalent (zod v4: `z.looseObject`) for payload v1.
7. **Q7 — Next 16 route-handler specifics.** The user's app carries a
   "not the Next.js you know" agent-rules block; engineers must read
   `node_modules/next/dist/docs/` in the example before writing route
   code (per that file's instruction). *Fallback:* the handler is a
   plain `(Request) => Promise<Response>`; any Next-16-specific
   requirement is confined to the example's route file exports.

Known residual risks (accepted, documented in README): best-effort
server-side cancellation (R3 §4); retry text non-retraction (L-8);
tool-progress attribution heuristic (L-9); sessionful-agent history
divergence after microVM recycling when consumers opt into
`history: "sessionful"` (R3 §8.11); `providerMetadata` stash visibility
to the browser (signatures are continuation tokens, not secrets —
§4.5).

*End of SPEC.*

---

## 14. Rulings applied

The Software Architect ruled on Q-A1…Q-A15 on 2026-12-21. The full
record is `ARCHITECTURE.md` (ADR-001…ADR-031); the required SPEC
changes are RC-1…RC-17 in `ARCH-REVIEW-SPEC.md`, folded into this
revision (see `SPEC-REVISION-NOTES.md`). The RC-1/RC-2/RC-3
spot-review (`ARCH-SPOTREVIEW-RC123.md`) cleared engineering after
fixes F1.1–F1.6, F2.1–F2.3, F3.1–F3.3 and the completion-(b)
reasoning fixes, all folded in; its Q-TP1/Q-TP2 rulings are ADR-029
(the warning registry amended from 25 to 27 codes: `input-redacted`,
`model-retry-restream`). Summary:

| Q | Ruling | ADR |
|---|---|---|
| Q-A1 peer range | Accept `^6.0.0 \|\| ^7.0.0`, subset emission, dual-major CI | ADR-001 |
| Q-A2 build | Accept per-file `tsc` emit | ADR-004 |
| Q-A3 AG-UI/transport | Accept exclusion of both from v1 | ADR-006 |
| Q-A4 legacy WireEvent | Accept support, with conditions (isolation, field-based discrimination, fixtures, migration docs) | ADR-007 |
| Q-A5 approvals depth | Accept with modification: full depth + stateless execution completion (RC-1) | ADR-008 |
| Q-A6 client tools | Accept with modification: continuation loop v1-supported; mid-run bridging defers; canonical `providerExecuted` (RC-3) | ADR-009 |
| Q-A7 citations/media | Modify: no invented `text/plain`; inbound media errors by default, outbound degrades (RC-9, RC-10) | ADR-010 |
| Q-A8 data defaults | Accept (sources on; usage/lifecycle opt-in) | ADR-011 |
| Q-A9 history authority | Accept stateless default | ADR-012 |
| Q-A10 prompt/session | Accept `"latest"` + FNV-1a; transcript format fixed (RC-11) | ADR-013 |
| Q-A11 license | Accept MIT | ADR-014 |
| Q-A12 name claim | Accept no placeholder publish | ADR-015 |
| Q-A13 canonical vocabulary | Accept adapter-owned union | ADR-005 |
| Q-A14 retries | Accept opt-in only | ADR-016 |
| Q-A15 persistence | Accept hooks only | ADR-017 |

Further rulings folded in via RC-2 (tool-result descriptor mapping,
ADR-023), RC-5 (redaction accumulation, ADR-024), RC-8 (dash-form
data names, ADR-025), RC-12 (NDJSON tolerance, ADR-027), RC-14
(`runtimeUserId` plumbing + GET 204, ADR-026), RC-10 (inbound
strictness, ADR-028), and ADR-020/021 (error channels; abort
terminal). Two ratified DECISIONS items were modified by the
architect: D-R1-15 (circular JSON takes the tool-error path, §3.1)
and D-R5-3 (GET 204, §7.1). Engineering fallbacks in §13 Q1–Q7
remain pre-approved (ARCHITECTURE §5.5). New design questions route
to the architect per ARCHITECTURE §5 — never resolved unilaterally.

Integration rulings R-INT-01…R-INT-11 (ARCH-CONSULT-INTEGRATION,
2026-12-21; ADR-032…ADR-037) are folded into this SPEC: §2.1
`RunOutcome.messages` + core seam, §3.2 `CanonicalFile.location` +
`strands-checkpoint`, §4.2/§4.3/§4.6, §5.2/§5.3/§5.5/§5.6, §6.3/
§6.4/§6.5/§6.6, §10 (reconciled against the eight
`etc/*.api.md` goldens), §11.1/§11.2 mock location.

*End of SPEC (revised per ARCH-REVIEW-SPEC RC-1…RC-17,
ARCH-SPOTREVIEW-RC123 F1–F3 + ADR-029, and ARCH-CONSULT-INTEGRATION
R-INT-01…R-INT-11 / ADR-032…ADR-037).*
