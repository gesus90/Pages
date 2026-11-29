import { expect, it, vi } from "vitest";

import { McpProjectContext } from "./McpProjectContext";
import { McpProjectReadService } from "./McpProjectReadService";
import { currentProject, projectOf } from "./McpProjectProjection";

import type { User } from "@/definition/User";
import type {
  McpProjectDependencies,
  McpProjectState,
} from "./McpProjectContext";

/** Stands in for a value whose other members the test never reaches. */
function double<Target>(value: unknown): Target {
  return value as Target;
}

const actor: User = {
  id: "actor",
  username: "actor",
  displayName: "Actor",
  role: "admin",
  isActive: true,
  mustChangePassword: false,
};

const project = {
  id: "p1",
  name: "Project",
  description: "About",
  status: "active",
  startDate: "2026-01-01",
  targetDate: null,
  notes: "Notes",
  managerId: "u2",
  hasIcon: true,
  departments: [{ id: "d1", name: "Dep", extra: "hidden" }],
};

const integration = {
  projectId: "p1",
  repoUrl: "https://github.com/o/r",
  hasToken: true,
  syncIssues: true,
  syncStatus: true,
  syncComments: false,
  syncPullRequests: false,
  syncCommits: false,
  syncDirection: "pull",
  syncIntervalMinutes: 5,
  syncEnabled: true,
  isConnected: true,
  lastSyncAt: null,
  nextSyncAt: "secret",
};

function createContext(
  stored: Record<string, unknown> = {},
  isIntegrationStored = true,
): McpProjectContext {
  return new McpProjectContext(
    actor,
    double<McpProjectDependencies>({
      projects: {
        getById: vi.fn(async () => project),
        findMembers: vi.fn(async () => [
          {
            userId: "u2",
            username: "bob",
            displayName: "Bob",
            projectRole: "manager",
            joinedAt: "x",
          },
        ]),
        findGoals: vi.fn(async () => [
          {
            id: "g1",
            projectId: "p1",
            title: "Goal",
            isDone: true,
            position: 0,
          },
        ]),
        findTags: vi.fn(async () => ["a", "b"]),
        findEvents: vi.fn(async () => [
          {
            id: "e1",
            projectId: "p1",
            title: "Event",
            description: "Desc",
            eventDate: "2026-02-01",
            eventTime: null,
            type: "general",
            createdAt: "x",
            updatedAt: "x",
          },
        ]),
        findIntegration: vi.fn(async () =>
          isIntegrationStored ? integration : null,
        ),
        ...stored,
      },
      users: {
        getById: vi.fn(async () => ({ username: "bob", displayName: "Bob" })),
      },
    }),
  );
}

it("builds the answer object without internal columns or secrets", async () => {
  const answer = await currentProject(createContext(), "p1");

  expect(answer).toEqual({
    id: "p1",
    name: "Project",
    description: "About",
    status: "active",
    archived: false,
    startDate: "2026-01-01",
    targetDate: null,
    notes: "Notes",
    manager: { username: "bob", displayName: "Bob" },
    departments: [{ id: "d1", name: "Dep" }],
    tags: ["a", "b"],
    members: [{ username: "bob", displayName: "Bob", role: "manager" }],
    goals: [{ id: "g1", title: "Goal", isDone: true }],
    events: [
      {
        id: "e1",
        title: "Event",
        description: "Desc",
        date: "2026-02-01",
        time: null,
        type: "general",
      },
    ],
    hasIcon: true,
    github: {
      repoUrl: "https://github.com/o/r",
      hasToken: true,
      syncIssues: true,
      syncStatus: true,
      syncComments: false,
      syncPullRequests: false,
      syncCommits: false,
      syncDirection: "pull",
      syncIntervalMinutes: 5,
      syncEnabled: true,
      isConnected: true,
      lastSyncAt: null,
    },
  });
});

it("names no GitHub settings without a connection", async () => {
  const answer = await currentProject(createContext({}, false), "p1");

  expect(answer.github).toBeNull();
});

it("marks an archived project", async () => {
  const context = createContext();
  const answer = await projectOf(
    context,
    double<McpProjectState>({
      project,
      isArchived: true,
      members: [],
      goals: [],
      tags: [],
      events: [],
      integration: null,
    }),
  );

  expect(answer.archived).toBe(true);
  expect(answer.manager).toEqual({ username: "bob", displayName: "Bob" });
});

it("reads one project through the read service", async () => {
  const answer = await new McpProjectReadService().read(createContext(), "p1");

  expect(answer.id).toBe("p1");
});

it("lists running projects, templates and department choices", async () => {
  const findAll = vi.fn(async () => [
    { id: "p1", name: "One", status: "active", secret: 1 },
  ]);
  const findArchived = vi.fn(async () => []);
  const context = createContext({
    findAll,
    findArchived,
    findTemplates: vi.fn(async () => [
      { id: "t1", name: "Tpl", projectId: "p" },
    ]),
    departmentChoices: vi.fn(async () => ({
      available: [{ id: "d1", name: "Dep", extra: 1 }],
      selectionRequired: false,
    })),
  });

  expect(
    await new McpProjectReadService().overview(context, { isArchived: false }),
  ).toEqual({
    projects: [{ id: "p1", name: "One", status: "active" }],
    templates: [{ id: "t1", name: "Tpl" }],
    departments: [{ id: "d1", name: "Dep" }],
  });
  expect(findArchived).not.toHaveBeenCalled();
});

it("lists the archive when asked", async () => {
  const findArchived = vi.fn(async () => []);
  const context = createContext({
    findAll: vi.fn(),
    findArchived,
    findTemplates: vi.fn(async () => []),
    departmentChoices: vi.fn(async () => ({ available: [] })),
  });

  const overview = await new McpProjectReadService().overview(context, {
    isArchived: true,
  });

  expect(overview.projects).toEqual([]);
  expect(findArchived).toHaveBeenCalledWith(actor);
});
