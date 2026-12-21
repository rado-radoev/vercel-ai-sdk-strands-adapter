/**
 * Canonical core of `strands-ai-sdk-adapter` (SPEC §3, §10.2).
 *
 * The core is dependency-free: canonical messages and events, the pure
 * transition core, message accumulation, the transform pipeline, and the
 * error/warning taxonomy. Dialects (Strands, AgentCore, AI SDK) build on
 * this surface without importing each other.
 *
 * @packageDocumentation
 */

export {
  accumulateMessage,
  type AccumulateMessageOptions,
  type AccumulateMessageResult,
} from "./accumulate.js";
export { composeSignals, isCausedByAbort, onAbort } from "./abort.js";
export {
  fromReadableStream,
  toReadableStream,
  type FromReadableStreamOptions,
  type ReadableStreamLike,
  type ToReadableStreamOptions,
} from "./bridge.js";
export {
  DATA_NAME_PATTERN,
  RESERVED_DATA_NAMES,
  isReservedDataName,
  isValidDataName,
  sanitizeDataName,
  validateDataName,
  type DataNameValidation,
} from "./data-names.js";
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
  isAdapterErrorCode,
  serializeError,
  toAdapterError,
  type AdapterErrorCode,
  type AdapterErrorOptions,
  type AdapterInputErrorOptions,
  type SerializedAdapterError,
} from "./errors.js";
export type { DocumentRegistryEntry } from "./documents.js";
export { isCanonicalEvent } from "./event-guards.js";
export {
  CANONICAL_PROTOCOL_VERSION,
  assertNever,
  type CanonicalEvent,
  type CanonicalEventByType,
  type CanonicalEventOf,
  type CanonicalEventType,
  type CanonicalFinishReason,
  type DataEvent,
  type FileEvent,
  type InterruptRequestedEvent,
  type RawEvent,
  type ReasoningDeltaEvent,
  type ReasoningEndEvent,
  type ReasoningStartEvent,
  type RunAbortedEvent,
  type RunErrorEvent,
  type RunFinishedEvent,
  type RunStartedEvent,
  type SourceEvent,
  type StepFinishedEvent,
  type StepStartedEvent,
  type TextDeltaEvent,
  type TextEndEvent,
  type TextStartEvent,
  type TokenUsage,
} from "./events.js";
export type { CanonicalEventBase } from "./event-base.js";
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
} from "./tool-events.js";
export { defaultGenerateId } from "./ids.js";
export { isJsonValue, toJsonValue, type ToJsonValueOptions } from "./json.js";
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
} from "./messages.js";
export type { StreamObservers } from "./observers.js";
export type {
  CanonicalEventSink,
  CanonicalEventSource,
  CanonicalRunInput,
  RunContext,
  RunOutcome,
  StrandsDialectOptions,
  StrandsDialectPort,
  TurnClassification,
} from "./ports.js";
export {
  composeTransforms,
  mapEvents,
  restampSequences,
  toTransformStream,
  type CanonicalEventTransform,
  type CanonicalEventTransformFactory,
  type RestampSequencesOptions,
  type TransformContext,
} from "./transforms.js";
export { driveTranslator, type TranslatorDriverHooks } from "./translator/driver.js";
export { DEFAULT_MAX_FRAME_BYTES } from "./limits.js";
export {
  DEFAULT_MAX_TOOL_INPUT_BYTES,
  createTranslatorState,
  type ChunkEmitter,
  type ChunkEmitterResult,
  type ReasoningBlockState,
  type TextBlockState,
  type ToolCallState,
  type ToolCallStatus,
  type TranslatorIntent,
  type TranslatorOptions,
  type TranslatorPhase,
  type DeferredStepFinish,
  type TranslatorState,
} from "./translator/state.js";
export { transition, type TransitionResult } from "./translator/transition.js";
export {
  ADAPTER_WARNING_CODES,
  isAdapterWarningCode,
  type AdapterWarning,
  type AdapterWarningCode,
} from "./warnings.js";
