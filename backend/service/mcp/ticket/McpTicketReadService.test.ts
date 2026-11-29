import { expect, it, vi } from "vitest";

import { McpTicketReadService, projectStatuses } from "./McpTicketReadService";

import type { Mock } from "vitest";
import type { McpTicketContext } from "./McpTicketContext";
import type { McpTicketSearchRequest } from "./McpTicketRequest";

/** A recorded call of a double. */
type Spy = Mock<(...args: unknown[]) => Promise<unknown>>;

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const actor = { id: "actor" };

function item(id: string, number: number): Record<string, unknown> {
  return {
    id,
    key: `A-${number}`,
    number,
    type: "task",
    title: id,
    statusId: "s1",
    statusName: "Open",
    isDone: false,
    priority: "normal",
    assigneeId: null,
    assigneeGroupId: null,
    assigneeGroupName: null,
    parentKey: null,
    milestoneId: null,
    milestoneName: null,
    archivedAt: null,
  };
}

interface Fixture {
  readonly context: McpTicketContext;
  readonly findAll: Spy;
  readonly getProject: Spy;
}

function fixture(canWrite = true, canArchive = true): Fixture {
  const findAll = vi.fn<(...args: unknown[]) => Promise<unknown[]>>(
    async () => [item("c", 3), item("a", 1), item("b", 2)],
  );
  const getHistory = vi.fn(async () => [
    {
      userId: "u1",
      action: "update",
      field: "title",
      oldValue: "x",
      newValue: "y",
      createdAt: "2024-01-01 10:00:00",
    },
    {
      userId: null,
      action: "create",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: "2024-01-02 10:00:00",
    },
  ]);
  const tasks = {
    findAllStatuses: async () => [
      { id: "s2", name: "Done", isDone: true, projectId: null, position: 2 },
      { id: "s1", name: "Open", isDone: false, projectId: "p1", position: 1 },
      { id: "sx", name: "Other", isDone: false, projectId: "p9", position: 0 },
    ],
    findMilestones: async () => [{ id: "m1", name: "Release", extra: 1 }],
    findLabels: async () => [
      { id: "l1", name: "Bug", color: "#fff", extra: 1 },
    ],
    actionPermissions: async () => ({ canWrite }),
    findEligibleAssignees: async () => [
      { username: "ada", displayName: "Ada", id: "u1" },
    ],
    findAssigneeGroups: async () => [
      { id: "g1", name: "In", extra: 1 },
      { id: "g2", name: "Out" },
    ],
    findAssigneeGroupIdsByProject: async () => ({ p1: ["g1"] }),
    departmentChoices: async () => ({
      available: [{ id: "d1", name: "Dev", extra: 1 }],
    }),
    canArchive: async () => canArchive,
    findAll,
    findLabelsForWorkItems: async () =>
      new Map([["a", [{ id: "l1", name: "Bug", color: "#fff" }]]]),
    getHistory,
    findSubtasks: async () => [],
    findChecklistItems: async () => [],
    findLinks: async () => [],
  };
  const getProject = vi.fn(async () => ({}));
  const context = stub<McpTicketContext>({
    actor,
    ticket: async (reference: string) => ({
      ...item(`id-${reference}`, 1),
      projectId: "p1",
      projectName: "Project",
      departmentIds: [],
      parentId: null,
      createdBy: "u1",
      createdAt: "2024-01-01 00:00:00",
      updatedAt: "2024-01-01 00:00:00",
      completedAt: null,
      startAt: null,
      dueAt: null,
    }),
    person: async (id: string | null) =>
      id === null ? null : { username: "ada", displayName: "Ada" },
    requireVisiblePerson: async () => ({ id: "u1" }),
    services: {
      tasks,
      attachments: { list: async () => [] },
      projects: { getById: getProject },
      templates: {
        findVisible: async () => [
          { id: "t1", name: "T", type: "task", extra: 1 },
        ],
      },
    },
  });
  return { context, findAll, getProject };
}

const baseSearch = stub<McpTicketSearchRequest>({
  projectId: "p1",
  limit: 100,
  offset: 0,
});

it("orders the statuses of a project", async () => {
  const { context } = fixture();
  expect((await projectStatuses(context, "p1")).map((s) => s.id)).toEqual([
    "s1",
    "s2",
  ]);
});

