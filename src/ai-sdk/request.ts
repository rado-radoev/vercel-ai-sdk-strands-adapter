/**
 * `useChat` request parsing and turn classification (SPEC §7.3).
 *
 * `parseChatRequest` validates the inbound POST body pre-stream (content
 * type, byte cap, JSON shape, optional `validateUIMessages`) and
 * classifies the turn; failures are {@link core.AdapterInputError}s carrying
 * HTTP status codes (415/413/400). `classifyTurn` uses the AI SDK's
 * exported continuation predicates where they exist (R1 §7.3).
 *
 * @packageDocumentation
 */

import type { ToolSet, UIDataPartSchemas, UIMessage } from "ai";
import { validateUIMessages } from "ai";

import { AdapterInputError } from "../core/errors.js";
import { DEFAULT_MAX_BODY_BYTES } from "../core/limits.js";
import { toJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import type { TurnClassification } from "../core/ports.js";
import type { AdapterWarning } from "../core/warnings.js";
import { classifyTurn } from "./turn.js";

/**
 * Data-part schemas accepted by `validateUIMessages` (AI SDK
 * `UIDataPartSchemas`).
 *
 * @public
 */
export type DataPartSchemas = UIDataPartSchemas;

/**
 * Structural view of a Standard Schema v1 validator (the shape
 * `validateUIMessages` accepts for `metadataSchema`). Declared locally so
 * the adapter needs no direct `@standard-schema/spec` dependency.
 *
 * @public
 */
export type StandardSchemaV1<Input = unknown, Output = Input> = {
  /** The Standard Schema v1 properties object. */
  readonly "~standard": {
    /** Standard Schema version; always `1`. */
    readonly version: 1;
    /** Name of the schema vendor (for example `zod` or `valibot`). */
    readonly vendor: string;
    /**
     * Validates a value, returning either the parsed value or the issues found.
     *
     * @param value - The value to validate.
     * @returns The validation result, synchronously or as a promise.
     */
    readonly validate: (value: unknown) =>
      | {
          /** The validated output value. */
          readonly value: Output;
          /** Validation issues; `undefined` on success, the issue list on failure. */
          readonly issues?: undefined;
        }
      | {
          /** Validation issues; `undefined` on success, the issue list on failure. */
          readonly issues: readonly {
            /** Human-readable description of the issue. */
            readonly message: string;
            /** Path to the failing value within the input, when known. */
            readonly path?:
              | readonly (
                  | string
                  | {
                      /** Key segment of the issue path. */
                      readonly key: string;
                    }
                )[]
              | undefined;
          }[];
        }
      | Promise<
          | {
              /** The validated output value. */
              readonly value: Output;
              /** Validation issues; `undefined` on success, the issue list on failure. */
              readonly issues?: undefined;
            }
          | {
              /** Validation issues; `undefined` on success, the issue list on failure. */
              readonly issues: readonly {
                /** Human-readable description of the issue. */
                readonly message: string;
                /** Path to the failing value within the input, when known. */
                readonly path?:
                  | readonly (
                      | string
                      | {
                          /** Key segment of the issue path. */
                          readonly key: string;
                        }
                    )[]
                  | undefined;
              }[];
            }
        >;
    /** Type-level input/output carriers; absent at runtime. */
    readonly types?:
      | {
          /** The schema's input type (type-level only). */
          readonly input: Input;
          /** The schema's output type (type-level only). */
          readonly output: Output;
        }
      | undefined;
  };
};

/**
 * A successfully parsed `useChat` request (SPEC §7.3).
 *
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.3 generic name
export type ParsedChatRequest<UI_MESSAGE extends UIMessage = UIMessage> = {
  /** Chat id from the request body `id`, when the client sent one. */
  readonly chatId?: string | undefined;
  /** The validated UI messages from the request body. */
  readonly messages: readonly UI_MESSAGE[];
  /** What triggered the request: a new submission or a regeneration. */
  readonly trigger: "submit-message" | "regenerate-message";
  /** Id of the message being regenerated, when the client sent one. */
  readonly messageId?: string | undefined;
  /** Extra body fields beyond the known ones, converted to JSON values. */
  readonly extra: Readonly<Record<string, JsonValue>>;
  /** Classification of this turn (submit, regenerate, or a continuation). */
  readonly turn: TurnClassification;
};

/**
 * Options for {@link parseChatRequest} (SPEC §7.3).
 *
 * @public
 */
export type ParseChatRequestOptions = {
  /** Byte cap for the request body; over-cap bodies fail with HTTP 413. */
  readonly maxBodyBytes?: number | undefined;
  /** Warning sink for lossy JSON conversions of extra body fields. */
  readonly onWarning?: ((warning: AdapterWarning) => void) | undefined;
  /** Tool set used to validate tool parts in the messages. */
  readonly tools?: ToolSet | undefined;
  /** Data-part schemas used to validate `data-*` parts. */
  readonly dataSchemas?: DataPartSchemas | undefined;
  /** Schema used to validate message metadata. */
  readonly metadataSchema?: StandardSchemaV1 | undefined;
};

