import { describe, expect, it } from "vitest";

import { planStepDirectory, readPlanSnapshot } from "./AgentPlanSnapshot";

describe("planStepDirectory", () => {
  const directory = { id: "directory" };
  const workspace = { id: "workspace" };

  it("prefers the explicit directory parameter", () => {
    const step = {
      provider: "claude_code",
      prepared: { directory, workspace },
    };
    expect(planStepDirectory(step as never)).toBe(directory);
  });

  it("uses the plan workspace for an ACP agent without a directory", () => {
    const step = {
      provider: "claude_code",
      prepared: { directory: null, workspace },
    };
    expect(planStepDirectory(step as never)).toBe(workspace);
  });

  it("has no directory for another provider without a parameter", () => {
    const step = {
      provider: "openai",
      prepared: { directory: null, workspace },
    };
    expect(planStepDirectory(step as never)).toBeNull();
  });
});

describe("readPlanSnapshot", () => {
  it("returns a complete snapshot", () => {
    const snapshot = { plan: { id: "p", nodes: [], edges: [] }, steps: [] };
    expect(readPlanSnapshot(snapshot)).toBe(snapshot);
  });

  it.each([
    null,
    { plan: { nodes: [], edges: [] }, steps: [] },
    { plan: { id: "p", edges: [] }, steps: [] },
    { plan: { id: "p", nodes: [] }, steps: [] },
    { plan: { id: "p", nodes: [], edges: [] } },
  ])("refuses a damaged snapshot %j", (input) => {
    expect(() => readPlanSnapshot(input)).toThrow(
      expect.objectContaining({ code: "checkpoint_invalid" }),
    );
  });
});
