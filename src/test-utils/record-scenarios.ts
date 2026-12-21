/**
 * Real-SDK recording scenarios for the QA2-D42 fixture re-recording
 * (ADR-046.8): a scripted fake Model drives a real
 * `@strands-agents/sdk` Agent so the emitted event sequence is the
 * SDK's own, never hand-shaped. Consumed by
 * `record-fixtures.test.ts`.
 */

import {
  Agent,
  AfterModelCallEvent,
  BeforeModelCallEvent,
  BeforeToolCallEvent,
  MaxTokensError,
  Message,
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelContentBlockStopEvent,
  ModelError,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  ModelMetadataEvent,
  ModelRedactionEvent,
  ModelThrottledError,
  TextBlock,
  tool,
  type Citation,
  type CitationGeneratedContent,
  type JSONSchema,
  type ModelStreamEvent,
  type Tool,
} from "@strands-agents/sdk";
import { createRequire } from "node:module";

/** One scripted model turn: events, then an optional throw or abort. */
export type ScriptedTurn = {
  readonly events: readonly ModelStreamEvent[];
  readonly throwAfter?: Error;
  readonly abortAfter?: AbortController;
  readonly tailEvents?: readonly ModelStreamEvent[];
};

/** A recording scenario: builds a fresh real Agent per run. */
export type RecordScenario = {
  readonly id: string;
  readonly fixture: string;
  readonly prompt: string;
  build(): { agent: Agent; cancelSignal?: AbortSignal };
};

type Usage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
};

class ScriptedModel extends Model {
  readonly #turns: readonly ScriptedTurn[];
  #calls = 0;

  constructor(turns: readonly ScriptedTurn[]) {
    super();
    this.#turns = turns;
  }

  // eslint-disable-next-line @typescript-eslint/no-empty-function -- fake model takes no config
  updateConfig(): void {}

  getConfig(): { modelId: string } {
    return { modelId: "fake-model" };
  }

  async *stream(): AsyncGenerator<ModelStreamEvent, void, undefined> {
    const turn = this.#turns[this.#calls];
    this.#calls += 1;
    if (turn === undefined) {
      throw new Error("ScriptedModel: no scripted turn left");
    }
    yield* turn.events;
    if (turn.abortAfter !== undefined) {
      turn.abortAfter.abort();
      yield* turn.tailEvents ?? [];
    }
    if (turn.throwAfter !== undefined) {
      throw turn.throwAfter;
    }
  }
}

function messageStart(): ModelStreamEvent {
  return new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });
}

function blockStart(): ModelStreamEvent {
  return new ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent" });
}

function blockStop(): ModelStreamEvent {
  return new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
}

function textDelta(text: string): ModelStreamEvent {
  return new ModelContentBlockDeltaEvent({
    type: "modelContentBlockDeltaEvent",
    delta: { type: "textDelta", text },
  });
}

function reasoningDelta(delta: { text?: string; signature?: string }): ModelStreamEvent {
  return new ModelContentBlockDeltaEvent({
    type: "modelContentBlockDeltaEvent",
    delta: { type: "reasoningContentDelta", ...delta },
  });
}

function citationsDelta(
  citations: readonly Citation[],
  content: readonly CitationGeneratedContent[],
): ModelStreamEvent {
  return new ModelContentBlockDeltaEvent({
    type: "modelContentBlockDeltaEvent",
    delta: { type: "citationsDelta", citations: [...citations], content: [...content] },
  });
}

function messageStop(stopReason: "endTurn" | "toolUse"): ModelStreamEvent {
  return new ModelMessageStopEvent({ type: "modelMessageStopEvent", stopReason });
}

function metadata(usage: Usage): ModelStreamEvent {
  return new ModelMetadataEvent({ type: "modelMetadataEvent", usage });
}

function textTurn(deltas: readonly string[], usage?: Usage): ScriptedTurn {
  return {
    events: [
      messageStart(),
      blockStart(),
      ...deltas.map((delta) => textDelta(delta)),
      blockStop(),
      ...(usage === undefined ? [] : [metadata(usage)]),
      messageStop("endTurn"),
    ],
  };
}

type ToolCallScript = {
  readonly name: string;
  readonly id: string;
  readonly fragments: readonly string[];
};

