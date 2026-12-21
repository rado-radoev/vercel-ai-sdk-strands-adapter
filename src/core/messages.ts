/**
 * Canonical messages (SPEC §3.1–§3.2).
 *
 * Canonical messages are the dialect-neutral history form: the AI SDK edge
 * converts `UIMessage[]` to and from them, the Strands dialect converts them
 * to and from Strands `MessageData[]`, and the AgentCore payload carries
 * them verbatim. Every payload field is a {@link JsonValue} (or a struct of
 * JsonValues), so canonical messages round-trip through `JSON.stringify`
 * deep-equal.
 *
 * @packageDocumentation
 */

/**
 * A JSON-serializable value. Canonical payloads are built only from these:
 * no `undefined` in required positions, no functions, no class instances,
 * no `Uint8Array` (binary is base64 `string`), no `Date`.
 *
 * @public
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | {
      /** Members of a JSON object value. */
      readonly [key: string]: JsonValue;
    };

/**
 * Canonical message roles.
 *
 * @public
 */
export type CanonicalRole = "system" | "user" | "assistant" | "tool";

/**
 * One message in canonical history form.
 *
 * A `tool` role message contains only `tool-result` parts. An assistant
 * message contains text/reasoning/tool-call/source/file/data/step-start
 * parts. A user message contains text/file/data parts. The `id` is
 * preserved end-to-end (UI id, canonical id, Strands `trackingId`).
 *
 * @public
 */
export type CanonicalMessage = {
  /** Message id, preserved end-to-end (UI id, canonical id, Strands `trackingId`). */
  readonly id?: string | undefined;
  /** Who authored the message. */
  readonly role: CanonicalRole;
  /** The message's parts, in order. */
  readonly parts: readonly CanonicalPart[];
  /** Message metadata record, carried through conversions. */
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
};

/**
 * Union of canonical message parts.
 *
 * @public
 */
export type CanonicalPart =
  | CanonicalTextPart
  | CanonicalReasoningPart
  | CanonicalToolCallPart
  | CanonicalToolResultPart
  | CanonicalFilePart
  | CanonicalSourcePart
  | CanonicalDataPart
  | CanonicalStepStartPart;

/**
 * A text part, optionally carrying citations anchored to its text.
 *
 * @public
 */
export type CanonicalTextPart = {
  /** Discriminant: this part is text. */
  readonly type: "text";
  /** The text content. */
  readonly text: string;
  /** Citations anchored to this text, when present. */
  readonly citations?: readonly CanonicalCitation[] | undefined;
};

/**
 * A reasoning (thinking) part with provider fidelity fields. `signature`
 * and `redactedContent` must round-trip byte-identical for thinking-model
 * multi-turn tool use (SPEC §4.5).
 *
 * @public
 */
export type CanonicalReasoningPart = {
  /** Discriminant: this part is reasoning (thinking) content. */
  readonly type: "reasoning";
  /** The reasoning (thinking) text. */
  readonly text: string;
  /** Provider signature over the reasoning content; must round-trip byte-identical (SPEC §4.5). */
  readonly signature?: string | undefined;
  /** Base64-encoded redacted reasoning content (Bedrock redactedContent). */
  readonly redactedContent?: string | undefined;
  /** Opaque provider reasoning payload, carried for round-trip fidelity. */
  readonly providerData?: ReasoningProviderData | undefined;
};

/**
 * Opaque provider reasoning payload carried for round-trip fidelity.
 *
 * @public
 */
export type ReasoningProviderData = {
  /** Provider that produced the reasoning payload. */
  readonly provider: string;
  /** Model that produced the reasoning payload. */
  readonly modelId: string;
  /** Opaque provider payload, forwarded verbatim. */
  readonly data: JsonValue;
};

/**
 * A tool invocation part.
 *
 * @public
 */
export type CanonicalToolCallPart = {
  /** Discriminant: this part is a tool invocation. */
  readonly type: "tool-call";
  /** Id of this tool call, correlating it with its result. */
  readonly toolCallId: string;
  /** Name of the invoked tool. */
  readonly toolName: string;
  /** Parsed tool input (the authoritative JSON value). */
  readonly input: JsonValue;
  /** Reasoning signature attached to this tool call, when present. */
  readonly reasoningSignature?: string | undefined;
  /** True when the emitting source executes this tool itself (provider-executed). */
  readonly providerExecuted?: boolean | undefined;
  /** Approval state, when this call awaits or received a human decision. */
  readonly approval?: ToolApprovalState | undefined;
};

/**
 * Approval state of a tool call awaiting or having received a human decision.
 *
 * @public
 */
export type ToolApprovalState = {
  /** Id of the approval request this state belongs to. */
  readonly approvalId: string;
  /** `requested` while awaiting a decision, then `approved` or `denied`. */
  readonly status: "requested" | "approved" | "denied";
  /** Human-supplied reason for the decision, when given. */
  readonly reason?: string | undefined;
  /** Id of the underlying interrupt, when the approval came from one. */
  readonly interruptId?: string | undefined;
};

/**
 * A tool result part (the `tool` role message payload).
 *
 * @public
 */
export type CanonicalToolResultPart = {
  /** Discriminant: this part is a tool result. */
  readonly type: "tool-result";
  /** Id of the tool call this result answers. */
  readonly toolCallId: string;
  /** Name of the tool that produced the result, when known. */
  readonly toolName?: string | undefined;
  /** `success`, `error`, or `denied` (the user refused execution). */
  readonly status: "success" | "error" | "denied";
  /** Content items the tool returned. */
  readonly content: readonly CanonicalToolResultContent[];
  /** Human-readable error text when `status` is `error`. */
  readonly errorText?: string | undefined;
};

