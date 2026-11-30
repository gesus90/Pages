import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAgentTaskContext } from "./AgentTaskAccess";

import type { TaskDatabase } from "@/backend/database/repositories/task/TaskDatabase";
import type { User } from "@/definition/User";

const access = vi.hoisted(() => ({
  findAll: vi.fn(),
  getById: vi.fn(),
  scope: vi.fn(),
  authorizationFacts: vi.fn(),
  filterAssignees: vi.fn(),
  canWrite: vi.fn(),
  account: vi.fn(),
  channels: [] as unknown[],
}));

vi.mock("@/backend/service/project/ProjectAccessService", () => ({
  ProjectAccessService: vi.fn(function (
    this: Record<string, unknown>,
    ...constructorArguments: unknown[]
  ) {
    access.channels.push(constructorArguments[2]);
    Object.assign(this, access);
  }),
}));

const actor = { id: "u1" } as unknown as User;
const database = {} as unknown as TaskDatabase;

beforeEach(() => {
  vi.clearAllMocks();
  access.channels.length = 0;
});

describe("createAgentTaskContext", () => {
  it("binds the services to the mcp channel by default", () => {
    const context = createAgentTaskContext(database, actor);
    expect(context.channel).toBe("mcp");
    expect(context.actor).toBe(actor);
    expect(context.database).toBe(database);
    expect(access.channels).toContain("mcp");
  });

  it("uses the interface channel for the chat agent", () => {
    createAgentTaskContext(database, actor, "chat");
    expect(access.channels).toContain("ui");
  });

  it("resolves the account of a permission check through the access service", async () => {
    const context = createAgentTaskContext(database, actor);
    access.account.mockResolvedValue({
      isActive: false,
      isAgent: true,
      hasAgentAdministratorRights: false,
      role: null,
    });
    await expect(
      context.permissions.hasCapability(actor, "manage_roles"),
    ).resolves.toBe(false);
    expect(access.account).toHaveBeenCalledWith({ ...actor, id: "u1" });
  });

  it("decides project access through the agent channel", async () => {
    const { projects } = createAgentTaskContext(database, actor);
    access.findAll.mockResolvedValue(["p"]);
    access.getById.mockResolvedValue("project");
    access.scope.mockResolvedValue({ visibility: "visible" });
    access.authorizationFacts.mockResolvedValue("facts");
    access.filterAssignees.mockResolvedValue("filtered");
    access.canWrite.mockResolvedValue(true);
    await expect(projects.findAll(actor)).resolves.toEqual(["p"]);
    await expect(projects.getById(actor, "p1")).resolves.toBe("project");
    await expect(projects.workItemVisibility(actor)).resolves.toBe("visible");
    await expect(projects.authorizationFacts(actor)).resolves.toBe("facts");
    await expect(projects.filterAssignees(new Map())).resolves.toBe("filtered");
    await expect(projects.canWriteProject(actor, "p1")).resolves.toBe(true);
    expect(access.getById).toHaveBeenCalledWith(actor, "p1");
    expect(access.canWrite).toHaveBeenCalledWith(actor, "p1");
  });
});
