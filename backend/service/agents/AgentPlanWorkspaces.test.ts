import { describe, expect, it, vi } from "vitest";

import { AgentPlanWorkspaces } from "./AgentPlanWorkspaces";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

const localChoice = { id: "local", kind: "local", projectId: "p1" };

function remoteEntry(overrides: Record<string, unknown> = {}): object {
  return {
    id: "remote",
    name: "Remote",
    path: "/r",
    projectId: "p2",
    projectName: "Project 2",
    github: null,
    canOpenConsole: true,
    isUsable: true,
    ...overrides,
  };
}

function fixture(remote: object[] = [remoteEntry()]): {
  readonly workspaces: AgentPlanWorkspaces;
  readonly d: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
} {
  const d = {
    local: {
      choices: vi.fn().mockResolvedValue([localChoice]),
      resolve: vi.fn().mockResolvedValue("resolved"),
      requireProjectAccess: vi.fn().mockResolvedValue(undefined),
      forChannel: vi.fn().mockReturnValue("local-channel"),
    },
    remote: {
      list: vi.fn().mockResolvedValue(remote),
      requireConsole: vi.fn().mockResolvedValue(undefined),
      forChannel: vi.fn().mockReturnValue("remote-channel"),
    },
    registrations: {
      registeredIds: vi.fn().mockResolvedValue(new Set(["known"])),
    },
    projects: {
      findAll: vi.fn(),
      findIntegrationsByProjectIds: vi.fn(),
    },
  };
  return { workspaces: new AgentPlanWorkspaces(d as never), d };
}

describe("choices", () => {
  it("lists local and openable remote workspaces", async () => {
    const { workspaces } = fixture([
      remoteEntry(),
      remoteEntry({ id: "broken", isUsable: false }),
      remoteEntry({ id: "closed", canOpenConsole: false }),
    ]);
    const choices = await workspaces.choices("user");
    expect(choices.map((choice) => choice.id)).toEqual([
      "local",
      "remote",
      "broken",
    ]);
    expect(choices[1]).toMatchObject({ kind: "remote", reason: null });
    expect(choices[2]).toMatchObject({ reason: "plan_remote_unavailable" });
  });
});

describe("forChannel", () => {
  it("scopes both catalogs to the surface", () => {
    const { workspaces } = fixture();
    const scoped = workspaces.forChannel("mcp");
    expect(scoped).toBeInstanceOf(AgentPlanWorkspaces);
    expect(scoped).not.toBe(workspaces);
  });
});

describe("resolve", () => {
  it("refuses an unknown workspace", async () => {
    await expect(
      fixture().workspaces.resolve("user", { workspaceId: "none" }),
    ).rejects.toThrow(expect.objectContaining({ code: "workspace_not_found" }));
  });

  it("delegates a local workspace", async () => {
    const { workspaces, d } = fixture();
    await expect(
      workspaces.resolve("user", { workspaceId: "local" }),
    ).resolves.toBe("resolved");
    expect(d.local.resolve).toHaveBeenCalledWith("user", "local");
  });

  it("resolves a usable remote workspace", async () => {
    const { workspaces, d } = fixture();
    for (const executionTarget of [
      undefined,
      { kind: "remote", workspaceId: "remote" },
    ]) {
      await expect(
        workspaces.resolve(
          "user",
          cast<never>({
            workspaceId: "remote",
            executionTarget,
          }),
        ),
      ).resolves.toEqual({
        projectId: "p2",
        executionTarget: { kind: "remote", workspaceId: "remote" },
      });
    }
    expect(d.remote.requireConsole).toHaveBeenCalledWith("user", "remote");
  });

  it("refuses a conflicting execution target", async () => {
    const { workspaces } = fixture();
    for (const executionTarget of [
      { kind: "local" },
      { kind: "remote", workspaceId: "other" },
    ]) {
      await expect(
        workspaces.resolve(
          "user",
          cast<never>({
            workspaceId: "remote",
            executionTarget,
          }),
        ),
      ).rejects.toThrow(
        expect.objectContaining({ code: "plan_context_changed" }),
      );
    }
  });

  it("refuses an unusable remote workspace", async () => {
    const { workspaces } = fixture([remoteEntry({ isUsable: false })]);
    await expect(
      workspaces.resolve("user", { workspaceId: "remote" }),
    ).rejects.toThrow(
      expect.objectContaining({ code: "plan_remote_unavailable" }),
    );
  });
});

describe("requireAccess", () => {
  it("accepts a visible workspace of the project", async () => {
    const { workspaces, d } = fixture();
    await workspaces.requireAccess("user", "local", "p1");
    expect(d.local.requireProjectAccess).not.toHaveBeenCalled();
  });

  it("refuses a registered workspace the person cannot see", async () => {
    await expect(
      fixture().workspaces.requireAccess("user", "known", "p1"),
    ).rejects.toThrow(expect.objectContaining({ code: "plan_access_denied" }));
  });

  it("checks the project for a removed registration", async () => {
    const { workspaces, d } = fixture();
    await workspaces.requireAccess("user", "gone", "p1");
    expect(d.local.requireProjectAccess).toHaveBeenCalledWith("user", "p1");
  });
});

describe("projects", () => {
  const actor = {
    isActive: true,
    allProjects: false,
    role: null,
    departments: ["d1"],
  };

  it("lists accessible projects with their GitHub repository", async () => {
    const { workspaces, d } = fixture();
    d.projects.findAll.mockResolvedValue([
      { id: "a", name: "A", departments: [{ id: "d1" }] },
      { id: "b", name: "B", departments: [{ id: "d1" }] },
      { id: "hidden", name: "H", departments: [{ id: "d9" }] },
    ]);
    d.projects.findIntegrationsByProjectIds.mockResolvedValue(
      new Map([
        ["a", { repoUrl: "https://git/a", repoName: "a" }],
        ["b", { repoUrl: null, repoName: null }],
      ]),
    );
    const projects = await workspaces.projects(actor as never);
    expect([...projects]).toEqual([
      [
        "a",
        {
          projectName: "A",
          github: { repoUrl: "https://git/a", repoName: "a" },
        },
      ],
      ["b", { projectName: "B", github: null }],
    ]);
    expect(d.projects.findIntegrationsByProjectIds).toHaveBeenCalledWith([
      "a",
      "b",
    ]);
  });

  it("has no GitHub data without an integration", async () => {
    const { workspaces, d } = fixture();
    d.projects.findAll.mockResolvedValue([
      { id: "a", name: "A", departments: [] },
    ]);
    d.projects.findIntegrationsByProjectIds.mockResolvedValue(new Map());
    const projects = await workspaces.projects(actor as never);
    expect(projects.get("a")).toEqual({ projectName: "A", github: null });
  });
});

describe("registeredIds", () => {
  it("reads the registrations", async () => {
    await expect(fixture().workspaces.registeredIds()).resolves.toEqual(
      new Set(["known"]),
    );
  });
});
