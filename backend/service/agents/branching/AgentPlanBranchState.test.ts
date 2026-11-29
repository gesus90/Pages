import { describe, expect, it } from "vitest";

import { newPlanBranchingState } from "./AgentPlanBranchState";

describe("newPlanBranchingState", () => {
  it("starts with empty bookkeeping", () => {
    const state = newPlanBranchingState();

    expect(state.pending).toEqual([]);
    expect(state.queued.size).toBe(0);
    expect(state.consumed.size).toBe(0);
    expect(state.prompts.size).toBe(0);
  });

  it("creates independent state for every run", () => {
    const first = newPlanBranchingState();
    first.queued.add("a#1>b");

    expect(newPlanBranchingState().queued.size).toBe(0);
  });
});