it("returns the choices of a project for a writer", async () => {
  const { context, getProject } = fixture();
  const options = await new McpTicketReadService().options(context, "p1");
  expect(getProject).toHaveBeenCalledWith(actor, "p1");
  expect(options).toEqual({
    statuses: [
      { id: "s1", name: "Open", isDone: false },
      { id: "s2", name: "Done", isDone: true },
    ],
    milestones: [{ id: "m1", name: "Release" }],
    labels: [{ id: "l1", name: "Bug", color: "#fff" }],
    templates: [{ id: "t1", name: "T", type: "task" }],
    people: [{ username: "ada", displayName: "Ada" }],
    groups: [{ id: "g1", name: "In" }],
    departments: [{ id: "d1", name: "Dev" }],
  });
});

it("returns no assignable values without the write right", async () => {
  const options = await new McpTicketReadService().options(
    fixture(false).context,
    "p1",
  );
  expect(options).toMatchObject({ people: [], groups: [], departments: [] });
});

it("finds no groups for a project the lookup does not list", async () => {
  const { context } = fixture();
  const tasks = context.services.tasks;
  const empty = stub<McpTicketContext>({
    ...context,
    services: {
      ...context.services,
      tasks: { ...tasks, findAssigneeGroupIdsByProject: async () => ({}) },
    },
  });
  const options = await new McpTicketReadService().options(empty, "p1");
  expect(options.groups).toEqual([]);
});

it("searches with a page, sorted by number", async () => {
  const { context, findAll } = fixture();
  const result = await new McpTicketReadService().search(context, {
    ...baseSearch,
    offset: 1,
    limit: 1,
  });
  expect(result.total).toBe(3);
  expect(result.tickets.map((ticket) => ticket.key)).toEqual(["A-2"]);
  expect(findAll).toHaveBeenCalledWith(actor, {
    projectIds: ["p1"],
    archived: "active",
    search: undefined,
    searchDescription: false,
    type: undefined,
    statusId: undefined,
    assigneeId: undefined,
    assigneeGroupId: undefined,
    labelIds: undefined,
    milestoneId: undefined,
    parentId: undefined,
  });
});

it("searches with every filter", async () => {
  const { context, findAll } = fixture();
  const result = await new McpTicketReadService().search(context, {
    ...baseSearch,
    text: "hello",
    type: "task",
    statusId: "s1",
    assignee: "ada",
    assigneeGroupId: "g1",
    labelId: "l1",
    milestoneId: "m1",
    parent: "A-0",
    archived: "1",
  });
  expect(result.tickets[0]?.labels).toEqual([
    { id: "l1", name: "Bug", color: "#fff" },
  ]);
  expect(findAll).toHaveBeenCalledWith(actor, {
    projectIds: ["p1"],
    archived: "archived",
    search: "hello",
    searchDescription: true,
    type: "task",
    statusId: "s1",
    assigneeId: "u1",
    assigneeGroupId: "g1",
    labelIds: ["l1"],
    milestoneId: "m1",
    parentId: "id-A-0",
  });
});

it("refuses archived tickets without the archive right", async () => {
  await expect(
    new McpTicketReadService().search(fixture(true, false).context, {
      ...baseSearch,
      archived: "1",
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it.each([
  [{ statusId: "nope" }],
  [{ milestoneId: "nope" }],
  [{ labelId: "nope" }],
  [{ assigneeGroupId: "nope" }],
])("rejects an unknown filter value %j", async (filter) => {
  await expect(
    new McpTicketReadService().search(fixture().context, {
      ...baseSearch,
      ...filter,
    }),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("reads a ticket", async () => {
  const ticket = await new McpTicketReadService().read(
    fixture().context,
    "A-1",
  );
  expect(ticket).toMatchObject({ id: "id-A-1", key: "A-1" });
});

it("reads the activity newest first", async () => {
  const entries = await new McpTicketReadService().history(
    fixture().context,
    "A-1",
  );
  expect(entries).toEqual([
    {
      user: null,
      action: "create",
      field: null,
      oldValue: null,
      newValue: null,
      createdAt: "2024-01-02T10:00:00Z",
    },
    {
      user: { username: "ada", displayName: "Ada" },
      action: "update",
      field: "title",
      oldValue: "x",
      newValue: "y",
      createdAt: "2024-01-01T10:00:00Z",
    },
  ]);
});
