import { readUIMessageStream } from "ai";
import type { UIMessageChunk } from "ai";

import { POST } from "./route";

/**
 * Runnable demo: POST a `useChat`-shaped request to the route
 * handler in-process, then replay the SSE response through the AI
 * SDK's own `readUIMessageStream` oracle and print the final
 * message. Run with `npm run demo`.
 */

function parseSseChunks(body: string): UIMessageChunk[] {
  const chunks: UIMessageChunk[] = [];
  for (const frame of body.split("\n\n")) {
    const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
    if (dataLine === undefined) {
      continue;
    }
    const data = dataLine.slice("data: ".length);
    if (data === "[DONE]") {
      continue;
    }
    chunks.push(JSON.parse(data) as UIMessageChunk);
  }
  return chunks;
}

async function main(): Promise<void> {
  const request = new Request("http://localhost/api/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "demo-chat-00000000000000000000000001",
      messages: [
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "What is 5+3?" }],
        },
      ],
      trigger: "submit-message",
    }),
  });
  const response = await POST(request);
  if (response.status !== 200) {
    throw new Error(`route returned HTTP ${String(response.status)}`);
  }
  const body = await response.text();
  const chunks = parseSseChunks(body);
  console.log(`received ${String(chunks.length)} UI message chunks:`);
  for (const chunk of chunks) {
    console.log(`  ${chunk.type}`);
  }

  // #region oracle-check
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
  // #endregion oracle-check
  console.log(`tool output: ${toolOutput}`);
  console.log(`final text: ${finalText}`);
  if (toolOutput !== "8" || finalText !== "The answer is 8.") {
    throw new Error("demo assertions failed");
  }
  console.log("demo OK");
}

await main();
