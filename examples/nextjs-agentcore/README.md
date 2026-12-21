# Next.js + AgentCore example

A Next.js App Router chat app whose `/api/agent` route streams a
Strands agent running on Amazon Bedrock AgentCore Runtime into the
Vercel AI SDK's `useChat`, via `strands-ai-sdk-adapter`.

Stack: Next.js 16, React 19, AI SDK 6 (`ai` + `@ai-sdk/react` 3).

## Run it against the local mock (no AWS account needed)

```sh
# terminal 1 — the mock AgentCore server (../mock-agentcore)
cd ../mock-agentcore && npm install && npm start

# terminal 2 — this app
npm install
npm run dev
```

Open <http://localhost:3000>. Pick a mock scenario (text, tool
calls, approval, errors, slow streaming, legacy wire events…) and
send a message. The scenario travels to the mock as
`metadata.scenario` in the adapter payload; `?scenario=tool` in the
URL preselects one.

## Run it against a real AgentCore runtime

1. Deploy the agent in `agentcore-entrypoint/` (see below) and note
   its runtime ARN.
2. Configure the route:

   ```sh
   AGENTCORE_MODE=sdk \
   AGENTCORE_RUNTIME_ARN=arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/my-agent-abc \
   AWS_REGION=us-east-1 \
   npm run dev
   ```

   Credentials come from the standard AWS chain (environment,
   profile, or instance role). The AWS SDK transport sets
   `accept: text/event-stream`, which TypeScript agents require.

3. Alternatively point the HTTP transport at any AgentCore-shaped
   endpoint: `AGENTCORE_MODE=http AGENTCORE_URL=https://…`.

## The agent entrypoint

`agentcore-entrypoint/` is the reference AgentCore deployment unit
for this adapter: a `bedrock-agentcore` app that accepts the
adapter's payload v1 (full canonical history per turn), seeds a
fresh Strands `Agent`, executes approved tool calls directly on
approval-resume turns, and streams Strands wire events back as SSE.

Build and deploy it with the AgentCore starter toolkit / your
usual container pipeline; it listens on port 8080
(`POST /invocations`, `GET /ping`). Swap the model and tools in
`agentcore-entrypoint/agent.ts` for your own agent. The turn logic
lives in `agentcore-entrypoint/turn.ts` with unit tests
(`npm run test:entrypoint`) covering the frame contract
(single-encoded `{ data: event }` frames, the shared denied text),
system-prompt precedence, and abort handling.

## How the pieces fit

- `app/page.tsx` — `useChat` with `DefaultChatTransport` pointed at
  `/api/agent`; renders text, reasoning, tool cards (including the
  approval buttons), sources, and data parts; Stop and Regenerate
  are wired.
- `app/api/agent/route.ts` — the adapter's `createRouteHandler`
  over an AgentCore source. `runtime = "nodejs"` and
  `dynamic = "force-dynamic"` are required for streaming;
  `maxDuration = 300` keeps long agent streams from being cut
  early. The source is built lazily inside the request, so a
  configuration failure (missing ARN, unknown mode) returns a
  JSON 500 the UI can display. An `onError` observer logs the
  typed error with its cause chain server-side (the browser only
  sees the masked error text).
- `lib/transport.ts` — mode switch: local mock HTTP, arbitrary
  HTTP, or AWS SDK transport. An unknown `AGENTCORE_MODE` throws
  instead of silently falling back to HTTP.

## Typecheck

```sh
npm run typecheck
npx tsc --noEmit -p agentcore-entrypoint/tsconfig.json
```
