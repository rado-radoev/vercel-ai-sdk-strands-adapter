/**
 * `strands-ai-sdk-adapter` — translate between Strands Agents (TypeScript)
 * streams and Vercel AI SDK `useChat` streams through a canonical contract
 * layer.
 *
 * The root entry is the happy path: the Next.js route handler, the
 * pre-wired AgentCore source, transports, Strands sources, message
 * converters, canonical types, and the root compositions. Deeper
 * surfaces live on the `./core`, `./strands`, `./agentcore`, `./ai-sdk`,
 * `./next`, `./strands-sdk`, and `./testing` subpaths. Community
 * project, not affiliated with AWS or Vercel.
 *
 * @packageDocumentation
 */

// Root compositions (ADR-037): pre-wired AgentCore source + one-call
// stream/message translations.
export {
  agentCoreSource,
  toStrandsInput,
  translateStrandsStream,
  type TranslateStrandsStreamOptions,
} from "./compose.js";

// Next.js edge: route handler + chat stream.
export { createChatStream } from "./next/chat-stream.js";
export { createRouteHandler } from "./next/route-handler.js";
export type {
  ChatStreamOptions,
  InferUIMessageMetadata,
  RouteFinishEvent,
  RouteHandlerOptions,
} from "./next/chat-types.js";

// AgentCore transports (the source above is the pre-wired root form).
export { createAgentCoreHttpTransport } from "./agentcore/http-transport.js";
export { createAgentCoreSdkTransport } from "./agentcore/sdk-transport.js";
export type { AgentCoreSourceOptions } from "./agentcore/source.js";
export { DEFAULT_MAX_FRAME_BYTES } from "./core/limits.js";
export type {
  AgentCoreHttpTransportOptions,
  AgentCoreInvokeRequest,
  AgentCoreInvokeResult,
  AgentCoreSdkClientLike,
  AgentCoreSdkTransportOptions,
  AgentCoreTransport,
} from "./agentcore/transport.js";
export { buildAgentCorePayload, type BuildPayloadOptions } from "./agentcore/payload.js";
export type { SseFrame } from "./agentcore/sse.js";

// Strands dialect: sources, guards, and the seam translator.
export {
  strandsAgentSource,
  strandsEventSource,
  type StrandsAgentCreateContext,
  type StrandsAgentLike,
  type StrandsAgentSourceOptions,
} from "./strands/source.js";
export {
  strandsDialectTranslator,
  strandsEventsToCanonical,
  type StrandsToCanonicalOptions,
} from "./strands/events.js";
export { isStrandsStreamEvent } from "./strands/guards.js";

// Message converters (both directions, both dialects).
export { uiMessagesToCanonical, type UiToCanonicalOptions } from "./ai-sdk/messages-in.js";
export type { UiDataPartLike } from "./ai-sdk/messages-in-parts.js";
export type { DataPartSchemas, StandardSchemaV1 } from "./ai-sdk/request.js";
export { canonicalToUIMessages, type CanonicalToUiOptions } from "./ai-sdk/messages-out.js";
export {
  canonicalToUIMessageChunks,
  normalizeFinishReason,
  type CanonicalToChunkOptions,
} from "./ai-sdk/chunks.js";
export {
  canonicalToStrandsMessages,
  type CanonicalToStrandsOptions,
  type StrandsHistory,
} from "./strands/messages-in.js";
export {
  strandsMessagesToCanonical,
  type StrandsMessagesToCanonicalOptions,
} from "./strands/messages-out.js";
export type { StrandsMessageData } from "./strands/types.js";
export type { StrandsStreamEvent } from "./strands/types-events.js";

// Canonical core: protocol version, events, messages, ports, transforms,
// observers, warnings, and accumulation.
export { CANONICAL_PROTOCOL_VERSION } from "./core/events.js";
export { isCanonicalEvent } from "./core/event-guards.js";
export type {
  CanonicalEvent,
  CanonicalEventType,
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
} from "./core/events.js";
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
} from "./core/tool-events.js";
export type { TranslatorIntent } from "./core/translator/state.js";
export type {
  CanonicalCitation,
  CanonicalCitationLocation,
  CanonicalDataPart,
  CanonicalFile,
  CanonicalFileLocation,
  CanonicalFilePart,
  CanonicalMessage,
  CanonicalPart,
  CanonicalReasoningPart,
  CanonicalRole,
  CanonicalSource,
  CanonicalSourcePart,
  CanonicalStepStartPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalToolResultContent,
  CanonicalToolResultPart,
  JsonValue,
  ReasoningProviderData,
  ToolApprovalState,
} from "./core/messages.js";
export type { DocumentRegistryEntry } from "./core/documents.js";
export type {
  CanonicalEventSink,
  CanonicalEventSource,
  CanonicalRunInput,
  RunContext,
  RunOutcome,
  StrandsDialectOptions,
  StrandsDialectPort,
  TurnClassification,
} from "./core/ports.js";
export {
  composeTransforms,
  mapEvents,
  type CanonicalEventTransform,
  type CanonicalEventTransformFactory,
  type TransformContext,
} from "./core/transforms.js";
export type { StreamObservers } from "./core/observers.js";
export type { AdapterWarning, AdapterWarningCode } from "./core/warnings.js";
export {
  accumulateMessage,
  type AccumulateMessageOptions,
  type AccumulateMessageResult,
} from "./core/accumulate.js";

// Error taxonomy.
export {
  AdapterConfigurationError,
  AdapterError,
  AdapterInputError,
  AdapterInvariantError,
  ObserverError,
  ProtocolViolationError,
  ToolInputParseError,
  ToolInputTooLargeError,
  UpstreamProtocolError,
  UpstreamTransportError,
  isAdapterError,
  type AdapterErrorCode,
  type AdapterErrorOptions,
  type AdapterInputErrorOptions,
  type SerializedAdapterError,
} from "./core/errors.js";

// Referenced-type closure (ADR-053).
export type { PayloadMode, PromptMirror } from "./agentcore/payload.js";
export type { CanonicalEventBase } from "./core/event-base.js";
export type { InvokeToolFn } from "./strands/approval.js";
export type { StrandsAgentRunOptions } from "./strands/source.js";
export type {
  StrandsAgentResultData,
  StrandsInterruptData,
  StrandsModelStreamEvent,
} from "./strands/types-events.js";
export type {
  StrandsContentBlockData,
  StrandsRole,
  StrandsToolResultData,
  StrandsToolUseData,
  StrandsUsage,
} from "./strands/types.js";

// Referenced-type closure (ADR-053).
export type { StrandsContentBlockDelta, StrandsToolUseStart } from "./strands/types-events.js";
export type {
  StrandsAudioBlockData,
  StrandsCitation,
  StrandsDocumentBlockData,
  StrandsImageBlockData,
  StrandsInterruptResponseData,
  StrandsReasoningBlockData,
  StrandsToolResultContentData,
  StrandsVideoBlockData,
} from "./strands/types.js";

// Referenced-type closure (ADR-053).
export type { StrandsCitationLocation, StrandsS3Location } from "./strands/types.js";
