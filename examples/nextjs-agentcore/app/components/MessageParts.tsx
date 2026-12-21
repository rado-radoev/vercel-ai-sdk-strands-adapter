// #region message-parts
import { isDataUIPart } from "ai";
import type { UIMessage } from "ai";

import { ToolCard } from "./ToolCard";

type MessagePartsProps = {
  readonly message: UIMessage;
  readonly onApprove: (approvalId: string) => void;
  readonly onDeny: (approvalId: string) => void;
};

/**
 * Renders every AI SDK UI message part type the adapter can emit:
 * text, reasoning, dynamic tools (with approval buttons), sources,
 * files, and `data-*` parts. `step-start` parts are framing
 * markers the stream inserts between model steps — they carry no
 * content, so they render nothing.
 */
export function MessageParts({ message, onApprove, onDeny }: MessagePartsProps) {
  return (
    <div>
      {message.parts.map((part, index) => {
        const key = `${message.id}-${String(index)}`;
        if (part.type === "step-start") {
          return null;
        }
        if (part.type === "text") {
          return (
            <p key={key} data-testid="text-part">
              {part.text}
            </p>
          );
        }
        if (part.type === "reasoning") {
          return (
            <details key={key} data-testid="reasoning-part" open>
              <summary>Reasoning</summary>
              <p>{part.text}</p>
            </details>
          );
        }
        if (part.type === "dynamic-tool") {
          return <ToolCard key={key} part={part} onApprove={onApprove} onDeny={onDeny} />;
        }
        if (part.type === "source-url") {
          return (
            <p key={key} data-testid="source-part">
              Source:{" "}
              <a href={part.url} target="_blank" rel="noreferrer">
                {part.title ?? part.url}
              </a>
            </p>
          );
        }
        if (part.type === "source-document") {
          return (
            <p key={key} data-testid="source-part">
              Source: {part.title}
            </p>
          );
        }
        if (part.type === "file") {
          return (
            <p key={key} data-testid="file-part">
              File:{" "}
              <a href={part.url} target="_blank" rel="noreferrer">
                {part.filename ?? part.mediaType}
              </a>
            </p>
          );
        }
        if (isDataUIPart(part)) {
          return (
            <pre key={key} data-testid="data-part" data-name={part.type.slice("data-".length)}>
              {JSON.stringify(part.data, null, 2)}
            </pre>
          );
        }
        return null;
      })}
    </div>
  );
}
// #endregion message-parts
