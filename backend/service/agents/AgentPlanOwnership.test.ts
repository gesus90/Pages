import { describe, expect, it } from "vitest";

import {
  planDepartments,
  planOwnership,
  requireOwnerForProjectChange,
  soleDepartment,
} from "./AgentPlanOwnership";

import type { AgentPlanView } from "@/definition/AgentPlan";

function planOf(overrides: Record<string, unknown>): AgentPlanView {
  return {
    ownerId: "owner",
    projectId: "project-1",
    ...overrides,
  } as unknown as AgentPlanView;
}

describe("requireOwnerForProjectChange", () => {
  it("lets the owner move the plan", () => {
    expect(() =>
      requireOwnerForProjectChange("owner", planOf({}), "project-2"),
    ).not.toThrow();
  });

  it("lets an administrator move the plan", () => {
    const previous = planOf({ rights: { isAdministrator: true } });
    expect(() =>
      requireOwnerForProjectChange("other", previous, "project-2"),
    ).not.toThrow();
  });

  it("lets a team member stay in the project", () => {
    expect(() =>
      requireOwnerForProjectChange("other", planOf({}), "project-1"),
    ).not.toThrow();
  });

  it("refuses a move by someone else", () => {
    expect(() =>
      requireOwnerForProjectChange("other", planOf({}), "project-2"),
    ).toThrow(expect.objectContaining({ code: "plan_project_owner_only" }));
  });
});

describe("planDepartments", () => {
  it("joins both relations once", () => {
    expect(
      planDepartments({
        departments: ["a", "b"],
        managedDepartments: ["b", "c"],
      }),
    ).toEqual(["a", "b", "c"]);
  });
});

describe("soleDepartment", () => {
  it("returns the only department", () => {
    expect(soleDepartment(["a"])).toBe("a");
  });

  it("returns null for none or several", () => {
    expect(soleDepartment([])).toBeNull();
    expect(soleDepartment(["a", "b"])).toBeNull();
  });
});

describe("planOwnership", () => {
  it("keeps the facts of a stored plan", async () => {
    const access = { team: async () => ({ departmentId: "x" }) };
    await expect(
      planOwnership(
        access as never,
        "me",
        planOf({ departmentId: "d", teams: [{ kind: "user" }] }),
      ),
    ).resolves.toEqual({
      ownerId: "owner",
      departmentId: "d",
      teams: [{ kind: "user" }],
    });
    await expect(
      planOwnership(access as never, "me", planOf({})),
    ).resolves.toEqual({ ownerId: "owner", departmentId: null, teams: [] });
  });

  it("assigns a new plan to its creator and department", async () => {
    const access = { team: async () => ({ departmentId: "dep" }) };
    const result = await planOwnership(access as never, "me", null);
    expect(result.ownerId).toBe("me");
    expect(result.departmentId).toBe("dep");
    expect(result.teams).toEqual([
      expect.objectContaining({ kind: "department", targetId: "dep" }),
    ]);
  });

  it("gives a creator without department no team", async () => {
    const access = { team: async () => ({ departmentId: null }) };
    await expect(planOwnership(access as never, "me", null)).resolves.toEqual({
      ownerId: "me",
      departmentId: null,
      teams: [],
    });
  });
});
