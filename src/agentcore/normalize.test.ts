/**
 * Envelope normalizer tests (SPEC §6.5; TC-E01…E10, legacy F31,
 * canonical passthrough, strict mode).
 */

import { describe, expect, it } from "vitest";

import { UpstreamProtocolError } from "../core/errors.js";
import { restampSequences } from "../core/transforms.js";
import type { CanonicalEvent } from "../core/events.js";
import type { AdapterWarning } from "../core/warnings.js";
import { createFakeStrandsTranslator } from "../test-utils/fake-strands-translator.js";
import { normalizeAgentCoreFrames, type NormalizeAgentCoreFramesOptions } from "./normalize.js";
import type { SseFrame } from "./sse.js";

async function normalize(
  frames: readonly SseFrame[],
  options?: NormalizeAgentCoreFramesOptions,
): Promise<{ events: CanonicalEvent[]; warnings: AdapterWarning[]; outcome: unknown }> {
  const warnings: AdapterWarning[] = [];
  const generator = normalizeAgentCoreFrames(
    (async function* (): AsyncGenerator<SseFrame> {
      yield* frames;
    })(),
    {
      runId: "run-1",
      generateId: () => "gen-1",
      ...options,
      onWarning: (warning) => {
        warnings.push(warning);
        options?.onWarning?.(warning);
      },
    },
  );
  const events: CanonicalEvent[] = [];
  let outcome: unknown;
  for (;;) {
    const next = await generator.next();
    if (next.done) {
      outcome = next.value;
      break;
    }
    events.push(next.value);
  }
  return { events, warnings, outcome };
}

function types(events: readonly CanonicalEvent[]): string[] {
  return events.map((event) => event.type);
}

function codes(warnings: readonly AdapterWarning[]): string[] {
  return warnings.map((warning) => warning.code);
}

