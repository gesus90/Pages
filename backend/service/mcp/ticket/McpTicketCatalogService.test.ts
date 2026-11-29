import { expect, it, vi } from "vitest";

import { McpTicketCatalogService } from "./McpTicketCatalogService";

import type { Mock } from "vitest";
import type { McpTicketContext } from "./McpTicketContext";
import type { McpTicketTemplateCreateRequest } from "./McpTicketRequest";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const label = {
  id: "l1",
  name: "Bug",
  color: "#fff",
  createdAt: "x",
  updatedAt: "y",
};

const template = {
  id: "t1",
  name: "Tpl",
  scope: "private",
  departmentIds: ["d0"],
  projectIds: ["p0"],
  type: "task",
  title: "Title",
  description: "D",
  priority: "normal",
  labelIds: ["l1"],
  checklist: ["c"],
  canManage: true,
};

/** A recorded call of a double. */
type Spy = Mock<(...args: unknown[]) => Promise<unknown>>;

interface Fixture {
  readonly context: McpTicketContext;
  readonly tasks: Record<string, Spy | (() => Promise<unknown>)>;
  readonly templates: Record<string, Spy | (() => Promise<unknown>)>;
}

function fixture(canWrite = true): Fixture {
  const tasks = {
    createLabel: vi.fn(async () => label),
    updateLabel: vi.fn(async () => ({ ...label, name: "New" })),
    deleteLabel: vi.fn(async () => undefined),
    findLabels: async () => [label],
    actionPermissions: async () => ({ canWrite }),
    countLabelUsage: async () => new Map([["l1", 4]]),
  };
  const templates = {
    findVisible: async () => [template],
    saveFromTicket: vi.fn(async () => "t1"),
    update: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
  const context = stub<McpTicketContext>({
    actor: { id: "actor" },
    ticket: async () => ({ id: "ticket-id" }),
    services: { tasks, templates },
  });
  return { context, tasks, templates };
}

const service = new McpTicketCatalogService();
const plainLabel = { id: "l1", name: "Bug", color: "#fff" };

it("creates a label", async () => {
  const { context, tasks } = fixture();
  const request = { name: "Bug", color: "#f97316" } as const;
  expect(await service.createLabel(context, request)).toEqual(plainLabel);
  expect(tasks.createLabel).toHaveBeenCalledWith(context.actor, request);
});

it("updates a label keeping unnamed fields", async () => {
  const { context, tasks } = fixture();
  await service.updateLabel(context, "l1", {});
  expect(tasks.updateLabel).toHaveBeenCalledWith(context.actor, "l1", {
    name: "Bug",
    color: "#fff",
  });
  await service.updateLabel(context, "l1", { name: "N", color: "#f97316" });
  expect(tasks.updateLabel).toHaveBeenLastCalledWith(context.actor, "l1", {
    name: "N",
    color: "#f97316",
  });
  await expect(service.updateLabel(context, "zz", {})).rejects.toMatchObject({
    code: "not_found",
  });
});

it("asks before deleting a label and deletes after confirmation", async () => {
  const { context, tasks } = fixture();
  expect(await service.deleteLabel(context, "l1", false)).toEqual({
    confirmationRequired: true,
    label: plainLabel,
    usageCount: 4,
  });
  expect(await service.deleteLabel(context, "l1", true)).toEqual({
    deleted: true,
  });
  expect(tasks.deleteLabel).toHaveBeenCalledWith(context.actor, "l1");
});

it("counts an unused label as zero and needs the write right to ask", async () => {
  const { context, tasks } = fixture();
  const unused = stub<McpTicketContext>({
    ...context,
    services: {
      ...context.services,
      tasks: { ...tasks, countLabelUsage: async () => new Map() },
    },
  });
  expect(await service.deleteLabel(unused, "l1", false)).toMatchObject({
    usageCount: 0,
  });
  await expect(
    service.deleteLabel(fixture(false).context, "l1", false),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("reads a visible template only", async () => {
  const { context } = fixture();
  expect(await service.readTemplate(context, "t1")).toEqual(template);
  await expect(service.readTemplate(context, "zz")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("saves a ticket as a template", async () => {
  const { context, templates } = fixture();
  await service.saveTemplate(context, {
    ticket: "A-1",
    name: "Tpl",
    scope: "departments",
    departmentIds: ["d1"],
  });
  expect(templates.saveFromTicket).toHaveBeenCalledWith(
    context.actor,
    "ticket-id",
    {
      name: "Tpl",
      scope: "departments",
      departmentIds: ["d1"],
      projectIds: [],
    },
  );
  await service.saveTemplate(context, {
    ticket: "A-1",
    name: "Tpl",
    scope: "projects",
    projectIds: ["p1"],
  });
  expect(templates.saveFromTicket).toHaveBeenLastCalledWith(
    context.actor,
    "ticket-id",
    { name: "Tpl", scope: "projects", departmentIds: [], projectIds: ["p1"] },
  );
});

const mismatches: [
  Pick<
    McpTicketTemplateCreateRequest,
    "scope" | "departmentIds" | "projectIds"
  >,
][] = [
  [{ scope: "private", departmentIds: ["d1"] }],
  [{ scope: "departments", projectIds: ["p1"] }],
];

it.each(mismatches)(
  "rejects share targets outside the scope %j",
  async (audience) => {
    await expect(
      service.saveTemplate(fixture().context, {
        ticket: "A-1",
        name: "n",
        ...audience,
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  },
);

it("updates a template keeping unnamed fields", async () => {
  const { context, templates } = fixture();
  await service.updateTemplate(context, "t1", {
    name: "New",
    scope: "all",
    departmentIds: [],
    projectIds: [],
  });
  expect(templates.update).toHaveBeenCalledWith(context.actor, "t1", {
    name: "New",
    scope: "all",
    departmentIds: [],
    projectIds: [],
  });
  await expect(
    service.updateTemplate(context, "t1", { departmentIds: ["d1"] }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  await service.updateTemplate(context, "t1", {});
  expect(templates.update).toHaveBeenLastCalledWith(context.actor, "t1", {
    name: "Tpl",
    scope: "private",
    departmentIds: ["d0"],
    projectIds: ["p0"],
  });
});

it("deletes a template through the service", async () => {
  const { context, templates } = fixture();
  await service.deleteTemplate(context, "t1");
  expect(templates.delete).toHaveBeenCalledWith(context.actor, "t1");
});
