import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyAgentProject } from "./AgentProjectOperations";
import { readAgentDirectory } from "./AgentDirectoryService";

import type { AgentExtensionWriteOperation } from "@/definition/AgentExtensions";
import type { AgentTaskContext } from "./AgentTaskAccess";

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

const insertActivity = vi.fn();
const create = vi.fn();
const updateDetails = vi.fn();
const setDepartments = vi.fn();

vi.mock("@/backend/auth/McpActorContext", () => ({
  agentChannelPolicy: () => ({ source: "source", actor: "policy-actor" }),
}));
vi.mock("@/backend/cache/ServerCache", () => ({
  ServerCache: { disabled: () => "cache" },
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {
    public insertActivity = insertActivity;
  },
}));
vi.mock("@/backend/service/project/ProjectCreationService", () => ({
  ProjectCreationService: class {
    public create = create;
  },
}));
vi.mock("@/backend/service/project/ProjectManagementService", () => ({
  ProjectManagementService: class {
    public updateDetails = updateDetails;
    public setDepartments = setDepartments;
  },
}));
vi.mock("./AgentDirectoryService", () => ({ readAgentDirectory: vi.fn() }));

const project = {
  name: "Name",
  description: "Description",
  status: "active",
  progress: 10,
  managerId: "manager",
  startDate: "2026-01-01",
  targetDate: "2026-02-01",
  notes: "Notes",
  departments: [{ id: "d1" }],
};

const projects = {
  getById: vi.fn(),
  addMember: vi.fn(),
  removeMember: vi.fn(),
};
const tasks = { findEligibleAssignees: vi.fn() };

const context = {
  actor: { id: "actor" },
  database: "database",
  channel: "mcp",
  projects,
  tasks,
} as unknown as AgentTaskContext;

function apply(
  operation: string,
  parameters: Record<string, unknown>,
): ReturnType<typeof applyAgentProject> {
  return applyAgentProject(
    context,
    operation as AgentExtensionWriteOperation,
    parameters,
  );
}