function toolTurn(calls: readonly ToolCallScript[], usage?: Usage): ScriptedTurn {
  const events: ModelStreamEvent[] = [messageStart()];
  for (const call of calls) {
    events.push(
      new ModelContentBlockStartEvent({
        type: "modelContentBlockStartEvent",
        start: { type: "toolUseStart", name: call.name, toolUseId: call.id },
      }),
    );
    for (const fragment of call.fragments) {
      events.push(
        new ModelContentBlockDeltaEvent({
          type: "modelContentBlockDeltaEvent",
          delta: { type: "toolUseInputDelta", input: fragment },
        }),
      );
    }
    events.push(blockStop());
  }
  if (usage !== undefined) {
    events.push(metadata(usage));
  }
  events.push(messageStop("toolUse"));
  return { events };
}

const calculatorSchema: JSONSchema = {
  type: "object",
  properties: { a: { type: "number" }, b: { type: "number" } },
  required: ["a", "b"],
};

function sumOf(input: unknown): string {
  const { a, b } = input as { a: number; b: number };
  return String(a + b);
}

function calculatorTool(): Tool {
  return tool({
    name: "calculator",
    description: "Adds two numbers",
    inputSchema: calculatorSchema,
    callback: (input: unknown) => sumOf(input),
  });
}

function failingCalculatorTool(): Tool {
  return tool({
    name: "calculator",
    description: "Adds two numbers",
    inputSchema: calculatorSchema,
    callback: () => {
      throw new Error("tool exploded");
    },
  });
}

function interruptingCalculatorTool(): Tool {
  return tool({
    name: "calculator",
    description: "Adds two numbers",
    inputSchema: calculatorSchema,
    callback: (input: unknown, context) => {
      context.interrupt({ name: "approval", reason: "needs approval" });
      return sumOf(input);
    },
  });
}

function progressCalculatorTool(): Tool {
  return tool({
    name: "calculator",
    description: "Adds two numbers with progress",
    inputSchema: calculatorSchema,
    callback: async function* (input: unknown) {
      yield { progress: 50 };
      yield "halfway";
      yield { type: "toolStreamEvent", data: { progress: 90 } };
      return sumOf(input);
    },
  });
}

function slowWeatherTool(delayMs: number): Tool {
  return tool({
    name: "weather",
    description: "Reports the weather",
    inputSchema: { type: "object", properties: { city: { type: "string" } } },
    callback: async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
      return "sunny";
    },
  });
}

function progressWeatherTool(): Tool {
  return tool({
    name: "weather",
    description: "Reports the weather with progress",
    inputSchema: { type: "object", properties: { city: { type: "string" } } },
    callback: async function* () {
      yield { progress: 50 };
      return "sunny";
    },
  });
}

function timeTool(): Tool {
  return tool({
    name: "time",
    description: "Reports the time",
    inputSchema: { type: "object", properties: { tz: { type: "string" } } },
    callback: () => "noon",
  });
}

function slowTimeTool(delayMs: number): Tool {
  return tool({
    name: "time",
    description: "Reports the time",
    inputSchema: { type: "object", properties: { tz: { type: "string" } } },
    callback: async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
      return "noon";
    },
  });
}

function agentWith(turns: readonly ScriptedTurn[], tools: readonly Tool[] = []): Agent {
  return new Agent({ model: new ScriptedModel(turns), tools: [...tools], printer: false });
}

function structuredOutputSchema(): never {
  const requireFromSdk = createRequire(
    new URL("../../node_modules/@strands-agents/sdk/package.json", import.meta.url),
  );
  const zod = requireFromSdk("zod") as {
    z: { object(shape: Record<string, unknown>): unknown; string(): unknown; number(): unknown };
  };
  return zod.z.object({ city: zod.z.string(), temp: zod.z.number() }) as never;
}

const usage1: Usage = { inputTokens: 20, outputTokens: 10, totalTokens: 30 };
const usage2: Usage = { inputTokens: 25, outputTokens: 8, totalTokens: 33 };

/**
 * The QA2-D42 recording scenarios, keyed by fixture id. Each builds a
 * fresh Agent so recordings never share state.
 */
