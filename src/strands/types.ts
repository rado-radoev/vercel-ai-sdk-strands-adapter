/**
 * Structural wire types for the TypeScript Strands SDK event and message
 * shapes (SPEC §5.1).
 *
 * These types describe the JSON wire form produced by
 * `@strands-agents/sdk` `toJSON()` serialization (and accepted by its
 * `fromJSON`): content blocks are key-presence unions (`{ text: ... }`,
 * `{ toolUse: ... }`), stream events are `{ type: ... }` discriminated
 * objects. In-process class instances carry the same fields plus a
 * `type` discriminator (`"textBlock"`, ...); the runtime guards in
 * `guards.ts` accept both forms. This module never imports the SDK —
 * the dialect is structural so wire payloads from any transport work.
 *
 * @packageDocumentation
 */

import type { JsonValue } from "../core/messages.js";

/**
 * Roles a Strands message can carry. System prompts travel separately
 * (`systemPrompt`), never as messages.
 *
 * @public
 */
export type StrandsRole = "user" | "assistant";

/**
 * Token usage as reported by a Strands `modelMetadataEvent`. The three
 * core counts are always present when usage is reported; cache counts
 * are provider-optional.
 *
 * @public
 */
export type StrandsUsage = {
  /** Input (prompt) tokens consumed by the model call. */
  readonly inputTokens: number;
  /** Output (completion) tokens produced by the model call. */
  readonly outputTokens: number;
  /** Total tokens for the model call, as reported by the provider. */
  readonly totalTokens: number;
  /** Input tokens served from the provider prompt cache, when reported. */
  readonly cacheReadInputTokens?: number | undefined;
  /** Input tokens written to the provider prompt cache, when reported. */
  readonly cacheWriteInputTokens?: number | undefined;
};

/**
 * Where a Strands citation points. Document locations carry character,
 * page, or chunk offsets depending on the variant; all three map to the
 * canonical `document` location kind.
 *
 * @public
 */
export type StrandsCitationLocation =
  | {
      /** Discriminant: a document location, with offsets in characters, pages, or chunks. */
      readonly type: "documentChar" | "documentPage" | "documentChunk";
      /** Zero-based index of the cited document in the request's document list. */
      readonly documentIndex: number;
      /**
       * Start offset of the cited span, in the unit named by `type` (characters, pages, or chunks).
       */
      readonly start: number;
      /**
       * End offset of the cited span, in the unit named by `type` (characters, pages, or chunks).
       */
      readonly end: number;
    }
  | {
      /** Discriminant: the citation points into a search result. */
      readonly type: "searchResult";
      /** Zero-based index of the cited search result. */
      readonly searchResultIndex: number;
      /** Start character offset of the cited span within the search result. */
      readonly start: number;
      /** End character offset of the cited span within the search result. */
      readonly end: number;
    }
  | {
      /** Discriminant: the citation points at a web page. */
      readonly type: "web";
      /** URL of the cited web page. */
      readonly url: string;
      /** Domain of the cited web page, when the provider reports it separately. */
      readonly domain?: string | undefined;
    };

/**
 * One citation attached to generated content.
 *
 * @public
 */
export type StrandsCitation = {
  /** Where the citation points (document span, search result, or web page). */
  readonly location: StrandsCitationLocation;
  /** Identifier of the cited source, as reported by the provider. */
  readonly source: string;
  /** The cited source text snippets backing this citation. */
  readonly sourceContent: readonly {
    /** One cited source text snippet. */
    readonly text: string;
  }[];
  /** Display title of the cited source. */
  readonly title: string;
};

/**
 * A tool invocation requested by the model. `input` is the authoritative
 * parsed JSON value (fragments streamed earlier are advisory).
 *
 * @public
 */
export type StrandsToolUseData = {
  /** Name of the tool the model invoked. */
  readonly name: string;
  /** Id of this tool invocation, correlating it with its tool result. */
  readonly toolUseId: string;
  /** Parsed tool input (the authoritative JSON value; streamed fragments are advisory). */
  readonly input: JsonValue;
  /** Reasoning signature the provider attached to this tool call, when present. */
  readonly reasoningSignature?: string | undefined;
};

/**
 * An S3 location reference for media the agent stored out of band.
 *
 * @public
 */
