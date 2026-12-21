import { runtime } from "bedrock-agentcore";

import { createAgent } from "./agent.js";
import { payloadSchema } from "./payload.js";
import { streamTurn } from "./turn.js";

/**
 * Reference AgentCore entrypoint for strands-ai-sdk-adapter
 * (SPEC §11.5). Stateless: every invocation carries the full
 * canonical history; a fresh agent is seeded per turn (see
 * `turn.ts` for the turn logic and the frame contract).
 */

// #region entrypoint-app
const app = new runtime.BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema: payloadSchema,
    process: async (request) => streamTurn(request, { createAgent }),
  },
});

app.run({ port: 8080 });
// #endregion entrypoint-app
