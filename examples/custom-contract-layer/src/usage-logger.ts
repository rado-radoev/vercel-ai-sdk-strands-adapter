// #region usage-observer
import type { StreamObservers, TokenUsage } from "strands-ai-sdk-adapter/core";

export type UsageLogEntry = {
  readonly runId: string;
  readonly stepId: string | undefined;
  readonly usage: TokenUsage;
};

/**
 * An observer that records token usage per step and per run.
 * Observers are pure taps: they cannot drop, reorder, or mutate
 * events, and their failures never break the stream — the right
 * place for metrics, billing logs, and persistence hooks.
 */
export function createUsageLogger(log: UsageLogEntry[]): StreamObservers {
  return {
    onEvent: (event) => {
      if (event.type === "step-finished" && event.usage !== undefined) {
        log.push({ runId: event.runId, stepId: event.stepId, usage: event.usage });
      }
      if (event.type === "run-finished" && event.usage !== undefined) {
        log.push({ runId: event.runId, stepId: undefined, usage: event.usage });
      }
    },
    onError: (error) => {
      // Observers receive the live error with its cause chain
      // intact; the browser only ever sees the masked text. Log
      // the code and cause here — this is the hook that tells a
      // dead URL from a 406 from a throttling response.
      const cause =
        error.cause instanceof Error ? ` (cause: ${error.cause.name}: ${error.cause.message})` : "";
      console.error(`run error: ${error.code}: ${error.message}${cause}`);
    },
    onFinish: (outcome) => {
      console.log(
        `run finished: ${outcome.status}` +
          (outcome.usage !== undefined
            ? ` (input ${String(outcome.usage.inputTokens ?? 0)}, output ${String(outcome.usage.outputTokens ?? 0)})`
            : ""),
      );
    },
  };
}
// #endregion usage-observer
