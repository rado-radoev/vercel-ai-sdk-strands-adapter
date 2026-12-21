/**
 * Payload v1 + session-id tests (SPEC §6.3; TC-N01…N06, transcript
 * goldens TC-H18 legs, sessionful slice, approvals/interrupts).
 */

import { describe, expect, it } from "vitest";

import { AdapterConfigurationError, AdapterInputError } from "../core/errors.js";
import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import type { CanonicalRunInput, RunContext } from "../core/ports.js";
import { buildAgentCorePayload, deriveSessionId } from "./payload.js";

const SESSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-_]{32,255}$/;

function context(): RunContext {
  let counter = 0;
  return {
    runId: "run-1",
    signal: new AbortController().signal,
    generateId: () => {
      counter += 1;
      return `gen-${String(counter)}`;
    },
  };
}

function history(): CanonicalMessage[] {
  return [
    { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
    { id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] },
    { id: "a1", role: "assistant", parts: [{ type: "text", text: "8" }] },
    { id: "u2", role: "user", parts: [{ type: "text", text: "" }] },
    { id: "u3", role: "user", parts: [{ type: "text", text: "now 10+20" }] },
  ];
}

function input(overrides?: Partial<CanonicalRunInput>): CanonicalRunInput {
  return {
    messages: history(),
    turn: { kind: "submit" },
    chatId: "chat-1",
    ...overrides,
  };
}

