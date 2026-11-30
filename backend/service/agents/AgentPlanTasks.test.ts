import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "@/backend/error/ProjectErrors";
import {
  WorkItemAccessDeniedError,
  WorkItemNotFoundError,
} from "@/backend/error/WorkItemErrors";

import { AgentPlanTasks } from "./AgentPlanTasks";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/task/TicketChecklist", () => ({
  materializeTicketChecklist: vi.fn(() => "checklist"),
}));

const actor = { id: "user", isActive: true };

const tasks = {
  findAll: vi.fn(),
  getById: vi.fn(),
  findChecklistItems: vi.fn(),
};
const users = { getById: vi.fn() };

function service(): AgentPlanTasks {
  return new AgentPlanTasks(tasks, users);
}

function ticket(overrides: object = {}): object {
  return {
    id: "t1",
    key: "K-1",
    title: "Title",
    description: "Body",
    type: "task",
    projectId: "project",
    archivedAt: null,
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  users.getById.mockResolvedValue(actor);
});

describe.each([
  ["list", (s: AgentPlanTasks) => s.list("user", "project")],
  ["checklist", (s: AgentPlanTasks) => s.checklist("user", "project", "t1")],
  ["snapshot", (s: AgentPlanTasks) => s.snapshot("user", "project", "t1")],
  ["requireReadable", (s: AgentPlanTasks) => s.requireReadable("user", "t1")],
])("%s access", (label, call) => {
  it.each([null, { isActive: false }])("refuses actor %j", async (user) => {
    users.getById.mockResolvedValue(user);
    await expect(call(service())).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });
});

describe("list", () => {
  it("lists tasks and subtasks only", async () => {
    tasks.findAll.mockResolvedValue([
      {
        ...ticket(),
        parentId: null,
        statusKey: "s",
        statusName: "S",
        isDone: false,
        createdAt: "c",
      },
      {
        ...ticket({ id: "t2", type: "subtask" }),
        parentId: "t1",
        statusKey: "s",
        statusName: "S",
        isDone: true,
        createdAt: "c",
      },
      { ...ticket({ id: "t3", type: "epic" }) },
    ]);
    const items = await service().list("user", "project");
    expect(items.map((item) => item.id)).toEqual(["t1", "t2"]);
    expect(items[0]).toEqual({
      id: "t1",
      key: "K-1",
      title: "Title",
      type: "task",
      parentId: null,
      statusKey: "s",
      statusName: "S",
      isDone: false,
      createdAt: "c",
      updatedAt: "2026-01-01",
    });
    expect(tasks.findAll).toHaveBeenCalledWith(actor, {
      projectIds: ["project"],
      archived: "active",
    });
  });
});

describe("checklist", () => {
  it("materializes the checklist of a bound ticket", async () => {
    tasks.getById.mockResolvedValue(ticket());
    tasks.findChecklistItems.mockResolvedValue([]);
    await expect(service().checklist("user", "project", "t1")).resolves.toEqual(
      {
        id: "t1",
        key: "K-1",
        title: "Title",
        checklist: "checklist",
      },
    );
  });

  it.each([
    ["another project", { projectId: "other" }],
    ["an archived ticket", { archivedAt: "x" }],
  ])("refuses %s", async (label, overrides) => {
    tasks.getById.mockResolvedValue(ticket(overrides));
    await expect(
      service().checklist("user", "project", "t1"),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });

  it("maps other failures to an invalid binding", async () => {
    tasks.getById.mockRejectedValue(new Error("boom"));
    await expect(
      service().checklist("user", "project", "t1"),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });
});

describe("snapshot", () => {
  it("captures the markdown and revision", async () => {
    tasks.getById.mockResolvedValue(ticket({ type: "subtask" }));
    await expect(service().snapshot("user", "project", "t1")).resolves.toEqual({
      id: "t1",
      markdown: "# K-1: Title\n\nBody",
      version: "2026-01-01",
    });
  });

  it.each([
    ["another project", { projectId: "other" }],
    ["an archived ticket", { archivedAt: "x" }],
    ["an epic", { type: "epic" }],
  ])("refuses %s", async (label, overrides) => {
    tasks.getById.mockResolvedValue(ticket(overrides));
    await expect(
      service().snapshot("user", "project", "t1"),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });

  it("maps other failures to an invalid binding", async () => {
    tasks.getById.mockRejectedValue(new Error("boom"));
    await expect(
      service().snapshot("user", "project", "t1"),
    ).rejects.toMatchObject({ code: "plan_binding_invalid" });
  });
});

describe("requireReadable", () => {
  it("accepts a visible ticket", async () => {
    tasks.getById.mockResolvedValue(ticket());
    await expect(
      service().requireReadable("user", "t1"),
    ).resolves.toBeUndefined();
  });

  it.each([
    new WorkItemNotFoundError(),
    new WorkItemAccessDeniedError(),
    new ProjectNotFoundError(),
    new ProjectAccessDeniedError(),
  ])("maps %s to access denied", async (error) => {
    tasks.getById.mockRejectedValue(error);
    await expect(service().requireReadable("user", "t1")).rejects.toMatchObject(
      { code: "plan_access_denied" },
    );
  });

  it("rethrows unexpected failures", async () => {
    tasks.getById.mockRejectedValue(new Error("boom"));
    await expect(service().requireReadable("user", "t1")).rejects.toThrow(
      "boom",
    );
  });
});
