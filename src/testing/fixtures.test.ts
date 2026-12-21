import { describe, expect, it } from "vitest";

import { AdapterInputError } from "../core/errors.js";
import { canonicalTextRun } from "./canonical-events.js";
import {
  parseCanonicalEventsFixture,
  parseJsonFixture,
  parseStrandsEventsFixture,
} from "./fixtures.js";
import { strandsScenarioEvents } from "./scenarios.js";

describe("parseCanonicalEventsFixture", () => {
  it("accepts a serialized canonical run", () => {
    const events = canonicalTextRun(["hi"]);
    const parsed: unknown = JSON.parse(JSON.stringify(events));
    expect(parseCanonicalEventsFixture(parsed)).toEqual(events);
  });

  it("rejects non-arrays", () => {
    expect(() => parseCanonicalEventsFixture({})).toThrow(AdapterInputError);
  });

  it("names the first invalid index", () => {
    const events: unknown[] = [...canonicalTextRun(["hi"])];
    events[2] = { type: "text-start" };
    expect(() => parseCanonicalEventsFixture(events)).toThrow(/entry 2/);
  });
});

describe("parseStrandsEventsFixture", () => {
  it("accepts scenario wire events", () => {
    const events = strandsScenarioEvents("tool");
    expect(parseStrandsEventsFixture(JSON.parse(JSON.stringify(events)))).toEqual(events);
  });

  it("rejects entries without a type discriminator", () => {
    expect(() => parseStrandsEventsFixture([{ type: "ok" }, { nope: true }])).toThrow(/entry 1/);
    expect(() => parseStrandsEventsFixture("nope")).toThrow(AdapterInputError);
  });
});

describe("parseJsonFixture", () => {
  it("parses valid JSON", () => {
    expect(parseJsonFixture('{"a":1}', "sample")).toEqual({ a: 1 });
  });

  it("wraps syntax errors with the fixture name", () => {
    expect(() => parseJsonFixture("{nope", "broken-fixture")).toThrow(/broken-fixture/);
    expect(() => parseJsonFixture("{nope")).toThrow(AdapterInputError);
  });
});
