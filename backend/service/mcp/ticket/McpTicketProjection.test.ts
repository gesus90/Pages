import { expect, it, vi } from "vitest";

import { WorkItemNotFoundError } from "@/backend/error/WorkItemErrors";

import { McpTicketContext } from "./McpTicketContext";
import {
  currentTicket,
  projectAttachment,
  projectSummary,
  projectTicket,
  toIsoTimestamp,
} from "./McpTicketProjection";

import type { McpTicketDependencies } from "./McpTicketContext";
import type { Label, WorkItemDetail } from "@/definition/Task";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function detail(overrides: Partial<WorkItemDetail> = {}): WorkItemDetail {
  return stub<WorkItemDetail>({
    id: "t1",
    key: "A-1",
    type: "task",
    projectId: "p1",
    projectName: "Project",
    title: "Title",
    description: "Text",
    statusId: "s1",
    statusName: "Open",
    isDone: false,
    priority: "normal",
    assigneeId: null,
    assigneeGroupId: null,
    assigneeGroupName: null,
    createdBy: "u1",
    milestoneId: null,
    milestoneName: null,
    parentId: null,
    parentKey: null,
    parentTitle: null,
    departmentIds: [],
    startAt: null,
    dueAt: null,
    sortOrder: 3,
    archivedAt: null,
    subtaskTotal: 2,
    subtaskCompleted: 1,
    progressPercentage: 50,
    createdAt: "2024-01-02 03:04:05",
    updatedAt: "2024-01-02T03:04:05.000Z",
    completedAt: null,
    ...overrides,
  });
}

const label = stub<Label>({ id: "l1", name: "Bug", color: "#fff" });

function fixture(
  parent: "found" | "missing" | "broken" = "found",
): McpTicketContext {
  const getById = vi.fn(async (actor: User, id: string) => {
    if (id === "parent") {
      if (parent === "missing") throw new WorkItemNotFoundError();
      if (parent === "broken") throw new Error("database down");
      return detail({ id: "parent", type: "epic" });
    }
    return detail();
  });
  const tasks = {
    getById,
    findLabelsForWorkItems: async () => new Map([["t1", [label]]]),
    findSubtasks: async () => [detail({ key: "A-2", title: "Sub" })],
    findChecklistItems: async () => [{ id: "c1", title: "Do", isDone: true }],
    findLinks: async () => [
      {
        id: "k1",
        linkType: "blocks",
        direction: "outgoing",
        linkedWorkItemKey: "A-3",
        linkedWorkItemTitle: "Other",
      },
    ],
    departmentChoices: async () => ({
      available: [{ id: "d1", name: "Dev" }],
    }),
  };
  const attachments = {
    list: async () => [
      {
        id: "f1",
        fileName: "a.txt",
        contentType: "text/plain",
        size: 4,
        createdAt: "2024-05-06 07:08:09",
      },
    ],
  };
  const users = {
    getById: async (id: string) =>
      stub<User>({ id, username: `user-${id}`, displayName: `User ${id}` }),
  };
  return new McpTicketContext(
    stub<User>({ id: "actor" }),
    stub<McpTicketDependencies>({ tasks, attachments, users }),
  );
}

it("converts stored, ISO and unreadable times", () => {
  expect(toIsoTimestamp("2024-01-02 03:04:05")).toBe("2024-01-02T03:04:05Z");
  expect(toIsoTimestamp("2024-01-02T03:04:05+01:00")).toBe(
    "2024-01-02T02:04:05.000Z",
  );
  expect(toIsoTimestamp("garbage")).toBe("garbage");
});

