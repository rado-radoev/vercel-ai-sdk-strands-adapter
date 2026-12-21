# In-process Strands example

Run a real Strands `Agent` inside your Next.js route — no
AgentCore, no AWS credentials — and stream it to `useChat` with
the same adapter handler used for AgentCore deployments.

## Run the demo

```sh
npm install
npm run demo
```

The demo POSTs a `useChat`-shaped request ("What is 5+3?") to the
route handler, prints every UI message chunk, replays the stream
through the AI SDK's `readUIMessageStream`, and asserts the tool
output `8` and final text `The answer is 8.`.

## How it works

- `src/scripted-model.ts` — a deterministic `Model` subclass
  standing in for a provider: it calls the calculator tool with
  fragmented JSON input for `a + b` prompts, then answers from the
  tool result. The agent loop, tool execution, and event stream
  are the real SDK's. Replace `ScriptedModel` with `BedrockModel`
  (or any provider model) for production.
- `src/agent.ts` — the agent factory: a fresh `Agent` per run,
  which is the stateless pattern the adapter seeds with the full
  history on every turn.
- `src/route.ts` — `createRouteHandler` over
  `agentSource(createAgent)`: the per-run factory form from
  `strands-ai-sdk-adapter/strands-sdk`, which seeds each fresh
  agent with the converted history and executes approved tool
  calls directly for stateless approval resume.

To use it in Next.js, copy `route.ts` to `app/api/agent/route.ts`
(along with `agent.ts` and your model) — it already exports
`runtime = "nodejs"` and `dynamic = "force-dynamic"`, and its
imports are extensionless as Next.js bundler resolution expects.

## Typecheck

```sh
npm run typecheck
```
