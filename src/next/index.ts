/**
 * Next.js integration entry point (SPEC §10.7): the route-handler
 * factory and the mid-tier chat stream.
 *
 * @packageDocumentation
 */

export { createChatStream } from "./chat-stream.js";
export { createRouteHandler } from "./route-handler.js";
export type {
  ChatStreamOptions,
  InferUIMessageMetadata,
  RouteFinishEvent,
  RouteHandlerOptions,
} from "./chat-types.js";

// Types referenced by this entry's public signatures (ADR-053).
export type {
  AdapterError,
  AdapterWarning,
  CanonicalEvent,
  CanonicalEventSource,
  CanonicalEventTransform,
  CanonicalEventTransformFactory,
  CanonicalFile,
  CanonicalRunInput,
  RunOutcome,
  StreamObservers,
} from "../core/index.js";
export type { DataPartSchemas, StandardSchemaV1 } from "../ai-sdk/request.js";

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
export type { CanonicalFileLocation, CanonicalMessage, JsonValue } from "../core/messages.js";
export type { RunContext, TurnClassification } from "../core/ports.js";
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
export type { TransformContext } from "../core/transforms.js";
export type { AdapterWarningCode } from "../core/warnings.js";

// Referenced-type closure (ADR-053).
export type { CanonicalEventBase } from "../core/event-base.js";
export type { CANONICAL_PROTOCOL_VERSION } from "../core/events.js";
export type {
  CanonicalCitation,
  CanonicalPart,
  CanonicalRole,
  CanonicalSource,
  CanonicalToolResultContent,
  ReasoningProviderData,
} from "../core/messages.js";

// Referenced-type closure (ADR-053).
export type {
  CanonicalCitationLocation,
  CanonicalDataPart,
  CanonicalFilePart,
  CanonicalReasoningPart,
  CanonicalSourcePart,
  CanonicalStepStartPart,
  CanonicalTextPart,
  CanonicalToolCallPart,
  CanonicalToolResultPart,
} from "../core/messages.js";

// Referenced-type closure (ADR-053).
export type { ToolApprovalState } from "../core/messages.js";