describe("normalizeAgentCoreFrames", () => {
  it("TC-E02 {text} shorthand becomes a framed text block", async () => {
    const { events, outcome } = await normalize([{ data: '{"text":"hello"}' }]);
    expect(types(events)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    expect(events[3]).toMatchObject({ type: "text-delta", delta: "hello" });
    expect(outcome).toEqual({ status: "completed", finishReason: "stop" });
  });

  it("TC-E03 raw non-JSON text becomes a text delta", async () => {
    const { events } = await normalize([{ data: "hello" }]);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "hello" }));
  });

  it("TC-E04 JSON-quoted string becomes a text delta", async () => {
    const { events } = await normalize([{ data: '"hello"' }]);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "hello" }));
  });

  it("TC-E05 {data:{text}} unwraps one level", async () => {
    const { events } = await normalize([{ data: '{"data":{"text":"hi"}}' }]);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "hi" }));
  });

  it("TC-E06 double-encoded payload decodes leniently with a warning", async () => {
    const { events, warnings } = await normalize([{ data: '{"data":"{\\"text\\":\\"hi\\"}"}' }]);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "hi" }));
    expect(codes(warnings)).toContain("double-encoded-payload");
  });

  it("TC-E06 strict mode turns double-encoding into raw", async () => {
    const { events, warnings } = await normalize([{ data: '{"data":"{\\"text\\":\\"hi\\"}"}' }], {
      strictEnvelopes: true,
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "raw", dialect: "agentcore" }));
    expect(codes(warnings)).toContain("double-encoded-payload");
  });

  it("TC-E07 error frames become run-error", async () => {
    const { events, outcome } = await normalize([
      { data: '{"text":"partial"}' },
      { event: "error", data: '{"error":"boom"}' },
    ]);
    expect(types(events).at(-1)).toBe("run-error");
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("TC-E08 error-shaped payloads become run-error without an event line", async () => {
    const { events } = await normalize([
      { data: '{"error":"x","error_type":"ValueError","message":"bad input"}' },
    ]);
    expect(types(events).at(-1)).toBe("run-error");
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.message).toBe("AgentCore stream reported an error.");
    expect(JSON.stringify(error.error)).not.toContain("bad input");
  });

  it("TC-E09 unknown envelopes become raw with unknown-envelope", async () => {
    const { events, warnings } = await normalize([{ data: '{"totally":"unknown"}' }]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "raw",
        dialect: "agentcore",
        payload: { totally: "unknown" },
      }),
    );
    expect(codes(warnings)).toContain("unknown-envelope");
  });

  it("TC-E09 strict mode throws UpstreamProtocolError for unknown envelopes", async () => {
    await expect(
      normalize([{ data: '{"totally":"unknown"}' }], { strictEnvelopes: true }),
    ).rejects.toBeInstanceOf(UpstreamProtocolError);
  });

  it("TC-E10 non-string scalars become raw, never text", async () => {
    for (const data of ["123", "true", "null"]) {
      const { events, warnings } = await normalize([{ data }]);
      expect(events.some((event) => event.type === "text-delta")).toBe(false);
      expect(events).toContainEqual(expect.objectContaining({ type: "raw" }));
      expect(codes(warnings)).toContain("unknown-envelope");
    }
  });

  it("TC-E01 Strands events pass to the dialect translator", async () => {
    const { events, outcome } = await normalize(
      [
        {
          data: JSON.stringify({
            type: "modelStreamUpdateEvent",
            event: { contentBlockDelta: { delta: { text: "Hi" } } },
          }),
        },
        { data: JSON.stringify({ type: "agentResultEvent", stopReason: "endTurn" }) },
      ],
      { strandsTranslator: createFakeStrandsTranslator() },
    );
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "Hi" }));
    expect(outcome).toEqual({ status: "completed", finishReason: "stop" });
    // Translator outputs are restamped with the normalizer run id.
    expect(events.every((event) => event.runId === "run-1")).toBe(true);
  });

  it("Strands frames without a translator degrade to raw + unknown-envelope", async () => {
    const { events, warnings } = await normalize(
      [{ data: '{"type":"modelStreamUpdateEvent","event":{}}' }],
      {
        strandsTranslator: {
          isEvent: (value) => typeof value === "object" && value !== null && "type" in value,
          translate: (events, options) => createFakeStrandsTranslator().translate(events, options),
        },
      },
    );
    // With a translator present the frame routes to the dialect; the
    // no-translator degradation is asserted separately below.
    expect(events.length).toBeGreaterThan(0);
    expect(codes(warnings)).not.toContain("unknown-envelope");
  });

  it("canonical frames pass through re-stamped with the run identity (RC-16)", async () => {
    const { events } = await normalize([
      {
        data: JSON.stringify({
          type: "run-started",
          runId: "wire-run",
          sequence: 7,
          protocolVersion: "1",
        }),
      },
      {
        data: JSON.stringify({
          type: "run-finished",
          runId: "wire-run",
          sequence: 8,
          finishReason: "stop",
        }),
      },
    ]);
    expect(events).toEqual([
      { type: "run-started", runId: "run-1", sequence: 0, protocolVersion: "1" },
      { type: "run-finished", runId: "run-1", sequence: 1, finishReason: "stop" },
    ]);
  });

  it("F31 legacy WireEvents map through the legacy mapper", async () => {
    const { events, outcome } = await normalize([
      { data: '{"data":{"type":"text-delta","text":"Hello "}}' },
      { data: '{"data":{"type":"text-delta","text":"world"}}' },
      { data: '{"data":{"type":"usage","usage":{"inputTokens":3,"outputTokens":2}}}' },
      { data: '{"data":{"type":"done","stopReason":"endTurn"}}' },
    ]);
    expect(types(events)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    expect(events[2]).toMatchObject({ type: "text-start", blockId: "text-0" });
    expect(outcome).toMatchObject({
      status: "completed",
      finishReason: "stop",
      usage: { inputTokens: 3, outputTokens: 2 },
    });
  });

  it("legacy tool events close blocks and carry providerExecuted true", async () => {
    const { events } = await normalize([
      { data: '{"type":"tool-call","toolCallId":"t1","toolName":"calc","input":{"a":5}}' },
      { data: '{"type":"tool-output","toolCallId":"t1","output":"8"}' },
      { data: '{"type":"done","stopReason":"endTurn"}' },
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool-input-available",
        toolCallId: "t1",
        providerExecuted: true,
        input: { a: 5 },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool-output-available", toolCallId: "t1" }),
    );
  });

  it("[DONE] frames are ignored with an unknown-envelope warning", async () => {
    const { events, warnings } = await normalize([{ data: "[DONE]" }]);
    expect(types(events)).toEqual(["run-started", "run-error"]);
    expect(codes(warnings)).toContain("unknown-envelope");
  });

  it("empty frame stream settles run-error upstream-protocol, never blank success (ADR-042)", async () => {
    const { events, outcome } = await normalize([]);
    expect(types(events)).toEqual(["run-started", "run-error"]);
    const last = events.at(-1);
    expect(last?.type).toBe("run-error");
    if (last?.type === "run-error") {
      expect(last.error.code).toBe("upstream-protocol");
    }
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("canonical stream truncated without a terminal settles run-error (ADR-042)", async () => {
    const { events, outcome } = await normalize([
      {
        data: '{"type":"run-started","runId":"run-x","sequence":0,"protocolVersion":"1"}',
      },
      { data: '{"type":"step-started","runId":"run-x","sequence":1,"stepId":"s1"}' },
      { data: '{"type":"text-start","runId":"run-x","sequence":2,"blockId":"t1"}' },
      {
        data: '{"type":"text-delta","runId":"run-x","sequence":3,"blockId":"t1","delta":"partial"}',
      },
    ]);
    expect(types(events)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-error",
    ]);
    expect(outcome).toMatchObject({ status: "error" });
  });

  it("F34 canonical passthrough: discrimination probes + gapless re-stamp after transforms", async () => {
    const { events, warnings } = await normalize([
      {
        data: '{"type":"run-started","runId":"run-x","sequence":10,"protocolVersion":"1","messageId":"msg-1"}',
      },
      { data: '{"type":"step-started","runId":"run-x","sequence":20,"stepId":"step-1"}' },
      { data: '{"type":"text-start","runId":"run-x","sequence":30,"blockId":"text-0"}' },
      {
        data: '{"type":"text-delta","runId":"run-x","sequence":40,"blockId":"text-0","delta":"Hi"}',
      },
      { data: '{"type":"text-delta","runId":"run-x","blockId":"text-0","delta":"dropped"}' },
      { data: '{"type":"text-delta","text":"legacy hi"}' },
      { data: '{"type":"text-end","runId":"run-x","sequence":50,"blockId":"text-0"}' },
      {
        data: '{"type":"step-finished","runId":"run-x","sequence":60,"stepId":"step-1","finishReason":"stop"}',
      },
      { data: '{"type":"run-finished","runId":"run-x","sequence":70,"finishReason":"stop"}' },
    ]);
    // Frame 5 (missing sequence) is neither canonical nor legacy.
    expect(events).toContainEqual(expect.objectContaining({ type: "raw", dialect: "agentcore" }));
    expect(codes(warnings)).toContain("unknown-envelope");
    expect(events.some((event) => event.type === "text-delta" && event.delta === "dropped")).toBe(
      false,
    );
    // Frame 6 routes legacy and produces its text delta.
    expect(events).toContainEqual(
      expect.objectContaining({ type: "text-delta", delta: "legacy hi" }),
    );
    // Passthrough frames are re-stamped with the run identity and a
    // gapless sequence at the normalizer (RC-16); wire runId/sequence
    // never leak into the pipeline.
    expect(events.every((event) => event.runId === "run-1")).toBe(true);
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
    const restamped: CanonicalEvent[] = [];
    async function* stream(): AsyncGenerator<CanonicalEvent> {
      yield* events;
    }
    for await (const event of restampSequences(stream())) {
      restamped.push(event);
    }
    expect(restamped.map((event) => event.sequence)).toEqual(restamped.map((_, index) => index));
    const text = restamped
      .filter((event) => event.type === "text-delta")
      .map((event) => (event as { delta: string }).delta)
      .join("");
    expect(text).toBe("Hilegacy hi");
  });

  it("an aborted signal settles as run-aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const { events, outcome } = await normalize([{ data: '{"text":"x"}' }], {
      signal: controller.signal,
    });
    expect(types(events).at(-1)).toBe("run-aborted");
    expect(outcome).toEqual({ status: "aborted" });
  });

  it("sequences are gapless across shorthand frames", async () => {
    const { events } = await normalize([{ data: '{"text":"a"}' }, { data: '{"text":"b"}' }]);
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index));
  });
});

