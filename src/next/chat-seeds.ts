/**
 * Approval-continuation seeding: replays frontier approval decisions
 * into the canonical stream so the translator can settle denials and
 * attach approved outputs to the recorded input.
 *
 * @packageDocumentation
 */

import type { CanonicalEvent } from "../core/events.js";
import { findFrontierToolCalls } from "../core/frontier.js";
import type { CanonicalToolCallPart } from "../core/messages.js";
import type { CanonicalRunInput } from "../core/ports.js";

type ContinuationSeed = {
  readonly call: CanonicalToolCallPart;
  readonly approved: boolean;
  readonly reason: string | undefined;
};

function continuationSeeds(input: CanonicalRunInput): ContinuationSeed[] {
  if (input.turn.kind !== "approval-continuation") {
    return [];
  }
  // Frontier-scoped (ADR-038): only the frontier assistant message's
  // unresulted calls seed; stale approved calls in older turns never
  // replay (QA2-D31).
  const seeds: ContinuationSeed[] = [];
  for (const part of findFrontierToolCalls(input.messages)) {
    const approval = part.approval;
    if (approval === undefined || approval.status === "requested") {
      continue;
    }
    seeds.push({
      call: part,
      approved: approval.status === "approved",
      reason: approval.reason,
    });
  }
  return seeds;
}

function seedEvents(seeds: readonly ContinuationSeed[], runId: string): CanonicalEvent[] {
  const events: CanonicalEvent[] = [
    { type: "step-started", runId, sequence: 0, stepId: "continuation" },
  ];
  for (const seed of seeds) {
    const { call } = seed;
    events.push(
      {
        type: "tool-input-start",
        runId,
        sequence: 0,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        providerExecuted: true,
      },
      {
        type: "tool-input-available",
        runId,
        sequence: 0,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: call.input,
        providerExecuted: true,
      },
      {
        type: "tool-approval-responded",
        runId,
        sequence: 0,
        approvalId: call.approval?.approvalId ?? call.toolCallId,
        toolCallId: call.toolCallId,
        approved: seed.approved,
        ...(seed.reason !== undefined ? { reason: seed.reason } : {}),
      },
    );
  }
  events.push({
    type: "step-finished",
    runId,
    sequence: 0,
    stepId: "continuation",
    finishReason: "tool-calls",
  });
  return events;
}

/**
 * The tool call ids seeded for an approval-continuation run. The
 * client already renders these calls from history, so the pipeline
 * suppresses their re-stated input chunks on the wire (a second
 * input part would duplicate the rendered card); the seeds exist to
 * register translator state so outputs and denials attach correctly.
 *
 * @param input - The canonical run input.
 * @returns The seeded tool call ids (empty outside continuations).
 */
export function seededToolCallIds(input: CanonicalRunInput): ReadonlySet<string> {
  return new Set(continuationSeeds(input).map((seed) => seed.call.toolCallId));
}

/**
 * Seeds an approval-continuation run with the frontier tool calls from
 * history (SPEC §7.3 continuation semantics): the resumed stream
 * re-states each responded call so a denial settles as
 * `tool-output-denied` and an approved call's output attaches to its
 * recorded input (TC-H04). Seeds follow `run-started`; the downstream
 * re-stamping stage makes sequences gapless.
 *
 * @param events - The framed event stream.
 * @param input - The canonical run input.
 * @param runId - The run identity stamped on seed events.
 * @returns The seeded event stream.
 */
export async function* seedContinuationEvents(
  events: AsyncIterable<CanonicalEvent>,
  input: CanonicalRunInput,
  runId: string,
): AsyncGenerator<CanonicalEvent> {
  const seeds = continuationSeeds(input);
  let seeded = seeds.length === 0;
  for await (const event of events) {
    yield event;
    if (!seeded && event.type === "run-started") {
      seeded = true;
      yield* seedEvents(seeds, runId);
    }
  }
}
