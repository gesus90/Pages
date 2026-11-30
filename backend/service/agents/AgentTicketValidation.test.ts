import { describe, expect, it, vi } from "vitest";

import {
  isAgentMilestoneFieldOperation,
  isAgentMilestoneOperation,
  isAgentTicketFieldOperation,
  isAgentTicketOperation,
  readAgentMilestoneCreate,
  readAgentMilestoneDependencyAdd,
  readAgentMilestoneDependencyRemove,
  readAgentMilestoneFieldChange,
  readAgentMilestonesRead,
  readAgentTicketCreate,
  readAgentTicketDescriptionPatch,
  readAgentTicketDescriptionRange,
  readAgentTicketFieldChange,
  readAgentTicketRead,
  readAgentTicketReference,
  resolveAgentTicketReference,
} from "./AgentTicketValidation";
import type * as AgentTextRangeValidationModule from "./AgentTextRangeValidation";

vi.mock(
  "./AgentTextRangeValidation",
  async (importOriginal): Promise<Record<string, unknown>> => ({
    ...(await importOriginal<typeof AgentTextRangeValidationModule>()),
    readAgentTextPatch: vi.fn(() => ({ patched: true })),
    readAgentTextRangeRequest: vi.fn(() => ({ ranged: true })),
  }),
);

const invalid = { code: "INVALID_REQUEST" };

describe("operation names", () => {
  it("recognizes ticket operations", () => {
    expect(isAgentTicketFieldOperation("ticket.setTitle")).toBe(true);
    expect(isAgentTicketFieldOperation("ticket.create")).toBe(false);
    expect(isAgentTicketFieldOperation(5)).toBe(false);
    expect(isAgentTicketOperation("ticket.create")).toBe(true);
    expect(isAgentTicketOperation("ticket.patchDescription")).toBe(true);
    expect(isAgentTicketOperation("ticket.setStatus")).toBe(true);
    expect(isAgentTicketOperation("other")).toBe(false);
  });

  it("recognizes milestone operations", () => {
    expect(isAgentMilestoneFieldOperation("milestone.setName")).toBe(true);
    expect(isAgentMilestoneFieldOperation("milestone.create")).toBe(false);
    expect(isAgentMilestoneFieldOperation(null)).toBe(false);
    expect(isAgentMilestoneOperation("milestone.create")).toBe(true);
    expect(isAgentMilestoneOperation("milestone.dependency.add")).toBe(true);
    expect(isAgentMilestoneOperation("milestone.dependency.remove")).toBe(true);
    expect(isAgentMilestoneOperation("milestone.setDueAt")).toBe(true);
    expect(isAgentMilestoneOperation("x")).toBe(false);
  });
});

describe("ticket references", () => {
  it.each([
    [" abc-12 ", { key: "ABC-12" }],
    ["/tasks/ab-3", { key: "AB-3" }],
    ["https://host:3000/x/aufgaben/ab-3/?q=1", { key: "AB-3" }],
    ["some-id_1", { id: "some-id_1" }],
    ["not valid!", null],
  ])("resolves %s", (name, expected) => {
    expect(resolveAgentTicketReference(name)).toEqual(expected);
  });

  it("reads a reference or rejects it", () => {
    expect(readAgentTicketReference("T-1")).toEqual({ key: "T-1" });
    expect(() => readAgentTicketReference("no good!")).toThrowError(
      expect.objectContaining(invalid),
    );
    expect(() => readAgentTicketReference(3)).toThrowError(
      expect.objectContaining(invalid),
    );
  });

  it("reads a ticket read", () => {
    expect(readAgentTicketRead({ ticketId: "T-1" })).toEqual({ key: "T-1" });
    expect(() => readAgentTicketRead({})).toThrowError(
      expect.objectContaining(invalid),
    );
  });

  it("reads a description range", () => {
    expect(
      readAgentTicketDescriptionRange({ ticketId: "abc", start: 1 }),
    ).toEqual({ ticket: { id: "abc" }, range: { ranged: true } });
  });
});

describe("readAgentTicketDescriptionPatch", () => {
  const base = {
    operationId: "o",
    ticketId: "T-1",
    expectedDescriptionVersion: "a".repeat(32),
    start: 1,
    end: 2,
    expectedText: "a",
    replacementText: "b",
  };

  it("reads a patch", () => {
    expect(readAgentTicketDescriptionPatch(base)).toEqual({
      operationId: "o",
      ticket: { key: "T-1" },
      expectedVersion: "a".repeat(32),
      patched: true,
    });
  });

  it.each([5, "short"])("rejects the version %j", (version) => {
    expect(() =>
      readAgentTicketDescriptionPatch({
        ...base,
        expectedDescriptionVersion: version,
      }),
    ).toThrowError(expect.objectContaining(invalid));
  });
});

describe("readAgentMilestonesRead", () => {
  it("reads the project", () => {
    expect(readAgentMilestonesRead({ projectId: "p" })).toBe("p");
  });
});

