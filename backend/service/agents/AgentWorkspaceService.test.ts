import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentWorkspaceService } from "./AgentWorkspaceService";

import type { Mock } from "vitest";
import type { AccountAccess } from "@/definition/Authorization";
import type { AgentWorkspace } from "@/definition/AgentWorkspace";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function account(
  userId: string,
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return {
    userId,
    role: { id: "member", permissions: [], departmentBound: false },
    isAdmin: false,
    mode: "user",
    firstName: userId,
    lastName: "",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  } as unknown as AccountAccess;
}

const boundRole: unknown = {
  id: "bound",
  permissions: [],
  departmentBound: true,
};

const accounts = [
  account("admin", { isAdmin: true, mode: "admin", role: null }),
  account("manager"),
  account("member"),
  account("outsider", { role: boundRole as AccountAccess["role"] }),
  account("inactive", { isActive: false }),
];

function project(
  id: string,
  departmentIds: readonly string[] = [],
): Record<string, unknown> {
  return {
    id,
    name: `Project ${id}`,
    departments: departmentIds.map((department) => ({ id: department })),
  };
}

function workspace(
  id: string,
  projectId: string,
  overrides: Partial<AgentWorkspace> = {},
): AgentWorkspace {
  return {
    id,
    name: `Workspace ${id}`,
    path: `/work/${id}`,
    projectId,
    directoryIdentity: `1:${id}`,
    registeredBy: "manager",
    revision: 2,
    ...overrides,
  };
}

interface Fixture {
  readonly service: AgentWorkspaceService;
  readonly dependencies: Record<string, Record<string, Mock>>;
}

const github = { repoUrl: "https://example.test/r.git", repoName: "r" };

function fixture(): Fixture {
  const projects = new Map([
    ["open", project("open")],
    ["nogit", project("nogit")],
    ["secret", project("secret", ["d1"])],
  ]);
  const workspaces = [
    workspace("w-open", "open"),
    workspace("w-nogit", "nogit"),
    workspace("w-secret", "secret"),
    workspace("w-gone", "gone"),
  ];
  const dependencies = {
    workspaces: {
      list: vi.fn(async () => workspaces),
      usages: vi.fn(async () => [{ id: "plan-1", name: "Plan", kind: "plan" }]),
      save: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    },
    authorization: { snapshot: vi.fn(async () => ({ accounts })) },
    projects: {
      findAll: vi.fn(async () => [...projects.values()]),
      findById: vi.fn(async (id: string) => projects.get(id) ?? null),
      findIntegration: vi.fn(async (id: string) =>
        id === "nogit" ? null : github,
      ),
      findIntegrationsByProjectIds: vi.fn(
        async (ids: readonly string[]) =>
          new Map(
            ids
              .filter((id) => id !== "nogit")
              .map((id) => [id, { ...github, repoName: null }]),
          ),
      ),
      findManagedProjectIds: vi.fn(async (userId: string) =>
        userId === "manager" ? ["open", "nogit"] : [],
      ),
      isProjectManager: vi.fn(
        async (projectId: string, userId: string) =>
          userId === "manager" && projectId !== "secret",
      ),
    },
    paths: {
      isConfigured: vi.fn(() => true),
      inspect: vi.fn(async (input: string) => ({
        path: `${input}/canonical`,
        identity: "9:9",
      })),
      resolve: vi.fn(async (value: { path: string }) => value.path),
      browse: vi.fn(async () => ({ path: "/work" })),
    },
  };
  return {
    service: new AgentWorkspaceService(dependencies as never),
    dependencies,
  };
}

const input = { name: " New ", path: "/work/new", projectId: "open" };

