# strands-ai-sdk-adapter

Stream a [Strands Agents](https://strandsagents.com/) (TypeScript) agent — running on
[Amazon Bedrock AgentCore Runtime](https://docs.aws.amazon.com/bedrock-agentcore/) or in your
own process — into a [Vercel AI SDK](https://sdk.vercel.ai/) `useChat` UI, through a canonical
contract layer you can plug your own logic into.

- **One route handler** turns a Strands stream into an AI SDK UI message stream:
  text, reasoning, tool calls (streamed input, output, errors), human approvals, citations,
  usage, aborts, and masked errors — all handled.
- **A contract layer in the middle**: your transforms and observers operate on canonical
  events between the two SDKs — redaction, citation numbering, usage logging, custom data
  parts — without forking either side.
- **Tested end to end**: unit, fixture, oracle, and browser E2E gates (packed tarball → real
  Next.js app → mock AgentCore → headless Chromium) run in this repo.

Requires Node ≥ 22, ESM. The core has zero runtime dependencies.

## Install

This package is **not yet published to npm** — the registry publish is pending. Install the
release tarball:

```bash
npm install ./strands-ai-sdk-adapter-0.1.0.tgz
```

(Once published, `npm install strands-ai-sdk-adapter` will be the same package; the name is
verified unclaimed on the registry.)

Peer dependencies — install the ones your path uses:

| Peer                                                   | Needed for                                                                                   | Install                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `ai` ^6 \|\| ^7, `@ai-sdk/react` ^3 (ai 6) / ^4 (ai 7) | every path (the `useChat` UI)                                                                | `npm install ai @ai-sdk/react`                  |
| `@aws-sdk/client-bedrock-agentcore` ^3                 | AgentCore SDK transport (`AGENTCORE_MODE=sdk` below)                                         | `npm install @aws-sdk/client-bedrock-agentcore` |
| `@strands-agents/sdk` ≥1 <2                            | in-process agents via `./strands-sdk` (type-only at import time; needed to construct agents) | `npm install @strands-agents/sdk`               |

The AgentCore HTTP transport and the mock need no AWS packages. Importing
`strands-ai-sdk-adapter/strands-sdk` never requires `@strands-agents/sdk` to be installed —
the subpath is structural with type-only SDK imports; you install the SDK to build agents.

## Quickstart: Next.js + AgentCore

Four files, all shown in full below: the route (70 lines), the transport (57 lines), the
page (136 lines), and the parts renderer (161 lines across two components). Copy them as
they are and the app runs against the local mock.

**1. The route** — `app/api/agent/route.ts`:

<!-- source: examples/nextjs-agentcore/app/api/agent/route.ts#route-handler -->

```ts
import { createRouteHandler } from "strands-ai-sdk-adapter";
import type { AdapterError } from "strands-ai-sdk-adapter";

import { createAgentSource } from "../../../lib/transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Agent runs can stream for minutes; raise the route's duration
// cap so the platform does not cut the stream early.
export const maxDuration = 300;

/**
 * Server-side error visibility: the browser only ever sees the
 * masked "An error occurred.", so log the typed error here. The
 * `cause` chain carries the upstream detail (dead URL, HTTP
 * status, AWS exception) that distinguishes failure modes.
 */
function logAdapterError(error: AdapterError): void {
  const causes: string[] = [];
  const queue: unknown[] = [error.cause];
  while (queue.length > 0) {
    const cause = queue.shift();
    if (!(cause instanceof Error)) {
      continue;
    }
    causes.push(`${cause.name}: ${cause.message}`);
    if (cause instanceof AggregateError) {
      // Node's fetch wraps connection failures (ECONNREFUSED etc.)
      // in an AggregateError with an empty message.
      queue.push(...cause.errors);
    }
    if (cause.cause !== undefined) {
      queue.push(cause.cause);
    }
  }
  const suffix = causes.length > 0 ? ` (cause: ${causes.join(" <- ")})` : "";
  console.error(`[agent] ${error.code}: ${error.message}${suffix}`);
}

let handler: ReturnType<typeof createRouteHandler> | undefined;

function getHandler(): ReturnType<typeof createRouteHandler> {
  if (handler === undefined) {
    handler = createRouteHandler({
      source: createAgentSource(),
      observers: { onError: logAdapterError },
    });
  }
  return handler;
}

/**
 * The source is built lazily inside the request so a configuration
 * failure (missing ARN, unknown mode) returns a JSON 500 the UI
 * can display, instead of a bare module-scope 500 with an empty
 * body.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    return await getHandler()(request);
  } catch (error) {
    console.error("[agent] configuration error:", error);
    const detail = error instanceof Error ? error.message : "unknown error";
    return Response.json({ error: `Agent source is not configured: ${detail}` }, { status: 500 });
  }
}

export const GET = POST;
```

`runtime = "nodejs"` and `dynamic = "force-dynamic"` are required for streaming;
`maxDuration = 300` keeps the platform from cutting long agent streams early. The handler
parses the `useChat` request, invokes your AgentCore runtime with the full canonical
history, and streams the response back as an AI SDK UI message stream. The source is built
lazily inside the request, so a configuration failure returns a JSON 500 the UI can display
instead of a bare module-scope 500. The `onError` observer is your server-side window into
failures: the browser only ever sees the masked `"An error occurred."`, while the log line
carries the typed error code and its cause chain.

**2. The transport** — `lib/transport.ts`, where the route reaches the agent:

<!-- source: examples/nextjs-agentcore/lib/transport.ts#transport-file -->

```ts
import {
  agentCoreSource,
  createAgentCoreHttpTransport,
  createAgentCoreSdkTransport,
} from "strands-ai-sdk-adapter";
import type { AgentCoreTransport, CanonicalEventSource } from "strands-ai-sdk-adapter";

/**
 * Transport selection for the example (SPEC §11.1):
 *
 * - `AGENTCORE_MODE=mock` (default): plain HTTP to the local mock
 *   (`MOCK_AGENTCORE_URL`, default `http://localhost:8080`).
 * - `AGENTCORE_MODE=http`: plain HTTP to `AGENTCORE_URL` (a deployed
 *   runtime data-plane URL or a tunnel to a local agent).
 * - `AGENTCORE_MODE=sdk`: AWS SDK transport against
 *   `AGENTCORE_RUNTIME_ARN` (region from `AWS_REGION`, credentials
 *   from the standard AWS chain). Requires
 *   `@aws-sdk/client-bedrock-agentcore` to be installed.
 *
 * Any other `AGENTCORE_MODE` value throws — a typo must fail loud
 * at startup, not silently fall back to HTTP against localhost.
 */

function invocationsUrl(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  return trimmed.endsWith("/invocations") ? trimmed : `${trimmed}/invocations`;
}

function httpTransport(): AgentCoreTransport {
  const configured = process.env["AGENTCORE_URL"] ?? process.env["MOCK_AGENTCORE_URL"];
  return createAgentCoreHttpTransport({
    url: invocationsUrl(configured ?? "http://localhost:8080"),
  });
}

function sdkTransport(): AgentCoreTransport {
  const runtimeArn = process.env["AGENTCORE_RUNTIME_ARN"];
  if (runtimeArn === undefined || runtimeArn === "") {
    throw new Error("AGENTCORE_MODE=sdk requires AGENTCORE_RUNTIME_ARN to be set.");
  }
  const region = process.env["AWS_REGION"] ?? "us-east-1";
  return createAgentCoreSdkTransport({ agentRuntimeArn: runtimeArn, region });
}

/** Builds the AgentCore source for the configured mode. */
export function createAgentSource(): CanonicalEventSource {
  const mode = process.env["AGENTCORE_MODE"] ?? "mock";
  if (mode === "sdk") {
    return agentCoreSource({ transport: sdkTransport() });
  }
  if (mode === "mock" || mode === "http") {
    return agentCoreSource({ transport: httpTransport() });
  }
  throw new Error(`Unknown AGENTCORE_MODE "${mode}"; expected "mock", "http", or "sdk".`);
}
```

| Env var                 | Meaning                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------ |
| `AGENTCORE_MODE`        | `mock` (default), `http`, or `sdk`. Anything else throws at startup.                       |
| `MOCK_AGENTCORE_URL`    | Mock base URL for `mock` mode (default `http://localhost:8080`).                           |
| `AGENTCORE_URL`         | Runtime base URL for `http` mode (takes precedence over `MOCK_AGENTCORE_URL`).             |
| `AGENTCORE_RUNTIME_ARN` | Deployed runtime ARN; required for `sdk` mode.                                             |
| `AWS_REGION`            | Region for `sdk` mode (default `us-east-1`); credentials come from the standard AWS chain. |

For `sdk` mode, install the AWS client first: `npm install @aws-sdk/client-bedrock-agentcore`.

The root `agentCoreSource` is pre-wired with the Strands dialect translator, so
`agentCoreSource({ transport })` just works. If you import the unwrapped source from
`strands-ai-sdk-adapter/agentcore` instead, pass the translator explicitly:
`strandsTranslator: strandsDialectTranslator` (from `strands-ai-sdk-adapter/strands`).
Strands frames reaching an unwrapped source fail the run with a configuration error naming
the missing wiring rather than silently producing an empty reply.

**3. The page** — plain `useChat` pointed at the route:

<!-- source: examples/nextjs-agentcore/app/page.tsx#usechat-hook -->

```ts
  const { messages, sendMessage, status, stop, regenerate, error, addToolApprovalResponse } =
    useChat({
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
      transport: new DefaultChatTransport({
        api: "/api/agent",
        body: () => ({ metadata: { scenario: scenarioRef.current } }),
      }),
      onFinish: ({ finishReason: reason }) => {
        setFinishReason(reason ?? "");
      },
    });

```

`sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses` makes the
client resend the conversation automatically once every pending tool approval has a
decision — that resend is how a stateless approval resume reaches the agent.

Render `message.parts` with a switch over part types. This renderer covers every part type
the adapter can emit — text, reasoning, dynamic tools with approval buttons, sources, files,
and `data-*` parts — and treats `step-start` as what it is: a framing marker with no
content.

`app/components/MessageParts.tsx`:

<!-- source: examples/nextjs-agentcore/app/components/MessageParts.tsx#message-parts -->

```tsx
import { isDataUIPart } from "ai";
import type { UIMessage } from "ai";

import { ToolCard } from "./ToolCard";

type MessagePartsProps = {
  readonly message: UIMessage;
  readonly onApprove: (approvalId: string) => void;
  readonly onDeny: (approvalId: string) => void;
};

/**
 * Renders every AI SDK UI message part type the adapter can emit:
 * text, reasoning, dynamic tools (with approval buttons), sources,
 * files, and `data-*` parts. `step-start` parts are framing
 * markers the stream inserts between model steps — they carry no
 * content, so they render nothing.
 */
export function MessageParts({ message, onApprove, onDeny }: MessagePartsProps) {
  return (
    <div>
      {message.parts.map((part, index) => {
        const key = `${message.id}-${String(index)}`;
        if (part.type === "step-start") {
          return null;
        }
        if (part.type === "text") {
          return (
            <p key={key} data-testid="text-part">
              {part.text}
            </p>
          );
        }
        if (part.type === "reasoning") {
          return (
            <details key={key} data-testid="reasoning-part" open>
              <summary>Reasoning</summary>
              <p>{part.text}</p>
            </details>
          );
        }
        if (part.type === "dynamic-tool") {
          return <ToolCard key={key} part={part} onApprove={onApprove} onDeny={onDeny} />;
        }
        if (part.type === "source-url") {
          return (
            <p key={key} data-testid="source-part">
              Source:{" "}
              <a href={part.url} target="_blank" rel="noreferrer">
                {part.title ?? part.url}
              </a>
            </p>
          );
        }
        if (part.type === "source-document") {
          return (
            <p key={key} data-testid="source-part">
              Source: {part.title}
            </p>
          );
        }
        if (part.type === "file") {
          return (
            <p key={key} data-testid="file-part">
              File:{" "}
              <a href={part.url} target="_blank" rel="noreferrer">
                {part.filename ?? part.mediaType}
              </a>
            </p>
          );
        }
        if (isDataUIPart(part)) {
          return (
            <pre key={key} data-testid="data-part" data-name={part.type.slice("data-".length)}>
              {JSON.stringify(part.data, null, 2)}
            </pre>
          );
        }
        return null;
      })}
    </div>
  );
}
```

`app/components/ToolCard.tsx` — note the approval shape: when a tool part reaches
`approval-requested`, the decision goes back through
`addToolApprovalResponse({ id: part.approval.id, approved })`:

Approvals work for both Strands approval patterns: tool-raised
interrupts (`tool:<id>:…`) and hook/intervention approvals
(`confirm()` on `beforeToolCall`, `hook:beforeToolCall:<id>:…`)
both render as useChat approval requests. On resume, tool
interrupts receive `{ approved, reason? }` and hook approvals
receive a bare boolean (`true`/`false`, matching the SDK's
`defaultEvaluate`); denial reasons are not forwarded to hooks.
Stateless sources execute an approved call directly — hook logic
beyond approve/deny does not re-run; sessionful sources resume
the agent, so the hook re-runs and decides. Interrupts from
`beforeModelCall`/`beforeTools` hooks have no single tool call:
they surface as generic interrupts, answered via
`strands-interrupt-response` data parts.

<!-- source: examples/nextjs-agentcore/app/components/ToolCard.tsx#tool-card -->

```tsx
import type { DynamicToolUIPart } from "ai";

type ToolCardProps = {
  readonly part: DynamicToolUIPart;
  readonly onApprove: (approvalId: string) => void;
  readonly onDeny: (approvalId: string) => void;
};

function inputText(part: DynamicToolUIPart): string {
  if (part.state === "input-streaming") {
    return part.rawInput ?? "";
  }
  return JSON.stringify(part.input, null, 2);
}

function outputText(part: DynamicToolUIPart): string | undefined {
  if (part.state === "output-available") {
    return typeof part.output === "string" ? part.output : JSON.stringify(part.output, null, 2);
  }
  if (part.state === "output-error") {
    return part.errorText;
  }
  if (part.state === "output-denied") {
    return "Denied by user.";
  }
  return undefined;
}

/** Renders one dynamic tool part in every AI SDK tool state. */
export function ToolCard({ part, onApprove, onDeny }: ToolCardProps) {
  const output = outputText(part);
  return (
    <div
      data-testid="tool-card"
      data-tool-name={part.toolName}
      data-tool-call-id={part.toolCallId}
      data-state={part.state}
      style={{ border: "1px solid #ccc", borderRadius: 8, padding: 12, margin: "8px 0" }}
    >
      <strong>{part.toolName}</strong> <span>({part.state})</span>
      <pre data-testid="tool-input" style={{ whiteSpace: "pre-wrap" }}>
        {inputText(part)}
      </pre>
      {output !== undefined ? (
        <pre data-testid="tool-output" style={{ whiteSpace: "pre-wrap" }}>
          {output}
        </pre>
      ) : null}
      {part.state === "approval-requested" ? (
        <div>
          <button
            type="button"
            data-testid="approve-button"
            onClick={() => {
              onApprove(part.approval.id);
            }}
          >
            Approve
          </button>{" "}
          <button
            type="button"
            data-testid="deny-button"
            onClick={() => {
              onDeny(part.approval.id);
            }}
          >
            Deny
          </button>
        </div>
      ) : null}
    </div>
  );
}
```

<details>
<summary>The full page (<code>app/page.tsx</code>) — hook, renderer, form, Stop/Regenerate</summary>

<!-- source: examples/nextjs-agentcore/app/page.tsx#usechat-page -->

```tsx
"use client";

import { useChat } from "@ai-sdk/react";
import { lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";
import { DefaultChatTransport } from "ai";
import { useEffect, useRef, useState } from "react";

import { MessageParts } from "./components/MessageParts";

const SCENARIOS = [
  "text",
  "reasoning",
  "tool",
  "parallel-tools",
  "tool-error",
  "approval",
  "hook-approval",
  "mid-stream-error",
  "slow",
  "server-cancel",
  "legacy-tool",
  "redaction",
  "pre-stream-error",
] as const;

export default function ChatPage() {
  const [input, setInput] = useState("");
  const [scenario, setScenario] = useState("text");
  const [finishReason, setFinishReason] = useState("");
  const scenarioRef = useRef(scenario);
  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);
  useEffect(() => {
    const fromQuery = new URLSearchParams(window.location.search).get("scenario");
    if (fromQuery !== null && fromQuery !== "") {
      setScenario(fromQuery);
    }
  }, []);

  // #region usechat-hook
  const { messages, sendMessage, status, stop, regenerate, error, addToolApprovalResponse } =
    useChat({
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
      transport: new DefaultChatTransport({
        api: "/api/agent",
        body: () => ({ metadata: { scenario: scenarioRef.current } }),
      }),
      onFinish: ({ finishReason: reason }) => {
        setFinishReason(reason ?? "");
      },
    });
  // #endregion usechat-hook

  const approve = (approvalId: string): void => {
    void addToolApprovalResponse({ id: approvalId, approved: true });
  };
  const deny = (approvalId: string): void => {
    void addToolApprovalResponse({ id: approvalId, approved: false });
  };

  return (
    <main>
      <h1>Strands agent chat</h1>
      <label>
        Mock scenario{" "}
        <select
          data-testid="scenario-select"
          value={scenario}
          onChange={(event) => {
            setScenario(event.target.value);
          }}
        >
          {SCENARIOS.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div>
        {messages.map((message) => (
          <section key={message.id} data-role={message.role}>
            <h2>{message.role}</h2>
            <MessageParts message={message} onApprove={approve} onDeny={deny} />
          </section>
        ))}
      </div>
      {error !== undefined ? (
        <p data-testid="error-banner" role="alert">
          {error.message}
        </p>
      ) : null}
      <p data-testid="chat-status">{status}</p>
      <p data-testid="finish-reason">{finishReason}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void sendMessage({ text: input });
          setInput("");
        }}
      >
        <input
          data-testid="chat-input"
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
          }}
          placeholder="Ask the agent…"
        />{" "}
        <button type="submit" data-testid="send-button">
          Send
        </button>{" "}
        <button
          type="button"
          data-testid="stop-button"
          onClick={() => {
            void stop();
          }}
        >
          Stop
        </button>{" "}
        <button
          type="button"
          data-testid="regenerate-button"
          onClick={() => {
            void regenerate();
          }}
        >
          Regenerate
        </button>
      </form>
    </main>
  );
}
```

</details>

**4. The agent** — deploy the reference entrypoint
([`examples/nextjs-agentcore/agentcore-entrypoint`](examples/nextjs-agentcore/agentcore-entrypoint/index.ts))
to AgentCore Runtime. It accepts the adapter's payload, seeds a fresh Strands agent per turn,
and streams Strands wire events back:

<!-- source: examples/nextjs-agentcore/agentcore-entrypoint/index.ts#entrypoint-app -->

```ts
const app = new runtime.BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema: payloadSchema,
    process: async (request) => streamTurn(request, { createAgent }),
  },
});

app.run({ port: 8080 });
```

Two frame-contract details matter if you write your own entrypoint. Yield event **objects**
(`{ data: event }`) — the runtime serializes `data` itself, so a pre-stringified string
reaches the adapter double-encoded. And a denied tool execution must report the exact text
`"Tool execution denied by user"` (no trailing period): the dialect maps that text to a
`tool-output-denied` UI part, while any other error text renders as an ordinary tool error.
The entrypoint's system-prompt rule: the agent's configured `systemPrompt` wins; a
client-derived prompt from the payload applies only when the agent has none.

### Try it without an AWS account

```bash
cd examples/mock-agentcore && npm install && npm start   # mock AgentCore on :8080
cd examples/nextjs-agentcore && npm install && npm run dev
```

Open <http://localhost:3000>, pick a scenario (text, tool calls, approval, errors, slow
streaming, legacy wire events), and chat. The mock implements the AgentCore HTTP contract —
session-header validation, the `Accept: text/event-stream` gate, SSE framing — and streams
scripted Strands TypeScript wire events.

## In-process Strands agents

No AgentCore? Run the agent in your Next.js process. The route shape is identical; only the
source changes. `agentSource` takes a **per-run agent factory** — it calls your factory once
per run and seeds the fresh agent with the converted history:

<!-- source: examples/in-process-strands/src/route.ts#in-process-route -->

```ts
import { createRouteHandler } from "strands-ai-sdk-adapter/next";
import { agentSource } from "strands-ai-sdk-adapter/strands-sdk";

import { createAgent } from "./agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The same handler shape as the AgentCore example, but the source
 * runs a Strands agent in this process. `agentSource` takes a
 * per-run factory: it calls `createAgent` once per run and seeds
 * the fresh agent with the converted history. Drop this file into
 * a Next.js `app/api/agent/route.ts` (imports are extensionless,
 * as Next.js bundler resolution expects) and point `useChat` at
 * it.
 */
export const POST = createRouteHandler({
  source: agentSource(createAgent),
});
```

> **Migrating from the bare-instance form:** earlier drafts accepted
> `agentSource(agent, options)`. That form is removed — a reused stateless agent duplicated
> seeded history on every run. Pass a factory instead:
> `agentSource(() => new Agent({ model, tools }))`. A non-function factory throws
> `AdapterConfigurationError` with this hint. Sessionful consumers return the session's
> instance from the factory (the factory context carries the session id) and pass
> `{ history: "sessionful" }`.

The agent factory (swap `ScriptedModel` for `BedrockModel` or any provider model to run
against a real LLM — nothing else changes):

<!-- source: examples/in-process-strands/src/agent.ts#in-process-agent -->

```ts
import { Agent, tool } from "@strands-agents/sdk";
import { z } from "zod";

import { ScriptedModel } from "./scripted-model";

export const calculator = tool({
  name: "calculator",
  description: "Add two numbers and return the sum as text.",
  inputSchema: z.object({
    a: z.number().describe("First addend"),
    b: z.number().describe("Second addend"),
  }),
  callback: ({ a, b }) => String(a + b),
});

/** A fresh agent per run: the stateless pattern the adapter seeds. */
export function createAgent(): Agent {
  return new Agent({
    model: new ScriptedModel(),
    tools: [calculator],
    systemPrompt: "You are a helpful assistant. Use the calculator tool for arithmetic.",
    printer: false,
  });
}
```

<details>
<summary><code>scripted-model.ts</code> — the deterministic stand-in model (no credentials, no network)</summary>

<!-- source: examples/in-process-strands/src/scripted-model.ts#scripted-model -->

```ts
import { Model } from "@strands-agents/sdk";
import type {
  BaseModelConfig,
  Message,
  ModelStreamEvent,
  StreamOptions,
} from "@strands-agents/sdk";

/**
 * A deterministic stand-in for a real model provider, so this
 * example runs a genuine Strands `Agent` (tool execution, event
 * loop, cancellation) with no AWS credentials and no network.
 *
 * Behavior, keyed on the conversation it receives:
 * - last message carries a tool result → answer with that result;
 * - last user text matches `a + b` → call the calculator tool with
 *   fragmented JSON input, like a real streaming model;
 * - anything else → a short text reply.
 *
 * Swap this class for `BedrockModel` (or any provider model) to run
 * the same agent against a real LLM — nothing else changes.
 */

type ScriptedModelConfig = BaseModelConfig & { readonly modelId?: string };

const USAGE = { inputTokens: 10, outputTokens: 5, totalTokens: 15 } as const;

function lastToolResultText(messages: readonly Message[]): string | undefined {
  const last = messages.at(-1);
  if (last === undefined) {
    return undefined;
  }
  for (const block of last.content) {
    if (block.type !== "toolResultBlock") {
      continue;
    }
    const texts: string[] = [];
    for (const item of block.content) {
      if (item.type === "textBlock") {
        texts.push(item.text);
      }
    }
    if (texts.length > 0) {
      return texts.join("");
    }
  }
  return undefined;
}

function lastUserText(messages: readonly Message[]): string {
  let text = "";
  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    for (const block of message.content) {
      if (block.type === "textBlock") {
        text = block.text;
      }
    }
  }
  return text;
}

function* textTurn(text: string): Generator<ModelStreamEvent> {
  yield { type: "modelMessageStartEvent", role: "assistant" };
  yield { type: "modelContentBlockStartEvent" };
  const midpoint = Math.ceil(text.length / 2);
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "textDelta", text: text.slice(0, midpoint) },
  };
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "textDelta", text: text.slice(midpoint) },
  };
  yield { type: "modelContentBlockStopEvent" };
  yield { type: "modelMessageStopEvent", stopReason: "endTurn" };
  yield { type: "modelMetadataEvent", usage: { ...USAGE } };
}

function* toolTurn(a: number, b: number): Generator<ModelStreamEvent> {
  const inputJson = JSON.stringify({ a, b });
  const splitAt = Math.max(1, Math.floor(inputJson.length / 2));
  yield { type: "modelMessageStartEvent", role: "assistant" };
  yield {
    type: "modelContentBlockStartEvent",
    start: { type: "toolUseStart", name: "calculator", toolUseId: "tooluse_1" },
  };
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "toolUseInputDelta", input: inputJson.slice(0, splitAt) },
  };
  yield {
    type: "modelContentBlockDeltaEvent",
    delta: { type: "toolUseInputDelta", input: inputJson.slice(splitAt) },
  };
  yield { type: "modelContentBlockStopEvent" };
  yield { type: "modelMessageStopEvent", stopReason: "toolUse" };
  yield { type: "modelMetadataEvent", usage: { ...USAGE } };
}

export class ScriptedModel extends Model<ScriptedModelConfig> {
  private config: ScriptedModelConfig = { modelId: "scripted-model" };

  updateConfig(modelConfig: ScriptedModelConfig): void {
    this.config = { ...this.config, ...modelConfig };
  }

  getConfig(): ScriptedModelConfig {
    return this.config;
  }

  async *stream(messages: Message[], options?: StreamOptions): AsyncGenerator<ModelStreamEvent> {
    const toolResult = lastToolResultText(messages);
    const script =
      toolResult !== undefined
        ? textTurn(`The answer is ${toolResult}.`)
        : scriptForText(lastUserText(messages));
    for (const event of script) {
      if (options?.cancelSignal?.aborted === true) {
        return;
      }
      yield event;
    }
  }
}

function scriptForText(text: string): Generator<ModelStreamEvent> {
  const match = /(\d+)\s*\+\s*(\d+)/.exec(text);
  if (match !== null) {
    return toolTurn(Number(match[1]), Number(match[2]));
  }
  return textTurn("Hello from the in-process Strands agent.");
}
```

</details>

Imports in these snippets are extensionless, as Next.js bundler resolution expects — the
files drop into a Next.js app verbatim. Stateless approval resume works here too: approved
frontier tool calls execute directly (`recordDirectToolCall: false`, exact-name guard) on
the resume turn, and their results join the history under the original tool call id. Full
runnable demo: [`examples/in-process-strands`](examples/in-process-strands/README.md).

## The contract layer: your logic between the SDKs

Transforms and observers see **canonical events** — a small, versioned, JSON-serializable
contract (27 event variants: run lifecycle, text/reasoning blocks, tool lifecycle, approvals,
sources, files, data). Dialects translate Strands ⇄ canonical and canonical ⇄ AI SDK; your
code lives in the middle and survives swapping either side.

<!-- source: examples/custom-contract-layer/src/route.ts#contract-route -->

```ts
import { createRouteHandler } from "strands-ai-sdk-adapter/next";
import { agentSource } from "strands-ai-sdk-adapter/strands-sdk";
import type { StrandsSdkAgent } from "strands-ai-sdk-adapter/strands-sdk";

import { citationTransform } from "./citations";
import { redactionTransform } from "./redact";
import { createUsageLogger } from "./usage-logger";
import type { UsageLogEntry } from "./usage-logger";

/**
 * The contract layer in action: your transforms and observers sit
 * between the Strands dialect and the AI SDK dialect. Neither SDK
 * knows they exist — they only ever see canonical events.
 *
 * `agentSource` takes a per-run agent factory (a fresh `Agent` per
 * run for stateless history). Replace `createAgent` with your own
 * factory (see the in-process example), then drop this handler
 * into a Next.js `app/api/agent/route.ts` with
 * `runtime = "nodejs"` and `dynamic = "force-dynamic"`.
 */
export function createContractRouteHandler(createAgent: () => StrandsSdkAgent) {
  const usageLog: UsageLogEntry[] = [];
  return createRouteHandler({
    source: agentSource(createAgent),
    transforms: [redactionTransform(), citationTransform()],
    observers: createUsageLogger(usageLog),
  });
}
```

The same transforms and observers attach unchanged on the AgentCore path — `transforms` and
`observers` are `createRouteHandler` options, independent of the source:

<!-- source: examples/custom-contract-layer/src/route-agentcore.ts#contract-agentcore-route -->

```ts
import { agentCoreSource, createRouteHandler } from "strands-ai-sdk-adapter";
import type { AgentCoreTransport } from "strands-ai-sdk-adapter";

import { citationTransform } from "./citations";
import { redactionTransform } from "./redact";
import { createUsageLogger } from "./usage-logger";
import type { UsageLogEntry } from "./usage-logger";

/**
 * The same contract layer on the AgentCore path: transforms and
 * observers attach to `createRouteHandler` regardless of which
 * source feeds it. The canonical events your code sees are
 * identical whether the agent runs in-process or on AgentCore
 * Runtime — swapping the source never touches the middle layer.
 *
 * Pass a transport from the quickstart (`lib/transport.ts` in the
 * Next.js example), then drop this handler into a Next.js
 * `app/api/agent/route.ts` with `runtime = "nodejs"` and
 * `dynamic = "force-dynamic"`.
 */
export function createContractAgentCoreRouteHandler(transport: AgentCoreTransport) {
  const usageLog: UsageLogEntry[] = [];
  return createRouteHandler({
    source: agentCoreSource({ transport }),
    transforms: [redactionTransform(), citationTransform()],
    observers: createUsageLogger(usageLog),
  });
}
```

Stateful transforms should use the factory form (`{ create: () => transform }`): the
pipeline resolves `create()` once per run, so per-run state (counters, buffers, numbering)
never leaks across runs. The citation transform below is the pattern.

### Hard redaction (buffering recipe)

A per-delta regex cannot redact reliably — an email address can straddle two deltas, and the
first half is already on the wire. Buffer each text/reasoning block until its end event,
redact the complete text, re-emit as one delta. Buffered blocks flush before a terminal
event, so redacted content is never stranded behind the run's end:

<!-- source: examples/custom-contract-layer/src/redact.ts#redaction-transform -->

```ts
import type {
  CanonicalEvent,
  CanonicalEventTransform,
  ReasoningDeltaEvent,
  ReasoningEndEvent,
  ReasoningStartEvent,
  TextDeltaEvent,
  TextEndEvent,
  TextStartEvent,
} from "strands-ai-sdk-adapter/core";

/**
 * Hard redaction for streamed text and reasoning.
 *
 * A per-delta regex cannot redact reliably: an email address can be
 * split across two deltas ("ada@" + "example.com"), and by the time
 * the second half arrives the first half is already on the wire.
 * This transform therefore buffers each text/reasoning block until
 * its end event, redacts the complete text, and re-emits it as one
 * delta. The trade-off is latency: content appears block-by-block
 * instead of token-by-token. That is the price of a guarantee —
 * see the README for when to pay it.
 *
 * Buffered blocks flush before a terminal event (`run-finished`,
 * `run-error`, `run-aborted`) so redacted content is never stranded
 * behind the run's end, and again at stream end as a backstop.
 */

// Bounded quantifiers throughout: an unbounded email pattern
// backtracks quadratically on long non-matching input, and this
// regex runs over model output.
const EMAIL_PATTERN =
  /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z]{2,24}/g;
const PHONE_PATTERN = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/g;

export function redactText(text: string): string {
  return text.replace(EMAIL_PATTERN, "[redacted-email]").replace(PHONE_PATTERN, "[redacted-phone]");
}

type OpenBlock =
  | { readonly kind: "text"; readonly start: TextStartEvent; text: string }
  | { readonly kind: "reasoning"; readonly start: ReasoningStartEvent; text: string };

function flushBlock(block: OpenBlock, end: TextEndEvent | ReasoningEndEvent): CanonicalEvent[] {
  const redacted = redactText(block.text);
  const events: CanonicalEvent[] = [block.start];
  if (redacted !== "") {
    if (block.kind === "text") {
      const delta: TextDeltaEvent = {
        runId: block.start.runId,
        sequence: block.start.sequence,
        type: "text-delta",
        blockId: block.start.blockId,
        delta: redacted,
      };
      events.push(delta);
    } else {
      const delta: ReasoningDeltaEvent = {
        runId: block.start.runId,
        sequence: block.start.sequence,
        type: "reasoning-delta",
        blockId: block.start.blockId,
        delta: redacted,
      };
      events.push(delta);
    }
  }
  events.push(end);
  return events;
}

function synthesizedEnd(block: OpenBlock): TextEndEvent | ReasoningEndEvent {
  if (block.kind === "text") {
    return {
      runId: block.start.runId,
      sequence: block.start.sequence,
      type: "text-end",
      blockId: block.start.blockId,
    };
  }
  return {
    runId: block.start.runId,
    sequence: block.start.sequence,
    type: "reasoning-end",
    blockId: block.start.blockId,
  };
}

function isTerminal(event: CanonicalEvent): boolean {
  return (
    event.type === "run-finished" || event.type === "run-error" || event.type === "run-aborted"
  );
}

/** Buffers text/reasoning blocks and redacts emails/phone numbers per block. */
export function redactionTransform(): CanonicalEventTransform {
  return async function* redact(events) {
    const open = new Map<string, OpenBlock>();
    const flushAll = function* (): Generator<CanonicalEvent> {
      for (const block of open.values()) {
        yield* flushBlock(block, synthesizedEnd(block));
      }
      open.clear();
    };
    for await (const event of events) {
      if (event.type === "text-start") {
        open.set(event.blockId, { kind: "text", start: event, text: "" });
        continue;
      }
      if (event.type === "reasoning-start") {
        open.set(event.blockId, { kind: "reasoning", start: event, text: "" });
        continue;
      }
      if (event.type === "text-delta" || event.type === "reasoning-delta") {
        const block = open.get(event.blockId);
        if (block !== undefined) {
          block.text += event.delta;
          continue;
        }
        yield { ...event, delta: redactText(event.delta) };
        continue;
      }
      if (event.type === "text-end" || event.type === "reasoning-end") {
        const block = open.get(event.blockId);
        if (block !== undefined) {
          open.delete(event.blockId);
          yield* flushBlock(block, event);
          continue;
        }
      }
      if (isTerminal(event)) {
        yield* flushAll();
      }
      yield event;
    }
    // Stream ended with blocks still open (abort/error upstream):
    // flush what was buffered, redacted, before closing.
    yield* flushAll();
  };
}
```

Trade-off: text appears block-by-block instead of token-by-token. Pay it when redaction is a
guarantee, not a best effort. One limitation: history is client-held (`useChat` resends it
every turn), so a transform cleans the stream, not history the client already received —
treat anything that reached the browser as disclosed.

### Citations as data parts

<!-- source: examples/custom-contract-layer/src/citations.ts#citation-transform -->

```ts
import { mapEvents } from "strands-ai-sdk-adapter/core";
import type { CanonicalEventTransformFactory, DataEvent } from "strands-ai-sdk-adapter/core";

/**
 * Turns canonical `source` events into numbered `data` events named
 * "citation". On the AI SDK side these arrive as `data-citation`
 * parts your UI can render as footnote-style references:
 * `[1] Title — url`. Numbering is per run, in arrival order, and
 * duplicate source ids keep their first number.
 *
 * The factory form (`{ create }`) is load-bearing: the numbering
 * map is created inside `create()`, which the pipeline resolves
 * once per run. A plain transform closing over a shared map would
 * leak numbering across runs — run 2 would continue run 1's count.
 */
export function citationTransform(): CanonicalEventTransformFactory {
  return {
    create: () => {
      const numbers = new Map<string, number>();
      return mapEvents((event) => {
        if (event.type !== "source") {
          return event;
        }
        let number = numbers.get(event.sourceId);
        if (number === undefined) {
          number = numbers.size + 1;
          numbers.set(event.sourceId, number);
        }
        const source = event.source;
        const citation: DataEvent = {
          runId: event.runId,
          sequence: event.sequence,
          type: "data",
          name: "citation",
          id: event.sourceId,
          data: {
            number,
            sourceId: event.sourceId,
            kind: source.kind,
            title: source.title ?? null,
            url: source.url ?? null,
          },
        };
        return citation;
      });
    },
  };
}
```

### Usage logging and error visibility with observers

Observers are pure taps — they cannot drop, reorder, or mutate events, and their failures
never break the stream. `onError` receives the live `AdapterError` with its cause chain
intact (the wire carries only fixed, masked text), which is what distinguishes a dead URL
from a 406 from a throttling response server-side:

<!-- source: examples/custom-contract-layer/src/usage-logger.ts#usage-observer -->

```ts
import type { StreamObservers, TokenUsage } from "strands-ai-sdk-adapter/core";

export type UsageLogEntry = {
  readonly runId: string;
  readonly stepId: string | undefined;
  readonly usage: TokenUsage;
};

/**
 * An observer that records token usage per step and per run.
 * Observers are pure taps: they cannot drop, reorder, or mutate
 * events, and their failures never break the stream — the right
 * place for metrics, billing logs, and persistence hooks.
 */
export function createUsageLogger(log: UsageLogEntry[]): StreamObservers {
  return {
    onEvent: (event) => {
      if (event.type === "step-finished" && event.usage !== undefined) {
        log.push({ runId: event.runId, stepId: event.stepId, usage: event.usage });
      }
      if (event.type === "run-finished" && event.usage !== undefined) {
        log.push({ runId: event.runId, stepId: undefined, usage: event.usage });
      }
    },
    onError: (error) => {
      // Observers receive the live error with its cause chain
      // intact; the browser only ever sees the masked text. Log
      // the code and cause here — this is the hook that tells a
      // dead URL from a 406 from a throttling response.
      const cause =
        error.cause instanceof Error ? ` (cause: ${error.cause.name}: ${error.cause.message})` : "";
      console.error(`run error: ${error.code}: ${error.message}${cause}`);
    },
    onFinish: (outcome) => {
      console.log(
        `run finished: ${outcome.status}` +
          (outcome.usage !== undefined
            ? ` (input ${String(outcome.usage.inputTokens ?? 0)}, output ${String(outcome.usage.outputTokens ?? 0)})`
            : ""),
      );
    },
  };
}
```

The library itself never logs — that is a deliberate design choice (libraries don't write to
your stdout). Wire `onError` as above, or the quickstart route's `logAdapterError`, to get
server-side visibility.

Runnable demo and tests: [`examples/custom-contract-layer`](examples/custom-contract-layer/README.md).

## Error, abort, and timeout semantics

- **Masked by default.** Anything that fails — model errors, transport failures, tool
  crashes — reaches the browser as `"An error occurred."` unless you opt into detail via
  `formatError`. Serialized error messages are adapter-authored fixed text; upstream detail
  (response bodies, AWS exceptions, URLs) travels only in the error's `cause`, which
  observers receive intact. Server-side, errors are typed (`AdapterError` subclasses with
  stable codes).
- **Abort is an outcome, not an error.** When the client disconnects or presses Stop, the
  abort propagates to the agent (AgentCore invocation aborted / Strands `cancelSignal`), and
  the run settles as aborted. A server-side cancellation finishes the message with reason
  `interrupted`.
- **Timeouts are server-provenance aborts.** `createRouteHandler` imposes no run deadline;
  for one, build the stream with `createChatStream({ timeoutMs })` in a custom route (or
  rely on your platform's `maxDuration`). When the deadline fires, the client — still
  connected — receives an `abort` chunk with the fixed reason
  `"The run exceeded its time limit."`, and `useChat`'s finish callback reports
  `isAborted: true`. A client disconnect produces no abort chunk: the client already left.
- **System prompts: the server wins.** `createRouteHandler({ systemPrompt })` (and
  `createChatStream`'s) is authoritative: client system messages are dropped with a
  `system-prompt-overridden` warning. Without a server prompt, leading client system
  messages lift into the run (concatenated with `"\n\n"`); a system message after
  user/assistant/tool turns is rejected pre-stream with a 400 — history reshaping must never
  become a prompt-injection channel.
- **Well-formed by construction.** The translator repairs framing (missing block starts,
  partial tool JSON, id collisions) or fails per your policy, so `useChat` never receives a
  stream its state machine rejects. Tool inputs are never synthesized; provider numbers are
  forwarded verbatim.
- **Approvals are stateless.** An approval interrupt pauses the run; the client's decision
  returns with the next request, the approved tool executes agent-side, and its result
  streams back before the model continues. Denials produce a denied result the model can
  react to.

## Warnings

Warnings report tolerated degradations: the adapter repaired, dropped, or degraded something
instead of failing. They are delivered to `observers.onWarning` (and to transforms via
`TransformContext.warn`), never thrown, and never sent to the browser. Each warning is
`{ code, message, eventType? }`; the registry is closed for v1 (31 codes) and is public API.

| Code                           | Meaning                                                                                                                                                                                                                |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `duplicate-block-start`        | A block start arrived for an already-open block; the duplicate was ignored.                                                                                                                                            |
| `block-not-open`               | An end/output referenced a block or tool call that is not open (after repair attempts).                                                                                                                                |
| `delta-without-start`          | A content delta arrived without a preceding block start; a start was synthesized (see also `repair-synthesized-start`).                                                                                                |
| `event-after-terminal`         | An event arrived after the run's terminal event and was dropped.                                                                                                                                                       |
| `unknown-event`                | An event with an unrecognized shape was ignored.                                                                                                                                                                       |
| `unknown-envelope`             | A transport frame matched no known envelope shape and was skipped (non-strict mode).                                                                                                                                   |
| `double-encoded-payload`       | A frame payload was a JSON string containing JSON; it was decoded once more (non-strict mode).                                                                                                                         |
| `non-streaming-response`       | The upstream returned a non-streaming body where SSE was expected.                                                                                                                                                     |
| `assembled-text-mismatch`      | Assembled block text disagreed with the streamed deltas; the deltas (source of truth) were kept.                                                                                                                       |
| `tool-input-reconciled`        | Authoritative tool input replaced the locally parsed input.                                                                                                                                                            |
| `tool-input-truncated`         | Tool-input fragments were dropped after the size cap; the cap is terminal.                                                                                                                                             |
| `tool-input-unparseable`       | Streamed tool-input fragments could not be parsed as JSON.                                                                                                                                                             |
| `incomplete-tool-call-dropped` | A tool call that never completed was dropped at a terminal.                                                                                                                                                            |
| `history-repaired`             | Submitted history was repaired (unpaired calls dropped, inert approvals ignored, duplicate results first-wins).                                                                                                        |
| `unsupported-media-dropped`    | A media block with no canonical representation was dropped.                                                                                                                                                            |
| `unsupported-part-dropped`     | A message part with no canonical representation was dropped (never replaced with fabricated defaults).                                                                                                                 |
| `citation-document-unresolved` | A citation referenced a document that could not be resolved to a source.                                                                                                                                               |
| `unattributed-tool-progress`   | Tool progress arrived without a tool call to attribute it to.                                                                                                                                                          |
| `id-collision`                 | A generated id collided within the run and was repaired with a suffix.                                                                                                                                                 |
| `data-name-invalid`            | A data-part name was invalid and was sanitized (or dropped when empty after sanitization).                                                                                                                             |
| `data-name-reserved`           | A data-part name used a reserved `strands-` prefix and was renamed.                                                                                                                                                    |
| `json-lossy-conversion`        | A value lost information in JSON conversion (circular structures, `undefined`, non-JSON types).                                                                                                                        |
| `output-redacted`              | Upstream output redaction was applied to model output.                                                                                                                                                                 |
| `input-redacted`               | Upstream input redaction was applied to input content (history-side; no stream content changed).                                                                                                                       |
| `source-deduped`               | A duplicate `sourceId` was dropped.                                                                                                                                                                                    |
| `model-retry-restream`         | A model-call retry re-streamed after the failed attempt had emitted content; the draft is retained and the retry concatenates.                                                                                         |
| `text-truncated`               | A text/reasoning block was force-closed by an abnormal terminal (error/abort) mid-block.                                                                                                                               |
| `system-prompt-overridden`     | A server-authored system prompt replaced client-supplied system messages.                                                                                                                                              |
| `step-id-mismatch`             | A `step-finished` event named a step other than the open step.                                                                                                                                                         |
| `repair-synthesized-start`     | A block start was synthesized to repair a stream that emitted content without a start.                                                                                                                                 |
| `event-restamped`              | A canonical event arrived with a foreign `runId` or non-advancing `sequence` and was restamped onto the run's cursor. By-design re-stamping (AgentCore passthrough adoption, post-transform restamping) does not warn. |

Request-parsing warnings (for example, lossy JSON conversion of extra request-body fields)
reach `observers.onWarning` through `createRouteHandler`; if you call `parseChatRequest`
from `strands-ai-sdk-adapter/ai-sdk` directly, pass `ParseChatRequestOptions.onWarning` to
receive them.

## Files and checkpoints

- **S3 media keeps its identity.** Tool results containing S3-backed files surface in the
  UI as file descriptors carrying `{ kind: "s3", bucket, key, region? }` — never an
  invented media type and never a signed URL persisted into history (signed URLs expire;
  the S3 location does not). Standalone S3 files go through your `resolveFileUrl` hook
  when you provide one; without a resolver they degrade to a persistent
  `data-strands-file-location` part with the bucket/key/region intact.
- **Checkpoint pauses preserve their resume token.** When a Strands agent stops with
  `checkpoint`, the run finishes as interrupted and the checkpoint payload is preserved as
  a persistent `data-strands-checkpoint` part in the message history. Treat it as an
  opaque agent-side token: v1 does not auto-resume checkpoints — resume manually with the
  Strands SDK's `checkpointResume` using the stored payload.

## Security notes

- **Errors stay server-side** (above). Do not enable detailed error messages in production.
- **Redaction is a stream guarantee, not a history guarantee** (see the buffering recipe).
- **Client system messages are a trust boundary.** Without a server `systemPrompt`, leading
  client system messages lift into the run — anyone who can call your route can set the
  system prompt. Set `systemPrompt` server-side for anything user-facing.
- **Provider metadata can carry sensitive content.** Reasoning signatures and provider
  metadata round-trip through the client-held history so multi-turn tool use keeps working.
  Treat message history as untrusted input on every turn: the adapter validates shapes, but
  your tools must still authorize their own inputs.
- **Tool inputs are model-generated.** Approval gates (`approval-requested`) exist for tools
  with side effects; use them, and keep tool callbacks defensive.
- **AgentCore sessions** are derived deterministically from the chat id (33–256 chars), so a
  chat always routes to the same runtime session. Do not put secrets in `metadata` — it is
  forwarded to the runtime.

## API overview

| Subpath                              | Contents                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `strands-ai-sdk-adapter`             | Root happy path: pre-wired `agentCoreSource`, route handler, transports, converters, `translateStrandsStream`, `toStrandsInput`       |
| `strands-ai-sdk-adapter/core`        | Canonical contract (events, messages), translator, transforms, observers, errors — zero dependencies                                  |
| `strands-ai-sdk-adapter/strands`     | Strands dialect: structural wire types, `strandsEventSource`, `strandsAgentSource`, message converters                                |
| `strands-ai-sdk-adapter/agentcore`   | AgentCore transport (HTTP + AWS SDK), payload builder, SSE reader                                                                     |
| `strands-ai-sdk-adapter/ai-sdk`      | AI SDK edge: request parsing, canonical ⇄ UI message/chunk conversion                                                                 |
| `strands-ai-sdk-adapter/next`        | `createRouteHandler` and `createChatStream` — the composed Next.js route handler and stream builder                                   |
| `strands-ai-sdk-adapter/strands-sdk` | In-process binding for `@strands-agents/sdk` (`agentSource` factory form, `toStrandsAgentLike`) — structural, zero runtime SDK import |
| `strands-ai-sdk-adapter/testing`     | Test helpers: scripted sources, Strands scenario builders, mock transport, `readUIMessageStream` oracle assertions, fixture loaders   |

AgentCore source options worth knowing: `maxFrameBytes` caps a single NDJSON/SSE frame
(default `DEFAULT_MAX_FRAME_BYTES` = 10,000,000 bytes, exported from
`strands-ai-sdk-adapter/agentcore` as `@beta`); `strictEnvelopes: true` turns unknown or
double-encoded frames into run errors instead of tolerated warnings — useful in tests
against your own entrypoint.

### Testing your integration

The `./testing` subpath ships the helpers this package's own suite uses — scripted canonical
sources, deterministic id generators, Strands wire scenarios, a mock AgentCore transport, and
an oracle assertion built on the AI SDK's `readUIMessageStream`. Importing `./testing`
does not require the `ai` peer; the oracle helpers load it lazily when called:

<!-- source: examples/in-process-strands/src/main.ts#oracle-check -->

```ts
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  let finalText = "";
  let toolOutput = "";
  for await (const message of readUIMessageStream({ stream })) {
    for (const part of message.parts) {
      if (part.type === "text") {
        finalText = part.text;
      }
      if (part.type === "dynamic-tool" && part.state === "output-available") {
        toolOutput = typeof part.output === "string" ? part.output : JSON.stringify(part.output);
      }
    }
  }

```

## Compatibility

| Component             | Supported                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| AI SDK (`ai`)         | ^6.0.0 \|\| ^7.0.0 (emitted chunks are the v6∩v7 common subset; `@ai-sdk/react` ^3 with ai 6, ^4 with ai 7) |
| Strands Agents TS SDK | ≥1.0.0 <2.0.0 (verified against 1.29.0)                                                                     |
| AgentCore Runtime     | HTTP/SSE contract; AWS SDK transport via `@aws-sdk/client-bedrock-agentcore` ^3                             |
| Node                  | ≥ 22, ESM only, server runtimes (no edge runtime in v1)                                                     |
| Next.js               | App Router route handlers (verified on 16.x)                                                                |

Interrupted terminals (aborts, approval pauses) emit `finish{interrupted}` when the
installed AI SDK accepts it (v7) and `finish{other}` on v6, whose schema rejects
`interrupted` — the adapter probes the installed schema once per process. If your server
and client run different AI SDK majors, pin `interruptedFinishReason` explicitly.

The Python Strands dialect is out of scope: this package targets the TypeScript Strands SDK
wire format.

## Examples

- [`examples/nextjs-agentcore`](examples/nextjs-agentcore/README.md) — full Next.js chat app + reference
  AgentCore entrypoint; mock or real runtime via env.
- [`examples/in-process-strands`](examples/in-process-strands/README.md) — real Strands agent in-process
  with a scripted model (no credentials); runnable demo with oracle assertions.
- [`examples/custom-contract-layer`](examples/custom-contract-layer/README.md) — redaction, citations,
  and usage observers between the SDKs; runnable demo + tests.
- [`examples/mock-agentcore`](examples/mock-agentcore/src/server.ts) — TypeScript mock of the AgentCore
  Runtime HTTP contract for local development and E2E.

## Development

```bash
npm install
npm run verify      # format, lint, typecheck, tests, coverage, build, API surface, smoke
npm run check:examples
npm run test:e2e    # packed tarball -> Next.js app -> mock AgentCore -> Chromium (E1-E12, E11b)
```

## License

MIT. See [LICENSE](./LICENSE).

---

`strands-ai-sdk-adapter` is an independent open-source project. It is not affiliated with,
endorsed by, or sponsored by Amazon, AWS, the Strands Agents project, or Vercel.
