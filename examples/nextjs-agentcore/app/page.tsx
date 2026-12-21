// #region usechat-page
"use client";

import { useChat } from "@ai-sdk/react";
import { lastAssistantMessageIsCompleteWithApprovalResponses } from "ai";
import { DefaultChatTransport } from "ai";
import { useEffect, useRef, useState } from "react";

import { MessageParts } from "./components/MessageParts";

const SCENARIOS = [
  "text",
  "reasoning",
  "tool",
  "parallel-tools",
  "tool-error",
  "approval",
  "hook-approval",
  "mid-stream-error",
  "slow",
  "server-cancel",
  "legacy-tool",
  "redaction",
  "pre-stream-error",
] as const;

export default function ChatPage() {
  const [input, setInput] = useState("");
  const [scenario, setScenario] = useState("text");
  const [finishReason, setFinishReason] = useState("");
  const scenarioRef = useRef(scenario);
  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);
  useEffect(() => {
    const fromQuery = new URLSearchParams(window.location.search).get("scenario");
    if (fromQuery !== null && fromQuery !== "") {
      setScenario(fromQuery);
    }
  }, []);

  // #region usechat-hook
  const { messages, sendMessage, status, stop, regenerate, error, addToolApprovalResponse } =
    useChat({
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
      transport: new DefaultChatTransport({
        api: "/api/agent",
        body: () => ({ metadata: { scenario: scenarioRef.current } }),
      }),
      onFinish: ({ finishReason: reason }) => {
        setFinishReason(reason ?? "");
      },
    });
  // #endregion usechat-hook

  const approve = (approvalId: string): void => {
    void addToolApprovalResponse({ id: approvalId, approved: true });
  };
  const deny = (approvalId: string): void => {
    void addToolApprovalResponse({ id: approvalId, approved: false });
  };

  return (
    <main>
      <h1>Strands agent chat</h1>
      <label>
        Mock scenario{" "}
        <select
          data-testid="scenario-select"
          value={scenario}
          onChange={(event) => {
            setScenario(event.target.value);
          }}
        >
          {SCENARIOS.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div>
        {messages.map((message) => (
          <section key={message.id} data-role={message.role}>
            <h2>{message.role}</h2>
            <MessageParts message={message} onApprove={approve} onDeny={deny} />
          </section>
        ))}
      </div>
      {error !== undefined ? (
        <p data-testid="error-banner" role="alert">
          {error.message}
        </p>
      ) : null}
      <p data-testid="chat-status">{status}</p>
      <p data-testid="finish-reason">{finishReason}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void sendMessage({ text: input });
          setInput("");
        }}
      >
        <input
          data-testid="chat-input"
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
          }}
          placeholder="Ask the agent…"
        />{" "}
        <button type="submit" data-testid="send-button">
          Send
        </button>{" "}
        <button
          type="button"
          data-testid="stop-button"
          onClick={() => {
            void stop();
          }}
        >
          Stop
        </button>{" "}
        <button
          type="button"
          data-testid="regenerate-button"
          onClick={() => {
            void regenerate();
          }}
        >
          Regenerate
        </button>
      </form>
    </main>
  );
}
// #endregion usechat-page
