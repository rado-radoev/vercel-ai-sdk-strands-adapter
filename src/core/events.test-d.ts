import { describe, expectTypeOf, it } from "vitest";
import type {
  CanonicalEvent,
  CanonicalEventOf,
  CanonicalEventType,
  TextDeltaEvent,
} from "./events.js";
import type { JsonValue } from "./messages.js";

describe("canonical event types", () => {
  it("CanonicalEventOf narrows by type tag", () => {
    expectTypeOf<CanonicalEventOf<"text-delta">>().toEqualTypeOf<TextDeltaEvent>();
    expectTypeOf<CanonicalEventType>().toExtend<string>();
  });

  it("switch narrowing gives variant fields", () => {
    const check = (event: CanonicalEvent): string => {
      if (event.type === "text-delta") {
        expectTypeOf(event.delta).toEqualTypeOf<string>();
        return event.delta;
      }
      if (event.type === "tool-input-available") {
        expectTypeOf(event.input).toEqualTypeOf<JsonValue>();
        return event.toolName;
      }
      return event.type;
    };
    expectTypeOf(check).toBeFunction();
  });

  it("events are readonly", () => {
    expectTypeOf<TextDeltaEvent["delta"]>().toEqualTypeOf<string>();
    const mutate = (event: TextDeltaEvent): void => {
      // @ts-expect-error delta is readonly
      event.delta = "nope";
    };
    expectTypeOf(mutate).toBeFunction();
  });
});
