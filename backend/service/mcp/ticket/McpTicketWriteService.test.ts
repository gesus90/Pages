import { expect, it, vi } from "vitest";

import { McpTicketWriteService } from "./McpTicketWriteService";

import type { Mock } from "vitest";
import type { McpTicketContext } from "./McpTicketContext";

/** A recorded call of a double. */
type Spy = Mock<(...args: unknown[]) => Promise<unknown>>;

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function detail(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "t1",
    key: "A-1",
    type: "task",
    projectId: "p1",
    projectName: "P",
    title: "Title",
    description: "Text",
    statusId: "s1",
    statusName: "S",
    isDone: false,
    priority: "normal",
    assigneeId: null,
    assigneeGroupId: null,
    createdBy: "u1",
    milestoneId: null,
    parentId: null,
    parentKey: null,
    departmentIds: [] as string[],
    archivedAt: null,
    createdAt: "2024-01-01 00:00:00",
    updatedAt: "2024-01-01 00:00:00",
    completedAt: null,
    startAt: null,
    dueAt: null,
    ...overrides,
  };
}

const template = {
  id: "tpl",
  type: "epic",
  title: "Template title",
  description: "Template text",
  priority: "high",
};

interface Setup {
  readonly ticket?: ReturnType<typeof detail>;
  readonly statuses?: unknown[];
  readonly available?: string[];
  readonly currentLabels?: string[] | null;
}

interface Fixture {
  readonly context: McpTicketContext;
  readonly create: Spy;
  readonly createFromTemplate: Spy;
  readonly update: Spy;
  readonly setDepartments: Spy;
  readonly assignLabel: Spy;
  readonly unassignLabel: Spy;
  readonly updateStatusAndOrder: Spy;
  readonly moveToProject: Spy;
  readonly getProject: Spy;
}

function fixture(setup: Setup = {}): Fixture {
  const ticket = setup.ticket ?? detail();
  const calls = {
    create: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
      id: "new",
    })),
    createFromTemplate: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => ({ id: "new" }),
    ),
    update: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => undefined,
    ),
    setDepartments: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => undefined,
    ),
    assignLabel: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => undefined,
    ),
    unassignLabel: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => undefined,
    ),
    updateStatusAndOrder: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => undefined,
    ),
    moveToProject: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () =>
      detail({ key: "B-1" }),
    ),
    getProject: vi.fn<(...args: unknown[]) => Promise<unknown>>(
      async () => ({}),
    ),
  };
  const labelMap =
    setup.currentLabels === null
      ? new Map()
      : new Map([
          ["t1", (setup.currentLabels ?? []).map((id) => ({ id }))],
          ["new", []],
        ]);
  const tasks = {
    ...calls,
    getById: async () => ticket,
    findAllStatuses: async () =>
      setup.statuses ?? [
        { id: "s2", projectId: null, position: 2 },
        { id: "s1", projectId: "p1", position: 1 },
      ],
    findLabels: async () => [{ id: "l1" }, { id: "l2" }, { id: "l3" }],
    findLabelsForWorkItems: async () => labelMap,
    findSubtasks: async () => [],
    findChecklistItems: async () => [],
    findLinks: async () => [],
    departmentChoices: async () => ({
      available: (setup.available ?? ["d1", "d2", "d3"]).map((id) => ({
        id,
        name: id,
      })),
    }),
  };
  const context = stub<McpTicketContext>({
    actor: { id: "actor" },
    ticket: async () => ticket,
    person: async () => null,
    requireAssignablePerson: async () => "assignee-id",
    requireVisiblePerson: async () => ({ id: "reporter-id" }),
    services: {
      tasks,
      attachments: { list: async () => [] },
      projects: { getById: calls.getProject },
      templates: {
        findVisible: async () => [template],
        createFromTemplate: calls.createFromTemplate,
      },
    },
  });
  return { context, ...calls };
}

const service = new McpTicketWriteService();

it("creates a minimal ticket in the first status", async () => {
  const { context, create, getProject } = fixture();
  const created = await service.create(context, {
    projectId: "p1",
    type: "task",
    title: "New",
  });
  expect(created.id).toBe("t1");
  expect(getProject).toHaveBeenCalledWith(context.actor, "p1");
  expect(create).toHaveBeenCalledWith(context.actor, {
    type: "task",
    title: "New",
    description: "",
    priority: "normal",
    assigneeId: null,
    parentId: null,
    statusId: "s1",
    assigneeGroupId: null,
    departmentIds: [],
    milestoneId: null,
    startAt: null,
    dueAt: null,
    projectId: "p1",
  });
});

