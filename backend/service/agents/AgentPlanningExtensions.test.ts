import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyAgentPlanningExtension } from "./AgentPlanningExtensions";
import { readAgentDirectory } from "./AgentDirectoryService";

import type { AgentExtensionChanged } from "@/definition/AgentExtensions";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("./AgentDirectoryService", () => ({ readAgentDirectory: vi.fn() }));
vi.mock("./AgentTicketValidation", () => ({
  readAgentTicketRead: vi.fn((input: { ticketId: string }) =>
    input.ticketId.startsWith("key:")
      ? { key: input.ticketId.slice(4) }
      : { id: input.ticketId },
  ),
}));

const ticket = {
  id: "t",
  projectId: "p",
  title: "Title",
  statusId: "s",
  priority: "high",
  assigneeId: "person-1",
  assigneeGroupId: null,
  createdBy: "creator",
  parentId: null,
  milestoneId: "m1",
  dueAt: null,
  startAt: null,
  departmentIds: ["d1"],
};

type Mock = ReturnType<typeof vi.fn>;

function setup(overrides: object = {}): {
  readonly context: never;
  readonly tasks: Record<string, Mock>;
} {
  const tasks = {
    findMilestones: vi.fn(async () => [{ id: "m1" }]),
    archiveMilestone: vi.fn(async () => {}),
    getById: vi.fn(async () => ({ ...ticket, ...overrides })),
    getByKey: vi.fn(async () => ({ ...ticket, ...overrides })),
    archive: vi.fn(async () => 2),
    update: vi.fn(async () => {}),
    setDepartments: vi.fn(async () => {}),
  };
  const context = {
    actor: { id: "actor" },
    projects: { getById: vi.fn(async () => {}) },
    tasks,
  };
  return { context: double(context), tasks };
}

function apply(
  context: never,
  operation: string,
  parameters: Record<string, unknown>,
): Promise<AgentExtensionChanged> {
  return applyAgentPlanningExtension(context, double(operation), parameters);
}

beforeEach(() => {
  vi.mocked(readAgentDirectory).mockResolvedValue(
    double({
      people: [{ id: "person-1" }, { id: "person-2" }],
      groups: [{ id: "group-1" }],
      departments: [{ id: "d1" }, { id: "d2" }],
    }),
  );
});

