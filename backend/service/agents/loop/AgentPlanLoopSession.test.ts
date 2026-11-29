import { describe, expect, it } from "vitest";

import {
  loopSessionTerms,
  planSessionGroup,
  planSessionLink,
  planTurnScope,
} from "./AgentPlanLoopSession";
import { frozenLoop, planNode } from "./AgentPlanLoopTestFixture";

import type { AgentPlanGroupSessionLink } from "@/definition/AgentPlanSession";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "../AgentPlanSnapshot";
import type { LoopSessionTerms } from "./AgentPlanLoopSession";

function stepOf(fields: {
  loopId?: string;
  groupId?: string;
}): AgentPlanStepSnapshot {
  return {
    step: { id: "agent-1" },
    ...fields,
  } as unknown as AgentPlanStepSnapshot;
}

function snapshotOf(
  groups?: readonly { id: string; loops?: readonly { id: string }[] }[],
  policy: "reuse" | "fresh" = "fresh",
): AgentPlanSnapshot {
  return {
    plan: {
      nodes: [
        planNode({ id: "other", type: "agent" }),
        frozenLoop({ sessionPolicy: policy }),
      ],
    },
    groups,
  } as unknown as AgentPlanSnapshot;
}

const reuse: LoopSessionTerms = {
  loopId: "loop-1",
  policy: "reuse",
  iteration: 1,
};
const fresh: LoopSessionTerms = { ...reuse, policy: "fresh", iteration: 2 };

describe("loopSessionTerms", () => {
  it("is null outside loops", () => {
    expect(loopSessionTerms(stepOf({}), snapshotOf(), 1)).toBeNull();
    expect(
      loopSessionTerms(stepOf({ loopId: "loop-1" }), snapshotOf(), undefined),
    ).toBeNull();
    expect(
      loopSessionTerms(stepOf({ loopId: "other" }), snapshotOf(), 1),
    ).toBeNull();
    expect(
      loopSessionTerms(stepOf({ loopId: "gone" }), snapshotOf(), 1),
    ).toBeNull();
  });

  it("takes the policy of the loop", () => {
    expect(
      loopSessionTerms(stepOf({ loopId: "loop-1" }), snapshotOf(), 3),
    ).toEqual({
      loopId: "loop-1",
      policy: "fresh",
      iteration: 3,
    });
  });

  it("lets an owning group of the loop decide a reused session", () => {
    const step = stepOf({ loopId: "loop-1", groupId: "g" });
    expect(
      loopSessionTerms(
        step,
        snapshotOf([{ id: "g", loops: [{ id: "loop-1" }] }]),
        1,
      ),
    ).toEqual({
      loopId: "loop-1",
      policy: "reuse",
      iteration: 1,
      groupId: "g",
    });
    expect(loopSessionTerms(step, snapshotOf([{ id: "g" }]), 1)?.policy).toBe(
      "fresh",
    );
    expect(
      loopSessionTerms(
        step,
        snapshotOf([{ id: "g", loops: [{ id: "else" }] }]),
        1,
      )?.groupId,
    ).toBeUndefined();
  });
});

describe("planSessionGroup", () => {
  it("names a group by itself outside loops or when the group owns the thread", () => {
    expect(planSessionGroup(stepOf({ groupId: "g" }), null)).toBe("g");
    expect(
      planSessionGroup(stepOf({ groupId: "g" }), { ...reuse, groupId: "g" }),
    ).toBe("g");
  });

  it("scopes a group inside a loop by the policy", () => {
    expect(planSessionGroup(stepOf({ groupId: "g" }), reuse)).toBe("loop-1/g");
    expect(planSessionGroup(stepOf({ groupId: "g" }), fresh)).toBe(
      "loop-1/g#2",
    );
  });

  it("names a loop member's own session only when the loop reuses sessions", () => {
    expect(planSessionGroup(stepOf({}), reuse)).toBe("loop-1/agent-1");
    expect(planSessionGroup(stepOf({}), fresh)).toBeUndefined();
    expect(planSessionGroup(stepOf({}), null)).toBeUndefined();
  });
});

describe("planTurnScope", () => {
  it("is empty for a plain node", () => {
    expect(planTurnScope(stepOf({}), null)).toBe("");
  });

  it("carries the group scope alone or with the loop scope", () => {
    expect(planTurnScope(stepOf({ groupId: "g" }), null)).toContain(
      "new step in a sequential group",
    );
    const both = planTurnScope(stepOf({ groupId: "g" }), reuse);
    expect(both).toContain("sequential group");
    expect(both).toContain("iteration 1 of a loop");
  });

  it("tells a loop member how its session is kept", () => {
    expect(planTurnScope(stepOf({}), fresh)).toContain("new session");
    expect(planTurnScope(stepOf({}), reuse)).toContain("stays open");
    expect(planTurnScope(stepOf({}), { ...reuse, iteration: 2 })).toContain(
      "continues from the earlier",
    );
  });
});

describe("planSessionLink", () => {
  const shared: AgentPlanGroupSessionLink = {
    groupId: "g",
    adapter: "codex",
    role: "created",
    creatorStepId: "agent-1",
    turn: 3,
    acpSessionId: "acp",
    nativeSessionId: null,
  } as unknown as AgentPlanGroupSessionLink;

  it("links a group member through its group", () => {
    expect(
      planSessionLink({ step: { groupId: "g" }, loop: null }, shared),
    ).toEqual({ group: shared });
  });

  it("adds the loop link of a group the loop owns", () => {
    const link = planSessionLink(
      { step: { groupId: "g" }, loop: { ...reuse, groupId: "g" } },
      shared,
    );
    expect(link.loop).toMatchObject({
      loopId: "loop-1",
      role: "created",
      turn: 3,
      acpSessionId: "acp",
    });
    expect(link.group).toBe(shared);
  });

  it("links a loop member through its loop, with defaults for a fresh session", () => {
    expect(planSessionLink({ step: {}, loop: reuse }, null).loop).toEqual({
      loopId: "loop-1",
      iteration: 1,
      policy: "reuse",
      role: "fresh",
      turn: 1,
      acpSessionId: null,
      nativeSessionId: null,
    });
  });

  it("links a node outside groups and loops to nothing", () => {
    expect(planSessionLink({ step: {}, loop: null }, null)).toEqual({});
    expect(
      planSessionLink({ step: { groupId: "g" }, loop: null }, null),
    ).toEqual({});
  });
});