export type StrandsS3Location = {
  /** S3 bucket holding the stored media. */
  readonly bucket: string;
  /** S3 object key of the stored media. */
  readonly key: string;
  /** AWS region of the bucket, when it differs from the client's default. */
  readonly region?: string | undefined;
};

/**
 * Inline image block data. Exactly one source form is present.
 *
 * @public
 */
export type StrandsImageBlockData = {
  /** Image format identifier reported by the SDK. */
  readonly format: string;
  /**
   * Where the image bytes live: inline base64, a URL, or an S3 location. Exactly one form is
   * present.
   */
  readonly source:
    | {
        /** Base64-encoded image bytes. */
        readonly bytes: string;
      }
    | {
        /** URL the image bytes can be fetched from. */
        readonly url: string;
      }
    | {
        /** S3 location of the stored image bytes. */
        readonly location: StrandsS3Location;
      };
};

/**
 * Audio block data (bytes or S3 location; the SDK has no URL form).
 *
 * @public
 */
export type StrandsAudioBlockData = {
  /** Audio format identifier reported by the SDK. */
  readonly format: string;
  /** Where the audio bytes live: inline base64 or an S3 location. */
  readonly source:
    | {
        /** Base64-encoded audio bytes. */
        readonly bytes: string;
      }
    | {
        /** S3 location of the stored audio bytes. */
        readonly location: StrandsS3Location;
      };
};

/**
 * Video block data (bytes or S3 location).
 *
 * @public
 */
export type StrandsVideoBlockData = {
  /** Video format identifier reported by the SDK. */
  readonly format: string;
  /** Where the video bytes live: inline base64 or an S3 location. */
  readonly source:
    | {
        /** Base64-encoded video bytes. */
        readonly bytes: string;
      }
    | {
        /** S3 location of the stored video bytes. */
        readonly location: StrandsS3Location;
      };
};

/**
 * Document block data. `name` is the display filename the provider uses.
 *
 * @public
 */
export type StrandsDocumentBlockData = {
  /** Display filename of the document, as used by the provider. */
  readonly name: string;
  /** Document format identifier reported by the SDK (for example `pdf`). */
  readonly format: string;
  /** Where the document bytes live: inline base64 or an S3 location. */
  readonly source:
    | {
        /** Base64-encoded document bytes. */
        readonly bytes: string;
      }
    | {
        /** S3 location of the stored document bytes. */
        readonly location: StrandsS3Location;
      };
};

/**
 * One content item inside a tool result, in wire form.
 *
 * @public
 */
export type StrandsToolResultContentData =
  | {
      /** Text content item: plain text returned by the tool. */
      readonly text: string;
    }
  | {
      /** JSON content item: a structured JSON value returned by the tool. */
      readonly json: JsonValue;
    }
  | {
      /** Image content item: image data returned by the tool. */
      readonly image: StrandsImageBlockData;
    }
  | {
      /** Video content item: video data returned by the tool. */
      readonly video: StrandsVideoBlockData;
    }
  | {
      /** Document content item: document data returned by the tool. */
      readonly document: StrandsDocumentBlockData;
    }
  | {
      /** Tool-reference content item: a reference to another tool by name. */
      readonly toolReference: {
        /** Name of the referenced tool. */
        readonly name: string;
      };
    };

/**
 * The result of one tool execution. `status: "error"` results are fed
 * back to the model and the loop continues; they are not run failures.
 *
 * @public
 */
export type StrandsToolResultData = {
  /** Id of the tool invocation this result answers. */
  readonly toolUseId: string;
  /**
   * `success` when the tool ran, `error` when it failed (fed back to the model; not a run failure).
   */
  readonly status: "success" | "error";
  /** Content items the tool returned. */
  readonly content: readonly StrandsToolResultContentData[];
};

/**
 * Reasoning (thinking) block data. `redactedContent` is base64 on the
 * wire and a `Uint8Array` in-process; the guards normalize both to
 * base64. `providerData.data` is an opaque record in the SDK.
 *
 * @public
 */
