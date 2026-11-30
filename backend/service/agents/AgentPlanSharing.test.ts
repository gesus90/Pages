import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanSharing } from "./AgentPlanSharing";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { UserGroupRepository } from "@/backend/database/repositories/UserGroupRepository";
import type { AgentPlanTeam } from "@/definition/AgentPlanTeam";
import type { AgentPlanRights } from "./AgentPlanSharing";

const policy = vi.hoisted(() => ({
  isAdministrator: vi.fn(),
  isManagement: vi.fn(),
}));

vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public readonly isAdministrator = policy.isAdministrator;
    public readonly isManagement = policy.isManagement;
  },
}));

function viewerOf(parts: {
  userId?: string;
  departments?: string[];
  groupIds?: string[];
}): AgentViewer {
  return {
    actor: {
      userId: parts.userId ?? "viewer",
      departments: parts.departments ?? [],
      managedDepartments: [],
      role: null,
    },
    groupIds: parts.groupIds ?? [],
  } as unknown as AgentViewer;
}

function teamOf(
  kind: AgentPlanTeam["kind"],
  targetId: string,
  rights = {},
): AgentPlanTeam {
  return {
    kind,
    targetId,
    canRead: true,
    canEdit: false,
    canRun: false,
    ...rights,
  };
}

const plan: AgentPlanRights = {
  ownerId: "owner",
  departmentId: null,
  usage: "private",
  sharing: undefined,
  teams: [],
} as unknown as AgentPlanRights;

function sharingOf(
  accounts: object[] = [],
  groups: object[] = [],
): AgentPlanSharing {
  const authorization = {
    snapshot: vi.fn().mockResolvedValue({
      accounts,
      departments: [{ id: "d1", name: "D1" }],
    }),
  } as unknown as AuthorizationRepository;
  const userGroups = {
    findIdsByMember: vi.fn().mockResolvedValue(["g1"]),
    findAll: vi.fn().mockResolvedValue(groups),
  } as unknown as UserGroupRepository;
  return new AgentPlanSharing(authorization, userGroups);
}

beforeEach(() => {
  policy.isAdministrator.mockReset().mockReturnValue(false);
  policy.isManagement.mockReset().mockReturnValue(false);
});

it("reuses itself for the same channel only", () => {
  const sharing = sharingOf();
  expect(sharing.forChannel("ui")).toBe(sharing);
  expect(sharing.forChannel("mcp")).not.toBe(sharing);
});

it("asks the policy whether the person administers", () => {
  policy.isAdministrator.mockReturnValue(true);
  expect(sharingOf().isAdministrator(viewerOf({}))).toBe(true);
});

