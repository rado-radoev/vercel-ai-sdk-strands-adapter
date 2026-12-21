/**
 * Payload v1 inspection for the mock AgentCore server.
 *
 * The adapter sends the canonical payload contract (SPEC §6.3):
 * `{ version: 1, messages, prompt, sessionId, trigger,
 * interruptResponses?, approvals?, metadata? }`. The mock reads the
 * scenario from `metadata.scenario`, the latest user text from
 * `messages` (falling back to `prompt`), and approval continuations
 * from `interruptResponses` / `approvals`.
 */

export type MockPayload = {
  readonly scenario: string | undefined;
  readonly latestUserText: string;
  readonly trigger: string | undefined;
  readonly interruptResponses: readonly InterruptResponseRecord[];
  readonly approvals: readonly ApprovalRecord[];
  readonly historyToolCalls: readonly HistoryToolCall[];
  readonly raw: unknown;
};

export type InterruptResponseRecord = {
  readonly interruptId: string;
  readonly approved: boolean | undefined;
};

export type ApprovalRecord = {
  readonly approvalId: string;
  readonly toolCallId: string | undefined;
  readonly approved: boolean;
};

export type HistoryToolCall = {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value: unknown = record[key];
  return typeof value === "string" ? value : undefined;
}

function textFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) {
    return "";
  }
  const texts: string[] = [];
  for (const part of parts as readonly unknown[]) {
    if (isRecord(part) && part["type"] === "text") {
      const text = stringField(part, "text");
      if (text !== undefined) {
        texts.push(text);
      }
    }
  }
  return texts.join("");
}

function latestUserTextFromMessages(messages: unknown): string {
  if (!Array.isArray(messages)) {
    return "";
  }
  let latest = "";
  for (const message of messages as readonly unknown[]) {
    if (isRecord(message) && message["role"] === "user") {
      const text = textFromParts(message["parts"]);
      if (text !== "") {
        latest = text;
      }
    }
  }
  return latest;
}

function historyToolCallsFromMessages(messages: unknown): HistoryToolCall[] {
  const calls: HistoryToolCall[] = [];
  if (!Array.isArray(messages)) {
    return calls;
  }
  for (const message of messages as readonly unknown[]) {
    if (!isRecord(message) || !Array.isArray(message["parts"])) {
      continue;
    }
    for (const part of message["parts"] as readonly unknown[]) {
      if (!isRecord(part) || part["type"] !== "tool-call") {
        continue;
      }
      const toolCallId = stringField(part, "toolCallId");
      const toolName = stringField(part, "toolName");
      if (toolCallId !== undefined && toolName !== undefined) {
        calls.push({ toolCallId, toolName, input: part["input"] });
      }
    }
  }
  return calls;
}

function interruptResponsesFrom(payload: Record<string, unknown>): InterruptResponseRecord[] {
  const records: InterruptResponseRecord[] = [];
  const raw: unknown = payload["interruptResponses"];
  if (!Array.isArray(raw)) {
    return records;
  }
  for (const entry of raw as readonly unknown[]) {
    if (!isRecord(entry) || !isRecord(entry["interruptResponse"])) {
      continue;
    }
    const inner = entry["interruptResponse"];
    const interruptId = stringField(inner, "interruptId");
    if (interruptId === undefined) {
      continue;
    }
    const response: unknown = inner["response"];
    // Both resume shapes (ADR-052): tool-source `{ approved, reason? }`
    // and hook-source bare boolean.
    const approved =
      response === true || response === false
        ? response
        : isRecord(response) && typeof response["approved"] === "boolean"
          ? response["approved"]
          : undefined;
    records.push({ interruptId, approved });
  }
  return records;
}

function approvalsFrom(payload: Record<string, unknown>): ApprovalRecord[] {
  const records: ApprovalRecord[] = [];
  const raw: unknown = payload["approvals"];
  if (!Array.isArray(raw)) {
    return records;
  }
  for (const entry of raw as readonly unknown[]) {
    if (!isRecord(entry)) {
      continue;
    }
    const approvalId = stringField(entry, "approvalId");
    const approved: unknown = entry["approved"];
    if (approvalId === undefined || typeof approved !== "boolean") {
      continue;
    }
    records.push({
      approvalId,
      toolCallId: stringField(entry, "toolCallId"),
      approved,
    });
  }
  return records;
}

/** Parses an invocation payload body into the facts the mock needs. */
export function parseMockPayload(body: unknown): MockPayload {
  const payload = isRecord(body) ? body : {};
  const metadata: unknown = payload["metadata"];
  const scenario = isRecord(metadata) ? stringField(metadata, "scenario") : undefined;
  const fromMessages = latestUserTextFromMessages(payload["messages"]);
  const prompt = stringField(payload, "prompt") ?? "";
  return {
    scenario,
    latestUserText: fromMessages !== "" ? fromMessages : prompt,
    trigger: stringField(payload, "trigger"),
    interruptResponses: interruptResponsesFrom(payload),
    approvals: approvalsFrom(payload),
    historyToolCalls: historyToolCallsFromMessages(payload["messages"]),
    raw: body,
  };
}

/** Parses `a + b` operands from user text; defaults to 5 + 3. */
export function parseAddition(text: string): { readonly a: number; readonly b: number } {
  const match = /(\d+)\s*\+\s*(\d+)/.exec(text);
  if (match === null) {
    return { a: 5, b: 3 };
  }
  return { a: Number(match[1]), b: Number(match[2]) };
}

/** Reads numeric calculator input recorded in history, when present. */
export function calculatorInputFrom(
  call: HistoryToolCall | undefined,
): { readonly a: number; readonly b: number } | undefined {
  if (call === undefined || !isRecord(call.input)) {
    return undefined;
  }
  const a: unknown = call.input["a"];
  const b: unknown = call.input["b"];
  if (typeof a !== "number" || typeof b !== "number") {
    return undefined;
  }
  return { a, b };
}