export const recordScenarios: readonly RecordScenario[] = [
  {
    id: "F01",
    fixture: "F01-plain-text",
    prompt: "Say hello",
    build: () => ({
      agent: agentWith([
        textTurn(["Hel", "lo ", "world"], {
          ...usage1,
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
        }),
      ]),
    }),
  },
  {
    id: "F02",
    fixture: "F02-reasoning-then-text",
    prompt: "Think, then answer",
    build: () => ({
      agent: agentWith([
        {
          events: [
            messageStart(),
            blockStart(),
            reasoningDelta({ text: "Think" }),
            reasoningDelta({ text: "ing" }),
            reasoningDelta({ signature: "sig-1" }),
            blockStop(),
            blockStart(),
            textDelta("Answer"),
            blockStop(),
            metadata({ inputTokens: 12, outputTokens: 9, totalTokens: 21 }),
            messageStop("endTurn"),
          ],
        },
      ]),
    }),
  },
  {
    id: "F03",
    fixture: "F03-reasoning-signature-only",
    prompt: "Answer",
    build: () => ({
      agent: agentWith([
        {
          events: [
            messageStart(),
            blockStart(),
            reasoningDelta({ signature: "sig-only" }),
            blockStop(),
            blockStart(),
            textDelta("Done"),
            blockStop(),
            messageStop("endTurn"),
          ],
        },
      ]),
    }),
  },
  {
    id: "F04",
    fixture: "F04-single-tool-fragmented-json",
    prompt: "What is 5+3?",
    build: () => ({
      agent: agentWith(
        [
          toolTurn(
            [{ name: "calculator", id: "tooluse_1", fragments: ['{"a": 5,', ' "b":', " 3}"] }],
            usage1,
          ),
          textTurn(["The answer is 8."], usage2),
        ],
        [calculatorTool()],
      ),
    }),
  },
  {
    id: "F05",
    fixture: "F05-parallel-tools",
    prompt: "Weather and time?",
    build: () => ({
      agent: agentWith(
        [
          toolTurn([
            { name: "weather", id: "tooluse_1", fragments: ['{"city":"SF"}'] },
            { name: "time", id: "tooluse_2", fragments: ['{"tz":"PT"}'] },
          ]),
          textTurn(["Sunny at noon."]),
        ],
        [slowWeatherTool(40), timeTool()],
      ),
    }),
  },
  {
    id: "F06",
    fixture: "F06-tool-error-result",
    prompt: "What is 5+3?",
    build: () => ({
      agent: agentWith(
        [
          toolTurn([{ name: "calculator", id: "tooluse_1", fragments: ['{"a":5,"b":3}'] }]),
          textTurn(["Sorry, that failed."]),
        ],
        [failingCalculatorTool()],
      ),
    }),
  },
  {
    id: "F07",
    fixture: "F07-multi-step-tool-loop",
    prompt: "Add 5+3, then add 2 more",
    build: () => ({
      agent: agentWith(
        [
          toolTurn([{ name: "calculator", id: "tooluse_1", fragments: ['{"a":5,"b":3}'] }], {
            inputTokens: 10,
            outputTokens: 4,
            totalTokens: 14,
            cacheReadInputTokens: 2,
            cacheWriteInputTokens: 1,
          }),
          toolTurn([{ name: "calculator", id: "tooluse_2", fragments: ['{"a":8,"b":2}'] }], {
            inputTokens: 14,
            outputTokens: 6,
            totalTokens: 20,
            cacheReadInputTokens: 3,
          }),
          textTurn(["10"], {
            inputTokens: 18,
            outputTokens: 5,
            totalTokens: 23,
            cacheReadInputTokens: 4,
            cacheWriteInputTokens: 2,
          }),
        ],
        [calculatorTool()],
      ),
    }),
  },
  {
    id: "F08",
    fixture: "F08-tool-progress",
    prompt: "What is 5+3?",
    build: () => ({
      agent: agentWith(
        [
          toolTurn([{ name: "calculator", id: "tooluse_1", fragments: ['{"a":5,"b":3}'] }]),
          textTurn(["8"]),
        ],
        [progressCalculatorTool()],
      ),
    }),
  },
  {
    id: "F08b",
    fixture: "F08b-tool-progress-unattributed",
    prompt: "Weather and time?",
    build: () => ({
      agent: agentWith(
        [
          toolTurn([
            { name: "weather", id: "tooluse_1", fragments: ['{"city":"SF"}'] },
            { name: "time", id: "tooluse_2", fragments: ['{"tz":"PT"}'] },
          ]),
          textTurn(["Sunny at noon."]),
        ],
        [progressWeatherTool(), slowTimeTool(60)],
      ),
    }),
  },
  {
    id: "F09",
    fixture: "F09-citations-web",
    prompt: "Where is Paris?",
    build: () => {
      const citation: Citation = {
        location: { type: "web", url: "https://example.com/paris", domain: "example.com" },
        source: "Paris guide",
        sourceContent: [{ text: "Paris is in France." }],
        title: "Paris guide",
      };
      const delta = citationsDelta([citation], [{ text: "Paris is in France." }]);
      return {
        agent: agentWith([
          {
            events: [
              messageStart(),
              blockStart(),
              delta,
              delta,
              blockStop(),
              messageStop("endTurn"),
            ],
          },
        ]),
      };
    },
  },
  {
    id: "F10",
    fixture: "F10-citations-document",
    prompt: "Summarize the report",
    build: () => {
      const citation: Citation = {
        location: { type: "documentChar", documentIndex: 0, start: 10, end: 40 },
        source: "Report",
        sourceContent: [{ text: "Revenue grew." }],
        title: "Report",
      };
      return {
        agent: agentWith([
          {
            events: [
              messageStart(),
              blockStart(),
              citationsDelta([citation], [{ text: "Revenue grew." }]),
              blockStop(),
              messageStop("endTurn"),
            ],
          },
        ]),
      };
    },
  },
  {
    id: "F10b",
    fixture: "F10b-citations-document-unresolved",
    prompt: "Summarize the report",
    build: () => {
      const citation: Citation = {
        location: { type: "documentChar", documentIndex: 0, start: 10, end: 40 },
        source: "Report",
        sourceContent: [{ text: "Revenue grew." }],
        title: "Report",
      };
      return {
        agent: agentWith([
          {
            events: [
              messageStart(),
              blockStart(),
              citationsDelta([citation], [{ text: "Revenue grew." }]),
              blockStop(),
              messageStop("endTurn"),
            ],
          },
        ]),
      };
    },
  },
  {
    id: "F12",
    fixture: "F12-mid-stream-model-error",
    prompt: "Write an answer",
    build: () => ({
      agent: agentWith([
        {
          events: [messageStart(), blockStart(), textDelta("Partial ans")],
          throwAfter: new ModelError("model exploded"),
        },
      ]),
    }),
  },
  {
    id: "F13",
    fixture: "F13-max-tokens-partial",
    prompt: "Write a long answer",
    build: () => ({
      agent: agentWith([
        {
          events: [messageStart(), blockStart(), textDelta("Partial ans")],
          throwAfter: new MaxTokensError(
            "max tokens reached",
            new Message({ role: "assistant", content: [new TextBlock("Partial ans")] }),
          ),
        },
      ]),
    }),
  },
  {
    id: "F14",
    fixture: "F14-cancellation",
    prompt: "Write an answer",
    build: () => {
      const controller = new AbortController();
      return {
        agent: agentWith([
          {
            events: [messageStart(), blockStart(), textDelta("Partial ans")],
            abortAfter: controller,
            tailEvents: [textDelta(" more")],
          },
        ]),
        cancelSignal: controller.signal,
      };
    },
  },
  {
    id: "F15",
    fixture: "F15-interrupt-tool-approval",
    prompt: "What is 5+3?",
    build: () => ({
      agent: agentWith(
        [toolTurn([{ name: "calculator", id: "tooluse_1", fragments: ['{"a":5,"b":3}'] }])],
        [interruptingCalculatorTool()],
      ),
    }),
  },
  {
    id: "F15c",
    fixture: "F15c-interrupt-hook-approval",
    prompt: "What is 5+3?",
    build: () => {
      const agent = agentWith(
        [toolTurn([{ name: "calculator", id: "tooluse_1", fragments: ['{"a":5,"b":3}'] }])],
        [calculatorTool()],
      );
      agent.addHook(BeforeToolCallEvent, (event) => {
        event.interrupt({ name: "approval", reason: "confirm?" });
      });
      return { agent };
    },
  },
  {
    id: "F15b",
    fixture: "F15b-interrupt-no-input",
    prompt: "Think first",
    build: () => {
      const agent = agentWith([textTurn(["Let me think."])]);
      agent.addHook(BeforeModelCallEvent, (event) => {
        event.interrupt({ name: "approval", reason: "confirm?" });
      });
      return { agent };
    },
  },
  {
    id: "F16",
    fixture: "F16-structured-output",
    prompt: "Weather in San Diego?",
    build: () => ({
      agent: new Agent({
        model: new ScriptedModel([
          toolTurn([
            {
              name: "strands_structured_output",
              id: "tooluse_1",
              fragments: ['{"city":"San Diego","temp":72}'],
            },
          ]),
        ]),
        structuredOutputSchema: structuredOutputSchema(),
        printer: false,
      }),
    }),
  },
  {
    id: "F18",
    fixture: "F18-duplicate-suppression",
    prompt: "Say hello",
    build: () => ({ agent: agentWith([textTurn(["Hello"])]) }),
  },
  {
    id: "F19",
    fixture: "F19-tool-input-authoritative",
    prompt: "What is 5+3?",
    build: () => {
      const agent = agentWith(
        [
          toolTurn([{ name: "calculator", id: "tooluse_1", fragments: ['{"a":5,"b":3}'] }]),
          textTurn(["9"]),
        ],
        [calculatorTool()],
      );
      agent.addHook(BeforeToolCallEvent, (event) => {
        event.toolUse.input = { a: 6, b: 3 };
      });
      return { agent };
    },
  },
  {
    id: "F22",
    fixture: "F22-empty-and-whitespace",
    prompt: "Say something",
    build: () => ({
      agent: agentWith([
        {
          events: [
            messageStart(),
            blockStart(),
            blockStop(),
            blockStart(),
            textDelta("   "),
            blockStop(),
            blockStart(),
            textDelta("a"),
            textDelta(""),
            textDelta("b"),
            blockStop(),
            messageStop("endTurn"),
          ],
        },
      ]),
    }),
  },
  {
    id: "F23",
    fixture: "F23-usage-absent",
    prompt: "Say hello",
    build: () => ({ agent: agentWith([textTurn(["Hello world"])]) }),
  },
  {
    id: "F20",
    fixture: "F20-retry-restream",
    prompt: "Write an answer",
    build: () => {
      const agent = agentWith([
        {
          events: [messageStart(), blockStart(), textDelta("Draft ans")],
          throwAfter: new ModelThrottledError("throttled"),
        },
        textTurn(["Final answer"]),
      ]);
      agent.addHook(AfterModelCallEvent, (event) => {
        if (event.error !== undefined && event.attemptCount === 1) {
          event.retry = true;
        }
      });
      return { agent };
    },
  },
  {
    id: "TC-S07b",
    fixture: "TC-S07b-content-free-retry",
    prompt: "Write an answer",
    build: () => {
      const agent = agentWith([
        { events: [messageStart()], throwAfter: new ModelThrottledError("throttled") },
        textTurn(["Final answer"]),
      ]);
      agent.addHook(AfterModelCallEvent, (event) => {
        if (event.error !== undefined && event.attemptCount === 1) {
          event.retry = true;
        }
      });
      return { agent };
    },
  },
  {
    id: "F21",
    fixture: "F21-redaction",
    prompt: "Write an answer",
    build: () => ({
      agent: agentWith([
        {
          events: [
            messageStart(),
            blockStart(),
            textDelta("Secret answer"),
            blockStop(),
            messageStop("endTurn"),
            new ModelRedactionEvent({
              type: "modelRedactionEvent",
              outputRedaction: { replaceContent: "[redacted]" },
            }),
          ],
        },
      ]),
    }),
  },
  {
    id: "F21b",
    fixture: "F21b-input-redaction",
    prompt: "Write an answer",
    build: () => ({
      agent: agentWith([
        {
          events: [
            messageStart(),
            new ModelRedactionEvent({
              type: "modelRedactionEvent",
              inputRedaction: { replaceContent: "[redacted input]" },
            }),
            blockStart(),
            textDelta("Answer"),
            blockStop(),
            messageStop("endTurn"),
          ],
        },
      ]),
    }),
  },
  {
    id: "F30",
    fixture: "F30-lifecycle-only",
    prompt: "Say nothing",
    build: () => ({
      agent: agentWith([{ events: [messageStart(), messageStop("endTurn")] }]),
    }),
  },
];
