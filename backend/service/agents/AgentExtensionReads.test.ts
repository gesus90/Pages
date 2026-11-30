import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readDirectory: vi.fn(),
  resolveViewer: vi.fn(),
  requirePage: vi.fn(),
  findVisible: vi.fn(),
  findLinkingPages: vi.fn(),
}));

vi.mock("@/backend/auth/McpActorContext", () => ({
  agentChannelPolicy: () => ({ source: "mcp" }),
}));
vi.mock("./AgentDirectoryService", () => ({
  readAgentDirectory: mocks.readDirectory,
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: mocks.resolveViewer }),
}));
vi.mock("./AgentWikiFieldValidation", () => ({
  readWikiPageReference: (value: unknown) => value,
}));
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public readonly require = mocks.requirePage;
  },
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public readonly pages = { findVisible: mocks.findVisible };
    public readonly links = { findLinkingPages: mocks.findLinkingPages };
  },
}));

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { readAgentExtension } from "./AgentExtensionReads";

import type { AgentExtensionReadOperation } from "@/definition/AgentExtensions";
import type { AgentTaskContext } from "./AgentTaskAccess";

const person = { id: "u1", displayName: "One", departments: [], groups: [] };
const other = { id: "u2", displayName: "Two", departments: [], groups: [] };

const projects = {
  getById: vi.fn(async () => ({
    departments: [{ id: "d1" }, { id: "d9" }],
  })),
  findActivity: vi.fn(async () => [
    {
      id: "a1",
      createdAt: "2026-01-01",
      projectId: "p1",
      category: "project",
      action: "created",
      message: "m",
      source: "web",
      userId: "u1",
    },
    {
      id: "a2",
      createdAt: "2026-01-02",
      projectId: "p1",
      category: "project",
      action: "created",
      message: "m",
      source: "web",
      userId: "unknown",
    },
  ]),
  findMembers: vi.fn(async () => [{ userId: "u1", projectRole: "lead" }]),
};

const context = {
  actor: { id: "self" },
  channel: "mcp",
  database: {},
  projects,
  tasks: {
    findLabels: async () => [
      { id: "t2", name: "Two", color: "red", extra: 1 },
      { id: "t1", name: "One", color: "blue" },
    ],
  },
} as unknown as AgentTaskContext;

function read(
  operation: AgentExtensionReadOperation,
  parameters: Record<string, unknown> = {},
): ReturnType<typeof readAgentExtension> {
  return readAgentExtension(context, operation, parameters);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readDirectory.mockResolvedValue({
    people: [person, other],
    groups: [{ id: "g1", name: "G", memberIds: ["u1"] }],
    departments: [{ id: "d1", name: "D" }],
  });
  mocks.resolveViewer.mockResolvedValue({ scope: "scope" });
});

describe("directory reads", () => {
  it("keeps the order of the tag catalog", async () => {
    expect(await read("tags.list")).toEqual({
      tags: [
        { id: "t2", name: "Two", color: "red" },
        { id: "t1", name: "One", color: "blue" },
      ],
      total: 2,
      nextCursor: null,
    });
  });

  it("lists visible people", async () => {
    const result = await read("people.visible.list", { limit: 1 });
    expect(result).toMatchObject({ people: [person], total: 2 });
    expect("nextCursor" in result && typeof result.nextCursor).toBe("string");
  });

  it("lists departments and groups", async () => {
    expect(await read("departments.list")).toMatchObject({
      entries: [{ id: "d1", name: "D" }],
    });
    expect(await read("groups.list")).toMatchObject({
      entries: [{ id: "g1", name: "G" }],
    });
  });
});

describe("project reads", () => {
  it("reads the activity with a known actor only", async () => {
    const result = await read("projects.activity.read", { projectId: "p1" });
    expect(result).toMatchObject({ projectId: "p1", total: 2 });
    const entries = "entries" in result ? result.entries : [];
    expect(entries[0]).toMatchObject({ id: "a1", actor: person });
    expect(entries[1]).not.toHaveProperty("actor");
  });

  it("reads the members with their role and the visible departments", async () => {
    expect(await read("projects.members.read", { projectId: "p1" })).toEqual({
      projectId: "p1",
      members: [{ ...person, role: "lead" }],
      departments: [{ id: "d1" }],
      total: 1,
      nextCursor: null,
    });
  });

  it("refuses an operation it does not own and a bad project id", async () => {
    await expect(
      read("projects.tickets.list", { projectId: "p1" }),
    ).rejects.toBeInstanceOf(AgentOperationError);
    await expect(
      read("projects.members.read", { projectId: 5 }),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });
});

describe("wiki reads", () => {
  it("lists the headings of a page, also nested in quotes and lists", async () => {
    mocks.requirePage.mockResolvedValue({
      id: "w1",
      revision: 2,
      content:
        "# One *em* `code` ![img](x.png)\n\n> ## Quoted\n\n- ### Item\n\ntext\n",
    });
    const result = await read("wiki.outline.read", { pageId: "w1" });
    expect(result).toMatchObject({ pageId: "w1", revision: 2, total: 3 });
    const headings = "headings" in result ? result.headings : [];
    expect(headings.map(({ level, text }) => [level, text])).toEqual([
      [1, "One em code "],
      [2, "Quoted"],
      [3, "Item"],
    ]);
  });

  it("lists outgoing links to visible pages and incoming links", async () => {
    mocks.requirePage.mockResolvedValue({
      id: "w1",
      revision: 1,
      content: "[a](/wiki/w2) [b](/wiki/w3)",
    });
    mocks.findVisible.mockImplementation(async (...call: [unknown, string]) =>
      call[1] === "w2" ? { title: "Two" } : null,
    );
    mocks.findLinkingPages.mockResolvedValue([
      { id: "w4", title: "Four", extra: true },
    ]);
    expect(await read("wiki.links.read", { pageId: "w1" })).toEqual({
      pageId: "w1",
      outgoing: [{ id: "w2", title: "Two" }],
      incoming: [{ id: "w4", title: "Four" }],
      total: 2,
      nextCursor: null,
    });
  });
});