it("creates a ticket with every value and its labels", async () => {
  const { context, create, assignLabel } = fixture();
  await service.create(context, {
    projectId: "p1",
    type: "task",
    title: "New",
    description: "D",
    priority: "low",
    statusId: "s2",
    assignee: "ada",
    parent: "A-0",
    assigneeGroupId: null,
    departmentId: "d1",
    milestoneId: "m1",
    startAt: "2024-01-01",
    dueAt: "2024-01-02",
    labelIds: ["l1", "l2"],
  });
  expect(create).toHaveBeenCalledWith(
    context.actor,
    expect.objectContaining({
      assigneeId: "assignee-id",
      parentId: "t1",
      statusId: "s2",
      departmentIds: ["d1"],
      milestoneId: "m1",
      startAt: "2024-01-01",
      dueAt: "2024-01-02",
      description: "D",
      priority: "low",
    }),
  );
  expect(assignLabel).toHaveBeenCalledTimes(2);
  expect(assignLabel).toHaveBeenCalledWith(context.actor, "new", "l2");
});

it("accepts a department list and null person and parent", async () => {
  const { context, create } = fixture();
  await service.create(context, {
    projectId: "p1",
    type: "task",
    title: "New",
    assignee: null,
    parent: null,
    assigneeGroupId: "g1",
    departmentIds: ["d1", "d2"],
  });
  expect(create).toHaveBeenCalledWith(
    context.actor,
    expect.objectContaining({
      assigneeId: null,
      parentId: null,
      assigneeGroupId: "g1",
      departmentIds: ["d1", "d2"],
    }),
  );
});

it("presets a new ticket from a template", async () => {
  const { context, create, createFromTemplate } = fixture();
  await service.create(context, { projectId: "p1", templateId: "tpl" });
  expect(create).not.toHaveBeenCalled();
  expect(createFromTemplate).toHaveBeenCalledWith(
    context.actor,
    "tpl",
    expect.objectContaining({
      type: "epic",
      title: "Template title",
      description: "Template text",
      priority: "high",
    }),
  );
  await service.create(context, {
    projectId: "p1",
    templateId: "tpl",
    type: "task",
    title: "Own",
    description: "Own text",
    priority: "low",
  });
  expect(createFromTemplate).toHaveBeenLastCalledWith(
    context.actor,
    "tpl",
    expect.objectContaining({
      type: "task",
      title: "Own",
      description: "Own text",
      priority: "low",
    }),
  );
});

it.each([
  [{ projectId: "p1", title: "x" }, "invalid_request"],
  [{ projectId: "p1", type: "task" }, "invalid_request"],
  [{ projectId: "p1", templateId: "zz" }, "not_found"],
  [
    { projectId: "p1", type: "task", title: "x", labelIds: ["zz"] },
    "not_found",
  ],
  [
    {
      projectId: "p1",
      type: "task",
      title: "x",
      assignee: "a",
      assigneeGroupId: "g",
    },
    "invalid_request",
  ],
  [
    {
      projectId: "p1",
      type: "task",
      title: "x",
      departmentId: "d1",
      departmentIds: ["d1"],
    },
    "invalid_request",
  ],
] as const)("rejects the create body %j", async (request, code) => {
  await expect(
    service.create(fixture().context, stub(request)),
  ).rejects.toMatchObject({ code });
});

it("rejects a create in a project without a status", async () => {
  await expect(
    service.create(fixture({ statuses: [] }).context, {
      projectId: "p1",
      type: "task",
      title: "x",
    }),
  ).rejects.toMatchObject({ code: "invalid_request" });
});

it("changes the fields of a ticket", async () => {
  const { context, update, setDepartments, assignLabel } = fixture();
  await service.patch(context, "A-1", {
    title: "New",
    expected: { title: "Title" },
  });
  expect(update).toHaveBeenCalledWith(
    context.actor,
    "t1",
    expect.objectContaining({ title: "New" }),
  );
  expect(setDepartments).not.toHaveBeenCalled();
  expect(assignLabel).not.toHaveBeenCalled();
});

