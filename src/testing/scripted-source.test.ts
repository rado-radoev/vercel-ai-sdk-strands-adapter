import { describe, expect, it } from "vitest";

import type { CanonicalRunInput, RunContext } from "../core/ports.js";
import { canonicalTextRun } from "./canonical-events.js";
import { collect } from "./collect.js";
import { createRecordingScriptedSource, scriptedCanonicalSource } from "./scripted-source.js";

function makeContext(signal: AbortSignal): RunContext {
  return { runId: "run-1", signal, generateId: () => "id-1" };
}

const input: CanonicalRunInput = {
  messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }],
  turn: { kind: "submit" },
};

describe("scriptedCanonicalSource", () => {
  it("replays the scripted events in order", async () => {
    const events = canonicalTextRun(["hi"]);
    const source = scriptedCanonicalSource(events);
    const context = makeContext(new AbortController().signal);
    await expect(collect(source.run(input, context))).resolves.toEqual(events);
  });

  it("stops yielding when the run signal aborts", async () => {
    const controller = new AbortController();
    const events = canonicalTextRun(["a", "b", "c"]);
    const source = scriptedCanonicalSource(events, { delayMs: 5 });
    const seen: string[] = [];
    for await (const event of source.run(input, makeContext(controller.signal))) {
      seen.push(event.type);
      controller.abort();
    }
    expect(seen).toEqual(["run-started"]);
  });

  it("calls onRun with the run input and context", async () => {
    const seen: CanonicalRunInput[] = [];
    const source = scriptedCanonicalSource(canonicalTextRun(["hi"]), {
      onRun: (runInput) => {
        seen.push(runInput);
      },
    });
    await collect(source.run(input, makeContext(new AbortController().signal)));
    expect(seen).toEqual([input]);
  });
});

describe("createRecordingScriptedSource", () => {
  it("records every run", async () => {
    const recording = createRecordingScriptedSource(canonicalTextRun(["hi"]));
    const context = makeContext(new AbortController().signal);
    await collect(recording.source.run(input, context));
    await collect(recording.source.run(input, context));
    expect(recording.runs).toHaveLength(2);
    expect(recording.runs[0]?.input).toBe(input);
  });
});