/**
 * One content item inside a tool result.
 *
 * @public
 */
export type CanonicalToolResultContent =
  | {
      /** Discriminant: this content item is text. */
      readonly type: "text";
      /** Text content item: plain text returned by the tool. */
      readonly text: string;
    }
  | {
      /** Discriminant: this content item is a JSON value. */
      readonly type: "json";
      /** JSON content item: the structured JSON value returned by the tool. */
      readonly value: JsonValue;
    }
  | {
      /** Discriminant: this content item is a file. */
      readonly type: "file";
      /** File content item: a file returned by the tool. */
      readonly file: CanonicalFile;
    };

/**
 * An out-of-band storage location for file bytes the agent stored
 * outside the message (ADR-034). The location is the file's durable
 * identity: it round-trips losslessly through tool-result descriptors
 * and Strands media sources, unlike a signed URL.
 *
 * @public
 */
export type CanonicalFileLocation = {
  /** Discriminant: the file bytes live in S3. */
  readonly kind: "s3";
  /** S3 bucket holding the file bytes. */
  readonly bucket: string;
  /** S3 object key of the file bytes. */
  readonly key: string;
  /** AWS region of the bucket, when it differs from the client's default. */
  readonly region?: string | undefined;
};

/**
 * A file reference: hosted (`url`), inline base64 (`data`), or an
 * out-of-band storage `location` (ADR-034). A location-only file has
 * neither `url` nor `data`; the AI SDK chunk edge resolves it through
 * `resolveFileUrl` or degrades it loudly.
 *
 * @public
 */
export type CanonicalFile = {
  /** Media type of the file (for example `image/png`). */
  readonly mediaType: string;
  /** Hosted URL of the file bytes, when hosted. */
  readonly url?: string | undefined;
  /** Base64-encoded bytes. Mutually exclusive with `url` in practice. */
  readonly data?: string | undefined;
  /** Display filename of the file, when known. */
  readonly filename?: string | undefined;
  /** Out-of-band storage location (S3), when the bytes live outside the message. */
  readonly location?: CanonicalFileLocation | undefined;
};

/**
 * A file part.
 *
 * @public
 */
export type CanonicalFilePart = {
  /** Discriminant: this part is a file. */
  readonly type: "file";
  /** The file this part carries. */
  readonly file: CanonicalFile;
};

/**
 * A citation source (web page or document).
 *
 * @public
 */
export type CanonicalSource =
  | {
      /** Discriminant: the source is a web page. */
      readonly kind: "url";
      /** URL of the cited web page. */
      readonly url: string;
      /** Display title of the cited page, when known. */
      readonly title?: string | undefined;
    }
  | {
      /** Discriminant: the source is a document. */
      readonly kind: "document";
      /** Display title of the cited document. */
      readonly title: string;
      /** Media type of the cited document. */
      readonly mediaType: string;
      /** Filename of the cited document, when known. */
      readonly filename?: string | undefined;
      /** URL of the cited document, when hosted. */
      readonly url?: string | undefined;
    };

/**
 * A source part: a standalone citation source in the message.
 *
 * @public
 */
export type CanonicalSourcePart = {
  /** Discriminant: this part is a citation source. */
  readonly type: "source";
  /** Id of this source, referenced by citations. */
  readonly sourceId: string;
  /** The citation source this part carries. */
  readonly source: CanonicalSource;
};

/**
 * A citation anchored to a span of assistant text.
 *
 * @public
 */
export type CanonicalCitation = {
  /** Id of the source this citation points into. */
  readonly sourceId: string;
  /** Display title of the cited source, when known. */
  readonly title?: string | undefined;
  /** Where in the source the citation points. */
  readonly location: CanonicalCitationLocation;
  /** The cited text spans, when the provider reports them. */
  readonly citedText?: readonly string[] | undefined;
};

/**
 * Where a citation points.
 *
 * @public
 */
export type CanonicalCitationLocation =
  | {
      /** Discriminant: the citation points at a web page. */
      readonly kind: "web";
      /** URL of the cited web page. */
      readonly url: string;
      /** Domain of the cited page, when reported separately. */
      readonly domain?: string | undefined;
    }
  | {
      /** Discriminant: the citation points into a document. */
      readonly kind: "document";
      /** Zero-based index of the cited document. */
      readonly documentIndex: number;
      /** Start offset of the cited span, when reported. */
      readonly start?: number | undefined;
      /** End offset of the cited span, when reported. */
      readonly end?: number | undefined;
    }
  | {
      /** Discriminant: the citation points into a search result. */
      readonly kind: "search-result";
      /** Zero-based index of the cited search result. */
      readonly searchResultIndex: number;
    };

/**
 * A custom data part. `name` is dash form (SPEC §3.2): exactly the suffix
 * after `data-` in the AI SDK part type, e.g. `strands-usage`.
 *
 * @public
 */
export type CanonicalDataPart = {
  /** Discriminant: this part is custom data. */
  readonly type: "data";
  /** Data name in dash form: the suffix after `data-` in the AI SDK part type. */
  readonly name: string;
  /** The custom data payload. */
  readonly data: JsonValue;
  /** Stable id for this data part, when the producer assigns one. */
  readonly id?: string | undefined;
};

/**
 * A step boundary marker, preserved so multi-step assistant turns
 * round-trip through history conversions.
 *
 * @public
 */
export type CanonicalStepStartPart = {
  /** Discriminant: this variant marks a step boundary. */
  readonly type: "step-start";
};
