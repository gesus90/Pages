import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  isAgentTicketLinkOperation,
  isAgentTicketNavigationRead,
  readAgentAssignmentTargetSearch,
  readAgentTicketLinkAdd,
  readAgentTicketLinkRemove,
  readAgentTicketLinksRead,
  readAgentTicketSearch,
  readAgentTicketTree,
} from "./AgentTicketNavigationValidation";

function invalid(action: () => unknown): void {
  expect(action).toThrow(AgentOperationError);
}

describe("operation guards", () => {
  it("recognizes operation names", () => {
    expect(isAgentTicketNavigationRead("tickets.search")).toBe(true);
    expect(isAgentTicketNavigationRead("other")).toBe(false);
    expect(isAgentTicketLinkOperation("tickets.link.add")).toBe(true);
    expect(isAgentTicketLinkOperation(1)).toBe(false);
  });
});

describe("readAgentTicketSearch", () => {
  it("reads a project only search", () => {
    expect(readAgentTicketSearch({ projectId: "p" })).toEqual({
      search: { projectId: "p" },
      window: { cursor: undefined, limit: undefined },
    });
  });

  it("reads every filter", () => {
    const result = readAgentTicketSearch({
      projectId: "p",
      statusId: "s",
      milestoneId: "m",
      departmentId: "d",
      assigneeGroupId: "g",
      archived: false,
      text: " hello ",
      type: "task",
      parentId: "ABC-12",
      tagIds: ["a", "a", "b"],
      cursor: "c",
      limit: 5,
    });

    expect(result.search).toEqual({
      projectId: "p",
      statusId: "s",
      milestoneId: "m",
      departmentId: "d",
      assigneeGroupId: "g",
      archived: false,
      text: "hello",
      type: "task",
      parent: { key: "ABC-12" },
      tagIds: ["a", "b"],
    });
    expect(result.window).toEqual({ cursor: "c", limit: 5 });
  });

  it.each([
    [null],
    [{}],
    [{ projectId: "p", unknown: 1 }],
    [{ projectId: "p", assigneeId: "a", assigneeGroupId: "g" }],
    [{ projectId: "p", archived: "yes" }],
    [{ projectId: "p", text: 1 }],
    [{ projectId: "p", text: "  " }],
    [{ projectId: "p", text: "x".repeat(201) }],
    [{ projectId: "p", type: "bogus" }],
    [{ projectId: "p", tagIds: "a" }],
    [{ projectId: "p", tagIds: Array.from({ length: 51 }, (_, i) => `t${i}`) }],
  ])("rejects %j", (input) => {
    invalid(() => readAgentTicketSearch(input));
  });
});

describe("readAgentTicketTree", () => {
  it("reads project and ticket scopes", () => {
    expect(readAgentTicketTree({ projectId: "p" })).toMatchObject({
      projectId: "p",
      ticket: null,
    });
    expect(readAgentTicketTree({ ticketId: "ABC-1", limit: 2 })).toEqual({
      projectId: null,
      ticket: { key: "ABC-1" },
      window: { cursor: undefined, limit: 2 },
    });
  });

  it("requires a scope and rejects unknown keys", () => {
    invalid(() => readAgentTicketTree({}));
    invalid(() => readAgentTicketTree({ projectId: "p", x: 1 }));
  });
});

describe("readAgentTicketLinksRead", () => {
  it("reads the ticket and window", () => {
    expect(
      readAgentTicketLinksRead({ ticketId: "ABC-1", cursor: "c" }),
    ).toEqual({
      ticket: { key: "ABC-1" },
      window: { cursor: "c", limit: undefined },
    });
    invalid(() => readAgentTicketLinksRead({}));
  });
});

describe("readAgentAssignmentTargetSearch", () => {
  it("defaults absent values to null", () => {
    expect(readAgentAssignmentTargetSearch({})).toMatchObject({
      text: null,
      targetType: null,
      projectId: null,
    });
  });

  it("reads all values", () => {
    expect(
      readAgentAssignmentTargetSearch({
        text: "ann",
        targetType: "department",
        projectId: "p",
      }),
    ).toMatchObject({ text: "ann", targetType: "department", projectId: "p" });
    for (const targetType of ["person", "group"])
      expect(readAgentAssignmentTargetSearch({ targetType }).targetType).toBe(
        targetType,
      );
  });

  it("rejects an unknown target type", () => {
    invalid(() => readAgentAssignmentTargetSearch({ targetType: "robot" }));
  });
});

describe("link changes", () => {
  it("reads a link add", () => {
    expect(
      readAgentTicketLinkAdd({
        operationId: "o",
        ticketId: "ABC-1",
        targetTicketId: "ABC-2",
        linkType: "blocks",
      }),
    ).toEqual({
      operationId: "o",
      ticket: { key: "ABC-1" },
      target: { key: "ABC-2" },
      linkType: "blocks",
    });
    invalid(() =>
      readAgentTicketLinkAdd({
        operationId: "o",
        ticketId: "ABC-1",
        targetTicketId: "ABC-2",
        linkType: "nope",
      }),
    );
  });

  it("reads a link removal", () => {
    expect(
      readAgentTicketLinkRemove({
        operationId: "o",
        ticketId: "ABC-1",
        linkId: "l",
      }),
    ).toEqual({ operationId: "o", ticket: { key: "ABC-1" }, linkId: "l" });
    invalid(() => readAgentTicketLinkRemove({ operationId: "o" }));
  });
});
