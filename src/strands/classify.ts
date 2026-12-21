/**
 * Content-block classification for Strands messages (SPEC §5.1).
 *
 * `classifyContentBlockData` is total over `unknown` and accepts both
 * the wire form (key-presence unions) and the in-process class form
 * (`{ type: "textBlock", ... }`), normalizing to one classified shape
 * with binary fields as base64. Unrecognized blocks classify as
 * `unknown`; callers skip them with a warning, never throw.
 *
 * @packageDocumentation
 */

import { isJsonValue } from "../core/json.js";
import type { JsonValue } from "../core/messages.js";
import { isRecord, parseStrandsToolUse, readString } from "./guards.js";
import { classifyToolResult } from "./classify-tool-content.js";

export { classifyToolResult };

type RecordHandler<T> = (record: Record<string, unknown>) => T;
import { parseStrandsCitations } from "./parse-citation.js";
import {
  parseStrandsBytesMedia,
  parseStrandsDocument,
  parseStrandsImage,
  parseStrandsReasoning,
} from "./parse-blocks.js";
import type {
  StrandsAudioBlockData,
  StrandsCitation,
  StrandsDocumentBlockData,
  StrandsImageBlockData,
  StrandsReasoningBlockData,
  StrandsToolUseData,
  StrandsVideoBlockData,
} from "./types.js";

/** One classified tool-result content item. @public */
export type ClassifiedToolResultContent =
  | {
      /** Discriminant: a text content item. */
      readonly kind: "text";
      /** Text content: plain text the tool returned. */
      readonly text: string;
    }
  | {
      /** Discriminant: a JSON content item. */
      readonly kind: "json";
      /** JSON content: the structured value the tool returned. */
      readonly value: JsonValue;
    }
  | {
      /** Discriminant: JSON content that could not be represented losslessly. */
      readonly kind: "jsonLossy";
      /** The raw JSON-ish value that failed lossless conversion. */
      readonly raw: unknown;
    }
  | {
      /** Discriminant: an image content item. */
      readonly kind: "image";
      /** Image content: image data the tool returned. */
      readonly image: StrandsImageBlockData;
    }
  | {
      /** Discriminant: a video content item. */
      readonly kind: "video";
      /** Video content: video data the tool returned. */
      readonly video: StrandsVideoBlockData;
    }
  | {
      /** Discriminant: a document content item. */
      readonly kind: "document";
      /** Document content: document data the tool returned. */
      readonly document: StrandsDocumentBlockData;
    }
  | {
      /** Discriminant: a tool-reference content item. */
      readonly kind: "toolReference";
      /** Name of the referenced tool. */
      readonly name: string;
    }
  | {
      /** Discriminant: the content item matched no known shape. */
      readonly kind: "unknown";
    };

/** One classified tool result. @public */
export type ClassifiedToolResult = {
  /** Id of the tool invocation this result answers. */
  readonly toolUseId: string;
  /** `success` when the tool ran, `error` when it failed. */
  readonly status: "success" | "error";
  /** Classified content items the tool returned. */
  readonly content: readonly ClassifiedToolResultContent[];
  /** In-process `error` field message, when present (SPEC §5.1). */
  readonly error?: string | undefined;
};

