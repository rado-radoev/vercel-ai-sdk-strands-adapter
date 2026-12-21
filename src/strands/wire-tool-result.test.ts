import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { collectCanonical } from "../test-utils/strands-events.js";
import { classifyToolResult } from "./classify.js";

/**
 * B7 real-SDK fixture re-recording finding: `ToolResultBlock`
 * serializes as `{toolResult: {...}}`, so wire-transported
 * `toolResultEvent` results arrive wrapped one level. The dialect
 * must classify both the wrapped wire form and the bare in-process
 * form — before the fix, every wire tool output degraded to `raw`.
 */
describe("wire tool-result unwrap (B7)", () => {
  it("classifyToolResult accepts the wrapped wire form", () => {
    const classified = classifyToolResult({
      toolResult: { toolUseId: "tooluse_1", status: "success", content: [{ text: "8" }] },
    });
    expect(classified).toEqual({
      toolUseId: "tooluse_1",
      status: "success",
      content: [{ kind: "text", text: "8" }],
    });
  });

  it("classifyToolResult still accepts the bare in-process form", () => {
    const classified = classifyToolResult({
      toolUseId: "tooluse_1",
      status: "error",
      content: [{ text: "boom" }],
    });
    expect(classified?.status).toBe("error");
    expect(classified?.toolUseId).toBe("tooluse_1");
  });

  it("classifyToolResult rejects a wrapped malformed result", () => {
    expect(classifyToolResult({ toolResult: { status: "success" } })).toBeUndefined();
    expect(classifyToolResult({ toolResult: "nope" })).toBeUndefined();
  });

  it("a wire toolResultEvent yields tool-output-available, not raw", async () => {
    // The SDK-recorded F04 wire sequence: its toolResultEvent carries
    // the wrapped `{toolResult: {...}}` result.
    const events = JSON.parse(
      await readFile(
        new URL("./fixtures/F04-single-tool-fragmented-json.events.json", import.meta.url),
        "utf8",
      ),
    ) as unknown[];
    const { events: canonical, warnings } = await collectCanonical(events, {
      runId: "run-1",
      messageId: "msg-1",
    });
    const output = canonical.find((event) => event.type === "tool-output-available");
    expect(output).toBeDefined();
    expect(canonical.some((event) => event.type === "raw")).toBe(false);
    expect(warnings.map((warning) => warning.code)).not.toContain("unknown-event");
  });
});