describe("AgentWorkspaceService.page", () => {
  it("shows an administrator everything and all manageable projects", async () => {
    const { service } = fixture();
    const page = await service.page("admin");
    expect(page.isAdministrator).toBe(true);
    expect(page.canManage).toBe(true);
    expect(page.workspaces.map((entry) => entry.id)).toEqual([
      "w-open",
      "w-nogit",
      "w-secret",
      "w-gone",
    ]);
    expect(page.workspaces[3]).toMatchObject({
      reason: "workspace_access_denied",
      projectName: "gone",
    });
    expect(page.workspaces[0]).toMatchObject({
      canManage: true,
      github: { repoUrl: github.repoUrl, repoName: null },
    });
  });

  it("limits a manager to readable projects and marks what they manage", async () => {
    const { service } = fixture();
    const page = await service.page("manager");
    expect(page.isAdministrator).toBe(false);
    expect(page.workspaces.map((entry) => entry.id)).toEqual([
      "w-open",
      "w-nogit",
      "w-secret",
    ]);
    expect(page.projects.map((entry) => entry.id)).toEqual(["open", "nogit"]);
    expect(page.projects[1].github).toBeNull();
    expect(page.workspaces[0].isUsable).toBe(true);
    expect(page.workspaces[1].reason).toBe("workspace_project_unsupported");
  });

  it("gives a member no right to manage and hides unreadable projects", async () => {
    const { service } = fixture();
    const page = await service.page("outsider");
    expect(page.canManage).toBe(false);
    expect(page.workspaces.map((entry) => entry.id)).toEqual([
      "w-open",
      "w-nogit",
    ]);
  });

  it("refuses an unknown or inactive account", async () => {
    const { service } = fixture();
    await expect(service.page("nobody")).rejects.toMatchObject({
      code: "workspace_access_denied",
    });
    await expect(service.page("inactive")).rejects.toMatchObject({
      code: "workspace_access_denied",
    });
  });
});

describe("AgentWorkspaceService.list and read", () => {
  it("lists only readable projects, even for an administrator", async () => {
    const { service } = fixture();
    const all = await service.list("admin");
    expect(all.map((entry) => entry.id)).toEqual([
      "w-open",
      "w-nogit",
      "w-secret",
    ]);
    const one = await service.list("manager", "open");
    expect(one.map((entry) => entry.id)).toEqual(["w-open"]);
    expect(one[0].canManage).toBe(true);
    expect((await service.list("member", "open"))[0].canManage).toBe(false);
  });

  it("refuses a project that cannot be opened", async () => {
    const { service } = fixture();
    await expect(service.list("outsider", "secret")).rejects.toMatchObject({
      code: "workspace_access_denied",
    });
    await expect(service.list("admin", "missing")).rejects.toMatchObject({
      code: "workspace_access_denied",
    });
  });

  it("reads a workspace with its management hint", async () => {
    const { service } = fixture();
    expect(await service.read("manager", "w-open")).toMatchObject({
      id: "w-open",
      canManage: true,
      revision: 2,
      github,
    });
    expect((await service.read("member", "w-open")).canManage).toBe(false);
  });

  it.each([
    { name: "a missing workspace", userId: "member", id: "w-none" },
    { name: "a workspace without project", userId: "admin", id: "w-gone" },
    { name: "a hidden workspace", userId: "outsider", id: "w-secret" },
  ])("treats $name as not found", async ({ userId, id }) => {
    const { service } = fixture();
    await expect(service.read(userId, id)).rejects.toMatchObject({
      code: "workspace_not_found",
    });
  });
});

describe("AgentWorkspaceService.requireManagement and folders", () => {
  it("requires management of a readable project", async () => {
    const { service } = fixture();
    await expect(service.requireManagement("manager", "open")).resolves.toBe(
      undefined,
    );
    await expect(
      service.requireManagement("member", "open"),
    ).rejects.toMatchObject({ code: "workspace_management_denied" });
  });

  it("lets administrators and managers browse", async () => {
    const { service, dependencies } = fixture();
    await service.folders("admin", { path: null, showHidden: false });
    await service.folders("manager", { path: null, showHidden: false });
    expect(dependencies.paths.browse).toHaveBeenCalledTimes(2);
  });

  it("refuses browsing without any manageable project", async () => {
    const { service } = fixture();
    await expect(
      service.folders("member", { path: null, showHidden: false }),
    ).rejects.toMatchObject({ code: "workspace_management_denied" });
  });
});

