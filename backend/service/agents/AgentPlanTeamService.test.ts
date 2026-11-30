import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import {
  AGENT_PLAN_TEAM_LIMIT,
  normalizePlanTeams,
} from "@/definition/AgentPlanTeam";

import { localPlanScripts } from "./AgentPlanScriptApproval";
import { AgentPlanTeamService } from "./AgentPlanTeamService";

import type { Mock } from "vitest";
import type { AgentPlanView } from "@/definition/AgentPlan";
import type * as TeamModule from "@/definition/AgentPlanTeam";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/definition/AgentPlanTeam", async (importOriginal) => ({
  ...(await importOriginal<typeof TeamModule>()),
  normalizePlanTeams: vi.fn((teams: unknown[]) => [...teams].reverse()),
}));
vi.mock("./AgentPlanScriptApproval", () => ({
  localPlanScripts: vi.fn(() => []),
}));

function planOf(rights: object = {}, overrides: object = {}): AgentPlanView {
  return {
    id: "plan",
    name: "Plan",
    revision: 3,
    ownerId: "owner",
    projectId: "project",
    rights,
    ...overrides,
  } as unknown as AgentPlanView;
}

interface Fixture {
  readonly service: AgentPlanTeamService;
  readonly access: Record<string, Mock>;
  readonly accessChanges: Record<string, Mock>;
  readonly audit: Record<string, Mock>;
  readonly starters: Record<string, Mock>;
}

function fixture(plan = planOf(), withOptional = true): Fixture {
  const access = {
    require: vi.fn(async () => plan),
    validateTeams: vi.fn(async () => {}),
    team: vi.fn(async () => ({})),
  };
  const accessChanges = {
    change: vi.fn(async () => 4),
    approveScripts: vi.fn(),
    record: vi.fn(async () => {}),
  };
  const audit = { list: vi.fn(async () => []) };
  const starters = { displayName: vi.fn(async () => "Name") };
  const service = new AgentPlanTeamService({
    access: access as never,
    ...(withOptional
      ? {
          accessChanges: accessChanges,
          audit: audit,
          starters: starters,
        }
      : {}),
  });
  return { service, access, accessChanges, audit, starters };
}

const team = double({ kind: "group", id: "g" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentPlanTeamService change", () => {
  it("writes normalized teams and an owner", async () => {
    const { service, accessChanges, access } = fixture(
      planOf({ canManageTeams: true, canChangeOwner: true }),
    );
    const journal = vi.fn();

    const revision = await service.change("user", "plan", {
      revision: 3,
      teams: [team, "b" as never],
      ownerId: "new",
      journal,
    });

    expect(revision).toBe(4);
    expect(access.validateTeams).toHaveBeenCalledWith([team, "b"], "project");
    expect(access.team).toHaveBeenCalledWith("new", null);
    expect(accessChanges.change).toHaveBeenCalledWith({
      planId: "plan",
      revision: 3,
      actorId: "user",
      teams: ["b", team],
      ownerId: "new",
      journal,
    });
  });

  it("writes a change without teams or owner", async () => {
    const { service, accessChanges } = fixture();

    await service.change("user", "plan", { revision: 3 });

    expect(accessChanges.change).toHaveBeenCalledWith({
      planId: "plan",
      revision: 3,
      actorId: "user",
      journal: undefined,
    });
  });

  it("refuses a stale revision and a service without a writer", async () => {
    await expect(
      fixture().service.change("user", "plan", { revision: 2 }),
    ).rejects.toEqual(new AgentError("plan_conflict"));
    await expect(
      fixture(planOf(), false).service.change("user", "plan", { revision: 3 }),
    ).rejects.toEqual(new AgentError("plan_invalid"));
  });
});

describe("AgentPlanTeamService validateChange", () => {
  it("refuses teams without the right to manage them", async () => {
    const { service } = fixture();

    await expect(
      service.validateChange(planOf({}), { revision: 3, teams: [team] }),
    ).rejects.toEqual(new AgentError("plan_team_forbidden"));
    await expect(
      service.validateChange(planOf(), { revision: 3, teams: [team] }),
    ).rejects.toEqual(new AgentError("plan_team_forbidden"));
  });

  it("refuses too many teams", async () => {
    const teams = Array.from({ length: AGENT_PLAN_TEAM_LIMIT + 1 }, () => team);

    await expect(
      fixture().service.validateChange(planOf({ canManageTeams: true }), {
        revision: 3,
        teams,
      }),
    ).rejects.toEqual(new AgentError("plan_invalid"));
  });

  it("returns the request unchanged without teams", async () => {
    const request = { revision: 3 };

    expect(await fixture().service.validateChange(planOf(), request)).toEqual(
      request,
    );
    expect(normalizePlanTeams).not.toHaveBeenCalled();
  });

  it("checks the owner", async () => {
    const { service, access } = fixture();
    const rights = planOf({ canChangeOwner: true });

    await expect(
      service.validateChange(planOf({}), { revision: 3, ownerId: "x" }),
    ).rejects.toEqual(new AgentError("plan_owner_forbidden"));
    await expect(
      service.validateChange(planOf(), { revision: 3, ownerId: "x" }),
    ).rejects.toEqual(new AgentError("plan_owner_forbidden"));
    await service.validateChange(rights, { revision: 3, ownerId: "owner" });
    expect(access.team).not.toHaveBeenCalled();
  });

  it("maps an unusable owner and passes other errors on", async () => {
    const { service, access } = fixture();
    const rights = planOf({ canChangeOwner: true });
    access.team.mockRejectedValueOnce(new AgentError("forbidden"));

    await expect(
      service.validateChange(rights, { revision: 3, ownerId: "x" }),
    ).rejects.toEqual(new AgentError("plan_owner_invalid"));
    access.team.mockRejectedValueOnce(new Error("db"));
    await expect(
      service.validateChange(rights, { revision: 3, ownerId: "x" }),
    ).rejects.toThrow("db");
  });
});

