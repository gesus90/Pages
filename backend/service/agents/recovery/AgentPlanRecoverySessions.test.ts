import { describe, expect, it } from "vitest";

import { compatibleRecoverySessions } from "./AgentPlanRecoverySessions";
import {
  planStep,
  savedPlan,
  stepSnapshot,
} from "./AgentPlanRecoveryTestFixture";

import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "../AgentPlanSnapshot";
import type { ResumePlan } from "./AgentPlanRecoveryPlanning";

function snapshotOf(
  ...steps: readonly AgentPlanStepSnapshot[]
): AgentPlanSnapshot {
  return { plan: savedPlan(), steps };
}

function member(
  id: string,
  overrides: Partial<AgentPlanStepSnapshot> = {},
): AgentPlanStepSnapshot {
  return stepSnapshot({ step: planStep({ id }), ...overrides });
}

function planWith(resumeSessions: Record<string, string>): ResumePlan {
  return {
    reused: [],
    retriedStepIds: ["a"],
    unverifiedStepIds: [],
    resumeSessions,
    canResumeNatively: true,
  };
}

describe("compatibleRecoverySessions", () => {
  it("keeps the session of a step whose route did not change", () => {
    const previous = snapshotOf(member("a"));

    const result = compatibleRecoverySessions(
      planWith({ a: "native-a" }),
      previous,
      snapshotOf(member("a")),
    );

    expect(result.resumeSessions).toEqual({ a: "native-a" });
    expect(result.canResumeNatively).toBe(true);
    expect(result.retriedStepIds).toEqual(["a"]);
  });

  it("drops the session of a step that is new or whose route changed", () => {
    const previous = snapshotOf(
      member("a"),
      member("b", { connectionId: "one" }),
      member("c", { groupId: "g" }),
      member("d", { loopId: "l" }),
    );
    const proposed = snapshotOf(
      member("a", { provider: "claude_code" }),
      member("b", { connectionId: "two" }),
      member("c", { groupId: "other" }),
      member("d", { loopId: "m" }),
      member("e"),
    );

    const result = compatibleRecoverySessions(
      planWith({ a: "1", b: "2", c: "3", d: "4", e: "5" }),
      previous,
      proposed,
    );

    expect(result.resumeSessions).toEqual({});
    expect(result.canResumeNatively).toBe(false);
  });

  it("skips a compatible step that has no session", () => {
    const previous = snapshotOf(member("a"));

    const result = compatibleRecoverySessions(
      planWith({}),
      previous,
      snapshotOf(member("a")),
    );

    expect(result.resumeSessions).toEqual({});
  });

  it("finds a group session and records it for the group as well", () => {
    const grouped = member("a", { groupId: "group" });

    const result = compatibleRecoverySessions(
      planWith({ group: "shared" }),
      snapshotOf(grouped),
      snapshotOf(grouped),
    );

    expect(result.resumeSessions).toEqual({ a: "shared", group: "shared" });
  });

  it("prefers the session recorded for the step itself", () => {
    const grouped = member("a", { groupId: "group" });

    const result = compatibleRecoverySessions(
      planWith({ a: "own", group: "shared" }),
      snapshotOf(grouped),
      snapshotOf(grouped),
    );

    expect(result.resumeSessions).toEqual({ a: "own", group: "own" });
  });
});
