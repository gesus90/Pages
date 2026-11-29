import { describe, expect, it } from "vitest";

import {
  bindPlanBranchState,
  readPlanBranchState,
  serializePlanBranchState,
  storedPlanBranchState,
} from "./AgentPlanBranchPersistence";
import { newPlanBranchingState } from "./AgentPlanBranchState";

import type { ActivePlanRun } from "../AgentPlanRunState";

function activeRun(
  branching?: ReturnType<typeof newPlanBranchingState>,
): ActivePlanRun {
  return { view: {}, branching } as unknown as ActivePlanRun;
}

describe("serializePlanBranchState", () => {
  it("returns null without state", () => {
    expect(serializePlanBranchState(undefined)).toBeNull();
  });

  it("copies the collections into JSON-safe values", () => {
    const state = newPlanBranchingState();
    state.queued.add("a#1>b");
    state.consumed.set("d", "a#1");
    state.prompts.set("b", "news");

    expect(serializePlanBranchState(state)).toEqual({
      pending: [],
      queued: ["a#1>b"],
      consumed: [["d", "a#1"]],
      prompts: [["b", "news"]],
    });
  });
});

describe("storedPlanBranchState", () => {
  it("reads the private state of a bound view", () => {
    const state = newPlanBranchingState();
    state.queued.add("k");
    const active = activeRun(state);
    bindPlanBranchState(active);

    expect(storedPlanBranchState(active.view as never)).toMatchObject({
      queued: ["k"],
    });
  });

  it("follows later changes of the engine state", () => {
    const active = activeRun();
    bindPlanBranchState(active);
    expect(storedPlanBranchState(active.view as never)).toBeNull();

    active.branching = newPlanBranchingState();
    expect(storedPlanBranchState(active.view as never)).not.toBeNull();
  });

  it("returns null for a view that was never bound", () => {
    expect(
      storedPlanBranchState(
        {} as unknown as Parameters<typeof storedPlanBranchState>[0],
      ),
    ).toBeNull();
  });
});

describe("readPlanBranchState", () => {
  it("restores sets and maps", () => {
    const state = readPlanBranchState({
      pending: [
        { targetId: "t", sourceId: "s", sourceActivation: 2, prompt: "p" },
      ],
      queued: ["q"],
      consumed: [["d", "s#1"]],
      prompts: [["t", "p"]],
    });

    expect(state.pending).toHaveLength(1);
    expect(state.queued.has("q")).toBe(true);
    expect(state.consumed.get("d")).toBe("s#1");
    expect(state.prompts.get("t")).toBe("p");
  });

  it("rejects malformed input", () => {
    expect(() => readPlanBranchState({ pending: "no" })).toThrow();
  });
});
