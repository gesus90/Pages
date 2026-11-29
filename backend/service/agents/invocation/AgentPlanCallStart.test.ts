import { describe, expect, it } from "vitest";

import { isCallStart } from "./AgentPlanCallStart";

const invocation = stub<never>({ invocation: {} });

describe("isCallStart", () => {
  it("is the fresh start of a call", () => {
    expect(isCallStart({ origin: undefined }, invocation)).toBe(true);
  });

  it("is not a start without a call", () => {
    expect(isCallStart({ origin: undefined }, stub<never>({}))).toBe(false);
  });

  it("is not a start for a run with an origin", () => {
    expect(
      isCallStart({ origin: stub<never>({ kind: "resume" }) }, invocation),
    ).toBe(false);
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
