import { describe, expect, it } from "vitest";

import { portText } from "./AgentPlanPortText";

const binding = stub<never>({ kind: "port", nodeId: "j", port: "out" });

function run(step: object | null): never {
  return stub<never>({ steps: step ? [{ id: "j", ...step }] : [] });
}

describe("portText", () => {
  it("passes text on", () => {
    expect(
      portText(
        run({
          status: "succeeded",
          jumpOutputs: { out: { type: "text", text: "hi" } },
        }),
        binding,
      ),
    ).toBe("hi");
  });

  it("writes a number out", () => {
    expect(
      portText(
        run({
          status: "succeeded",
          jumpOutputs: { out: { type: "number", number: 4 } },
        }),
        binding,
      ),
    ).toBe("4");
  });

  it.each([
    [
      "a reference",
      {
        status: "succeeded",
        jumpOutputs: { out: { type: "ticket", ticketId: "t" } },
      },
    ],
    ["a missing port", { status: "succeeded", jumpOutputs: {} }],
    ["missing outputs", { status: "succeeded" }],
    [
      "a step that did not succeed",
      { status: "failed", jumpOutputs: { out: { type: "text", text: "x" } } },
    ],
    ["no step", null],
  ])("gives nothing for %s", (label, step) => {
    expect(portText(run(step), binding)).toBe("");
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
