import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";
import { emptyAgentPlan } from "@/definition/AgentPlan";
import { ADMINISTRATION_ROLE_ID } from "@/definition/Authorization";

import { AgentPlanAccess } from "./AgentPlanAccess";

import type { AgentPlan } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

const plan: AgentPlan = {
  ...emptyAgentPlan(),
  id: "plan-1",
  ownerId: "owner",
  workspaceId: "workspace-1",
  projectId: "project-1",
  departmentId: "department-1",
  revision: 1,
};

const workspace = {
  id: "workspace-1",
  projectId: "project-1",
  projectName: "Project",
  github: null,
};

const rights = {
  canRead: true,
  canEdit: true,
  canRun: true,
  canChangeOwner: false,
  canDelete: false,
  isAdministrator: false,
  isAdminAccess: false,
};

function viewerOf(userId: string, role: object | null = null): object {
  return {
    actor: {
      userId,
      mode: "user",
      role,
      isActive: true,
      departments: ["department-1"],
    },
    groupIds: [],
  };
}

interface Fixture {
  readonly access: AgentPlanAccess;
  readonly plans: Record<string, ReturnType<typeof vi.fn>>;
  readonly workspaces: Record<string, ReturnType<typeof vi.fn>>;
  readonly sharing: Record<string, ReturnType<typeof vi.fn>>;
  readonly catalog: Record<string, ReturnType<typeof vi.fn>>;
}

function fixture(
  options: {
    readonly withCatalog?: boolean;
    readonly isProjectManager?: (
      project: string,
      user: string,
    ) => Promise<boolean>;
    readonly viewer?: object;
  } = {},
): Fixture {
  const { withCatalog = true, viewer = viewerOf("user-1") } = options;
  const plans = {
    list: vi.fn(async () => [plan]),
    listings: vi.fn(async () => [plan]),
    find: vi.fn(async () => plan),
  };
  const workspaces: Record<string, ReturnType<typeof vi.fn>> = {
    choices: vi.fn(async () => [workspace]),
    requireProjectAccess: vi.fn(async () => {}),
  };
  workspaces.forChannel = vi.fn(() => workspaces);
  const sharing: Record<string, ReturnType<typeof vi.fn>> = {
    viewer: vi.fn(async () => viewer),
    rights: vi.fn(() => rights),
    isTeamMember: vi.fn(() => false),
    canRead: vi.fn(() => true),
    isAdministrator: vi.fn(() => false),
    validateTeams: vi.fn(async () => {}),
    teamDepartment: vi.fn(() => "department-1"),
    directory: vi.fn(async () => ({ users: [] })),
    validate: vi.fn(async () => {}),
  };
  sharing.forChannel = vi.fn(() => sharing);
  const catalog: Record<string, ReturnType<typeof vi.fn>> = {
    choices: vi.fn(async () => [workspace]),
    registeredIds: vi.fn(async () => new Set(["workspace-1"])),
    projects: vi.fn(
      async () =>
        new Map([["project-1", { projectName: "Gone", github: null }]]),
    ),
  };
  catalog.forChannel = vi.fn(() => catalog);
  const access = new AgentPlanAccess(
    plans as never,
    workspaces as never,
    sharing as never,
    {
      catalog: withCatalog ? (catalog as never) : undefined,
      isProjectManager: options.isProjectManager,
    },
  );
  return { access, plans, workspaces, sharing, catalog };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentPlanAccess lists", () => {
  it("lists a plan with its project and default teams", async () => {
    const { access } = fixture();
    await expect(access.list("user-1")).resolves.toMatchObject([
      {
        id: "plan-1",
        teams: [],
        projectName: "Project",
        canEdit: true,
        rights: { canManageTeams: false },
      },
    ]);
  });

  it("marks a plan whose workspace is gone and reads the orphans once", async () => {
    const { access, plans, catalog } = fixture();
    const orphan = { ...plan, workspaceId: "gone", teams: [] };
    plans.list.mockResolvedValue([orphan, { ...orphan, id: "plan-2" }]);
    const views = await access.list("user-1");
    expect(views).toHaveLength(2);
    expect(views[0]).toMatchObject({
      isWorkspaceMissing: true,
      projectName: "Gone",
    });
    expect(catalog.registeredIds).toHaveBeenCalledTimes(1);
  });

  it("hides plans that cannot be read or have no known project", async () => {
    const { access, plans, sharing, catalog } = fixture();
    sharing.rights.mockReturnValueOnce({ ...rights, canRead: false });
    const orphan = { ...plan, workspaceId: "gone" };
    plans.list.mockResolvedValue([plan, orphan]);
    catalog.projects.mockResolvedValue(new Map());
    await expect(access.list("user-1")).resolves.toEqual([]);
    plans.list.mockResolvedValue([orphan]);
    catalog.projects.mockResolvedValue(undefined);
    await expect(access.list("user-1")).resolves.toEqual([]);
    catalog.projects.mockResolvedValue(
      new Map([["project-1", { projectName: "Gone", github: null }]]),
    );
    catalog.registeredIds.mockResolvedValue(undefined);
    await expect(access.list("user-1")).resolves.toEqual([]);
  });

  it("hides an orphan without a catalog", async () => {
    const { access, plans } = fixture({ withCatalog: false });
    plans.list.mockResolvedValue([{ ...plan, workspaceId: "gone" }]);
    await expect(access.list("user-1")).resolves.toEqual([]);
  });

  it("summarizes the plans with every optional marker", async () => {
    const { access, plans, sharing } = fixture();
    sharing.rights.mockReturnValue({ ...rights, isAdminAccess: true });
    sharing.isTeamMember.mockReturnValue(true);
    plans.listings.mockResolvedValue([
      {
        ...plan,
        oneShot: true,
        scheduledDeletionAt: "2026-02-01T00:00:00Z",
        teams: [],
      },
      { ...plan, id: "plan-2", workspaceId: "gone" },
      { ...plan, id: "plan-3", scheduledDeletionAt: null },
    ]);
    const summaries = await access.summaries("user-1");
    expect(summaries[0]).toMatchObject({
      id: "plan-1",
      oneShot: true,
      scheduledDeletionAt: "2026-02-01T00:00:00Z",
      isAdminAccess: true,
      isTeamMember: true,
      teams: [],
    });
    expect(summaries[0]).not.toHaveProperty("isWorkspaceMissing");
    expect(summaries[1]).toMatchObject({ isWorkspaceMissing: true });
    expect(summaries[2]).not.toHaveProperty("oneShot");
    expect(summaries[2]).not.toHaveProperty("scheduledDeletionAt");
  });

  it("leaves unreadable listings out of the summaries", async () => {
    const { access, sharing } = fixture();
    sharing.rights.mockReturnValue({ ...rights, canRead: false });
    await expect(access.summaries("user-1")).resolves.toEqual([]);
  });

  it("serves the summaries without markers for a plain plan", async () => {
    const { access } = fixture({ withCatalog: false });
    const [summary] = await access.summaries("user-1");
    expect(summary).not.toHaveProperty("isAdminAccess");
    expect(summary).not.toHaveProperty("isTeamMember");
  });
});