describe("viewer", () => {
  it("merges member and managed departments of an active account", async () => {
    const sharing = sharingOf([
      {
        userId: "u",
        isActive: true,
        departments: ["a", "b"],
        managedDepartments: ["b", "c"],
      },
    ]);
    const viewer = await sharing.viewer("u");
    expect(viewer.actor.departments).toEqual(["a", "b", "c"]);
    expect(viewer.groupIds).toEqual(["g1"]);
  });

  it("denies an unknown or inactive account", async () => {
    const sharing = sharingOf([{ userId: "u", isActive: false }]);
    await expect(sharing.viewer("u")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    await expect(sharing.viewer("x")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

describe("teams", () => {
  const sharing = sharingOf();
  const teams = [
    teamOf("user", "viewer", { canRun: true }),
    teamOf("group", "g1", { canEdit: true }),
    teamOf("department", "d1", { canRead: false }),
  ];

  it("recognizes members of user, group and department teams", () => {
    const viewer = viewerOf({ groupIds: ["g1"], departments: ["d1"] });
    expect(sharing.isTeamMember({ teams, departmentId: null }, viewer)).toBe(
      true,
    );
    expect(
      sharing.isTeamMember(
        { teams, departmentId: null },
        viewerOf({ userId: "other", groupIds: ["zz"] }),
      ),
    ).toBe(false);
    expect(
      sharing.isTeamMember(
        { teams: undefined, departmentId: "d1" },
        viewerOf({ departments: ["d1"] }),
      ),
    ).toBe(true);
  });

  it("unites the rights of all teams of the person", () => {
    const viewer = viewerOf({ groupIds: ["g1"] });
    expect(sharing.teamRights({ teams, departmentId: null }, viewer)).toEqual({
      canRead: true,
      canEdit: true,
      canRun: true,
    });
    expect(
      sharing.teamRights(
        { teams, departmentId: null },
        viewerOf({ userId: "nobody" }),
      ),
    ).toEqual({ canRead: false, canEdit: false, canRun: false });
  });
});

describe("rights", () => {
  const sharing = sharingOf();

  it("gives the owner every right", () => {
    const rights = sharing.rights(plan, viewerOf({ userId: "owner" }));
    expect(rights).toMatchObject({
      canRead: true,
      canChangeOwner: false,
      isAdministrator: false,
      isAdminAccess: false,
    });
    expect(rights).not.toHaveProperty("canReadAllRuns");
  });

  it("lets an owner of the management read all runs", () => {
    policy.isManagement.mockReturnValue(true);
    expect(sharing.rights(plan, viewerOf({ userId: "owner" }))).toMatchObject({
      canReadAllRuns: true,
    });
  });

  it("marks the access of an administrator who is no owner", () => {
    policy.isAdministrator.mockReturnValue(true);
    policy.isManagement.mockReturnValue(true);
    const rights = sharing.rights(plan, viewerOf({}));
    expect(rights).toMatchObject({
      canChangeOwner: true,
      isAdministrator: true,
      isAdminAccess: true,
    });
    expect(rights).not.toHaveProperty("canReadAllRuns");
  });

  it("limits others to teams, the share and the management", () => {
    const viewer = viewerOf({ groupIds: ["g1"] });
    const team = {
      ...plan,
      teams: [teamOf("group", "g1", { canRun: true })],
    };
    expect(sharing.rights(team, viewer)).toMatchObject({
      canRead: true,
      canEdit: false,
      canRun: true,
      canDelete: false,
    });
    expect(sharing.rights(team, viewer)).not.toHaveProperty("canReadAllRuns");
    expect(sharing.canRead(plan, viewer)).toBe(false);
    expect(sharing.canEdit(plan, viewer)).toBe(false);
    policy.isManagement.mockReturnValue(true);
    expect(sharing.rights(plan, viewer)).toMatchObject({
      canRead: true,
      canEdit: true,
      canReadAllRuns: true,
    });
  });

  it("reads a plan that is shared with the person", () => {
    const viewer = viewerOf({ groupIds: ["g1"], departments: ["d1"] });
    const shared = (parts: object): boolean =>
      sharing.canRead(
        { ...plan, usage: "shared", ...parts } as unknown as never,
        viewer,
      );
    expect(shared({ sharing: undefined })).toBe(true);
    expect(shared({ sharing: { isGlobal: true, targets: [] } })).toBe(true);
    expect(shared({ sharing: { isGlobal: false, targets: [] } })).toBe(false);
    const targets = [
      { kind: "group", targetId: "g1" },
      { kind: "group", targetId: "zz" },
    ];
    expect(
      shared({ sharing: { isGlobal: false, operator: "or", targets } }),
    ).toBe(true);
    expect(
      shared({ sharing: { isGlobal: false, operator: "and", targets } }),
    ).toBe(false);
    expect(
      shared({
        sharing: { isGlobal: false, operator: "and", targets: [targets[0]] },
      }),
    ).toBe(true);
  });

  it("names the sole department of a person", () => {
    expect(sharing.teamDepartment(viewerOf({ departments: ["d1"] }))).toBe(
      "d1",
    );
    expect(sharing.teamDepartment(viewerOf({}))).toBeNull();
  });
});

describe("directory", () => {
  const accounts = [
    { userId: "u1", isActive: true, firstName: "Ann", lastName: "Lee" },
    { userId: "u2", isActive: true, firstName: "", lastName: "" },
    { userId: "u3", isActive: false, firstName: "X", lastName: "Y" },
  ];
  const groups = [{ id: "g1", name: "G1", extra: 1 }];

  it("lists persons only on request", async () => {
    const sharing = sharingOf(accounts, groups);
    expect(await sharing.directory()).toEqual({
      persons: [],
      departments: [{ id: "d1", name: "D1" }],
      groups: [{ id: "g1", name: "G1" }],
    });
    expect((await sharing.directory(true)).persons).toEqual([
      { id: "u1", name: "Ann Lee" },
      { id: "u2", name: "u2" },
    ]);
  });

  it("validates teams against the directory", async () => {
    const sharing = sharingOf(accounts, groups);
    await expect(sharing.validateTeams([])).resolves.toBeUndefined();
    await expect(
      sharing.validateTeams([
        teamOf("group", "g1"),
        teamOf("department", "d1"),
        teamOf("user", "u1"),
      ]),
    ).resolves.toBeUndefined();
    await expect(
      sharing.validateTeams([teamOf("user", "u1", { canRun: true })]),
    ).rejects.toMatchObject({ code: "plan_user_team_read_only" });
    await expect(
      sharing.validateTeams([teamOf("user", "u1", { canEdit: true })]),
    ).rejects.toMatchObject({ code: "plan_user_team_read_only" });
    await expect(
      sharing.validateTeams([teamOf("group", "zz")]),
    ).rejects.toMatchObject({ code: "profile_target_invalid" });
  });

  it("validates sharing targets", async () => {
    const sharing = sharingOf(accounts, groups);
    await expect(
      sharing.validate({} as unknown as never),
    ).resolves.toBeUndefined();
    await expect(
      sharing.validate({
        sharing: {
          targets: [
            { kind: "group", targetId: "g1" },
            { kind: "department", targetId: "d1" },
          ],
        },
      } as unknown as never),
    ).resolves.toBeUndefined();
    await expect(
      sharing.validate({
        sharing: { targets: [{ kind: "group", targetId: "zz" }] },
      } as unknown as never),
    ).rejects.toMatchObject({ code: "profile_target_invalid" });
    await expect(
      sharing.validate({
        sharing: { targets: [{ kind: "department", targetId: "zz" }] },
      } as unknown as never),
    ).rejects.toMatchObject({ code: "profile_target_invalid" });
  });
});