describe("AgentWorkspaceService.choices", () => {
  it("lists readable workspaces and explains unusable ones", async () => {
    const { service, dependencies } = fixture();
    dependencies.paths.resolve.mockImplementation(async (value) => {
      if (value.path === "/work/w-open")
        throw new AgentError("workspace_path_changed");
      return value.path;
    });
    const choices = await service.choices("manager");
    expect(choices.map((entry) => [entry.id, entry.reason])).toEqual([
      ["w-open", "workspace_path_changed"],
      ["w-nogit", "workspace_project_unsupported"],
      ["w-secret", null],
    ]);
  });

  it("narrows to one project", async () => {
    const { service } = fixture();
    const choices = await service.choices("member", "open");
    expect(choices.map((entry) => entry.id)).toEqual(["w-open"]);
    await expect(service.choices("outsider", "secret")).rejects.toMatchObject({
      code: "workspace_access_denied",
    });
  });

  it("rethrows an unexpected path failure", async () => {
    const { service, dependencies } = fixture();
    dependencies.paths.resolve.mockRejectedValue(new Error("odd"));
    await expect(service.choices("member", "open")).rejects.toThrow("odd");
  });
});

describe("AgentWorkspaceService.resolve and requireAccess", () => {
  it("returns the working-directory contract", async () => {
    const { service } = fixture();
    expect(await service.resolve("member", "w-open", "open")).toEqual({
      id: "w-open",
      name: "Workspace w-open",
      path: "/work/w-open",
      directoryIdentity: "1:w-open",
      revision: 2,
      projectId: "open",
      github,
    });
  });

  it("requires a GitHub link for the contract only", async () => {
    const { service } = fixture();
    await expect(service.resolve("member", "w-nogit")).rejects.toMatchObject({
      code: "workspace_project_unsupported",
    });
    await expect(service.requireAccess("member", "w-nogit")).resolves.toBe(
      undefined,
    );
  });

  it.each([
    { name: "an unknown workspace", id: "w-none", projectId: null },
    { name: "another project", id: "w-open", projectId: "nogit" },
  ])("refuses $name", async ({ id, projectId }) => {
    const { service } = fixture();
    await expect(
      service.requireAccess("member", id, projectId),
    ).rejects.toMatchObject({ code: "workspace_access_denied" });
  });

  it("refuses a hidden project", async () => {
    const { service } = fixture();
    await expect(
      service.requireAccess("outsider", "w-secret"),
    ).rejects.toMatchObject({ code: "workspace_access_denied" });
    await expect(
      service.requireProjectAccess("outsider", "secret"),
    ).rejects.toMatchObject({ code: "workspace_access_denied" });
    await expect(service.requireProjectAccess("member", "open")).resolves.toBe(
      undefined,
    );
  });
});