describe("AgentPlanAccess.require", () => {
  it("returns a readable plan", async () => {
    const { access } = fixture();
    await expect(access.require("user-1", "plan-1")).resolves.toMatchObject({
      id: "plan-1",
    });
  });

  it("lets a project manager manage the teams", async () => {
    const isProjectManager = vi.fn(async () => true);
    const { access } = fixture({ isProjectManager });
    await expect(access.require("user-1", "plan-1")).resolves.toMatchObject({
      rights: { canManageTeams: true },
    });
    expect(isProjectManager).toHaveBeenCalledWith("project-1", "user-1");
  });

  it("does not ask for the project manager of the owner or an administrator", async () => {
    const isProjectManager = vi.fn(async () => true);
    const { access, sharing } = fixture({
      isProjectManager,
      viewer: viewerOf("owner"),
    });
    await expect(access.require("owner", "plan-1")).resolves.toMatchObject({
      rights: { canManageTeams: true },
    });
    sharing.rights.mockReturnValue({ ...rights, isAdministrator: true });
    await access.require("user-1", "plan-1");
    expect(isProjectManager).not.toHaveBeenCalled();
  });

  it("keeps the teams closed to a reader who is no manager", async () => {
    const { access } = fixture({ isProjectManager: async () => false });
    await expect(access.require("user-1", "plan-1")).resolves.toMatchObject({
      rights: { canManageTeams: false },
    });
  });

  it.each([
    ["a missing plan", "plan_missing"],
    ["a plan that is not shared", "sharing_denied"],
    ["a plan outside the workspaces", "workspace_or_project_denied"],
  ])("refuses %s", async (label, reason) => {
    const { access, plans, sharing, catalog } = fixture({
      viewer: viewerOf("user-1", { id: "role-1" }),
    });
    if (reason === "plan_missing") plans.find.mockResolvedValue(null);
    if (reason === "sharing_denied") {
      sharing.rights.mockReturnValue({ ...rights, canRead: false });
      sharing.canRead.mockReturnValue(false);
    }
    if (reason === "workspace_or_project_denied") {
      plans.find.mockResolvedValue({ ...plan, workspaceId: "gone" });
      catalog.projects.mockResolvedValue(new Map());
    }
    await expect(access.require("user-1", "plan-1")).rejects.toMatchObject({
      code: "plan_access_denied",
      source: "plan_access",
      reason,
    });
    expect(vi.mocked(logEvent).mock.calls[0][0]).toMatchObject({
      metadata: { role: "role-1", operation: "role_read", kind: "ui" },
    });
  });

  it("logs an administrator read and an account without role", async () => {
    const { access, plans, sharing } = fixture();
    plans.find.mockResolvedValue(null);
    sharing.isAdministrator.mockReturnValue(true);
    await expect(access.require("user-1", "plan-1")).rejects.toThrow();
    expect(vi.mocked(logEvent).mock.calls[0][0]).toMatchObject({
      metadata: { role: null, operation: "administrator_read" },
    });
  });
});