function invalid(
  operation: string,
  parameters: Record<string, unknown>,
): Promise<unknown> {
  return expect(apply(operation, parameters)).rejects.toMatchObject({
    code: "INVALID_REQUEST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  projects.getById.mockResolvedValue(project);
  tasks.findEligibleAssignees.mockResolvedValue([{ id: "p1" }]);
  vi.mocked(readAgentDirectory).mockResolvedValue(
    cast<never>({
      people: [{ id: "p1" }, { id: "p2" }],
      groups: [
        { id: "g1", memberIds: ["p1"] },
        { id: "g2", memberIds: [] },
      ],
      departments: [{ id: "d1" }, { id: "d2" }],
    }),
  );
});

describe("projects.create", () => {
  const parameters = {
    name: "  New  ",
    description: "Text",
    status: "planned",
    departmentIds: ["d1"],
  };

  it("creates a project and records the activity", async () => {
    const result = await apply("projects.create", parameters);
    expect(result).toMatchObject({ changed: true });
    expect(result).toHaveProperty(
      "id",
      (result as { projectId: string }).projectId,
    );
    expect(create).toHaveBeenCalledWith(
      context.actor,
      expect.objectContaining({
        name: "New",
        description: "Text",
        status: "planned",
        ownerId: "actor",
        departmentIds: ["d1"],
      }),
    );
    expect(insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "project_created",
        category: "project",
      }),
    );
  });

  it.each([
    ["status", { status: "bogus" }],
    ["name type", { name: 3 }],
    ["name length", { name: "x".repeat(201) }],
    ["blank name", { name: "   " }],
    ["description", { description: 3 }],
    ["departments type", { departmentIds: "d1" }],
    ["departments length", { departmentIds: Array(101).fill("d") }],
    ["department id", { departmentIds: [""] }],
  ])("refuses an invalid %s", async (label, overrides) => {
    await invalid("projects.create", { ...parameters, ...overrides });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("project details", () => {
  it("renames and reports a change", async () => {
    await expect(
      apply("projects.setName", { projectId: "p", name: "Other" }),
    ).resolves.toEqual({ id: "p", projectId: "p", changed: true });
    expect(updateDetails).toHaveBeenCalledWith(
      context.actor,
      "p",
      expect.objectContaining({ name: "Other", notes: "Notes" }),
    );
  });

  it("reports no change for the same value", async () => {
    await expect(
      apply("projects.setName", { projectId: "p", name: "Name" }),
    ).resolves.toMatchObject({ changed: false });
  });

  it("sets the description", async () => {
    await apply("projects.setDescription", {
      projectId: "p",
      description: "D",
    });
    expect(updateDetails.mock.calls[0][2].description).toBe("D");
  });

  it("sets the status", async () => {
    await apply("projects.setStatus", { projectId: "p", status: "paused" });
    expect(updateDetails.mock.calls[0][2].status).toBe("paused");
    await invalid("projects.setStatus", { projectId: "p", status: "bogus" });
  });

  it("sets dates, including cleared ones", async () => {
    await apply("projects.setDates", {
      projectId: "p",
      startDate: "2026-03-01",
      targetDate: "2026-04-01",
    });
    expect(updateDetails.mock.calls[0][2]).toMatchObject({
      startDate: "2026-03-01",
      targetDate: "2026-04-01",
    });
    await apply("projects.setDates", {
      projectId: "p",
      startDate: null,
      targetDate: "2026-04-01",
    });
    await apply("projects.setDates", {
      projectId: "p",
      startDate: "2026-03-01",
      targetDate: null,
    });
    expect(updateDetails.mock.calls[2][2]).toMatchObject({ targetDate: null });
  });

  it("refuses a target date before the start", async () => {
    await invalid("projects.setDates", {
      projectId: "p",
      startDate: "2026-05-01",
      targetDate: "2026-04-01",
    });
  });

  it("refuses malformed dates and unknown operations", async () => {
    await invalid("projects.setDates", {
      projectId: "p",
      startDate: 5,
      targetDate: null,
    });
    await expect(
      apply("projects.setDates", {
        projectId: "p",
        startDate: "2026-13-45",
        targetDate: null,
      }),
    ).rejects.toThrow();
    await invalid("projects.other", { projectId: "p" });
    await invalid("projects.setName", { projectId: "" });
  });
});

describe("project members", () => {
  const base = { projectId: "p", targetId: "p1", targetType: "person" };

  it("adds a person with a role", async () => {
    await expect(
      apply("projects.member.assign", { ...base, role: "member" }),
    ).resolves.toEqual({
      id: "p",
      projectId: "p",
      changed: true,
      affectedCount: 1,
    });
    expect(projects.addMember).toHaveBeenCalledWith(
      context.actor,
      "p",
      "p1",
      "member",
    );
  });

  it("adds every member of a group", async () => {
    await apply("projects.member.assign", {
      ...base,
      targetId: "g1",
      targetType: "group",
      role: "viewer",
    });
    expect(projects.addMember).toHaveBeenCalledTimes(1);
  });

  it("removes a person without a role, even when not eligible", async () => {
    tasks.findEligibleAssignees.mockResolvedValue([]);
    await apply("projects.member.remove", base);
    expect(projects.removeMember).toHaveBeenCalledWith(
      context.actor,
      "p",
      "p1",
    );
    expect(projects.addMember).not.toHaveBeenCalled();
  });

  it("refuses an ineligible assignee", async () => {
    await expect(
      apply("projects.member.assign", {
        ...base,
        targetId: "p2",
        role: "member",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each([
    ["an unknown person", { targetId: "nobody" }],
    ["an unknown group", { targetId: "nobody", targetType: "group" }],
    ["an empty group", { targetId: "g2", targetType: "group" }],
    ["an unknown department", { targetId: "nobody", targetType: "department" }],
  ])("does not find %s", async (label, overrides) => {
    await expect(
      apply("projects.member.assign", {
        ...base,
        role: "member",
        ...overrides,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses an unknown target type and a missing role", async () => {
    await invalid("projects.member.assign", { ...base, targetType: "robot" });
    await invalid("projects.member.assign", { ...base, role: "boss" });
    await invalid("projects.member.remove", { ...base, targetType: undefined });
  });

  it("adds and removes a department", async () => {
    const department = { ...base, targetId: "d2", targetType: "department" };
    await expect(
      apply("projects.member.assign", { ...department, role: "member" }),
    ).resolves.toEqual({ id: "p", projectId: "p", changed: true });
    expect(setDepartments).toHaveBeenLastCalledWith(
      context.actor,
      "p",
      expect.arrayContaining(["d1", "d2"]),
    );
    await apply("projects.member.remove", { ...department, targetId: "d1" });
    expect(setDepartments).toHaveBeenLastCalledWith(context.actor, "p", []);
    expect(insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "department_assignment_changed" }),
    );
  });
});