describe("deriveSessionId", () => {
  it("TC-N01 short chat ids derive to 33+ valid chars", () => {
    const derived = deriveSessionId("abc");
    expect(derived.length).toBeGreaterThanOrEqual(33);
    expect(derived.length).toBeLessThanOrEqual(256);
    expect(derived).toMatch(SESSION_PATTERN);
  });

  it("TC-N02 derivation is deterministic", () => {
    expect(deriveSessionId("chat-1")).toBe(deriveSessionId("chat-1"));
  });

  it("TC-N03 unicode/slash ids sanitize without collisions", () => {
    const a = deriveSessionId("chat/üser 1");
    const b = deriveSessionId("chat/üser 2");
    const c = deriveSessionId("chat-ser 1");
    expect(a).toMatch(SESSION_PATTERN);
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it("TC-N04 300-char chat ids cap at 256 deterministically", () => {
    const long = "x".repeat(300);
    const derived = deriveSessionId(long);
    expect(derived.length).toBeLessThanOrEqual(256);
    expect(derived).toMatch(SESSION_PATTERN);
    expect(deriveSessionId(long)).toBe(derived);
    expect(deriveSessionId("y".repeat(300))).not.toBe(derived);
  });

  it("derivation always carries the chat- prefix and a hash suffix (SPEC §6.3)", () => {
    const valid = "a".repeat(40);
    const derived = deriveSessionId(valid);
    expect(derived.startsWith(`chat-${valid}-`)).toBe(true);
    expect(derived).toMatch(SESSION_PATTERN);
  });

  it("crafted sanitized forms cannot collide with another chat's id (QA2-D50)", () => {
    const victim = "b".repeat(40);
    const victimDerived = deriveSessionId(victim);
    // Old sanitized-only derivation let a chatId equal to the derived
    // body (minus prefix) map onto the victim's session.
    const crafted = victimDerived.slice("chat-".length);
    expect(deriveSessionId(crafted)).not.toBe(victimDerived);
  });
});

describe("buildAgentCorePayload", () => {
  it("TC-H18 prompt-only mode emits exactly the ADR-013 transcript", () => {
    const payload = buildAgentCorePayload(input(), context(), { mode: "prompt-only" });
    expect(payload).toEqual({ prompt: "User: add 5+3\nAssistant: 8\nUser: now 10+20" });
  });

  it("prompt-only single turn emits the bare prompt", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "add 5+3" }] }],
      }),
      context(),
      { mode: "prompt-only" },
    );
    expect(payload).toEqual({ prompt: "add 5+3" });
  });

  it("canonical mode dual-writes messages with latest-text prompt mirror", () => {
    const payload = buildAgentCorePayload(input(), context()) as Record<string, unknown>;
    expect(payload["version"]).toBe(1);
    expect(payload["prompt"]).toBe("now 10+20");
    expect(payload["chatId"]).toBe("chat-1");
    expect(payload["messageId"]).toBe("u3");
    expect(payload["trigger"]).toBe("submit-message");
    expect(payload["sessionId"]).toBe(deriveSessionId("chat-1"));
    expect(Array.isArray(payload["messages"])).toBe(true);
  });

  it("TC-H26 transcript prompt mirror carries full history and exact bytes", () => {
    const payload = buildAgentCorePayload(input(), context(), {
      promptMirror: "transcript",
    }) as Record<string, unknown>;
    expect(payload["prompt"]).toBe("User: add 5+3\nAssistant: 8\nUser: now 10+20");
    expect((payload["messages"] as unknown[]).length).toBe(history().length);
  });

  it("TC-H25 sessionful history sends the system message plus the new turn", () => {
    const payload = buildAgentCorePayload(input(), context(), {
      history: "sessionful",
    }) as Record<string, unknown>;
    const messages = payload["messages"] as CanonicalMessage[];
    expect(messages).toEqual([
      { id: "s1", role: "system", parts: [{ type: "text", text: "Be terse." }] },
      { id: "u3", role: "user", parts: [{ type: "text", text: "now 10+20" }] },
    ]);
    expect(payload["messageId"]).toBe("u3");
    expect(payload["sessionId"]).toBe(deriveSessionId("chat-1"));
  });

  it("systemPrompt re-prepends as a system message when absent", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        systemPrompt: "Be terse.",
      }),
      context(),
    ) as Record<string, unknown>;
    const messages = payload["messages"] as CanonicalMessage[];
    expect(messages[0]).toEqual({
      role: "system",
      parts: [{ type: "text", text: "Be terse." }],
    });
  });

  it("regenerate turns map to the regenerate trigger", () => {
    const payload = buildAgentCorePayload(
      input({ turn: { kind: "regenerate" } }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["trigger"]).toBe("regenerate-message");
  });

  it("TC-N06 explicit sessionId override is used verbatim", () => {
    const override = "s".repeat(40);
    const payload = buildAgentCorePayload(input(), context(), {
      sessionId: override,
    }) as Record<string, unknown>;
    expect(payload["sessionId"]).toBe(override);
  });

  it("missing chatId mints a session id from generateId (SPEC §6.3)", () => {
    const payload = buildAgentCorePayload(input({ chatId: undefined }), context()) as Record<
      string,
      unknown
    >;
    expect(payload["sessionId"]).toMatch(SESSION_PATTERN);
    expect(payload["chatId"]).toBeUndefined();
  });

  it("TC-N07a stateless missing chatId mints distinct valid session ids per run", () => {
    const ctx = context();
    const first = buildAgentCorePayload(input({ chatId: undefined }), ctx, {
      history: "stateless",
    }) as Record<string, unknown>;
    const second = buildAgentCorePayload(input({ chatId: undefined }), ctx, {
      history: "stateless",
    }) as Record<string, unknown>;
    expect(first["sessionId"]).toMatch(SESSION_PATTERN);
    expect(second["sessionId"]).toMatch(SESSION_PATTERN);
    expect(first["sessionId"]).not.toBe(second["sessionId"]);
    const length = (first["sessionId"] as string).length;
    expect(length).toBeGreaterThanOrEqual(33);
    expect(length).toBeLessThanOrEqual(256);
  });

  it("TC-N07b sessionful missing chatId without override throws AdapterConfigurationError", () => {
    expect(() =>
      buildAgentCorePayload(input({ chatId: undefined }), context(), { history: "sessionful" }),
    ).toThrow(AdapterConfigurationError);
    // An explicit override or a chatId satisfies the guard.
    const override = "s".repeat(40);
    const withOverride = buildAgentCorePayload(input({ chatId: undefined }), context(), {
      history: "sessionful",
      sessionId: override,
    }) as Record<string, unknown>;
    expect(withOverride["sessionId"]).toBe(override);
    const withChat = buildAgentCorePayload(input(), context(), {
      history: "sessionful",
    }) as Record<string, unknown>;
    expect(withChat["sessionId"]).toBe(deriveSessionId("chat-1"));
  });

  it("TC-N07b sessionful source fails before invoking the transport", async () => {
    const { agentCoreSource } = await import("./source.js");
    let invoked = false;
    const source = agentCoreSource({
      transport: {
        invoke: () => {
          invoked = true;
          return Promise.reject(new Error("must not invoke"));
        },
      },
      payload: { history: "sessionful" },
    });
    const events: CanonicalEvent[] = [];
    for await (const event of source.run(input({ chatId: undefined }), context())) {
      events.push(event);
    }
    expect(invoked).toBe(false);
    expect(events.map((event) => event.type)).toEqual(["run-started", "run-error"]);
    const last = events.at(-1);
    expect(last?.type === "run-error" ? last.error.code : undefined).toBe("configuration");
  });

  it("approval continuations carry approvals and interruptResponses", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "tool-call",
                toolCallId: "tooluse_1",
                toolName: "calculator",
                input: { a: 5, b: 3 },
                approval: {
                  approvalId: "tool:tooluse_1:approval",
                  status: "approved",
                  interruptId: "tool:tooluse_1:approval",
                },
              },
            ],
          },
        ],
        turn: { kind: "approval-continuation", approvalIds: ["tool:tooluse_1:approval"] },
      }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["approvals"]).toEqual([
      { approvalId: "tool:tooluse_1:approval", toolCallId: "tooluse_1", approved: true },
    ]);
    expect(payload["interruptResponses"]).toEqual([
      {
        interruptResponse: {
          interruptId: "tool:tooluse_1:approval",
          response: { approved: true },
        },
      },
    ]);
  });

  it("TC-S-HOOK3 hook approvals carry the bare-boolean response in the payload (ADR-052)", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "tool-call",
                toolCallId: "tooluse_1",
                toolName: "calculator",
                input: { a: 5, b: 3 },
                approval: {
                  approvalId: "hook:beforeToolCall:tooluse_1:approval",
                  status: "approved",
                  interruptId: "hook:beforeToolCall:tooluse_1:approval",
                },
              },
            ],
          },
        ],
        turn: {
          kind: "approval-continuation",
          approvalIds: ["hook:beforeToolCall:tooluse_1:approval"],
        },
      }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["interruptResponses"]).toEqual([
      {
        interruptResponse: {
          interruptId: "hook:beforeToolCall:tooluse_1:approval",
          response: true,
        },
      },
    ]);
  });

  it("metadata passes through when present", () => {
    const payload = buildAgentCorePayload(
      input({ metadata: { tenant: "acme" } }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["metadata"]).toEqual({ tenant: "acme" });
  });
});

