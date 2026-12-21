// #region tool-card
import type { DynamicToolUIPart } from "ai";

type ToolCardProps = {
  readonly part: DynamicToolUIPart;
  readonly onApprove: (approvalId: string) => void;
  readonly onDeny: (approvalId: string) => void;
};

function inputText(part: DynamicToolUIPart): string {
  if (part.state === "input-streaming") {
    return part.rawInput ?? "";
  }
  return JSON.stringify(part.input, null, 2);
}

function outputText(part: DynamicToolUIPart): string | undefined {
  if (part.state === "output-available") {
    return typeof part.output === "string" ? part.output : JSON.stringify(part.output, null, 2);
  }
  if (part.state === "output-error") {
    return part.errorText;
  }
  if (part.state === "output-denied") {
    return "Denied by user.";
  }
  return undefined;
}

/** Renders one dynamic tool part in every AI SDK tool state. */
export function ToolCard({ part, onApprove, onDeny }: ToolCardProps) {
  const output = outputText(part);
  return (
    <div
      data-testid="tool-card"
      data-tool-name={part.toolName}
      data-tool-call-id={part.toolCallId}
      data-state={part.state}
      style={{ border: "1px solid #ccc", borderRadius: 8, padding: 12, margin: "8px 0" }}
    >
      <strong>{part.toolName}</strong> <span>({part.state})</span>
      <pre data-testid="tool-input" style={{ whiteSpace: "pre-wrap" }}>
        {inputText(part)}
      </pre>
      {output !== undefined ? (
        <pre data-testid="tool-output" style={{ whiteSpace: "pre-wrap" }}>
          {output}
        </pre>
      ) : null}
      {part.state === "approval-requested" ? (
        <div>
          <button
            type="button"
            data-testid="approve-button"
            onClick={() => {
              onApprove(part.approval.id);
            }}
          >
            Approve
          </button>{" "}
          <button
            type="button"
            data-testid="deny-button"
            onClick={() => {
              onDeny(part.approval.id);
            }}
          >
            Deny
          </button>
        </div>
      ) : null}
    </div>
  );
}

// #endregion tool-card