/** One classified Strands content block. @public */
export type ClassifiedContentBlock =
  | {
      /** Discriminant: a text block. */
      readonly kind: "text";
      /** Text block content. */
      readonly text: string;
    }
  | {
      /** Discriminant: a JSON block. */
      readonly kind: "json";
      /** JSON block content: the structured value carried as content. */
      readonly value: JsonValue;
    }
  | {
      /** Discriminant: a tool-use block. */
      readonly kind: "toolUse";
      /** The parsed tool invocation. */
      readonly toolUse: StrandsToolUseData;
    }
  | {
      /** Discriminant: a tool invocation whose input could not be parsed losslessly. */
      readonly kind: "toolUseLossyInput";
      /** Name of the invoked tool. */
      readonly name: string;
      /** Id of the tool invocation. */
      readonly toolCallId: string;
      /** The raw tool input that failed lossless parsing. */
      readonly rawInput: unknown;
    }
  | {
      /** Discriminant: a tool-result block. */
      readonly kind: "toolResult";
      /** The classified tool result. */
      readonly result: ClassifiedToolResult;
    }
  | {
      /** Discriminant: a reasoning block. */
      readonly kind: "reasoning";
      /** The parsed reasoning block data. */
      readonly reasoning: StrandsReasoningBlockData;
    }
  | {
      /** Discriminant: a citations block. */
      readonly kind: "citations";
      /** Citations attached to the block's content. */
      readonly citations: readonly StrandsCitation[];
      /** The block's generated content flattened to text. */
      readonly contentText: string;
    }
  | {
      /** Discriminant: an image block. */
      readonly kind: "image";
      /** The parsed image block data. */
      readonly image: StrandsImageBlockData;
    }
  | {
      /** Discriminant: an audio block. */
      readonly kind: "audio";
      /** The parsed audio block data. */
      readonly audio: StrandsAudioBlockData;
    }
  | {
      /** Discriminant: a video block. */
      readonly kind: "video";
      /** The parsed video block data. */
      readonly video: StrandsVideoBlockData;
    }
  | {
      /** Discriminant: a document block. */
      readonly kind: "document";
      /** The parsed document block data. */
      readonly document: StrandsDocumentBlockData;
    }
  | {
      /** Discriminant: a cache-point block. */
      readonly kind: "cachePoint";
    }
  | {
      /** Discriminant: a guard-content block. */
      readonly kind: "guard";
    }
  | {
      /** Discriminant: an injected block. */
      readonly kind: "injected";
      /** The injected text. */
      readonly text: string;
    }
  | {
      /** Discriminant: a summary block. */
      readonly kind: "summary";
      /** The summary text. */
      readonly text: string;
    }
  | {
      /** Discriminant: an interrupt-response block. */
      readonly kind: "interruptResponse";
      /** The parsed interrupt response. */
      readonly interruptResponse: {
        /** Id of the interrupt being answered. */
        readonly interruptId: string;
        /** The human's response value. */
        readonly response: JsonValue;
      };
    }
  | {
      /** Discriminant: the block matched no known shape. */
      readonly kind: "unknown";
    };

function citationsText(rawContent: unknown): string {
  let contentText = "";
  if (Array.isArray(rawContent)) {
    for (const item of rawContent) {
      if (isRecord(item)) {
        contentText += readString(item, "text") ?? "";
      }
    }
  }
  return contentText;
}

function citationsBlockOf(payload: unknown): ClassifiedContentBlock {
  if (!isRecord(payload)) {
    return { kind: "unknown" };
  }
  return {
    kind: "citations",
    citations: parseStrandsCitations(payload["citations"]),
    contentText: citationsText(payload["content"]),
  };
}

function textBlockOf(record: Record<string, unknown>): ClassifiedContentBlock {
  const text = readString(record, "text");
  return text === undefined ? { kind: "unknown" } : { kind: "text", text };
}

function toolUseBlockOf(payload: unknown): ClassifiedContentBlock {
  const toolUse = parseStrandsToolUse(payload);
  if (toolUse !== undefined) {
    return { kind: "toolUse", toolUse };
  }
  if (isRecord(payload)) {
    const name = readString(payload, "name");
    const toolCallId = readString(payload, "toolUseId");
    if (name !== undefined && toolCallId !== undefined) {
      return { kind: "toolUseLossyInput", name, toolCallId, rawInput: payload["input"] };
    }
  }
  return { kind: "unknown" };
}

function toolResultBlockOf(payload: unknown): ClassifiedContentBlock {
  const result = classifyToolResult(payload);
  return result === undefined ? { kind: "unknown" } : { kind: "toolResult", result };
}

function reasoningBlockOf(payload: unknown): ClassifiedContentBlock {
  const reasoning = parseStrandsReasoning(payload);
  return reasoning === undefined ? { kind: "unknown" } : { kind: "reasoning", reasoning };
}

function imageBlockOf(payload: unknown): ClassifiedContentBlock {
  const image = parseStrandsImage(payload);
  return image === undefined ? { kind: "unknown" } : { kind: "image", image };
}

function audioBlockOf(payload: unknown): ClassifiedContentBlock {
  const audio = parseStrandsBytesMedia(payload);
  return audio === undefined ? { kind: "unknown" } : { kind: "audio", audio };
}

function videoBlockOf(payload: unknown): ClassifiedContentBlock {
  const video = parseStrandsBytesMedia(payload);
  return video === undefined ? { kind: "unknown" } : { kind: "video", video };
}