describe("session id validation at the source factory (TC-N05)", () => {
  it("TC-N05 a short explicit sessionId throws synchronously", async () => {
    const { agentCoreSource } = await import("./source.js");
    expect(() =>
      agentCoreSource({
        transport: {
          invoke: () => Promise.reject(new Error("unused")),
        },
        sessionId: "short",
      }),
    ).toThrow(AdapterConfigurationError);
  });
});

describe("payload branches", () => {
  it("sessionful slice includes continuations after the last user message", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "add" }] },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "tool-call",
                toolCallId: "t1",
                toolName: "calculator",
                input: { a: 5 },
                approval: { approvalId: "ap-1", status: "approved", interruptId: "ap-1" },
              },
            ],
          },
        ],
        turn: { kind: "approval-continuation", approvalIds: ["ap-1"] },
      }),
      context(),
      { history: "sessionful" },
    ) as Record<string, unknown>;
    const messages = payload["messages"] as CanonicalMessage[];
    expect(messages.map((message) => message.id)).toEqual(["u1", "a1"]);
  });

  it("sessionful with no user message sends everything", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [{ id: "a1", role: "assistant", parts: [{ type: "text", text: "hi" }] }],
      }),
      context(),
      { history: "sessionful" },
    ) as Record<string, unknown>;
    expect((payload["messages"] as unknown[]).length).toBe(1);
    expect(payload["prompt"]).toBe("");
  });

  it("systemPrompt is not duplicated when a system message exists", () => {
    const payload = buildAgentCorePayload(input({ systemPrompt: "Other." }), context()) as Record<
      string,
      unknown
    >;
    const messages = payload["messages"] as CanonicalMessage[];
    expect(messages.filter((message) => message.role === "system")).toHaveLength(1);
  });

  it("data interrupt responses are extracted; malformed ones skipped", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [
          {
            id: "u1",
            role: "user",
            parts: [
              { type: "text", text: "resume" },
              {
                type: "data",
                name: "strands-interrupt-response",
                data: { interruptId: "int-1", response: { answer: "yes" } },
              },
              { type: "data", name: "strands-interrupt-response", data: { nope: true } },
              { type: "data", name: "other", data: { interruptId: "int-2" } },
            ],
          },
        ],
        turn: { kind: "interrupt-resume", interruptIds: ["int-1"] },
      }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["interruptResponses"]).toEqual([
      { interruptResponse: { interruptId: "int-1", response: { answer: "yes" } } },
    ]);
  });

  it("requested approvals and settled calls produce no approvals entries", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "x" }] },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "tool-call",
                toolCallId: "t1",
                toolName: "calculator",
                input: {},
                approval: { approvalId: "ap-1", status: "requested" },
              },
              {
                type: "tool-call",
                toolCallId: "t2",
                toolName: "calculator",
                input: {},
                approval: { approvalId: "ap-2", status: "denied", reason: "no" },
              },
            ],
          },
          {
            id: "tm1",
            role: "tool",
            parts: [
              {
                type: "tool-result",
                toolCallId: "t2",
                toolName: "calculator",
                status: "success",
                content: [{ type: "text", text: "denied" }],
              },
            ],
          },
        ],
      }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["approvals"]).toBeUndefined();
    expect(payload["interruptResponses"]).toBeUndefined();
  });

  it("denied frontier approval carries its reason", () => {
    const payload = buildAgentCorePayload(
      input({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "x" }] },
          {
            id: "a1",
            role: "assistant",
            parts: [
              {
                type: "tool-call",
                toolCallId: "t1",
                toolName: "calculator",
                input: {},
                approval: { approvalId: "ap-1", status: "denied", reason: "too risky" },
              },
            ],
          },
        ],
      }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["approvals"]).toEqual([
      { approvalId: "ap-1", toolCallId: "t1", approved: false, reason: "too risky" },
    ]);
  });

  it("sessionId function option resolves per input", async () => {
    const { agentCoreSource } = await import("./source.js");
    const seen: string[] = [];
    const source = agentCoreSource({
      transport: {
        invoke: async (request) => {
          seen.push(request.sessionId);
          return {
            status: 200,
            contentType: "text/plain",
            body: (async function* (): AsyncGenerator<Uint8Array> {
              yield new TextEncoder().encode("ok");
            })(),
          };
        },
      },
      sessionId: (runInput) => `chat-${runInput.chatId ?? "none"}-0123456789abcdef0123456789`,
    });
    const events: unknown[] = [];
    for await (const event of source.run(input(), context())) {
      events.push(event);
    }
    expect(seen[0]).toContain("chat-chat-1");
    expect(events.length).toBeGreaterThan(0);
  });
});