export type StrandsReasoningBlockData = {
  /** Reasoning (thinking) text, when the provider exposes it. */
  readonly text?: string | undefined;
  /** Provider signature over the reasoning content, carried for round-trip fidelity. */
  readonly signature?: string | undefined;
  /**
   * Base64-encoded redacted reasoning content (normalized from the in-process `Uint8Array` form).
   */
  readonly redactedContent?: string | undefined;
  /** Opaque provider reasoning payload, carried for round-trip fidelity. */
  readonly providerData?:
    | {
        /** Provider that produced the reasoning payload. */
        readonly provider: string;
        /** Model that produced the reasoning payload. */
        readonly modelId: string;
        /** Opaque provider payload record, forwarded verbatim. */
        readonly data: Readonly<Record<string, JsonValue>>;
      }
    | undefined;
};

/**
 * One content block in a Strands message, wire form (key-presence union).
 * The final open variant absorbs future block kinds; classification
 * treats unrecognized shapes as unknown, never as an error.
 *
 * @public
 */
export type StrandsContentBlockData =
  | {
      /** Text block: plain message text. */
      readonly text: string;
    }
  | {
      /** JSON block: a structured JSON value carried as content. */
      readonly json: JsonValue;
    }
  | {
      /** Tool-use block: a tool invocation requested by the model. */
      readonly toolUse: StrandsToolUseData;
    }
  | {
      /** Tool-result block: the result of one tool execution. */
      readonly toolResult: StrandsToolResultData;
    }
  | {
      /** Reasoning block: model thinking content with provider fidelity fields. */
      readonly reasoning: StrandsReasoningBlockData;
    }
  | {
      /** Cache-point block: marks a prompt-cache breakpoint. */
      readonly cachePoint: {
        /** Cache type of the breakpoint; the SDK defines only `default`. */
        readonly cacheType: "default";
        /** Cache time-to-live for the breakpoint, when set. */
        readonly ttl?: string | undefined;
      };
    }
  | {
      /** Guard-content block: content screened by a guardrail. */
      readonly guardContent: {
        /** The guarded text content. */
        readonly text: string;
      };
    }
  | {
      /** Audio block: audio media content. */
      readonly audio: StrandsAudioBlockData;
    }
  | {
      /** Image block: image media content. */
      readonly image: StrandsImageBlockData;
    }
  | {
      /** Video block: video media content. */
      readonly video: StrandsVideoBlockData;
    }
  | {
      /** Document block: document media content. */
      readonly document: StrandsDocumentBlockData;
    }
  | {
      /** Citations block: generated content with its citations. */
      readonly citations: {
        /** Citations attached to this block's content. */
        readonly citations: readonly StrandsCitation[];
        /** The generated content the citations annotate. */
        readonly content: readonly {
          /** One generated text item the citations annotate. */
          readonly text: string;
        }[];
      };
    }
  | {
      /** Injected block: content injected into the conversation by the framework. */
      readonly injected: {
        /** The injected text. */
        readonly text: string;
      };
    }
  | {
      /** Summary block: a compacted summary of earlier conversation. */
      readonly summary: {
        /** The summary text. */
        readonly text: string;
        /** Provider that produced the summary, when reported. */
        readonly provider?: string | undefined;
        /** Signature over the summary content, when reported. */
        readonly signature?: string | undefined;
      };
    }
  | Readonly<Record<string, JsonValue>>;

/**
 * One Strands message in wire form. `trackingId` is the SDK's stable
 * message id (a UUID the SDK backfills); it maps to the canonical
 * message `id` when UUID-shaped.
 *
 * @public
 */
export type StrandsMessageData = {
  /** Who authored the message (`user` or `assistant`). */
  readonly role: StrandsRole;
  /** The message's content blocks, in order. */
  readonly content: readonly StrandsContentBlockData[];
  /**
   * The SDK's stable message id (a backfilled UUID); maps to the canonical message `id` when
   * UUID-shaped.
   */
  readonly trackingId?: string | undefined;
  /** Message metadata the SDK attached, when present. */
  readonly metadata?:
    | {
        /** Token usage for the model call that produced this message, when reported. */
        readonly usage?: StrandsUsage | undefined;
        /** Custom metadata record attached to the message. */
        readonly custom?: Readonly<Record<string, JsonValue>> | undefined;
      }
    | undefined;
};

/**
 * A human response to one interrupt, sent back to resume the agent.
 *
 * @public
 */
export type StrandsInterruptResponseData = {
  /** The human response payload resuming an interrupted agent. */
  readonly interruptResponse: {
    /** Id of the interrupt being answered. */
    readonly interruptId: string;
    /** The human's response value, delivered to the interrupted tool or hook. */
    readonly response: JsonValue;
  };
};
