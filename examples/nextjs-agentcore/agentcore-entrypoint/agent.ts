import { Agent, BedrockModel, tool } from "@strands-agents/sdk";
import { z } from "zod";

/**
 * The Strands agent deployed to AgentCore Runtime. Replace the model
 * and tools with your own; the adapter payload contract (see
 * `index.ts`) stays the same.
 */
export const calculator = tool({
  name: "calculator",
  description: "Add two numbers and return the sum as text.",
  inputSchema: z.object({
    a: z.number().describe("First addend"),
    b: z.number().describe("Second addend"),
  }),
  callback: ({ a, b }) => String(a + b),
});

export function createAgent(): Agent {
  return new Agent({
    model: new BedrockModel({
      modelId: process.env["MODEL_ID"] ?? "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      region: process.env["AWS_REGION"] ?? "us-east-1",
    }),
    tools: [calculator],
    systemPrompt: "You are a helpful assistant. Use the calculator tool for arithmetic.",
    printer: false,
  });
}
