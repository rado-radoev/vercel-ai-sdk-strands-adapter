/**
 * AgentCore transport edge of `strands-ai-sdk-adapter` (SPEC §10.6):
 * transport port + SDK/HTTP transports, SSE parsing, envelope
 * normalization, payload v1, and the canonical event source.
 *
 * @packageDocumentation
 */

export { createAgentCoreHttpTransport, fromFetchResponse } from "./http-transport.js";
export { isLegacyWireEvent, type LegacyWireEvent } from "./legacy-guard.js";
export {
  normalizeAgentCoreFrames,
  type NormalizeAgentCoreFramesOptions,
  type StrandsDialectOptions,
  type StrandsDialectPort,
} from "./normalize.js";
export {
  buildAgentCorePayload,
  deriveSessionId,
  type AgentCoreInterruptResponseData,
  type AgentCorePayloadV1,
  type ApprovalResponseData,
  type BuildPayloadOptions,
  type PayloadMode,
  type PromptMirror,
} from "./payload.js";
export { createAgentCoreSdkTransport, fromSdkOutput } from "./sdk-transport.js";
export { agentCoreSource, type AgentCoreSourceOptions } from "./source.js";
export { DEFAULT_MAX_FRAME_BYTES } from "../core/limits.js";
export { parseSseStream, type SseFrame, type SseParserOptions } from "./sse.js";
export type {
  AgentCoreHttpTransportOptions,
  AgentCoreInvokeRequest,
  AgentCoreInvokeResult,
  AgentCoreSdkClientLike,
  AgentCoreSdkTransportOptions,
  AgentCoreTransport,
} from "./transport.js";

// Canonical types referenced by this entry's public signatures (ADR-053:
// every symbol a public signature names is exported by the entry point).
export type {
  AdapterWarning,
  CanonicalEvent,
  CanonicalEventSource,
  CanonicalMessage,
  CanonicalRunInput,
  DocumentRegistryEntry,
  JsonValue,
  RunContext,
  RunOutcome,
} from "../core/index.js";

// Referenced-type closure (ADR-053).
export type { SerializedAdapterError } from "../core/errors.js";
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
export type { CanonicalPart, CanonicalRole } from "../core/messages.js";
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

// Referenced-type closure (ADR-053).
export type { AdapterErrorCode } from "../core/errors.js";
export type { CanonicalEventBase } from "../core/event-base.js";
export type { CANONICAL_PROTOCOL_VERSION } from "../core/events.js";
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
export type {
  CanonicalCitationLocation,
  CanonicalFileLocation,
  ToolApprovalState,
} from "../core/messages.js";
