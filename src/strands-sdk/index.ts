/**
 * Strands SDK integration: adapters from a real `@strands-agents/sdk`
 * `Agent` to the canonical ports (SPEC §10.5). The subpath is
 * structural — it imports no SDK code at runtime, so importing it
 * succeeds without the optional `@strands-agents/sdk` peer
 * installed; driving a real agent requires the peer.
 *
 * @packageDocumentation
 */

export {
  agentSource,
  toStrandsAgentLike,
  type StrandsSdkAgent,
  type StrandsSdkAgentSourceOptions,
} from "./agent-like.js";
export { toStrandsSdkMessages, type StrandsSdkMessagesResult } from "./messages.js";

// Types referenced by this entry's public signatures (ADR-053).
export type { CanonicalEventSource, CanonicalMessage } from "../core/index.js";
export type { CanonicalToStrandsOptions } from "../strands/messages-in.js";
export type { StrandsToCanonicalOptions } from "../strands/events.js";
export type { StrandsAgentCreateContext, StrandsAgentLike } from "../strands/source.js";
export type { StrandsMessageData } from "../strands/types.js";

// Referenced-type closure (ADR-053).
export type { DocumentRegistryEntry } from "../core/documents.js";
export type { CanonicalEvent } from "../core/events.js";
export type { CanonicalPart, CanonicalRole, JsonValue } from "../core/messages.js";
export type { CanonicalRunInput, RunContext } from "../core/ports.js";
export type { AdapterWarning } from "../core/warnings.js";
export type { InvokeToolFn } from "../strands/approval.js";
export type { StrandsAgentRunOptions } from "../strands/source.js";
export type { StrandsContentBlockData, StrandsRole, StrandsUsage } from "../strands/types.js";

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
export type {
  CanonicalDataPart,
  CanonicalFilePart,
  CanonicalReasoningPart,
  CanonicalSourcePart,
  CanonicalStepStartPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
} from "../core/messages.js";
export type { TurnClassification } from "../core/ports.js";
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
export type {
  StrandsAudioBlockData,
  StrandsCitation,
  StrandsDocumentBlockData,
  StrandsImageBlockData,
  StrandsInterruptResponseData,
  StrandsReasoningBlockData,
  StrandsToolResultData,
  StrandsToolUseData,
  StrandsVideoBlockData,
} from "../strands/types.js";

// Referenced-type closure (ADR-053).
export type { SerializedAdapterError } from "../core/errors.js";
export type { CanonicalEventBase } from "../core/event-base.js";
export type {
  CANONICAL_PROTOCOL_VERSION,
  CanonicalFinishReason,
  TokenUsage,
} from "../core/events.js";
export type {
  CanonicalCitation,
  CanonicalFile,
  CanonicalSource,
  CanonicalToolResultContent,
  ReasoningProviderData,
  ToolApprovalState,
} from "../core/messages.js";
export type {
  StrandsCitationLocation,
  StrandsS3Location,
  StrandsToolResultContentData,
} from "../strands/types.js";

// Referenced-type closure (ADR-053).
export type { AdapterErrorCode } from "../core/errors.js";
export type { CanonicalCitationLocation, CanonicalFileLocation } from "../core/messages.js";
