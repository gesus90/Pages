import { describe, expect, it } from "vitest";

import { createNodeRun } from "./AgentPlanNodeRun";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "./AgentPlanSnapshot";
import type { StepRunControl } from "./AgentPlanStepContext";

function snapshotOf(edges: readonly object[] = []): AgentPlanSnapshot {
  return {
    plan: { nodes: [], edges },
    steps: [],
  } as unknown as AgentPlanSnapshot;
}

function stepOf(extra: object = {}): AgentPlanStepSnapshot {
  return { step: { id: "s1" }, ...extra } as unknown as AgentPlanStepSnapshot;
}

function runOf(session?: object): AgentPlanRun {
  return {
    steps: [{ id: "s1", session }, { id: "other" }],
  } as unknown as AgentPlanRun;
}

function controlOf(extra: object = {}): StepRunControl {
  return extra as unknown as StepRunControl;
}

describe("createNodeRun", () => {
  it("starts fresh without a previous record", () => {
    const node = createNodeRun(runOf(), snapshotOf(), stepOf(), controlOf());
    expect(node).toMatchObject({
      record: null,
      retry: null,
      todoReturns: 0,
      event: null,
      receivesEvents: false,
      reportsPassed: false,
      sessionGroup: undefined,
      retryAttemptNumber: 1,
    });
  });

  it("starts fresh when the run has no result of the node yet", () => {
    const run = { steps: [] } as unknown as AgentPlanRun;
    const node = createNodeRun(run, snapshotOf(), stepOf(), controlOf());
    expect(node.record).toBeNull();
  });

  it("keeps the retry and the todo returns of the previous start", () => {
    const previous = { retry: { attempts: [] }, todoReturns: 3 };
    const node = createNodeRun(
      runOf(previous),
      snapshotOf(),
      stepOf(),
      controlOf(),
    );
    expect(node.record).toBe(previous);
    expect(node.retry).toBe(previous.retry);
    expect(node.todoReturns).toBe(3);
  });

  it("defaults the todo returns of a previous record without any", () => {
    const node = createNodeRun(
      runOf({ retry: null }),
      snapshotOf(),
      stepOf(),
      controlOf(),
    );
    expect(node.todoReturns).toBe(0);
    expect(node.record).toBeNull();
  });

  it("drops the retry when an event starts the node", () => {
    const node = createNodeRun(
      runOf({ retry: { attempts: [] }, todoReturns: 2 }),
      snapshotOf(),
      stepOf(),
      controlOf({ event: { id: "e" } }),
    );
    expect(node.retry).toBeNull();
    expect(node.record).toBeNull();
    expect(node.todoReturns).toBe(0);
    expect(node.event).toEqual({ id: "e" });
  });

  it("gives an event receiving agent a session under its own node", () => {
    const node = createNodeRun(
      runOf(),
      snapshotOf([{ to: "s1", from: "a", fromPort: "x", toPort: "event-in" }]),
      stepOf(),
      controlOf(),
    );
    expect(node.receivesEvents).toBe(true);
    expect(node.sessionGroup).toBe("s1");
  });

  it("uses the group of a step inside a group", () => {
    const node = createNodeRun(
      runOf(),
      snapshotOf(),
      stepOf({ groupId: "g1" }),
      controlOf(),
    );
    expect(node.sessionGroup).toBe("g1");
    expect(node.receivesEvents).toBe(false);
  });

  it("derives the loop terms of a step inside a loop", () => {
    const snapshot = {
      plan: {
        nodes: [{ type: "loop", id: "l1", sessionPolicy: "reuse", steps: [] }],
        groups: [],
        edges: [],
      },
      steps: [],
    } as unknown as AgentPlanSnapshot;
    const node = createNodeRun(
      runOf({ loop: { iteration: 1 }, todoReturns: 4 }),
      snapshot,
      stepOf({ loopId: "l1" }),
      controlOf({ iteration: 1 }),
    );
    expect(node.loop).not.toBeUndefined();
  });
});