describe("AgentPlanTeamService scripts and history", () => {
  it("accepts a legacy approval only from an administrator", async () => {
    await expect(
      fixture(planOf({ isAdministrator: true })).service.approveScripts(
        "u",
        "plan",
        3,
      ),
    ).resolves.toEqual([]);
    await expect(
      fixture(planOf({})).service.approveScripts("u", "plan", 3),
    ).rejects.toEqual(new AgentError("plan_script_approval_forbidden"));
    await expect(
      fixture(planOf()).service.approveScripts("u", "plan", 3),
    ).rejects.toEqual(new AgentError("plan_script_approval_forbidden"));
    await expect(
      fixture(planOf({ isAdministrator: true })).service.approveScripts(
        "u",
        "plan",
        2,
      ),
    ).rejects.toEqual(new AgentError("plan_conflict"));
  });

  it("reports whether a plan has scripts", async () => {
    const { service } = fixture();
    vi.mocked(localPlanScripts).mockReturnValueOnce([{}] as never);

    expect(await service.scriptApproval(double({}))).toEqual({
      hasScripts: true,
      unapprovedStepIds: [],
    });
    expect((await service.scriptApproval(double({}))).hasScripts).toBe(false);
  });

  it("names the actors of the history once", async () => {
    const { service, audit, starters } = fixture();
    audit.list.mockResolvedValue([
      { actorId: "a" },
      { actorId: "a" },
      { actorId: "b" },
    ] as never);
    starters.displayName.mockImplementation(async (id: string) =>
      id === "a" ? "Alice" : (null as never),
    );

    expect(await service.history("u", "plan")).toEqual([
      { actorId: "a", actorName: "Alice" },
      { actorId: "a", actorName: "Alice" },
      { actorId: "b", actorName: "b" },
    ]);
    expect(starters.displayName).toHaveBeenCalledTimes(2);
  });

  it("reads an empty history without audit and starters", async () => {
    expect(await fixture(planOf(), false).service.history("u", "plan")).toEqual(
      [],
    );
    const { service, audit } = fixture(planOf(), false);
    expect(await service.history("u", "plan")).toEqual([]);
    expect(audit.list).not.toHaveBeenCalled();
  });

  it("falls back to the actor ID without a directory", async () => {
    const service = new AgentPlanTeamService({
      access: double({ require: vi.fn() }),
      audit: double({ list: vi.fn(async () => [{ actorId: "a" }]) }),
    });

    expect(await service.history("u", "plan")).toEqual([
      { actorId: "a", actorName: "a" },
    ]);
  });
});

describe("AgentPlanTeamService records", () => {
  it("records only actions of an administrator on a plan of somebody else", async () => {
    const { service, accessChanges } = fixture();
    const plan = planOf({ isAdminAccess: true });

    await service.recordAdminAction("u", planOf({}), "admin_saved");
    await service.recordAdminAction("u", planOf(), "admin_saved");
    expect(accessChanges.record).not.toHaveBeenCalled();

    await service.recordAdminAction("u", plan, "admin_saved", { extra: 1 });
    expect(accessChanges.record).toHaveBeenCalledWith({
      planId: "plan",
      actorId: "u",
      action: "admin_saved",
      revision: 3,
      details: { planName: "Plan", extra: 1 },
    });
    await service.recordAdminAction("u", plan, "admin_saved");
    expect(accessChanges.record).toHaveBeenCalledTimes(2);
  });

  it("works without a recorder", async () => {
    await expect(
      fixture(planOf(), false).service.recordAdminAction(
        "u",
        planOf({ isAdminAccess: true }),
        "admin_saved",
      ),
    ).resolves.toBeUndefined();
  });

  it("records a run action with the run", async () => {
    const { service, accessChanges, access } = fixture(
      planOf({ isAdminAccess: true }),
    );

    await service.recordRunAction(
      "u",
      { id: "run", planId: "plan" },
      "admin_started",
      {
        command: "x",
      },
    );
    await service.recordRunAction(
      "u",
      { id: "run", planId: "plan" },
      "admin_run_controlled",
    );

    expect(access.require).toHaveBeenCalledWith("u", "plan");
    expect(accessChanges.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "admin_started",
        details: { planName: "Plan", runId: "run", command: "x" },
      }),
    );
  });

  it("skips a run action without a recorder", async () => {
    const { service, access } = fixture(planOf(), false);

    await service.recordRunAction(
      "u",
      { id: "run", planId: "plan" },
      "admin_started",
    );

    expect(access.require).not.toHaveBeenCalled();
  });
});
