// #region citation-transform
import { mapEvents } from "strands-ai-sdk-adapter/core";
import type { CanonicalEventTransformFactory, DataEvent } from "strands-ai-sdk-adapter/core";

/**
 * Turns canonical `source` events into numbered `data` events named
 * "citation". On the AI SDK side these arrive as `data-citation`
 * parts your UI can render as footnote-style references:
 * `[1] Title — url`. Numbering is per run, in arrival order, and
 * duplicate source ids keep their first number.
 *
 * The factory form (`{ create }`) is load-bearing: the numbering
 * map is created inside `create()`, which the pipeline resolves
 * once per run. A plain transform closing over a shared map would
 * leak numbering across runs — run 2 would continue run 1's count.
 */
export function citationTransform(): CanonicalEventTransformFactory {
  return {
    create: () => {
      const numbers = new Map<string, number>();
      return mapEvents((event) => {
        if (event.type !== "source") {
          return event;
        }
        let number = numbers.get(event.sourceId);
        if (number === undefined) {
          number = numbers.size + 1;
          numbers.set(event.sourceId, number);
        }
        const source = event.source;
        const citation: DataEvent = {
          runId: event.runId,
          sequence: event.sequence,
          type: "data",
          name: "citation",
          id: event.sourceId,
          data: {
            number,
            sourceId: event.sourceId,
            kind: source.kind,
            title: source.title ?? null,
            url: source.url ?? null,
          },
        };
        return citation;
      });
    },
  };
}
// #endregion citation-transform