it("projects a minimal ticket with its related records", async () => {
  const ticket = await projectTicket(fixture(), detail());
  expect(ticket).toMatchObject({
    id: "t1",
    project: { id: "p1", name: "Project" },
    status: { id: "s1", name: "Open", isDone: false },
    assignee: null,
    assigneeGroup: null,
    reporter: { username: "user-u1", displayName: "User u1" },
    department: null,
    departments: [],
    parent: null,
    milestone: null,
    labels: [{ id: "l1", name: "Bug", color: "#fff" }],
    startAt: null,
    dueAt: null,
    archived: false,
    progress: { subtaskTotal: 2, subtaskCompleted: 1, percentage: 50 },
    checklist: [{ id: "c1", title: "Do", isDone: true }],
    links: [
      {
        id: "k1",
        type: "blocks",
        direction: "outgoing",
        ticket: { key: "A-3", title: "Other" },
      },
    ],
    attachments: [{ id: "f1", createdAt: "2024-05-06T07:08:09Z" }],
    createdAt: "2024-01-02T03:04:05Z",
    completedAt: null,
  });
  expect(ticket.subtasks).toEqual([
    {
      key: "A-2",
      type: "task",
      title: "Sub",
      status: { id: "s1", name: "Open", isDone: false },
    },
  ]);
});

it("projects a ticket with every optional value", async () => {
  const ticket = await projectTicket(
    fixture(),
    detail({
      assigneeId: "u2",
      assigneeGroupId: "g1",
      assigneeGroupName: "Group",
      milestoneId: "m1",
      milestoneName: "Release",
      parentId: "parent",
      parentKey: "A-0",
      parentTitle: "Epic",
      departmentIds: ["d1", "d2"],
      startAt: "2024-03-01 00:00:00",
      dueAt: "2024-03-09",
      archivedAt: "2024-04-01 00:00:00",
      completedAt: "2024-04-01 00:00:00",
    }),
  );
  expect(ticket).toMatchObject({
    assignee: { username: "user-u2" },
    assigneeGroup: { id: "g1", name: "Group" },
    milestone: { id: "m1", name: "Release" },
    parent: { key: "A-0", type: "epic", title: "Epic" },
    department: { id: "d1", name: "Dev" },
    departments: [
      { id: "d1", name: "Dev" },
      { id: "d2", name: "" },
    ],
    startAt: "2024-03-01",
    dueAt: "2024-03-09",
    archived: true,
    completedAt: "2024-04-01T00:00:00Z",
  });
});

it("falls back to empty names when the joined names are absent", async () => {
  const ticket = await projectTicket(
    fixture(),
    detail({
      assigneeGroupId: "g1",
      milestoneId: "m1",
      parentId: "parent",
      parentKey: "A-0",
    }),
  );
  expect(ticket.assigneeGroup?.name).toBe("");
  expect(ticket.milestone?.name).toBe("");
  expect(ticket.parent?.title).toBe("");
});

it("omits a parent the account cannot see and rethrows other failures", async () => {
  const hidden = detail({ parentId: "parent", parentKey: "A-0" });
  expect((await projectTicket(fixture("missing"), hidden)).parent).toBeNull();
  await expect(projectTicket(fixture("broken"), hidden)).rejects.toThrow(
    "database down",
  );
});

it("omits a parent without a key", async () => {
  const ticket = await projectTicket(
    fixture(),
    detail({ parentId: "parent", parentKey: null }),
  );
  expect(ticket.parent).toBeNull();
});

it("projects a ticket without labels", async () => {
  const context = fixture();
  const ticket = await projectTicket(context, detail({ id: "t9" }));
  expect(ticket.labels).toEqual([]);
});

it("reads a ticket again for the answer", async () => {
  expect((await currentTicket(fixture(), "t1")).key).toBe("A-1");
});

it("projects an attachment", () => {
  expect(
    projectAttachment(
      stub({
        id: "f",
        fileName: "n",
        contentType: "t",
        size: 1,
        createdAt: "2024-01-01 00:00:00",
      }),
    ),
  ).toEqual({
    id: "f",
    fileName: "n",
    contentType: "t",
    size: 1,
    createdAt: "2024-01-01T00:00:00Z",
  });
});

it("projects a search hit", async () => {
  const summary = await projectSummary(
    fixture(),
    detail({ assigneeId: "u2", parentKey: "A-0", archivedAt: "x" }),
    [label],
  );
  expect(summary).toMatchObject({
    key: "A-1",
    assignee: { username: "user-u2" },
    parentKey: "A-0",
    labels: [{ id: "l1" }],
    archived: true,
  });
});