describe("milestone.delete", () => {
  it("archives a visible milestone", async () => {
    const { context, tasks } = setup();
    expect(
      await apply(context, "milestone.delete", {
        projectId: "p",
        milestoneId: "m1",
      }),
    ).toEqual({
      id: "m1",
      projectId: "p",
      changed: true,
      affectedCount: 1,
      disposition: "trash",
    });
    expect(tasks.archiveMilestone).toHaveBeenCalledWith({ id: "actor" }, "m1");
  });

  it("refuses an unknown milestone", async () => {
    const { context } = setup();
    await expect(
      apply(context, "milestone.delete", { projectId: "p", milestoneId: "zz" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("ticket.delete", () => {
  it("archives by id or key", async () => {
    const { context, tasks } = setup();
    await apply(context, "ticket.delete", { ticketId: "t" });
    expect(tasks.getById).toHaveBeenCalledWith({ id: "actor" }, "t");
    expect(
      await apply(context, "ticket.delete", { ticketId: "key:T" }),
    ).toMatchObject({
      changed: true,
      affectedCount: 2,
      recursive: true,
    });
    await apply(context, "ticket.delete", { ticketId: "key:ABC-1" });
    expect(tasks.getByKey).toHaveBeenCalledWith({ id: "actor" }, "ABC-1");
  });

  it("reports an unchanged archive", async () => {
    const { context, tasks } = setup();
    tasks.archive.mockResolvedValue(0);
    expect(
      await apply(context, "ticket.delete", { ticketId: "key:T" }),
    ).toMatchObject({ changed: false });
  });
});

describe("ticket.assignMilestone", () => {
  it("assigns the next milestone", async () => {
    const { context, tasks } = setup();
    await apply(context, "ticket.assignMilestone", {
      ticketId: "key:T",
      expectedMilestoneId: "m1",
      milestoneId: null,
    });
    expect(tasks.update).toHaveBeenCalledWith(
      { id: "actor" },
      "t",
      expect.objectContaining({ milestoneId: null, reporterId: "creator" }),
    );
  });

  it("refuses a stale expectation", async () => {
    const { context } = setup();
    await expect(
      apply(context, "ticket.assignMilestone", {
        ticketId: "key:T",
        expectedMilestoneId: null,
        milestoneId: "m2",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("ticket.setAssignee", () => {
  const base = {
    ticketId: "key:T",
    expectedAssigneeId: "person-1",
    expectedAssigneeGroupId: null,
  };

  it("rejects an unknown operation", async () => {
    const { context } = setup();
    await expect(apply(context, "ticket.other", base)).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it.each([
    [{ expectedAssigneeId: "person-2" }],
    [{ expectedAssigneeGroupId: "group-1" }],
  ])("refuses a stale expectation %j", async (stale) => {
    const { context } = setup();
    await expect(
      apply(context, "ticket.setAssignee", {
        ...base,
        ...stale,
        targetType: "none",
        targetId: null,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("treats an invisible current assignee as unset", async () => {
    const { context, tasks } = setup({ assigneeId: "hidden" });
    await apply(context, "ticket.setAssignee", {
      ...base,
      expectedAssigneeId: null,
      targetType: "none",
      targetId: null,
    });
    expect(tasks.update).toHaveBeenCalledWith(
      { id: "actor" },
      "t",
      expect.objectContaining({ assigneeId: null, assigneeGroupId: null }),
    );
  });

  it("assigns a person or a group", async () => {
    const { context, tasks } = setup();
    await apply(context, "ticket.setAssignee", {
      ...base,
      targetType: "person",
      targetId: "person-2",
    });
    expect(tasks.update).toHaveBeenLastCalledWith(
      { id: "actor" },
      "t",
      expect.objectContaining({
        assigneeId: "person-2",
        assigneeGroupId: null,
      }),
    );
    await apply(context, "ticket.setAssignee", {
      ...base,
      targetType: "group",
      targetId: "group-1",
    });
    expect(tasks.update).toHaveBeenLastCalledWith(
      { id: "actor" },
      "t",
      expect.objectContaining({ assigneeId: null, assigneeGroupId: "group-1" }),
    );
  });

  it.each([
    [{ targetType: "person", targetId: "zz" }, "NOT_FOUND"],
    [{ targetType: "group", targetId: "zz" }, "NOT_FOUND"],
    [{ targetType: "none", targetId: "x" }, "INVALID_REQUEST"],
    [{ targetType: "other", targetId: "x" }, "INVALID_REQUEST"],
  ])("refuses the target %j", async (target, code) => {
    const { context } = setup();
    await expect(
      apply(context, "ticket.setAssignee", { ...base, ...target }),
    ).rejects.toMatchObject({ code });
  });
});

describe("ticket.setAssignee for departments", () => {
  const department = {
    ticketId: "key:T",
    targetType: "department",
    expectedDepartmentId: "d1",
    targetId: "d2",
  };

  it("moves a ticket to another department", async () => {
    const { context, tasks } = setup();
    expect(await apply(context, "ticket.setAssignee", department)).toEqual({
      id: "t",
      projectId: "p",
      changed: true,
    });
    expect(tasks.setDepartments).toHaveBeenCalledWith({ id: "actor" }, "t", [
      "d2",
    ]);
  });

  it("clears the department and handles an unchanged one", async () => {
    const { context, tasks } = setup();
    await apply(context, "ticket.setAssignee", {
      ...department,
      targetId: null,
    });
    expect(tasks.setDepartments).toHaveBeenCalledWith({ id: "actor" }, "t", []);
    expect(
      await apply(context, "ticket.setAssignee", {
        ...department,
        targetId: "d1",
      }),
    ).toMatchObject({ changed: false });
  });

  it("handles a ticket without department", async () => {
    const { context } = setup({ departmentIds: [] });
    expect(
      await apply(context, "ticket.setAssignee", {
        ...department,
        expectedDepartmentId: null,
        targetId: null,
      }),
    ).toMatchObject({ changed: false });
  });

  it("refuses several departments, stale values and unknown targets", async () => {
    await expect(
      apply(
        setup({ departmentIds: ["d1", "d2"] }).context,
        "ticket.setAssignee",
        department,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      apply(setup().context, "ticket.setAssignee", {
        ...department,
        expectedDepartmentId: "d2",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      apply(setup().context, "ticket.setAssignee", {
        ...department,
        targetId: "zz",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("treats an invisible department as unset", async () => {
    const { context } = setup({ departmentIds: ["hidden"] });
    await expect(
      apply(context, "ticket.setAssignee", {
        ...department,
        expectedDepartmentId: null,
        targetId: "d1",
      }),
    ).resolves.toMatchObject({ changed: true });
  });
});