const VALID_ROLES: ReadonlySet<string> = new Set(["system", "user", "assistant"]);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBodyWithCap(request: Request, maxBodyBytes: number): Promise<Uint8Array> {
  const body = request.body;
  if (body === null) {
    return new Uint8Array(0);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBodyBytes) {
      try {
        await reader.cancel();
      } catch {
        // Cancellation is best-effort; the cap error is what matters.
      }
      throw new AdapterInputError(`Request body exceeds the ${String(maxBodyBytes)}-byte cap.`, {
        statusCode: 413,
        issues: ["request body too large"],
      });
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function validateMessageShape(value: unknown, index: number, issues: string[]): void {
  if (!isRecord(value)) {
    issues.push(`messages[${String(index)}] must be an object`);
    return;
  }
  if (typeof value["id"] !== "string") {
    issues.push(`messages[${String(index)}].id must be a string`);
  }
  if (typeof value["role"] !== "string" || !VALID_ROLES.has(value["role"])) {
    issues.push(`messages[${String(index)}].role must be system, user, or assistant`);
  }
  const parts = value["parts"];
  if (!Array.isArray(parts)) {
    issues.push(`messages[${String(index)}].parts must be an array`);
    return;
  }
  parts.forEach((part, partIndex) => {
    if (!isRecord(part) || typeof part["type"] !== "string") {
      issues.push(
        `messages[${String(index)}].parts[${String(partIndex)}] must be an object with a string type`,
      );
    }
  });
}

async function readJsonBody(
  request: Request,
  options?: ParseChatRequestOptions,
): Promise<Readonly<Record<string, unknown>>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new AdapterInputError("Request content-type must be application/json.", {
      statusCode: 415,
      issues: ["unsupported content type"],
    });
  }
  const bytes = await readBodyWithCap(request, options?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new AdapterInputError("Request body is not valid JSON.", {
      issues: ["invalid JSON body"],
    });
  }
  if (!isRecord(body)) {
    throw new AdapterInputError("Request body must be a JSON object.", {
      issues: ["body must be an object"],
    });
  }
  return body;
}

function validateBodyShape(body: Readonly<Record<string, unknown>>): {
  readonly messages: readonly unknown[];
  readonly trigger: "submit-message" | "regenerate-message";
} {
  const issues: string[] = [];
  const rawMessages = body["messages"];
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    issues.push("messages must be a non-empty array");
  } else {
    rawMessages.forEach((message, index) => {
      validateMessageShape(message, index, issues);
    });
  }
  const trigger = body["trigger"] ?? "submit-message";
  if (trigger !== "submit-message" && trigger !== "regenerate-message") {
    issues.push("trigger must be submit-message or regenerate-message");
  }
  if (issues.length > 0) {
    throw new AdapterInputError("Request body failed structural validation.", { issues });
  }
  return {
    messages: rawMessages as readonly unknown[],
    trigger: trigger as "submit-message" | "regenerate-message",
  };
}

async function validateSchemas(
  messages: readonly UIMessage[],
  options?: ParseChatRequestOptions,
): Promise<void> {
  if (
    options?.tools === undefined &&
    options?.dataSchemas === undefined &&
    options?.metadataSchema === undefined
  ) {
    return;
  }
  const rawOptions: Record<string, unknown> = {
    messages,
    ...(options.tools !== undefined ? { tools: options.tools } : {}),
    ...(options.dataSchemas !== undefined ? { dataSchemas: options.dataSchemas } : {}),
    ...(options.metadataSchema !== undefined ? { metadataSchema: options.metadataSchema } : {}),
  };
  // Boundary cast: the consumer-facing option types (ToolSet,
  // UIDataPartSchemas, StandardSchemaV1) are the unparameterized forms of
  // validateUIMessages' per-UI_MESSAGE mapped types.
  const validateOptions = rawOptions as Parameters<typeof validateUIMessages<UIMessage>>[0];
  try {
    await validateUIMessages<UIMessage>(validateOptions);
  } catch (thrown) {
    throw new AdapterInputError("UI messages failed schema validation.", {
      issues: [thrown instanceof Error ? thrown.message : "validation failed"],
      cause: thrown,
    });
  }
}

function buildExtra(
  body: Readonly<Record<string, unknown>>,
  onWarning: ((warning: AdapterWarning) => void) | undefined,
): Record<string, JsonValue> {
  const extra: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "messages" || key === "id" || key === "trigger" || key === "messageId") {
      continue;
    }
    // defineProperty so a "__proto__" body key becomes an own
    // property instead of mutating the record's prototype (QA2-D11).
    Object.defineProperty(extra, key, {
      value: toJsonValue(value, {
        ...(onWarning !== undefined ? { onWarning } : {}),
      }),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return extra;
}

/**
 * Parses and validates a `useChat` POST request (SPEC §7.3).
 *
 * @param request - The inbound request.
 * @param options - Body cap and optional validation schemas.
 * @returns The parsed request with its turn classification.
 * @throws {@link core.AdapterInputError} On any pre-stream validation failure.
 * @public
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- SPEC §7.3 generic name
export async function parseChatRequest<UI_MESSAGE extends UIMessage = UIMessage>(
  request: Request,
  options?: ParseChatRequestOptions,
): Promise<ParsedChatRequest<UI_MESSAGE>> {
  const body = await readJsonBody(request, options);
  const shape = validateBodyShape(body);
  const messages = shape.messages as UI_MESSAGE[];
  await validateSchemas(messages, options);
  const chatId = typeof body["id"] === "string" ? body["id"] : undefined;
  const messageId = typeof body["messageId"] === "string" ? body["messageId"] : undefined;
  let turn = classifyTurn(messages, shape.trigger);
  if (turn.kind === "regenerate" && messageId !== undefined) {
    turn = { kind: "regenerate", messageId };
  }
  return {
    ...(chatId !== undefined ? { chatId } : {}),
    messages,
    trigger: shape.trigger,
    ...(messageId !== undefined ? { messageId } : {}),
    extra: buildExtra(body, options?.onWarning),
    turn,
  };
}
