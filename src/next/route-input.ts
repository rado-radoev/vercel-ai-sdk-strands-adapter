/**
 * Route-handler run-input construction (SPEC §7.1): system lift
 * (ADR-044.1), metadata merge, continuation identity, and canonical
 * run-input assembly. Split from `route-handler.ts` for the
 * module-size cap.
 *
 * @packageDocumentation
 */

import type { UIMessage } from "ai";

import { AdapterInputError } from "../core/errors.js";
import { findFrontier } from "../core/frontier.js";
import type { CanonicalMessage, JsonValue } from "../core/messages.js";
import type { CanonicalRunInput } from "../core/ports.js";
import { makeWarning, type AdapterWarning } from "../core/warnings.js";
import { uiMessagesToCanonical } from "../ai-sdk/messages-in.js";
import type { ParsedChatRequest } from "../ai-sdk/request.js";

/** @internal */
export function liftSystemPrompt(messages: readonly CanonicalMessage[]): {
  readonly messages: CanonicalMessage[];
  readonly systemPrompt: string | undefined;
} {
  // Leading block only (ADR-044.1): a system message after the first
  // non-system message is invalid input, never silently lifted.
  const kept: CanonicalMessage[] = [];
  const systemTexts: string[] = [];
  let leading = true;
  for (const message of messages) {
    if (message.role !== "system") {
      leading = false;
      kept.push(message);
      continue;
    }
    if (!leading) {
      throw new AdapterInputError(
        "System messages must lead the conversation; a system message appears mid-history.",
        { issues: ["system message after non-system message"] },
      );
    }
    for (const part of message.parts) {
      if (part.type === "text" && part.text.length > 0) {
        systemTexts.push(part.text);
      }
    }
  }
  return {
    messages: kept,
    systemPrompt: systemTexts.length > 0 ? systemTexts.join("\n\n") : undefined,
  };
}

/** @internal */
export function metadataFromExtra(
  extra: ParsedChatRequest["extra"],
): Readonly<Record<string, JsonValue>> | undefined {
  const metadataValue = extra["metadata"];
  const metadataObject: Readonly<Record<string, JsonValue>> | undefined =
    typeof metadataValue === "object" && metadataValue !== null && !Array.isArray(metadataValue)
      ? (metadataValue as Readonly<Record<string, JsonValue>>)
      : undefined;
  const rest: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(extra)) {
    // ADR-026: runtimeUserId is server-derived only; a client-supplied
    // value must never reach the agent invocation, even as metadata.
    if (key !== "metadata" && key !== "runtimeUserId") {
      rest[key] = value;
    }
  }
  const merged = { ...rest, ...(metadataObject ?? {}) };
  delete merged["runtimeUserId"];
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/** @internal */
export function continuationMessageId<M extends UIMessage>(
  parsed: ParsedChatRequest<M>,
  canonical: readonly CanonicalMessage[],
): string | undefined {
  if (
    parsed.turn.kind !== "tool-continuation" &&
    parsed.turn.kind !== "approval-continuation" &&
    parsed.turn.kind !== "interrupt-resume"
  ) {
    return undefined;
  }
  const frontierId = findFrontier(canonical)?.message.id;
  if (frontierId !== undefined) {
    return frontierId;
  }
  for (let index = parsed.messages.length - 1; index >= 0; index -= 1) {
    const message = parsed.messages[index];
    if (message?.role === "assistant") {
      return message.id;
    }
  }
  return undefined;
}

/** @internal */
export function assertLatestUserTurnHasContent(messages: readonly CanonicalMessage[]): void {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") {
      continue;
    }
    const hasContent = message.parts.some(
      (part) => part.type !== "text" || part.text.trim().length > 0,
    );
    if (!hasContent) {
      throw new AdapterInputError("The latest user message has no content.", {
        issues: ["latest user message is blank"],
      });
    }
    return;
  }
}

/** @internal */
export function buildRunInput<M extends UIMessage>(
  parsed: ParsedChatRequest<M>,
  warnings: AdapterWarning[],
  serverSystemPrompt: string | undefined,
): { readonly input: CanonicalRunInput; readonly canonical: readonly CanonicalMessage[] } {
  const canonical = uiMessagesToCanonical(parsed.messages, {
    turn: parsed.turn,
    onWarning: (warning) => {
      warnings.push(warning);
    },
  });
  assertLatestUserTurnHasContent(canonical);
  const lifted = liftSystemPrompt(canonical);
  const metadata = metadataFromExtra(parsed.extra);
  let systemPrompt = lifted.systemPrompt;
  if (serverSystemPrompt !== undefined) {
    // ADR-044.2: the server system prompt wins; the client's is
    // dropped with a warning, never merged.
    if (lifted.systemPrompt !== undefined) {
      warnings.push(
        makeWarning(
          "system-prompt-overridden",
          "Server system prompt overrides client system messages.",
        ),
      );
    }
    systemPrompt = serverSystemPrompt;
  }
  return {
    input: {
      messages: lifted.messages,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      turn: parsed.turn,
      ...(parsed.chatId !== undefined ? { chatId: parsed.chatId } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    },
    canonical: lifted.messages,
  };
}
