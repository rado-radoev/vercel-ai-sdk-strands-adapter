/**
 * Test utilities and oracles for `strands-ai-sdk-adapter` (SPEC §10.8).
 *
 * Scripted canonical sources, Strands wire-event scenario scripts
 * shared with the mock AgentCore server, a recording mock transport,
 * fixture loaders, deterministic id generators, and the AI SDK
 * `readUIMessageStream` oracle — everything a consumer's test suite
 * needs to exercise the adapter without AWS.
 *
 * @packageDocumentation
 */

export {
  canonicalTextRun,
  createCanonicalEventFactory,
  type CanonicalEventFactory,
  type CanonicalEventFactoryOptions,
} from "./canonical-events.js";
export { collect, collectChunks, iterateValues } from "./collect.js";
export {
  parseCanonicalEventsFixture,
  parseJsonFixture,
  parseStrandsEventsFixture,
} from "./fixtures.js";
export { deterministicGenerateId, scriptedGenerateId, type DeterministicIdOptions } from "./ids.js";
export {
  mockAgentCoreTransport,
  type MockAgentCoreInvokeRequest,
  type MockAgentCoreInvokeResult,
  type MockAgentCoreTransport,
  type MockAgentCoreTransportOptions,
} from "./mock-transport.js";
export {
  assertValidUIMessageStream,
  readFinalUIMessage,
  type ReadFinalUIMessageOptions,
  type UIMessageOracleResult,
} from "./oracle.js";
export {
  MOCK_SCENARIOS,
  scriptedStrandsEvents,
  strandsScenarioEvents,
  type MockScenario,
  type ScriptedStrandsEventsOptions,
} from "./scenarios.js";
export {
  createRecordingScriptedSource,
  scriptedCanonicalSource,
  type RecordingScriptedSource,
  type ScriptedSourceOptions,
} from "./scripted-source.js";
export {
  jsonSseFrame,
  parseSseFixture,
  sseFixtureToBytes,
  sseFixtureToText,
  type SseFixtureFrame,
} from "./sse-fixture.js";
export {
  createStrandsWireFactory,
  type StrandsWireFactory,
  type StrandsWireMessage,
  type StrandsWireToolCall,
  type StrandsWireToolResult,
} from "./wire-events.js";

// Canonical types referenced by this entry's public signatures (ADR-053).
export type {
  CanonicalCitation,
  CanonicalEvent,
  CanonicalEventSource,
  CanonicalFinishReason,
  CanonicalRunInput,
  CanonicalSource,
  JsonValue,
  RunContext,
  TokenUsage,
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
export type { CanonicalCitationLocation, CanonicalMessage } from "../core/messages.js";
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
export type { AdapterWarning } from "../core/warnings.js";

// Referenced-type closure (ADR-053).
export type { SerializedAdapterError } from "../core/errors.js";
export type { CanonicalEventBase } from "../core/event-base.js";
export type { CANONICAL_PROTOCOL_VERSION } from "../core/events.js";
export type {
  CanonicalFile,
  CanonicalPart,
  CanonicalRole,
  CanonicalToolResultContent,
  ReasoningProviderData,
} from "../core/messages.js";
export type { AdapterWarningCode } from "../core/warnings.js";

// Referenced-type closure (ADR-053).
export type { AdapterErrorCode } from "../core/errors.js";
export type {
  CanonicalDataPart,
  CanonicalFileLocation,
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
