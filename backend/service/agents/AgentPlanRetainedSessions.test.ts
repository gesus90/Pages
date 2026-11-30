import { describe, expect, it } from "vitest";

import { retainPlanSession } from "./AgentPlanRetainedSessions";

import type { PlanSessionTurn } from "@/backend/agents/AgentPlanExecution";
import type { NodeRun } from "./AgentPlanStepContext";

interface NodeOptions {
  readonly id?: string;
  readonly groups?: object[];
  readonly groupId?: string;
  readonly policy?: string;
  readonly receivesEvents?: boolean;
  readonly aborted?: boolean;
  readonly succeeded?: string[];
  readonly sessionGroup?: string;
}

function nodeOf(options: NodeOptions = {}): NodeRun {
  const id = options.id ?? "s1";
  return {
    run: {
      id: "run",
      steps: (options.succeeded ?? []).map((done) => ({
        id: done,
        status: "succeeded",
      })),
    },
    step: { step: { id }, groupId: options.groupId },
    snapshot: { groups: options.groups },
    control: { signal: { aborted: options.aborted ?? false } },
    loop: options.policy ? { policy: options.policy } : undefined,
    receivesEvents: options.receivesEvents ?? false,
    sessionGroup: options.sessionGroup,
  } as unknown as NodeRun;
}

const okTurn = {
  failure: null,
  errorCode: null,
  permissionDenials: 0,
} as unknown as PlanSessionTurn;

describe("retainPlanSession", () => {
  it("does not retain a failed turn or an aborted node", () => {
    const failed = {
      ...okTurn,
      failure: "timeout",
    } as unknown as PlanSessionTurn;
    expect(retainPlanSession(nodeOf(), failed, new Map())).toBe(false);
    expect(
      retainPlanSession(nodeOf({ aborted: true }), okTurn, new Map()),
    ).toBe(false);
  });

  it("does not retain a node outside group, loop and events", () => {
    expect(retainPlanSession(nodeOf(), okTurn, new Map())).toBe(false);
  });

  it("retains until every member of the group has succeeded", () => {
    const groups = [{ id: "g", steps: [{ id: "s1" }, { id: "s2" }] }];
    const retained = new Map();
    const first = nodeOf({ groups, groupId: "g" });
    expect(retainPlanSession(first, okTurn, retained)).toBe(true);
    expect(retained.get("run/g")).toEqual([first]);
    const last = nodeOf({ id: "s2", groups, groupId: "g" });
    expect(retainPlanSession(last, okTurn, retained)).toBe(false);
    const done = nodeOf({ id: "s2", groups, groupId: "g", succeeded: ["s1"] });
    expect(retainPlanSession(done, okTurn, new Map())).toBe(false);
  });

  it("keeps a group with loops and a reusing loop", () => {
    const groups = [{ id: "g", steps: [{ id: "s1" }], loops: [{}] }];
    expect(
      retainPlanSession(nodeOf({ groups, groupId: "g" }), okTurn, new Map()),
    ).toBe(true);
    const plain = [{ id: "g", steps: [{ id: "s1" }] }];
    expect(
      retainPlanSession(
        nodeOf({ groups: plain, groupId: "g", policy: "reuse" }),
        okTurn,
        new Map(),
      ),
    ).toBe(true);
  });

  it("replaces the older start of the same event agent", () => {
    const retained = new Map();
    const older = nodeOf({ receivesEvents: true, sessionGroup: "own" });
    const other = nodeOf({
      id: "s9",
      receivesEvents: true,
      sessionGroup: "own",
    });
    const newer = nodeOf({ receivesEvents: true, sessionGroup: "own" });
    retainPlanSession(older, okTurn, retained);
    retainPlanSession(other, okTurn, retained);
    expect(retainPlanSession(newer, okTurn, retained)).toBe(true);
    expect(retained.get("run/own")).toEqual([other, newer]);
  });
});