describe("buildAgentCorePayload B4 regressions (ADR-038/044, QA2-D50)", () => {
  it("sessionful slice retains the leading system message", () => {
    const payload = buildAgentCorePayload(input(), context(), {
      history: "sessionful",
    }) as Record<string, unknown>;
    const messages = payload["messages"] as CanonicalMessage[];
    expect(messages.map((message) => message.id)).toEqual(["s1", "u3"]);
  });

  it("server systemPrompt drops client system messages", () => {
    const payload = buildAgentCorePayload(
      input({ systemPrompt: "Server rules." }),
      context(),
    ) as Record<string, unknown>;
    const messages = payload["messages"] as CanonicalMessage[];
    const systems = messages.filter((message) => message.role === "system");
    expect(systems).toHaveLength(1);
    expect(systems[0]?.parts).toEqual([{ type: "text", text: "Server rules." }]);
    expect(messages.some((message) => message.id === "s1")).toBe(false);
  });

  it("stale data interrupt-responses never replay; frontier ones do", () => {
    const stale: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "go" }] },
      {
        id: "u1r",
        role: "user",
        parts: [
          {
            type: "data",
            name: "strands-interrupt-response",
            data: { interruptId: "old-int", response: { approved: true } },
          },
        ],
      },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "done" }] },
      {
        id: "u2",
        role: "user",
        parts: [
          {
            type: "data",
            name: "strands-interrupt-response",
            data: { interruptId: "live-int", response: { approved: false } },
          },
        ],
      },
    ];
    const payload = buildAgentCorePayload(input({ messages: stale }), context()) as Record<
      string,
      unknown
    >;
    const responses = payload["interruptResponses"] as {
      interruptResponse: { interruptId: string };
    }[];
    expect(responses.map((entry) => entry.interruptResponse.interruptId)).toEqual(["live-int"]);
  });

  it("oversized payloads throw AdapterInputError", { timeout: 30_000 }, () => {
    const big = "x".repeat(100_000_001);
    expect(() =>
      buildAgentCorePayload(
        input({
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: big }] }],
        }),
        context(),
      ),
    ).toThrow(AdapterInputError);
  });

  it("explicit sessionId with CRLF is rejected", () => {
    expect(() =>
      buildAgentCorePayload(input(), context(), { sessionId: `${"a".repeat(40)}\r\nx` }),
    ).toThrow(AdapterConfigurationError);
  });

  it("continuation messageId is the frontier assistant id", () => {
    const messages: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "calc" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t1",
            toolName: "calc",
            input: { a: 1 },
            approval: { approvalId: "ap1", status: "approved" },
          },
        ],
      },
    ];
    const payload = buildAgentCorePayload(
      input({ messages, turn: { kind: "approval-continuation", approvalIds: ["ap1"] } }),
      context(),
    ) as Record<string, unknown>;
    expect(payload["messageId"]).toBe("a1");
    const approvals = payload["approvals"] as { approvalId: string }[];
    expect(approvals.map((entry) => entry.approvalId)).toEqual(["ap1"]);
  });

  it("stale unresulted calls outside the frontier never extract approvals", () => {
    const messages: CanonicalMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "calc" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            toolCallId: "t-old",
            toolName: "calc",
            input: {},
            approval: { approvalId: "ap-old", status: "approved" },
          },
        ],
      },
      { id: "a2", role: "assistant", parts: [{ type: "text", text: "moved on" }] },
      { id: "u2", role: "user", parts: [{ type: "text", text: "new turn" }] },
    ];
    const payload = buildAgentCorePayload(input({ messages }), context()) as Record<
      string,
      unknown
    >;
    expect(payload["approvals"]).toBeUndefined();
  });
});
