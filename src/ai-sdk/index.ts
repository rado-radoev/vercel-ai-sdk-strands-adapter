/**
 * AI SDK edge of `strands-ai-sdk-adapter` (SPEC §10.3): canonical ↔
 * `UIMessage`/`UIMessageChunk` translation, `useChat` request parsing,
 * and the UI stream response builder.
 *
 * @packageDocumentation
 */

export { canonicalToUIMessageChunks, normalizeFinishReason } from "./chunks.js";
export type { CanonicalToChunkOptions } from "./chunks.js";
export type { InferUIMessageMetadata } from "./chunk-emitter.js";
export { uiMessagesToCanonical, type UiToCanonicalOptions } from "./messages-in.js";
export type { UiDataPartLike } from "./messages-in-parts.js";
export { canonicalToUIMessages, type CanonicalToUiOptions } from "./messages-out.js";
export {
  parseChatRequest,
  type DataPartSchemas,
  type ParseChatRequestOptions,
  type ParsedChatRequest,
  type StandardSchemaV1,
} from "./request.js";
export { classifyTurn } from "./turn.js";
export { createUiMessageStreamResponse, type UiMessageStreamResponseOptions } from "./response.js";

// Canonical types referenced by this entry's public signatures (ADR-053).
export type {
  AdapterError,
  AdapterWarning,
  CanonicalEvent,
  CanonicalFile,
  CanonicalMessage,
  CanonicalPart,
  JsonValue,
  RunOutcome,
  TranslatorIntent,
  TurnClassification,
} from "../core/index.js";

// Referenced-type closure (ADR-053).
export type {
  AdapterErrorCode,
  AdapterErrorOptions,
  SerializedAdapterError,
} from "../core/errors.js";
export type {
  CanonicalFinishReason,
  DataEvent,
  FileEvent,
  InterruptRequestedEvent,
  RawEvent,
  ReasoningDeltaEvent,
  ReasoningEndEvent,
  ReasoningStartEvent,
  RunAbortedEvent,
  RunErrorEvent,
  RunFinishedEvent,
  RunStartedEvent,
  SourceEvent,
  StepFinishedEvent,
  StepStartedEvent,
  TextDeltaEvent,
  TextEndEvent,
  TextStartEvent,
  TokenUsage,
} from "../core/events.js";
export type {
  CanonicalDataPart,
  CanonicalFileLocation,
  CanonicalFilePart,
  CanonicalReasoningPart,
  CanonicalRole,
  CanonicalSourcePart,
  CanonicalStepStartPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
} from "../core/messages.js";
export type {
  ToolApprovalRequestedEvent,
  ToolApprovalRespondedEvent,
  ToolInputAvailableEvent,
  ToolInputDeltaEvent,
  ToolInputErrorEvent,
  ToolInputStartEvent,
  ToolOutputAvailableEvent,
  ToolOutputDeniedEvent,
  ToolOutputErrorEvent,
  ToolProgressEvent,
} from "../core/tool-events.js";
export type { AdapterWarningCode } from "../core/warnings.js";

// Referenced-type closure (ADR-053).
export type { CanonicalEventBase } from "../core/event-base.js";
export type { CANONICAL_PROTOCOL_VERSION } from "../core/events.js";
export type {
  CanonicalCitation,
  CanonicalSource,
  CanonicalToolResultContent,
  ReasoningProviderData,
  ToolApprovalState,
} from "../core/messages.js";

// Referenced-type closure (ADR-053).
export type { CanonicalCitationLocation } from "../core/messages.js";
