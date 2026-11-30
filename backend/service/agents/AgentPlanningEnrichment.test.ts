import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  countAgentDescendants,
  readAgentAnchoredPages,
  readAgentInitiativeLinks,
  readAgentTicketLinks,
  readAgentTicketTags,
} from "./AgentPlanningEnrichment";

function loose(value: unknown): never {
  return value as never;
}

const mocks = vi.hoisted(() => ({
  findPageIdsByTargets: vi.fn(),
  findVisible: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/backend/auth/McpActorContext", () => ({
  agentChannelPolicy: () => ({ source: "mcp" }),
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public readonly anchors = {
      findPageIdsByTargets: mocks.findPageIdsByTargets,
    };
    public readonly pages = { findVisible: mocks.findVisible };
  },
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: mocks.resolve }),
}));

function contextOf(tasks: object): never {
  return loose({
    tasks,
    actor: { id: "actor" },
    channel: "mcp",
    database: {},
  });
}

describe("readAgentTicketTags", () => {
  it("keeps only id, name and color of each tag", async () => {
    const context = contextOf({
      findLabelsForWorkItems: vi
        .fn()
        .mockResolvedValue(
          new Map([["t1", [{ id: "g", name: "Tag", color: "red", extra: 1 }]]]),
        ),
    });
    expect(await readAgentTicketTags(context, ["t1"])).toEqual(
      new Map([["t1", [{ id: "g", name: "Tag", color: "red" }]]]),
    );
  });
});

describe("readAgentInitiativeLinks", () => {
  it("links initiatives and milestones in both directions", async () => {
    const context = contextOf({
      findMilestoneInitiatives: vi.fn().mockResolvedValue([
        { initiativeId: "i1", milestoneId: "m1" },
        { initiativeId: "i1", milestoneId: "m2" },
        { initiativeId: "i2", milestoneId: "m1" },
        { initiativeId: "i3", milestoneId: "hidden" },
      ]),
      findMilestones: vi.fn().mockResolvedValue([
        { id: "m1", name: "One" },
        { id: "m2", name: "Two" },
      ]),
    });
    const links = await readAgentInitiativeLinks(context, "p1");
    expect(links.milestonesByInitiative.get("i1")).toEqual([
      { id: "m1", name: "One" },
      { id: "m2", name: "Two" },
    ]);
    expect(links.initiativesByMilestone.get("m1")).toEqual(["i1", "i2"]);
    expect(links.milestonesByInitiative.has("i3")).toBe(false);
  });
});

describe("readAgentAnchoredPages", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.resolve.mockResolvedValue({ scope: "scope" });
  });

  it("returns only visible pages of each target", async () => {
    mocks.findPageIdsByTargets.mockResolvedValue(
      new Map([
        ["e1", ["p1", "p2"]],
        ["e2", ["p2"]],
      ]),
    );
    mocks.findVisible.mockImplementation(
      async (visibleScope: string, id: string) =>
        id === "p1" ? { id, title: "Page" } : null,
    );
    const pages = await readAgentAnchoredPages(contextOf({}), "epic", [
      "e1",
      "e2",
    ]);
    expect(pages).toEqual(new Map([["e1", [{ id: "p1", title: "Page" }]]]));
  });
});

describe("readAgentTicketLinks", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.resolve.mockResolvedValue({ scope: "scope" });
  });

  it("reads the milestones of an initiative", async () => {
    const context = contextOf({
      findMilestoneInitiatives: vi
        .fn()
        .mockResolvedValue([{ initiativeId: "i1", milestoneId: "m1" }]),
      findMilestones: vi.fn().mockResolvedValue([{ id: "m1", name: "One" }]),
    });
    const ticket = loose({ type: "initiative", id: "i1", projectId: "p" });
    expect(await readAgentTicketLinks(context, ticket)).toEqual({
      linkedMilestones: [{ id: "m1", name: "One" }],
    });
    expect(
      await readAgentTicketLinks(
        context,
        loose({ type: "initiative", id: "i9", projectId: "p" }),
      ),
    ).toEqual({ linkedMilestones: [] });
  });

  it("reads the wiki pages of an epic", async () => {
    mocks.findPageIdsByTargets.mockResolvedValue(new Map([["e1", ["p1"]]]));
    mocks.findVisible.mockResolvedValue({ id: "p1", title: "Page" });
    const ticket = loose({ type: "epic", id: "e1", projectId: "p" });
    expect(await readAgentTicketLinks(contextOf({}), ticket)).toEqual({
      wikiPages: [{ id: "p1", title: "Page" }],
    });
    mocks.findPageIdsByTargets.mockResolvedValue(new Map());
    expect(await readAgentTicketLinks(contextOf({}), ticket)).toEqual({
      wikiPages: [],
    });
  });

  it("reads nothing for other tickets", async () => {
    expect(
      await readAgentTicketLinks(contextOf({}), loose({ type: "task" })),
    ).toEqual({});
  });
});

describe("countAgentDescendants", () => {
  it("counts nothing below a subtask", async () => {
    expect(
      await countAgentDescendants(contextOf({}), loose({ type: "subtask" })),
    ).toBe(0);
  });

  it("counts every descendant of a ticket", async () => {
    const context = contextOf({
      findAll: vi.fn().mockResolvedValue([
        { id: "root", parentId: null },
        { id: "a", parentId: "root" },
        { id: "b", parentId: "root" },
        { id: "c", parentId: "a" },
        { id: "x", parentId: "other" },
      ]),
    });
    const ticket = loose({ type: "epic", id: "root", projectId: "p" });
    expect(await countAgentDescendants(context, ticket)).toBe(3);
  });
});
