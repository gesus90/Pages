import { beforeEach, describe, expect, it, vi } from "vitest";

import { readAgentExtension } from "./AgentExtensionReads";
import { readAgentAdministration } from "./AgentAdministrationReads";

import type { AgentAdministrationContext } from "./AgentAdministrationContext";

const activity = vi.hoisted(() => ({ findAll: vi.fn() }));

vi.mock(
  "@/backend/database/repositories/AdministrationActivityRepository",
  () => ({
    AdministrationActivityRepository: class {
      /** Stub of the activity read. */
      public findAll = activity.findAll;
    },
  }),
);
vi.mock("./AgentExtensionReads", () => ({ readAgentExtension: vi.fn() }));
vi.mock("./AgentTaskAccess", () => ({
  createAgentTaskContext: (...parameters: unknown[]) => parameters,
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: (database: unknown) => ({ scope: database }),
}));

const extension = vi.mocked(readAgentExtension);

const context = {
  database: "db",
  actor: { id: "admin" },
  channel: "mcp",
  snapshot: {
    roles: [{ id: "r1" }],
    departments: [{ id: "d1", name: "Dept" }],
    accounts: [
      { userId: "u1", departments: ["d1"], role: null },
      { userId: "u2", departments: [], role: null },
      { userId: "ghost", departments: [], role: null },
    ],
  },
  repository: {
    groups: () => ({
      findAll: async () => [
        { id: "g1", name: "Team", memberIds: ["u1"] },
        { id: "g2", name: "Other", memberIds: [] },
      ],
    }),
    users: () => ({
      findAll: async () => [
        { id: "u1", displayName: "Ann", username: "ann" },
        { id: "u2", displayName: "Bob", username: "bob" },
        { id: "nobody", displayName: "No", username: "no" },
      ],
    }),
    employees: () => ({
      employees: () => ({
        accessLevels: async () => new Map([["u1", "read"]]),
      }),
    }),
  },
} as unknown as AgentAdministrationContext;

function extensionResult(
  result: Record<string, unknown>,
): Awaited<ReturnType<typeof readAgentExtension>> {
  return result as unknown as Awaited<ReturnType<typeof readAgentExtension>>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readAgentAdministration", () => {
  it("lists the configurable permissions", async () => {
    const result = await readAgentAdministration(
      context,
      "admin.permissions.list",
      {},
    );
    expect(result).toMatchObject({ read: true, canDisableRead: false });
    expect(result).toHaveProperty("permissions");
  });

  it("validates the window of the permission list", async () => {
    await expect(
      readAgentAdministration(context, "admin.permissions.list", {
        limit: 0,
      }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("reads project members through the extension", async () => {
    extension.mockResolvedValue(extensionResult({ members: [] }));
    expect(
      await readAgentAdministration(context, "admin.projectMembers.read", {
        projectId: "p",
      }),
    ).toEqual({ members: [] });
    expect(extension).toHaveBeenCalledWith(
      [{ scope: "db" }, context.actor, "mcp"],
      "projects.members.read",
      { projectId: "p" },
    );
  });

  it("rejects another extension result", async () => {
    extension.mockResolvedValue(extensionResult({ entries: [] }));
    await expect(
      readAgentAdministration(context, "admin.projectMembers.read", {}),
    ).rejects.toThrow("Invalid project-member result.");
  });

  it("pages the activity in repository order", async () => {
    activity.findAll.mockResolvedValue([{ id: "b" }, { id: "a" }]);
    const result = await readAgentAdministration(
      context,
      "admin.activity.read",
      {},
    );
    expect(result).toMatchObject({ entries: [{ id: "b" }, { id: "a" }] });
  });

  it("lists roles, groups and departments with their members", async () => {
    expect(
      await readAgentAdministration(context, "admin.roles.list", {}),
    ).toMatchObject({ entries: [{ id: "r1" }] });
    expect(
      await readAgentAdministration(context, "admin.groups.list", {}),
    ).toMatchObject({ total: 2 });
    expect(
      await readAgentAdministration(context, "admin.departments.list", {}),
    ).toMatchObject({
      entries: [{ id: "d1", name: "Dept", memberIds: ["u1"] }],
    });
  });

  it("lists people with their groups and access level", async () => {
    const result = await readAgentAdministration(
      context,
      "admin.users.list",
      {},
    );
    expect(result).toMatchObject({
      total: 2,
      entries: [
        {
          id: "u1",
          displayName: "Ann",
          agentAccessLevel: "read",
          groups: [{ id: "g1", name: "Team" }],
        },
        { id: "u2", username: "bob", groups: [] },
      ],
    });
    expect(
      "entries" in result &&
        result.entries[1] &&
        "agentAccessLevel" in result.entries[1],
    ).toBe(false);
  });
});
