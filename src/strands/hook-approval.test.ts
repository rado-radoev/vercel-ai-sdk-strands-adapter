/**
 * Hook-source approval correlation (ADR-052): `hook:beforeToolCall`
 * interrupts map to approval requests under the full ADR-038.5
 * discipline, while tool-less hook interrupts stay generic.
 */
import { describe, expect, it } from "vitest";
import {
  amc,
  are,
  assistantMsg,
  blockStart,
  blockStop,
  bmc,
  cbe,
  collectCanonical,
  eventTypes,
  interruptEv,
  mme,
  msgStart,
  msgStop,
  textBlock,
  textDelta,
  toolDelta,
  toolResult,
  toolStart,
  toolUseBlock,
  tre,
} from "../test-utils/strands-events.js";

const HOOK_ID = "hook:beforeToolCall:tooluse_1:approval";

function hookApprovalStream(reason: unknown) {
  return [
    bmc,
    msgStart,
    toolStart("calculator", "tooluse_1"),
    toolDelta('{"a":5,"b":3}'),
    blockStop,
    cbe(toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })),
    msgStop("toolUse"),
    mme(assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })])),
    amc(),
    tre(toolResult("tooluse_1", "error", [{ text: "Tool execution interrupted" }])),
    interruptEv({ id: HOOK_ID, name: "approval", reason, source: "hook" }),
    are({
      stopReason: "interrupt",
      lastMessage: assistantMsg([toolUseBlock("calculator", "tooluse_1", { a: 5, b: 3 })]),
    }),
  ];
}

describe("hook approval correlation (ADR-052)", () => {
  it("TC-S-HOOK1 hook interrupt becomes an approval request with the tracked input", async () => {
    const { events } = await collectCanonical(hookApprovalStream("confirm?"));
    const approval = events.find((event) => event.type === "tool-approval-requested");
    expect(approval).toMatchObject({
      approvalId: HOOK_ID,
      interruptId: HOOK_ID,
      toolCallId: "tooluse_1",
    });
    const available = events.find((event) => event.type === "tool-input-available");
    expect(available).toMatchObject({ input: { a: 5, b: 3 } });
    // The held synthetic interrupted result is discarded against the
    // correlated hook interrupt: no spurious tool error.
    expect(eventTypes(events)).not.toContain("tool-output-error");
    expect(eventTypes(events)).not.toContain("interrupt-requested");
  });

  it("TC-S-HOOK1 reason.input never fabricates the approved input", async () => {
    const { events } = await collectCanonical(
      hookApprovalStream({ input: { a: 999, b: 999 }, prompt: "confirm?" }),
    );
    const available = events.find((event) => event.type === "tool-input-available");
    expect(available).toMatchObject({ input: { a: 5, b: 3 } });
    // The reason rides the approval request as prompt content only;
    // it never becomes the call's input.
    const approval = events.find((event) => event.type === "tool-approval-requested");
    expect(approval).toMatchObject({ toolCallId: "tooluse_1" });
    expect(JSON.stringify(available)).not.toContain("999");
  });

  it("TC-S-HOOK4 beforeModelCall and beforeTools interrupts stay generic", async () => {
    const { events } = await collectCanonical([
      bmc,
      interruptEv({ id: "hook:beforeModelCall:approval", name: "approval", source: "hook" }),
      interruptEv({ id: "hook:beforeTools:approval", name: "approval", source: "hook" }),
      msgStart,
      blockStart(),
      textDelta("hi"),
      blockStop,
      msgStop("endTurn"),
      mme(assistantMsg([textBlock("hi")])),
      amc(),
      are({ stopReason: "endTurn", lastMessage: assistantMsg([textBlock("hi")]) }),
    ]);
    const generic = events.filter((event) => event.type === "interrupt-requested");
    expect(generic.map((event) => event.interruptId)).toEqual([
      "hook:beforeModelCall:approval",
      "hook:beforeTools:approval",
    ]);
    expect(eventTypes(events)).not.toContain("tool-approval-requested");
  });
});
