import { expect, it, vi } from "vitest";

import {
  changesTicketFields,
  requireActiveTicket,
  requireExpected,
  requireLabels,
  resolveReferences,
  updateInput,
} from "./McpTicketChange";

import type { Mock } from "vitest";
import type { McpTicketContext } from "./McpTicketContext";
import type { McpTicketReferences } from "./McpTicketChange";
import type { McpTicketPatchRequest } from "./McpTicketRequest";
import type { WorkItemDetail } from "@/definition/Task";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function detail(overrides: Partial<WorkItemDetail> = {}): WorkItemDetail {
  return stub<WorkItemDetail>({
    id: "t1",
    projectId: "p1",
    title: "Title",
    description: "Text",
    statusId: "s1",
    priority: "normal",
    assigneeId: "u1",
    assigneeGroupId: null,
    createdBy: "u2",
    milestoneId: "m1",
    parentId: "pp",
    parentKey: "A-9",
    departmentIds: ["d1"],
    startAt: "2024-01-01 10:00:00",
    dueAt: null,
    archivedAt: null,
    ...overrides,
  });
}

const names: Record<string, string> = { u1: "Ada", u2: "Bob" };

interface ContextDouble {
  readonly value: McpTicketContext;
  readonly requireAssignablePerson: Mock<() => Promise<string>>;
  readonly requireVisiblePerson: Mock<() => Promise<{ id: string }>>;
  readonly ticket: Mock<() => Promise<{ id: string }>>;
  readonly findLabels: Mock<() => Promise<{ id: string }[]>>;
}

function context(): ContextDouble {
  const requireAssignablePerson = vi.fn(async () => "assignee-id");
  const requireVisiblePerson = vi.fn(async () => ({ id: "reporter-id" }));
  const ticket = vi.fn(async () => ({ id: "parent-id" }));
  const findLabels = vi.fn(async () => [{ id: "l1" }, { id: "l2" }]);
  const value = stub<McpTicketContext>({
    person: async (id: string | null) =>
      id === null || names[id] === undefined ? null : { username: names[id] },
    requireAssignablePerson,
    requireVisiblePerson,
    ticket,
    services: {
      tasks: {
        findLabelsForWorkItems: async () =>
          new Map([["t1", [{ id: "l2" }, { id: "l1" }]]]),
        findLabels,
      },
    },
  });
  return {
    value,
    requireAssignablePerson,
    requireVisiblePerson,
    ticket,
    findLabels,
  };
}

it("accepts expected values that still hold", async () => {
  await requireExpected(
    context().value,
    detail({
      departmentIds: [],
      assigneeId: null,
      createdBy: "x",
      startAt: null,
    }),
    {
      title: "Title",
      description: "Text",
      statusId: "s1",
      priority: "normal",
      assignee: null,
      assigneeGroupId: null,
      departmentId: null,
      departmentIds: [],
      parent: "a-9",
      milestoneId: "m1",
      startAt: null,
      dueAt: null,
      labelIds: ["l1", "l2"],
    },
  );
  await requireExpected(context().value, detail(), {
    assignee: "ADA",
    reporter: "bob",
    departmentId: "d1",
    startAt: "2024-01-01",
  });
});

it("conflicts when the reporter account is gone", async () => {
  await expect(
    requireExpected(context().value, detail({ createdBy: "gone" }), {
      reporter: "zed",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("skips values the client does not name", async () => {
  await requireExpected(context().value, detail(), {});
});

it.each([
  [{ title: "Other" }],
  [{ assignee: "bob" }],
  [{ departmentIds: ["d2"] }],
  [{ labelIds: ["l1"] }],
])("raises a conflict for a changed value %j", async (expected) => {
  await expect(
    requireExpected(context().value, detail(), expected),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("conflicts on the old department field with several departments", async () => {
  await expect(
    requireExpected(context().value, detail({ departmentIds: ["a", "b"] }), {
      departmentId: "a",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
});

it("conflicts on a labelless ticket when the client read labels", async () => {
  const bare = stub<McpTicketContext>({
    services: { tasks: { findLabelsForWorkItems: async () => new Map() } },
  });
  await expect(
    requireExpected(bare, detail(), { labelIds: ["l1"] }),
  ).rejects.toMatchObject({ code: "conflict" });
  await requireExpected(bare, detail(), { labelIds: [] });
});

it("detects a change of the fields of the complete edit", () => {
  expect(changesTicketFields({ title: "A" })).toBe(true);
  expect(changesTicketFields({ labelIds: [] })).toBe(false);
});

it("resolves an assignee to a person and clears the group", async () => {
  const { value, requireAssignablePerson } = context();
  const references = await resolveReferences(value, detail(), {
    assignee: "ada",
    reporter: "bob",
    parent: "a-1",
  });
  expect(references).toEqual({
    assigneeId: "assignee-id",
    assigneeGroupId: null,
    reporterId: "reporter-id",
    parentId: "parent-id",
  });
  expect(requireAssignablePerson).toHaveBeenCalledWith("p1", "ada");
});

it("resolves a group, clears the person and detaches the parent", async () => {
  const references = await resolveReferences(context().value, detail(), {
    assigneeGroupId: "g1",
    parent: null,
  });
  expect(references).toEqual({
    assigneeId: null,
    assigneeGroupId: "g1",
    reporterId: "u2",
    parentId: null,
  });
});

it("keeps or clears the assignment when none is named", async () => {
  const ticket = detail({ assigneeGroupId: "g0" });
  expect(await resolveReferences(context().value, ticket, {})).toMatchObject({
    assigneeId: "u1",
    assigneeGroupId: "g0",
    parentId: "pp",
  });
  expect(
    await resolveReferences(context().value, ticket, {
      assignee: null,
      assigneeGroupId: null,
    }),
  ).toMatchObject({ assigneeId: null, assigneeGroupId: null });
});

it("builds the complete edit with kept and changed values", () => {
  const references = stub<McpTicketReferences>({ assigneeId: "r" });
  const kept = updateInput(detail(), {}, references);
  expect(kept).toMatchObject({
    assigneeId: "r",
    title: "Title",
    description: undefined,
    baseDescription: undefined,
    statusId: "s1",
    priority: "normal",
    milestoneId: "m1",
    startAt: "2024-01-01 10:00:00",
    dueAt: null,
  });
  const request: McpTicketPatchRequest = {
    title: "New",
    description: "D",
    statusId: "s2",
    priority: "high",
    milestoneId: null,
    startAt: null,
    dueAt: "2024-02-02",
  };
  expect(updateInput(detail(), request, references)).toMatchObject({
    title: "New",
    description: "D",
    baseDescription: "Text",
    statusId: "s2",
    priority: "high",
    milestoneId: null,
    startAt: null,
    dueAt: "2024-02-02",
  });
});

it("rejects a change of an archived ticket", () => {
  requireActiveTicket(detail());
  expect(() => requireActiveTicket(detail({ archivedAt: "x" }))).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
});

it("checks labels against the catalog", async () => {
  const { value, findLabels } = context();
  await requireLabels(value, []);
  expect(findLabels).not.toHaveBeenCalled();
  await requireLabels(value, ["l1"]);
  await expect(requireLabels(value, ["l1", "zz"])).rejects.toMatchObject({
    code: "not_found",
  });
});
