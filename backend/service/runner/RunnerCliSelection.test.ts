import { describe, expect, it } from "vitest";

import { requireCliSelection } from "@/scripts/runner/cli-catalog.mjs";

const INVENTORY = {
  tool: "claude",
  authentication: "authenticated",
  models: [{ id: "known", name: "Known", reasoningEfforts: ["high"] }],
  catalogRevision: "current",
};

function command(
  program: Partial<{
    model: string;
    reasoningEffort: string;
    access: string;
    catalogRevision: string;
  }>,
): Parameters<typeof requireCliSelection>[0] {
  const { catalogRevision = "current", ...selection } = program;
  return {
    workspace: "/workspace",
    program: {
      model: "known",
      reasoningEffort: "high",
      access: "yolo",
      ...selection,
      route: { tool: "claude", catalogRevision },
    },
  };
}

describe("runner CLI selection", () => {
  it("accepts a selection the current catalog offers", () => {
    expect(() => requireCliSelection(command({}), INVENTORY)).not.toThrow();
  });

  it.each([
    ["plan_model_unavailable", { model: "unknown" }],
    ["plan_reasoning_unsupported", { reasoningEffort: "max" }],
    ["plan_context_changed", { catalogRevision: "older" }],
    ["plan_context_changed", { access: "unknown" }],
  ])("reports %s without a process failure", (failureCode, program) => {
    expect(() => requireCliSelection(command(program), INVENTORY)).toThrow(
      expect.objectContaining({ failureCode, reason: null }),
    );
  });
});
