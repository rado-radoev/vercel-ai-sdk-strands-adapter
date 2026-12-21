/**
 * Strands dialect: structural Strands types and guards, the event
 * translator, message converters, and agent sources (SPEC §5, §10.4).
 * The legacy WireEvent dialect lives in `src/agentcore/` (ADR-036).
 *
 * @packageDocumentation
 */

export { extractInterruptResponses } from "./interrupt-responses.js";
export {
  classifyContentBlockData,
  type ClassifiedContentBlock,
  type ClassifiedToolResult,
  type ClassifiedToolResultContent,
} from "./classify.js";
export { classifyToolResultContent } from "./classify-tool-content.js";
export {
  strandsDialectTranslator,
  strandsEventsToCanonical,
  type DocumentRegistryEntry,
  type StrandsToCanonicalOptions,
} from "./events.js";
export { isStrandsModelStreamEvent, isStrandsStreamEvent } from "./guards.js";
export {
  canonicalToStrandsMessages,
  type CanonicalToStrandsOptions,
  type StrandsHistory,
} from "./messages-in.js";
export {
  strandsMessagesToCanonical,
  type StrandsMessagesToCanonicalOptions,
} from "./messages-out.js";
export {
  strandsAgentSource,
  strandsEventSource,
  type InvokeToolFn,
  type StrandsAgentCreateContext,
  type StrandsAgentLike,
  type StrandsAgentRunOptions,
  type StrandsAgentSourceOptions,
} from "./source.js";
export { normalizeStopReason, type NormalizedStopReason } from "./stop-reason.js";
export type {
  StrandsAudioBlockData,
  StrandsCitation,
  StrandsCitationLocation,
  StrandsContentBlockData,
  StrandsDocumentBlockData,
  StrandsImageBlockData,
  StrandsInterruptResponseData,
  StrandsMessageData,
  StrandsReasoningBlockData,
  StrandsRole,
  StrandsS3Location,
  StrandsToolResultContentData,
  StrandsToolResultData,
  StrandsToolUseData,
  StrandsUsage,
  StrandsVideoBlockData,
} from "./types.js";
export type {
  StrandsAgentResultData,
  StrandsContentBlockDelta,
  StrandsInterruptData,
  StrandsModelStreamEvent,
  StrandsStreamEvent,
  StrandsToolUseStart,
} from "./types-events.js";

// Canonical types referenced by this entry's public signatures (ADR-053).
export type {
  AdapterWarning,
  CanonicalEvent,
  CanonicalEventSource,
  CanonicalFinishReason,
  CanonicalMessage,
  CanonicalRunInput,
  JsonValue,
  StrandsDialectPort,
} from "../core/index.js";

// Referenced-type closure (ADR-053).
export type {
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
} from "../core/events.js";
export type { CanonicalPart, CanonicalRole } from "../core/messages.js";
export type {
  RunContext,
  RunOutcome,
  StrandsDialectOptions,
  TurnClassification,
} from "../core/ports.js";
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
export type { SerializedAdapterError } from "../core/errors.js";
export type { CanonicalEventBase } from "../core/event-base.js";
export type { CANONICAL_PROTOCOL_VERSION, TokenUsage } from "../core/events.js";
export type {
  CanonicalCitation,
  CanonicalDataPart,
  CanonicalFile,
  CanonicalFilePart,
  CanonicalReasoningPart,
  CanonicalSource,
  CanonicalSourcePart,
  CanonicalStepStartPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalToolResultContent,
  CanonicalToolResultPart,
  ReasoningProviderData,
} from "../core/messages.js";

// Referenced-type closure (ADR-053).
export type { AdapterErrorCode } from "../core/errors.js";
export type {
  CanonicalCitationLocation,
  CanonicalFileLocation,
  ToolApprovalState,
} from "../core/messages.js";