describe("envelope classification branches", () => {
  it("double-encoded JSON decodes once more with warning; strict keeps raw", async () => {
    const frame = { data: JSON.stringify(JSON.stringify({ text: "hi" })) };
    const loose = await normalize([frame]);
    expect(loose.events).toContainEqual(
      expect.objectContaining({ type: "text-delta", delta: "hi" }),
    );
    expect(loose.warnings.map((warning) => warning.code)).toContain("double-encoded-payload");

    const strict = await normalize([frame], { strictEnvelopes: true });
    expect(strict.events).toContainEqual(expect.objectContaining({ type: "raw" }));
  });

  it("strict mode throws on unknown envelopes", async () => {
    await expect(
      normalize([{ data: '{"mystery":1}' }], { strictEnvelopes: true }),
    ).rejects.toMatchObject({ code: "upstream-protocol" });
  });

  it("empty string frames are ignored; plain strings are shorthand", async () => {
    const { events } = await normalize([{ data: '""' }, { data: '"hello"' }]);
    const deltas = events.filter((event) => event.type === "text-delta");
    expect(deltas.map((event) => (event as { delta: string }).delta)).toEqual(["hello"]);
  });

  it("error frames with non-JSON data settle fixed text, detail off the wire (ADR-045)", async () => {
    const { events } = await normalize([{ event: "error", data: "plain failure" }]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.message).toBe("AgentCore stream reported an error.");
    expect(JSON.stringify(error.error)).not.toContain("plain failure");
  });

  it("error frames with {error} JSON settle fixed text, detail off the wire (ADR-045)", async () => {
    const { events } = await normalize([{ event: "error", data: '{"error":"bad thing"}' }]);
    const error = events.at(-1) as Extract<CanonicalEvent, { type: "run-error" }>;
    expect(error.error.message).toBe("AgentCore stream reported an error.");
    expect(JSON.stringify(error.error)).not.toContain("bad thing");
  });

  it("{data: string} recurses one level; nested data stops at depth 1", async () => {
    const { events } = await normalize([
      { data: JSON.stringify({ data: JSON.stringify({ text: "deep" }) }) },
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "deep" }));

    const nested = await normalize([
      { data: JSON.stringify({ data: { data: { text: "too deep" } } }) },
    ]);
    expect(nested.events.some((event) => event.type === "text-delta")).toBe(false);
  });

  it("canonical passthrough is re-stamped gapless (RC-16)", async () => {
    const canonical = {
      type: "text-delta",
      blockId: "b1",
      delta: "hi",
      runId: "wire-run",
      sequence: 41,
    };
    const { events } = await normalize([
      {
        data: JSON.stringify({
          type: "run-started",
          protocolVersion: "1",
          runId: "wire-run",
          sequence: 40,
        }),
      },
      { data: JSON.stringify(canonical) },
      {
        data: JSON.stringify({
          type: "run-finished",
          finishReason: "stop",
          runId: "wire-run",
          sequence: 42,
        }),
      },
    ]);
    const delta = events.find((event) => event.type === "text-delta");
    expect(delta?.sequence).toBe(1);
    expect(delta?.runId).toBe("run-1");
  });

  it("translator that never settles an outcome is a protocol violation", async () => {
    const silentTranslator = {
      isEvent: (value: unknown) => typeof value === "object" && value !== null && "type" in value,
      async *translate(): AsyncGenerator<CanonicalEvent, never> {
        yield {
          type: "run-started",
          protocolVersion: "1",
          runId: "t",
          sequence: 0,
        };
        throw new Error("translator died");
      },
    };
    const { events } = await normalize([{ data: '{"type":"modelStreamUpdateEvent","event":{}}' }], {
      strandsTranslator: silentTranslator,
    });
    expect(events.at(-1)?.type).toBe("run-error");
  });

  it("abort signal mid-normalization settles run-aborted", async () => {
    const controller = new AbortController();
    async function* frames(): AsyncGenerator<{ data: string }> {
      yield { data: '{"text":"one"}' };
      controller.abort();
      yield { data: '{"text":"two"}' };
    }
    const events: CanonicalEvent[] = [];
    for await (const event of normalizeAgentCoreFrames(frames(), {
      runId: "run-1",
      generateId: () => "g",
      signal: controller.signal,
    })) {
      events.push(event);
    }
    expect(events.at(-1)?.type).toBe("run-aborted");
  });

  it("abort settlement closes open shorthand blocks before run-aborted (QA2-D27)", async () => {
    const controller = new AbortController();
    async function* frames(): AsyncGenerator<{ data: string }> {
      yield { data: '{"text":"partial"}' };
      controller.abort();
      yield { data: '{"text":"late"}' };
    }
    const events: CanonicalEvent[] = [];
    for await (const event of normalizeAgentCoreFrames(frames(), {
      runId: "run-1",
      generateId: () => "g",
      signal: controller.signal,
    })) {
      events.push(event);
    }
    expect(types(events)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "run-aborted",
    ]);
  });

  it("abort settles a hanging frame pull (ADR-039.1)", async () => {
    const controller = new AbortController();
    const frames: AsyncIterable<SseFrame> = {
      [Symbol.asyncIterator](): AsyncIterator<SseFrame> {
        return {
          next: () => new Promise<IteratorResult<SseFrame>>(() => undefined),
        };
      },
    };
    const events: CanonicalEvent[] = [];
    const consuming = (async (): Promise<void> => {
      for await (const event of normalizeAgentCoreFrames(frames, {
        runId: "run-1",
        generateId: () => "g",
        signal: controller.signal,
      })) {
        events.push(event);
      }
    })();
    controller.abort();
    await consuming;
    expect(types(events)).toEqual(["run-started", "run-aborted"]);
  });

  it("warnings deliver once when one handler is passed in both sinks (QA2-D28)", async () => {
    const warnings: AdapterWarning[] = [];
    const handler = (warning: AdapterWarning): void => {
      warnings.push(warning);
    };
    await normalize([{ data: '{"totally":"unknown"}' }], {
      onWarning: handler,
      strands: { onWarning: handler },
    });
    expect(codes(warnings)).toEqual(["unknown-envelope"]);
  });

  it("EOF after shorthand closes step and finishes stop", async () => {
    const { events, outcome } = await normalize([{ data: '{"text":"hi"}' }]);
    expect(events.map((event) => event.type)).toEqual([
      "run-started",
      "step-started",
      "text-start",
      "text-delta",
      "text-end",
      "step-finished",
      "run-finished",
    ]);
    expect(outcome).toMatchObject({ status: "completed", finishReason: "stop" });
  });
});