function documentBlockOf(payload: unknown): ClassifiedContentBlock {
  const document = parseStrandsDocument(payload);
  return document === undefined ? { kind: "unknown" } : { kind: "document", document };
}

function payloadTextOf(payload: unknown, kind: "injected" | "summary"): ClassifiedContentBlock {
  const text = isRecord(payload) ? readString(payload, "text") : undefined;
  return text === undefined ? { kind: "unknown" } : { kind, text };
}

function recordTextOf(
  record: Record<string, unknown>,
  kind: "injected" | "summary",
): ClassifiedContentBlock {
  const text = readString(record, "text");
  return text === undefined ? { kind: "unknown" } : { kind, text };
}

function interruptResponseBlockOf(payload: unknown): ClassifiedContentBlock {
  if (!isRecord(payload)) {
    return { kind: "unknown" };
  }
  const interruptId = readString(payload, "interruptId");
  if (interruptId === undefined || !("response" in payload)) {
    return { kind: "unknown" };
  }
  const response: unknown = payload["response"];
  return {
    kind: "interruptResponse",
    interruptResponse: {
      interruptId,
      response: isJsonValue(response) ? response : null,
    },
  };
}

function jsonBlockOf(record: Record<string, unknown>): ClassifiedContentBlock {
  const json: unknown = record["json"];
  // A standalone jsonBlock is data, never stringified assistant text
  // (P6, QA2-D49).
  return isJsonValue(json) ? { kind: "json", value: json } : { kind: "unknown" };
}

const BLOCK_BY_KEY: Readonly<Record<string, RecordHandler<ClassifiedContentBlock>>> = {
  text: textBlockOf,
  json: jsonBlockOf,
  toolUse: (record) => toolUseBlockOf(record["toolUse"]),
  toolResult: (record) => toolResultBlockOf(record["toolResult"]),
  reasoning: (record) => reasoningBlockOf(record["reasoning"]),
  citations: (record) => citationsBlockOf(record["citations"]),
  image: (record) => imageBlockOf(record["image"]),
  audio: (record) => audioBlockOf(record["audio"]),
  video: (record) => videoBlockOf(record["video"]),
  document: (record) => documentBlockOf(record["document"]),
  cachePoint: () => ({ kind: "cachePoint" }),
  guardContent: () => ({ kind: "guard" }),
  injected: (record) => payloadTextOf(record["injected"], "injected"),
  summary: (record) => payloadTextOf(record["summary"], "summary"),
  interruptResponse: (record) => interruptResponseBlockOf(record["interruptResponse"]),
};

const BLOCK_BY_CLASS: Readonly<Record<string, RecordHandler<ClassifiedContentBlock>>> = {
  textBlock: textBlockOf,
  toolUseBlock: toolUseBlockOf,
  toolResultBlock: toolResultBlockOf,
  reasoningBlock: reasoningBlockOf,
  citationsBlock: citationsBlockOf,
  imageBlock: imageBlockOf,
  audioBlock: audioBlockOf,
  videoBlock: videoBlockOf,
  documentBlock: documentBlockOf,
  cachePointBlock: () => ({ kind: "cachePoint" }),
  guardContentBlock: () => ({ kind: "guard" }),
  injectedBlock: (record) => recordTextOf(record, "injected"),
  summaryBlock: (record) => recordTextOf(record, "summary"),
  jsonBlock: jsonBlockOf,
  interruptResponseContent: (record) => interruptResponseBlockOf(record["interruptResponse"]),
};

/**
 * Classifies one Strands content block from an unknown value. Accepts
 * the wire key-presence form and the in-process class form; anything
 * else (including the SDK's `unknownBlock`) classifies as `unknown`.
 *
 * @param value - The raw content block value.
 * @returns The classified block.
 * @public
 */
export function classifyContentBlockData(value: unknown): ClassifiedContentBlock {
  if (!isRecord(value)) {
    return { kind: "unknown" };
  }
  const type = readString(value, "type");
  if (type?.endsWith("Block") === true) {
    const handler = Object.hasOwn(BLOCK_BY_CLASS, type) ? BLOCK_BY_CLASS[type] : undefined;
    return handler === undefined ? { kind: "unknown" } : handler(value);
  }
  for (const [key, handler] of Object.entries(BLOCK_BY_KEY)) {
    if (Object.hasOwn(value, key)) {
      return handler(value);
    }
  }
  return { kind: "unknown" };
}