describe("readAgentTicketCreate", () => {
  const base = {
    operationId: "o",
    type: "task",
    title: "T",
    description: "D",
    statusId: null,
    parentId: null,
  };

  it("reads a minimal create", () => {
    expect(readAgentTicketCreate(base)).toEqual({
      operationId: "o",
      projectId: null,
      type: "task",
      title: "T",
      description: "D",
      statusId: null,
      parent: null,
      milestoneId: null,
    });
  });

  it("reads every optional value", () => {
    expect(
      readAgentTicketCreate({
        ...base,
        projectId: "p",
        statusId: "s",
        parentId: "T-2",
        milestoneId: null,
        departmentIds: ["a", "b"],
        assignee: { targetType: "person", targetId: "u" },
      }),
    ).toMatchObject({
      projectId: "p",
      statusId: "s",
      parent: { key: "T-2" },
      departmentIds: ["a", "b"],
      assignee: { targetType: "person", targetId: "u" },
    });
    expect(
      readAgentTicketCreate({ ...base, departmentId: null, assignee: null }),
    ).toMatchObject({ departmentId: null, assignee: null });
    expect(
      readAgentTicketCreate({
        ...base,
        assignee: { targetType: "group", targetId: "g" },
      }),
    ).toMatchObject({ assignee: { targetType: "group", targetId: "g" } });
    expect(
      readAgentTicketCreate({
        ...base,
        assignee: { targetType: "none", targetId: null },
      }),
    ).toMatchObject({ assignee: { targetType: "none", targetId: null } });
  });

  it.each([
    {
      name: "both department forms",
      override: { departmentId: "a", departmentIds: [] },
    },
    { name: "unknown type", override: { type: "nope" } },
    { name: "non-text title", override: { title: 1 } },
    { name: "non-array departments", override: { departmentIds: "a" } },
    {
      name: "too many departments",
      override: { departmentIds: Array(51).fill("a") },
    },
    { name: "duplicate departments", override: { departmentIds: ["a", "a"] } },
    {
      name: "none with target",
      override: { assignee: { targetType: "none", targetId: "x" } },
    },
    {
      name: "unknown target type",
      override: { assignee: { targetType: "robot", targetId: "x" } },
    },
    {
      name: "missing assignee key",
      override: { assignee: { targetType: "person" } },
    },
  ])("rejects $name", ({ override }) => {
    expect(() => readAgentTicketCreate({ ...base, ...override })).toThrowError(
      expect.objectContaining(invalid),
    );
  });
});

describe("readAgentTicketFieldChange", () => {
  const target = { operationId: "o", ticketId: "T-1" };

  it("reads a title change", () => {
    expect(
      readAgentTicketFieldChange("ticket.setTitle", {
        ...target,
        expectedTitle: "a",
        title: "b",
      }),
    ).toEqual({
      operationId: "o",
      ticket: { key: "T-1" },
      field: "title",
      expected: "a",
      value: "b",
    });
  });

  it("reads a parent change", () => {
    expect(
      readAgentTicketFieldChange("ticket.setParent", {
        ...target,
        expectedParentId: null,
        parentId: "T-2",
      }),
    ).toMatchObject({ field: "parent", expected: null, value: { key: "T-2" } });
  });

  it("reads a status change and rejects a blank status", () => {
    const status = { ...target, expectedStatusId: "a", statusId: "b" };

    expect(
      readAgentTicketFieldChange("ticket.setStatus", status),
    ).toMatchObject({ field: "status", value: "b" });
    expect(() =>
      readAgentTicketFieldChange("ticket.setStatus", {
        ...status,
        statusId: " ",
      }),
    ).toThrowError(expect.objectContaining(invalid));
  });
});

describe("milestones", () => {
  it("reads a create", () => {
    expect(
      readAgentMilestoneCreate({
        operationId: "o",
        projectId: "p",
        name: "n",
        description: "d",
        startAt: null,
        dueAt: "2026-01-01",
      }),
    ).toEqual({
      operationId: "o",
      projectId: "p",
      name: "n",
      description: "d",
      startAt: null,
      dueAt: "2026-01-01",
    });
  });

  it("reads a text field and a date field change", () => {
    expect(
      readAgentMilestoneFieldChange("milestone.setName", {
        operationId: "o",
        milestoneId: "m",
        expectedName: "a",
        name: "b",
      }),
    ).toMatchObject({ field: "name", expected: "a", value: "b" });
    expect(
      readAgentMilestoneFieldChange("milestone.setStartAt", {
        operationId: "o",
        milestoneId: "m",
        expectedStartAt: null,
        startAt: "2026-01-01",
      }),
    ).toMatchObject({ field: "startAt", expected: null, value: "2026-01-01" });
    expect(
      readAgentMilestoneFieldChange("milestone.setDueAt", {
        operationId: "o",
        milestoneId: "m",
        expectedDueAt: null,
        dueAt: null,
      }),
    ).toMatchObject({ field: "dueAt", value: null });
    expect(() =>
      readAgentMilestoneFieldChange("milestone.setName", {
        operationId: "o",
        milestoneId: "m",
        expectedName: null,
        name: "b",
      }),
    ).toThrowError(expect.objectContaining(invalid));
  });

  it("reads dependency add and remove", () => {
    const add = {
      operationId: "o",
      projectId: "p",
      sourceId: "s",
      targetId: "t",
      linkType: "blocks",
    };

    expect(() =>
      readAgentMilestoneDependencyAdd({ ...add, linkType: "bogus" }),
    ).toThrowError(expect.objectContaining(invalid));
    expect(() => readAgentMilestoneDependencyAdd(add)).not.toThrow();
    expect(
      readAgentMilestoneDependencyRemove({
        operationId: "o",
        projectId: "p",
        dependencyId: "d",
      }),
    ).toEqual({ operationId: "o", projectId: "p", dependencyId: "d" });
  });
});