describe("AgentWorkspaceService.save", () => {
  it("registers a new workspace with the canonical path", async () => {
    const { service, dependencies } = fixture();
    const journal = vi.fn();
    const id = await service.save("manager", null, input, journal);
    expect(id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(dependencies.workspaces.save).toHaveBeenCalledWith(
      {
        name: "New",
        projectId: "open",
        id,
        path: "/work/new/canonical",
        directoryIdentity: "9:9",
        registeredBy: "manager",
        revision: 1,
      },
      true,
      journal,
    );
  });

  it("changes a workspace at its current revision", async () => {
    const { service, dependencies } = fixture();
    const id = await service.save("manager", "w-open", {
      ...input,
      revision: 2,
    });
    expect(id).toBe("w-open");
    expect(dependencies.workspaces.save).toHaveBeenCalledWith(
      expect.objectContaining({ registeredBy: "manager", revision: 2 }),
      false,
      undefined,
    );
  });

  it("refuses a stale revision", async () => {
    const { service } = fixture();
    await expect(
      service.save("manager", "w-open", { ...input, revision: 1 }),
    ).rejects.toMatchObject({ code: "workspace_conflict" });
  });

  it("refuses to change a workspace of an unmanaged project", async () => {
    const { service } = fixture();
    await expect(
      service.save("member", "w-open", { ...input, revision: 2 }),
    ).rejects.toMatchObject({ code: "workspace_management_denied" });
  });

  it("refuses an unknown workspace", async () => {
    const { service } = fixture();
    await expect(
      service.save("manager", "w-none", input),
    ).rejects.toMatchObject({ code: "workspace_not_found" });
  });

  it("refuses invalid, unmanaged and unlinked targets", async () => {
    const { service } = fixture();
    await expect(service.save("manager", null, {})).rejects.toBeDefined();
    await expect(service.save("member", null, input)).rejects.toMatchObject({
      code: "workspace_management_denied",
    });
    await expect(
      service.save("manager", null, { ...input, projectId: "nogit" }),
    ).rejects.toMatchObject({ code: "workspace_project_unsupported" });
    await expect(
      service.save("manager", null, { ...input, projectId: "secret" }),
    ).rejects.toMatchObject({ code: "workspace_management_denied" });
  });

  it("serializes the writes", async () => {
    const { service, dependencies } = fixture();
    await Promise.all([
      service.save("manager", null, input),
      service.save("manager", null, input),
    ]);
    expect(dependencies.workspaces.save).toHaveBeenCalledTimes(2);
  });
});

describe("AgentWorkspaceService.usages and remove", () => {
  it("shows an administrator the names of the references", async () => {
    const { service } = fixture();
    expect(await service.usages("admin", "w-open")).toEqual([
      { id: "plan-1", name: "Plan", kind: "plan" },
    ]);
  });

  it("shows a manager only the kinds", async () => {
    const { service } = fixture();
    expect(await service.usages("manager", "w-open")).toEqual([
      { id: null, name: null, kind: "plan" },
    ]);
  });

  it("hides an unreadable workspace from a manager but not an administrator", async () => {
    const { service } = fixture();
    await expect(service.usages("outsider", "w-secret")).rejects.toMatchObject({
      code: "workspace_not_found",
    });
    await expect(service.usages("outsider", "w-gone")).rejects.toMatchObject({
      code: "workspace_not_found",
    });
    await expect(service.usages("admin", "w-gone")).resolves.toHaveLength(1);
    await expect(service.usages("member", "w-open")).rejects.toMatchObject({
      code: "workspace_management_denied",
    });
  });

  it("removes a workspace through the registry", async () => {
    const { service, dependencies } = fixture();
    const journal = vi.fn();
    await service.remove("manager", "w-open", 2, journal);
    expect(dependencies.workspaces.remove).toHaveBeenCalledWith(
      "w-open",
      2,
      journal,
      "manager",
    );
  });

  it("refuses to remove an unknown workspace", async () => {
    const { service } = fixture();
    await expect(service.remove("manager", "w-none", 1)).rejects.toMatchObject({
      code: "workspace_not_found",
    });
  });
});

describe("AgentWorkspaceService.forChannel", () => {
  it("counts a personal administrator on the agent channel", async () => {
    const { dependencies } = fixture();
    const personal = account("personal", {
      isAdmin: true,
      mode: "role",
      role: null,
    });
    dependencies.authorization.snapshot.mockResolvedValue({
      accounts: [personal],
    });
    const service = new AgentWorkspaceService(dependencies as never);
    expect((await service.page("personal")).isAdministrator).toBe(false);
    expect(
      (await service.forChannel("mcp").page("personal")).isAdministrator,
    ).toBe(true);
  });
});
