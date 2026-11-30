import { describe, expect, it, vi } from "vitest";

import {
  describeSearchMatch,
  resolveAgentTicketSearchFilters,
} from "./AgentTicketSearchFilters";

import type { AgentDirectory } from "./AgentDirectoryService";
import type { AgentTaskContext } from "./AgentTaskAccess";
import type { AgentTicketSearchInput } from "@/definition/AgentTicketNavigation";

const entry = (id: string): { id: string; name: string } => ({
  id,
  name: id,
});

const directory = {
  departments: [entry("dep")],
  people: [entry("person")],
  groups: [entry("group")],
} as unknown as AgentDirectory;

function context(parentProjectId = "p1"): AgentTaskContext {
  return {
    actor: { id: "actor" },
    tasks: {
      findAllStatuses: vi.fn(async () => [
        { id: "s1", projectId: "p1" },
        { id: "global", projectId: null },
        { id: "other", projectId: "p2" },
      ]),
      findMilestones: vi.fn(async () => [{ id: "m1" }]),
      findLabels: vi.fn(async () => [{ id: "t1" }]),
      getById: vi.fn(async () => ({
        id: "parent",
        projectId: parentProjectId,
      })),
      getByKey: vi.fn(async () => ({
        id: "byKey",
        projectId: parentProjectId,
      })),
    },
  } as unknown as AgentTaskContext;
}

function search(
  overrides: Partial<AgentTicketSearchInput>,
): AgentTicketSearchInput {
  return { projectId: "p1", ...overrides };
}

describe("resolveAgentTicketSearchFilters", () => {
  it("maps an empty search to active tickets", async () => {
    const options = await resolveAgentTicketSearchFilters(
      context(),
      directory,
      search({}),
    );

    expect(options).toMatchObject({
      archived: "active",
      parentId: undefined,
      searchDescription: false,
    });
  });

  it("maps every known filter", async () => {
    const options = await resolveAgentTicketSearchFilters(
      context(),
      directory,
      search({
        archived: true,
        statusId: "global",
        milestoneId: "m1",
        departmentId: "dep",
        assigneeId: "person",
        assigneeGroupId: "group",
        tagIds: ["t1"],
        text: "foo",
        parent: { id: "parent" },
      }),
    );

    expect(options).toMatchObject({
      archived: "archived",
      labelIds: ["t1"],
      parentId: "parent",
      search: "foo",
      searchDescription: true,
    });
  });

  it("resolves a parent by key", async () => {
    const options = await resolveAgentTicketSearchFilters(
      context(),
      directory,
      search({ parent: { key: "A-1" } }),
    );

    expect(options.parentId).toBe("byKey");
  });

  it.each([
    { statusId: "other" },
    { milestoneId: "nope" },
    { tagIds: ["nope"] },
    { departmentId: "nope" },
    { assigneeId: "nope" },
    { assigneeGroupId: "nope" },
  ])("hides an unknown reference %j", async (filter) => {
    await expect(
      resolveAgentTicketSearchFilters(context(), directory, search(filter)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a parent of another project", async () => {
    await expect(
      resolveAgentTicketSearchFilters(
        context("p2"),
        directory,
        search({ parent: { id: "parent" } }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("describeSearchMatch", () => {
  it("returns null without text", () => {
    expect(describeSearchMatch("abc", undefined)).toBeNull();
  });

  it("returns null without a match", () => {
    expect(describeSearchMatch("abc", "x")).toBeNull();
  });

  it("cuts around the match", () => {
    const description = `${"a".repeat(100)}NEEDLE${"b".repeat(300)}`;
    const snippet = describeSearchMatch(description, "needle");

    expect(snippet).toHaveLength(200);
    expect(snippet?.startsWith("a".repeat(50) + "NEEDLE")).toBe(true);
  });

  it("starts at the beginning for an early match", () => {
    expect(describeSearchMatch("hello world", "hello")).toBe("hello world");
  });
});
