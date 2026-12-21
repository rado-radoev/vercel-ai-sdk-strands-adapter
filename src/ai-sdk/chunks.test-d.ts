/**
 * Type-level tests for the ai-sdk edge (SPEC §10.3 surface).
 */

import type { UIMessage, UIMessageChunk } from "ai";
import { describe, expectTypeOf, it } from "vitest";

import type { CanonicalEvent } from "../core/events.js";
import type { CanonicalMessage } from "../core/messages.js";
import { createChunkEmitter } from "./chunk-emitter.js";
import { canonicalToUIMessageChunks } from "./chunks.js";
import { canonicalToUIMessages } from "./messages-out.js";
import { uiMessagesToCanonical } from "./messages-in.js";
import { parseChatRequest } from "./request.js";

describe("ai-sdk edge types", () => {
  it("canonicalToUIMessageChunks yields UIMessageChunk", () => {
    const generator = canonicalToUIMessageChunks(
      (async function* (): AsyncGenerator<CanonicalEvent> {
        yield { type: "run-started", runId: "r", sequence: 0, protocolVersion: "1" };
      })(),
    );
    expectTypeOf(generator).toExtend<AsyncGenerator<UIMessageChunk, unknown>>();
  });

  it("createChunkEmitter returns the ADR-031 result contract", () => {
    const emitter = createChunkEmitter();
    const result = emitter({
      type: "run-started",
      runId: "r",
      sequence: 0,
      protocolVersion: "1",
    });
    expectTypeOf(result).toExtend<
      { outputs: readonly UIMessageChunk[]; warnings: readonly unknown[] } | undefined
    >();
  });

  it("message converters round-trip their array types", () => {
    expectTypeOf(uiMessagesToCanonical).parameter(0).toExtend<readonly UIMessage[]>();
    expectTypeOf(uiMessagesToCanonical).returns.toExtend<CanonicalMessage[]>();
    expectTypeOf(canonicalToUIMessages).parameter(0).toExtend<readonly CanonicalMessage[]>();
    expectTypeOf(canonicalToUIMessages).returns.toExtend<UIMessage[]>();
  });

  it("parseChatRequest resolves a parsed request", () => {
    expectTypeOf(parseChatRequest).returns.resolves.toHaveProperty("messages");
    expectTypeOf(parseChatRequest).returns.resolves.toHaveProperty("turn");
  });
});
