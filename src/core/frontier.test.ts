import { describe, expect, it } from "vitest";
import { findFrontier, findFrontierToolCalls, insertFrontierToolResults } from "./frontier.js";
import type { CanonicalMessage, CanonicalToolResultPart } from "./messages.js";

function call(toolCallId: string): CanonicalMessage["parts"][number] {
  return { type: "tool-call", toolCallId, toolName: "lookup", input: {} };
}

function result(toolCallId: string): CanonicalToolResultPart {
  return { type: "tool-result", toolCallId, status: "success", content: [] };
}

function assistant(id: string, parts: CanonicalMessage["parts"]): CanonicalMessage {
  return { id, role: "assistant", parts };
}

function user(text: string): CanonicalMessage {
  return { role: "user", parts: [{ type: "text", text }] };
}

function toolMessage(parts: readonly CanonicalToolResultPart[]): CanonicalMessage {
  return { role: "tool", parts: [...parts] };
}

describe("findFrontierToolCalls (ADR-038.2)", () => {
  it("returns the unresulted calls of the final assistant message", () => {
    const messages = [user("go"), assistant("a1", [call("c1"), call("c2")])];
    expect(findFrontierToolCalls(messages).map((part) => part.toolCallId)).toEqual(["c1", "c2"]);
  });

  it("keeps the frontier when a user turn trails the abandoned call (QA2-D18)", () => {
    const messages = [assistant("a1", [call("c1")]), user("never mind, new question")];
    expect(findFrontierToolCalls(messages).map((part) => part.toolCallId)).toEqual(["c1"]);
    expect(findFrontier(messages)?.assistantIndex).toBe(0);
  });

  it("filters resulted calls behind a partial tool message", () => {
    const messages = [
      assistant("a1", [call("c1"), call("c2")]),
      toolMessage([result("c1")]),
      user("continue"),
    ];
    expect(findFrontierToolCalls(messages).map((part) => part.toolCallId)).toEqual(["c2"]);
  });

  it("filters results recorded in any later tool message", () => {
    const messages = [
      assistant("a1", [call("c1"), call("c2"), call("c3")]),
      toolMessage([result("c2")]),
      toolMessage([result("c1")]),
    ];
    expect(findFrontierToolCalls(messages).map((part) => part.toolCallId)).toEqual(["c3"]);
  });

  it("uses the last assistant message containing calls, not an earlier one", () => {
    const messages = [
      assistant("a1", [call("old")]),
      toolMessage([result("old")]),
      assistant("a2", [call("new")]),
    ];
    const frontier = findFrontier(messages);
    expect(frontier?.assistantIndex).toBe(2);
    expect(frontier?.calls.map((part) => part.toolCallId)).toEqual(["new"]);
  });

  it("a later call-free assistant message does not move the frontier", () => {
    const messages = [
      assistant("a1", [call("c1")]),
      assistant("a2", [{ type: "text", text: "thinking" }]),
    ];
    expect(findFrontier(messages)?.assistantIndex).toBe(0);
  });

  it("returns empty calls but still locates a fully resulted frontier", () => {
    const messages = [assistant("a1", [call("c1")]), toolMessage([result("c1")])];
    expect(findFrontierToolCalls(messages)).toEqual([]);
    expect(findFrontier(messages)?.assistantIndex).toBe(0);
  });

  it("returns undefined when no assistant message carries a call", () => {
    expect(findFrontier([user("hi")])).toBeUndefined();
    expect(findFrontierToolCalls([])).toEqual([]);
  });
});

describe("insertFrontierToolResults (ADR-038.2)", () => {
  it("inserts directly after the assistant message when no tool message exists", () => {
    const messages = [assistant("a1", [call("c1")]), user("later")];
    const next = insertFrontierToolResults(messages, [result("c1")]);
    expect(next.map((message) => message.role)).toEqual(["assistant", "tool", "user"]);
  });

  it("inserts after the last partial tool message, before trailing user turns", () => {
    const messages = [
      assistant("a1", [call("c1"), call("c2")]),
      toolMessage([result("c1")]),
      user("continue"),
    ];
    const next = insertFrontierToolResults(messages, [result("c2")]);
    expect(next.map((message) => message.role)).toEqual(["assistant", "tool", "tool", "user"]);
    expect(next[2]?.parts[0]).toMatchObject({ toolCallId: "c2" });
  });

  it("does not insert past a later assistant turn", () => {
    const messages = [
      assistant("a1", [call("c1")]),
      assistant("a2", [{ type: "text", text: "next" }]),
      toolMessage([result("unrelated")]),
    ];
    const next = insertFrontierToolResults(messages, [result("c1")]);
    expect(next.map((message) => message.role)).toEqual(["assistant", "tool", "assistant", "tool"]);
  });

  it("returns the history unchanged with no results or no frontier", () => {
    const messages = [assistant("a1", [call("c1")])];
    expect(insertFrontierToolResults(messages, [])).toBe(messages);
    const noFrontier = [user("hi")];
    expect(insertFrontierToolResults(noFrontier, [result("c1")])).toBe(noFrontier);
  });
});
