import { expect, it, vi } from "vitest";

import { McpTicketLifecycleService } from "./McpTicketLifecycleService";

import type { Mock } from "vitest";
import type { McpTicketContext } from "./McpTicketContext";
import type { McpTicketReference } from "./McpTicketContract";
import type { WorkItemDetail } from "@/definition/Task";

/** A recorded call of a double. */
type Spy = Mock<(...args: unknown[]) => Promise<unknown>>;

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function detail(
  id: string,
  type = "epic",
  archivedAt: string | null = null,
): WorkItemDetail {
  return stub<WorkItemDetail>({
    id,
    key: id.toUpperCase(),
    title: `Title ${id}`,
    type,
    projectId: "p1",
    archivedAt,
    departmentIds: [],
    assigneeId: null,
    createdBy: "u1",
    createdAt: "2024-01-01 00:00:00",
    updatedAt: "2024-01-01 00:00:00",
    completedAt: null,
    startAt: null,
    dueAt: null,
  });
}

const children: Record<string, WorkItemDetail[]> = {
  root: [detail("kid1"), detail("kid2", "task", "2024-01-01")],
  kid1: [detail("grand")],
};

interface Fixture {
  readonly context: McpTicketContext;
  readonly tasks: Record<
    string,
    Spy | ((...args: never[]) => Promise<unknown>)
  >;
}

function fixture(
  ticket: WorkItemDetail,
  canArchive = true,
  canDelete = true,
): Fixture {
  const tasks = {
    describeDescendants: vi.fn(async () => ({ canArchive })),
    actionPermissions: async () => ({ canDelete }),
    archive: vi.fn(async () => 3),
    deletePermanently: vi.fn(async () => undefined),
    requireArchivableWorkItem: vi.fn(async () => undefined),
    restoreWithImpact: vi.fn(async () => ({ changedCount: 2 })),
    findAll: vi.fn(
      async (
        actor: unknown,
        options: { parentId: string; archived: "active" | "all" },
      ) =>
        (children[options.parentId] ?? []).filter(
          (child) => options.archived === "all" || child.archivedAt === null,
        ),
    ),
    getById: async () => ticket,
    findLabelsForWorkItems: async () => new Map(),
    findSubtasks: async () => [],
    findChecklistItems: async () => [],
    findLinks: async () => [],
  };
  const context = stub<McpTicketContext>({
    actor: { id: "actor" },
    ticket: async () => ticket,
    person: async () => null,
    services: { tasks, attachments: { list: async () => [] } },
  });
  return { context, tasks };
}

const service = new McpTicketLifecycleService();
function reference(id: string, title = `Title ${id}`): McpTicketReference {
  return {
    key: id.toUpperCase(),
    title,
  };
}

it("asks which active tickets an archive reaches", async () => {
  const { context } = fixture(detail("root"));
  expect(await service.archive(context, "ROOT", {})).toEqual({
    confirmationRequired: true,
    ticket: reference("root"),
    affected: [reference("root"), reference("kid1"), reference("grand")],
  });
});

it("asks about the ticket alone when the children stay", async () => {
  const { context } = fixture(detail("root"));
  expect(
    await service.archive(context, "ROOT", { children: "keep" }),
  ).toMatchObject({
    affected: [reference("root")],
  });
});

it("drops an already archived ticket from the question", async () => {
  const { context } = fixture(detail("root", "epic", "2024-01-01"));
  expect(await service.archive(context, "ROOT", {})).toMatchObject({
    affected: [reference("kid1"), reference("grand")],
  });
});

it("archives after confirmation and refuses without the right", async () => {
  const { context, tasks } = fixture(detail("root"));
  expect(
    await service.archive(context, "ROOT", {
      confirmed: true,
      children: "keep",
    }),
  ).toEqual({ archived: 3 });
  expect(tasks.archive).toHaveBeenCalledWith(context.actor, "root", "keep");
  await expect(
    service.archive(fixture(detail("root"), false).context, "ROOT", {}),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("rejects keeping the subtasks of a task", async () => {
  const { context } = fixture(detail("t", "task"));
  await expect(
    service.archive(context, "T", { children: "keep" }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  await expect(
    service.delete(context, "T", { children: "keep" }),
  ).rejects.toMatchObject({ code: "invalid_request" });
});

it("restores a ticket", async () => {
  const { context, tasks } = fixture(detail("root"));
  const result = await service.restore(context, "ROOT");
  expect(tasks.requireArchivableWorkItem).toHaveBeenCalledWith(
    context.actor,
    "root",
  );
  expect(result.restored).toBe(2);
  expect(result.ticket.id).toBe("root");
});

it("asks which tickets a deletion reaches, archived ones included", async () => {
  const { context, tasks } = fixture(detail("root"));
  expect(await service.delete(context, "ROOT", {})).toEqual({
    confirmationRequired: true,
    ticket: reference("root"),
    affected: [
      reference("root"),
      reference("kid1"),
      reference("kid2"),
      reference("grand"),
    ],
  });
  expect(tasks.describeDescendants).toHaveBeenCalled();
});

it("deletes after confirmation and refuses a non-administrator", async () => {
  const { context, tasks } = fixture(detail("root"));
  expect(await service.delete(context, "ROOT", { confirmed: true })).toEqual({
    deleted: true,
  });
  expect(tasks.deletePermanently).toHaveBeenCalledWith(
    context.actor,
    "root",
    "include",
  );
  await expect(
    service.delete(fixture(detail("root"), true, false).context, "ROOT", {}),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("lists the archive scope of a ticket", async () => {
  const { context } = fixture(detail("root"));
  const scope = await service.archiveScope(context, detail("root"));
  expect(scope.map((item) => item.id)).toEqual(["root", "kid1", "grand"]);
});
