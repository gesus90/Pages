import { expect, it, vi } from "vitest";

import { McpTicketDetailService } from "./McpTicketDetailService";

import type { McpTicketContext } from "./McpTicketContext";
import type { UploadedFile } from "@/backend/service/wiki/WikiAttachmentService";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const attachment = {
  id: "f1",
  fileName: "a.txt",
  contentType: "text/plain",
  size: 4,
  createdAt: "2024-01-01 00:00:00",
};

interface Fixture {
  readonly context: McpTicketContext;
  readonly tasks: Record<string, unknown>;
  readonly attachments: Record<string, unknown>;
}

function fixture(archivedAt: string | null = null): Fixture {
  const tasks = {
    getById: async () => ({
      id: "t1",
      key: "A-1",
      type: "task",
      projectId: "p1",
      projectName: "P",
      title: "T",
      description: "",
      statusId: "s",
      statusName: "S",
      isDone: false,
      priority: "normal",
      assigneeId: null,
      assigneeGroupId: null,
      createdBy: "u1",
      milestoneId: null,
      parentId: null,
      parentKey: null,
      departmentIds: [],
      archivedAt: null,
      createdAt: "2024-01-01 00:00:00",
      updatedAt: "2024-01-01 00:00:00",
      completedAt: null,
      startAt: null,
      dueAt: null,
    }),
    findLabelsForWorkItems: async () => new Map(),
    findSubtasks: async () => [],
    findChecklistItems: vi.fn(async () => [{ id: "c1" }]),
    findLinks: vi.fn(async () => [
      {
        id: "k1",
        linkType: "blocks",
        direction: "outgoing",
        linkedWorkItemKey: "A-2",
      },
      {
        id: "k2",
        linkType: "blocks",
        direction: "incoming",
        linkedWorkItemKey: "A-3",
      },
      {
        id: "k3",
        linkType: "relates_to",
        direction: "incoming",
        linkedWorkItemKey: "A-4",
      },
    ]),
    addChecklistItem: vi.fn(async () => undefined),
    setChecklistItemDone: vi.fn(async () => undefined),
    deleteChecklistItem: vi.fn(async () => undefined),
    addLink: vi.fn(async () => undefined),
    removeLink: vi.fn(async () => undefined),
  };
  const attachments = {
    list: async () => [attachment],
    upload: vi.fn(async () => attachment),
    open: vi.fn(async () => ({ opened: true })),
    remove: vi.fn(async () => undefined),
  };
  const context = stub<McpTicketContext>({
    actor: { id: "actor" },
    ticket: async () => ({ id: "t1", archivedAt }),
    person: async () => null,
    services: { tasks, attachments },
  });
  return { context, tasks, attachments };
}

const service = new McpTicketDetailService();

it("appends a criterion", async () => {
  const { context, tasks } = fixture();
  const ticket = await service.addChecklistItem(context, "A-1", "Do it");
  expect(tasks.addChecklistItem).toHaveBeenCalledWith(
    context.actor,
    "t1",
    "Do it",
  );
  expect(ticket.id).toBe("t1");
});

it("checks, reopens and deletes a criterion of the ticket", async () => {
  const { context, tasks } = fixture();
  await service.setChecklistItemDone(context, "A-1", "c1", true);
  expect(tasks.setChecklistItemDone).toHaveBeenCalledWith(
    context.actor,
    "c1",
    true,
  );
  await service.deleteChecklistItem(context, "A-1", "c1");
  expect(tasks.deleteChecklistItem).toHaveBeenCalledWith(context.actor, "c1");
});

it("rejects a criterion of another ticket", async () => {
  const { context } = fixture();
  await expect(
    service.setChecklistItemDone(context, "A-1", "zz", true),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("rejects changes of an archived ticket", async () => {
  const { context } = fixture("2024-01-01");
  await expect(
    service.addChecklistItem(context, "A-1", "x"),
  ).rejects.toMatchObject({
    code: "invalid_request",
  });
  await expect(
    service.addLink(context, "A-1", { type: "blocks", target: "a-9" }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  await expect(service.removeLink(context, "A-1", "k1")).rejects.toMatchObject({
    code: "invalid_request",
  });
});

it("adds a link with an upper-case target", async () => {
  const { context, tasks } = fixture();
  await service.addLink(context, "A-1", { type: "blocks", target: " a-9 " });
  expect(tasks.addLink).toHaveBeenCalledWith(
    context.actor,
    "t1",
    "A-9",
    "blocks",
  );
});

it("accepts the reverse of a directed link", async () => {
  const { context, tasks } = fixture();
  await service.addLink(context, "A-1", { type: "blocks", target: "A-3" });
  expect(tasks.addLink).toHaveBeenCalled();
});

it.each([
  [{ type: "blocks", target: "a-2" }],
  [{ type: "relates_to", target: "A-4" }],
] as const)("rejects an existing link %j", async (request) => {
  const { context, tasks } = fixture();
  await expect(service.addLink(context, "A-1", request)).rejects.toMatchObject({
    code: "invalid_request",
  });
  expect(tasks.addLink).not.toHaveBeenCalled();
});

it("removes a link of the ticket only", async () => {
  const { context, tasks } = fixture();
  await service.removeLink(context, "A-1", "k1");
  expect(tasks.removeLink).toHaveBeenCalledWith(context.actor, "t1", "k1");
  await expect(service.removeLink(context, "A-1", "zz")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("uploads a file and answers the attachment and the ticket", async () => {
  const { context, attachments } = fixture();
  const file = stub<UploadedFile>({});
  const result = await service.upload(context, "A-1", file);
  expect(attachments.upload).toHaveBeenCalledWith(context.actor, "t1", file);
  expect(result.attachment.createdAt).toBe("2024-01-01T00:00:00Z");
  expect(result.ticket.id).toBe("t1");
});

it("opens and removes an attachment of the ticket", async () => {
  const { context, attachments } = fixture();
  expect(await service.open(context, "A-1", "f1")).toEqual({ opened: true });
  await service.removeAttachment(context, "A-1", "f1");
  expect(attachments.remove).toHaveBeenCalledWith(context.actor, "f1");
  await expect(service.open(context, "A-1", "zz")).rejects.toMatchObject({
    code: "not_found",
  });
});