describe("AgentPlanAccess teams and directory", () => {
  it("serves another surface with the same plans", async () => {
    const { access, workspaces, sharing, catalog } = fixture();
    const other = access.forChannel("mcp");
    expect(other).toBeInstanceOf(AgentPlanAccess);
    expect(workspaces.forChannel).toHaveBeenCalledWith("mcp");
    expect(sharing.forChannel).toHaveBeenCalledWith("mcp");
    expect(catalog.forChannel).toHaveBeenCalledWith("mcp");
    expect(
      fixture({ withCatalog: false }).access.forChannel("mcp"),
    ).toBeInstanceOf(AgentPlanAccess);
  });

  it("validates teams of every kind", async () => {
    const { access, sharing, workspaces } = fixture();
    await access.validateTeams(
      [
        { kind: "group", targetId: "g" },
        { kind: "user", targetId: "u" },
      ] as never,
      "project-1",
    );
    expect(sharing.validateTeams).toHaveBeenCalledTimes(1);
    expect(workspaces.requireProjectAccess).toHaveBeenCalledWith(
      "u",
      "project-1",
    );
  });

  it("refuses too many teams, a user without a project and an unknown user", async () => {
    const { access, workspaces } = fixture();
    await expect(
      access.validateTeams(Array.from({ length: 51 }, () => ({})) as never),
    ).rejects.toMatchObject({ code: "clone_request_invalid" });
    const users = [{ kind: "user", targetId: "u" }] as never;
    await expect(access.validateTeams(users)).rejects.toMatchObject({
      code: "profile_target_invalid",
    });
    const { AgentError } = await import("@/backend/error/AgentErrors");
    workspaces.requireProjectAccess.mockRejectedValueOnce(
      new AgentError("plan_access_denied"),
    );
    await expect(
      access.validateTeams(users, "project-1"),
    ).rejects.toMatchObject({
      code: "profile_target_invalid",
    });
    workspaces.requireProjectAccess.mockRejectedValueOnce(
      new TypeError("boom"),
    );
    await expect(access.validateTeams(users, "project-1")).rejects.toThrow(
      "boom",
    );
  });

  it("resolves the team of a person and a workspace", async () => {
    const { access } = fixture();
    await expect(access.team("user-1", "workspace-1")).resolves.toEqual({
      isAdministrator: false,
      projectId: "project-1",
      departmentIds: ["department-1"],
      departmentId: "department-1",
    });
    await expect(access.team("user-1", null)).resolves.toMatchObject({
      projectId: null,
    });
  });

  it("asks the workspaces when there is no catalog", async () => {
    const { access, workspaces } = fixture({ withCatalog: false });
    await access.team("user-1", "workspace-1");
    expect(workspaces.choices).toHaveBeenCalledWith("user-1");
  });

  it("refuses a workspace the person cannot open", async () => {
    const { access } = fixture();
    await expect(access.team("user-1", "other")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("marks the management but not an administrator", async () => {
    const management = viewerOf("user-1", { id: ADMINISTRATION_ROLE_ID });
    const first = fixture({ viewer: management });
    await expect(first.access.team("user-1", null)).resolves.toMatchObject({
      isManagement: true,
    });
    const second = fixture({ viewer: management });
    second.sharing.isAdministrator.mockReturnValue(true);
    const team = await second.access.team("user-1", null);
    expect(team).not.toHaveProperty("isManagement");
    expect(team.isAdministrator).toBe(true);
  });

  it("supplies the directory and validates the sharing after checking the person", async () => {
    const { access, sharing } = fixture();
    await expect(access.directory("user-1")).resolves.toEqual({ users: [] });
    expect(sharing.directory).toHaveBeenCalledWith(true);
    await access.validateSharing(plan);
    expect(sharing.validate).toHaveBeenCalledWith(plan);
  });
});
