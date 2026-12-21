// #region in-process-agent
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
// #endregion in-process-agent