it("rejects a conflict before writing and a change of an archived ticket", async () => {
  const { context, update } = fixture();
  await expect(
    service.patch(context, "A-1", { title: "New", expected: { title: "Old" } }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(update).not.toHaveBeenCalled();
  await expect(
    service.patch(
      fixture({ ticket: detail({ archivedAt: "x" }) }).context,
      "A-1",
      {
        title: "x",
      },
    ),
  ).rejects.toMatchObject({ code: "invalid_request" });
  await expect(
    service.patch(context, "A-1", { assignee: "a", assigneeGroupId: "g" }),
  ).rejects.toMatchObject({ code: "invalid_request" });
});

it("sets departments and labels without the complete edit", async () => {
  const { context, update, setDepartments, assignLabel, unassignLabel } =
    fixture({
      ticket: detail({ departmentIds: ["d1", "d2"] }),
      currentLabels: ["l1", "l2"],
    });
  await service.patch(context, "A-1", {
    departmentIds: ["d1", "d3"],
    labelIds: ["l2", "l3"],
  });
  expect(update).not.toHaveBeenCalled();
  expect(setDepartments).toHaveBeenCalledTimes(1);
  expect(setDepartments).toHaveBeenCalledWith(
    context.actor,
    "t1",
    ["d1", "d3"],
    ["d1", "d2"],
  );
  expect(unassignLabel).toHaveBeenCalledTimes(1);
  expect(unassignLabel).toHaveBeenCalledWith(context.actor, "t1", "l1");
  expect(assignLabel).toHaveBeenCalledTimes(1);
  expect(assignLabel).toHaveBeenCalledWith(context.actor, "t1", "l3");
});

it("assigns every label of a ticket that has none", async () => {
  const { context, assignLabel, unassignLabel } = fixture({
    currentLabels: null,
  });
  await service.patch(context, "A-1", { labelIds: ["l1"] });
  expect(assignLabel).toHaveBeenCalledWith(context.actor, "t1", "l1");
  expect(unassignLabel).not.toHaveBeenCalled();
});

it("maps the single department field to a list", async () => {
  const { context, setDepartments } = fixture({
    ticket: detail({ departmentIds: ["d1"] }),
  });
  await service.patch(context, "A-1", { departmentId: null });
  expect(setDepartments).toHaveBeenLastCalledWith(
    context.actor,
    "t1",
    [],
    ["d1"],
  );
  await service.patch(context, "A-1", { departmentId: "d2" });
  expect(setDepartments).toHaveBeenLastCalledWith(
    context.actor,
    "t1",
    ["d2"],
    ["d1"],
  );
});

it("lets the department action decide a department the account cannot choose", async () => {
  const { context, setDepartments } = fixture({
    ticket: detail({ departmentIds: ["d1"] }),
    available: ["d1"],
  });
  await service.patch(context, "A-1", { departmentIds: ["d1", "d9"] });
  expect(setDepartments).toHaveBeenCalledTimes(2);
  const hidden = fixture({
    ticket: detail({ departmentIds: ["d9"] }),
    available: ["d1"],
  });
  await service.patch(hidden.context, "A-1", { departmentIds: ["d1"] });
  expect(hidden.setDepartments).toHaveBeenCalledTimes(2);
  const emptied = fixture({
    ticket: detail({ departmentIds: ["d9"] }),
    available: [],
  });
  await service.patch(emptied.context, "A-1", { departmentIds: [] });
  expect(emptied.setDepartments).toHaveBeenCalledTimes(1);
});

it("validates the labels of a patch before writing", async () => {
  const { context, update } = fixture();
  await expect(
    service.patch(context, "A-1", { title: "x", labelIds: ["zz"] }),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(update).not.toHaveBeenCalled();
});

it("places a ticket on the board", async () => {
  const { context, updateStatusAndOrder } = fixture();
  await service.position(context, "A-1", { statusId: "s2", sortOrder: 4 });
  expect(updateStatusAndOrder).toHaveBeenCalledWith(
    context.actor,
    "t1",
    "s2",
    4,
  );
});

it("moves a ticket to another project", async () => {
  const { context, moveToProject } = fixture();
  const moved = await service.move(context, "A-1", "p2");
  expect(moveToProject).toHaveBeenCalledWith(context.actor, "t1", "p2");
  expect(moved.key).toBe("B-1");
});
