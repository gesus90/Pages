import { expect, it, vi } from "vitest";

import { McpProjectContext } from "./McpProjectContext";
import { McpProjectGitHubService } from "./McpProjectGitHubService";

import type { User } from "@/definition/User";
import type { McpProjectDependencies } from "./McpProjectContext";
import type { McpProjectGitHubRequest } from "./McpProjectRequest";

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
  name: "P",
  description: "",
  status: "active",
  startDate: null,
  targetDate: null,
  notes: "",
  managerId: null,
  hasIcon: false,
  departments: [],
};

const request: McpProjectGitHubRequest = {
  repoUrl: "https://github.com/o/r",
  syncIssues: true,
  syncStatus: false,
  syncComments: false,
  syncPullRequests: false,
  syncCommits: false,
  syncDirection: "push",
  syncIntervalMinutes: 0,
};

function createContext(
  integration: unknown,
  overrides: Record<string, unknown> = {},
  gitHub: Record<string, unknown> = {},
): McpProjectContext {
  return new McpProjectContext(
    actor,
    double<McpProjectDependencies>({
      projects: {
        getById: vi.fn(async () => project),
        findMembers: vi.fn(async () => []),
        findGoals: vi.fn(async () => []),
        findTags: vi.fn(async () => []),
        findEvents: vi.fn(async () => []),
        findIntegration: vi.fn(async () => integration),
        saveIntegration: vi.fn(async () => undefined),
        disconnectIntegration: vi.fn(async () => undefined),
        ...overrides,
      },
      users: { getById: vi.fn(async () => null) },
      gitHub,
    }),
  );
}

const stored = { repoUrl: "x" };

it("saves a connection with the stored token kept", async () => {
  const context = createContext(null);

  const answer = await new McpProjectGitHubService().save(
    context,
    "p1",
    request,
  );

  expect(context.services.projects.saveIntegration).toHaveBeenCalledWith(
    actor,
    "p1",
    expect.objectContaining({ token: "", repoUrl: request.repoUrl }),
  );
  expect(answer.id).toBe("p1");
});

it("saves a connection with a new token", async () => {
  const context = createContext(null);

  await new McpProjectGitHubService().save(context, "p1", {
    ...request,
    token: "secret",
  });

  expect(context.services.projects.saveIntegration).toHaveBeenCalledWith(
    actor,
    "p1",
    expect.objectContaining({ token: "secret" }),
  );
});

it("tests the connection", async () => {
  const testConnection = vi.fn(async () => true);
  const context = createContext(stored, {}, { testConnection });

  const answer = await new McpProjectGitHubService().test(context, "p1");

  expect(answer.isConnected).toBe(true);
  expect(answer.project.id).toBe("p1");
});

it("synchronizes right away", async () => {
  const summary = { pushed: 1 };
  const context = createContext(
    stored,
    {},
    { syncProjectNow: vi.fn(async () => summary) },
  );

  const answer = await new McpProjectGitHubService().sync(context, "p1");

  expect(answer.summary).toBe(summary);
});

it("switches the synchronization", async () => {
  const context = createContext(stored, {
    setIntegrationSyncEnabled: vi.fn(async () => stored),
  });

  const answer = await new McpProjectGitHubService().setSyncEnabled(
    context,
    "p1",
    false,
  );

  expect(answer.id).toBe("p1");
  expect(
    context.services.projects.setIntegrationSyncEnabled,
  ).toHaveBeenCalledWith(actor, "p1", false);
});

it("answers not found when the switch finds no connection", async () => {
  const context = createContext(stored, {
    setIntegrationSyncEnabled: vi.fn(async () => null),
  });

  await expect(
    new McpProjectGitHubService().setSyncEnabled(context, "p1", true),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("disconnects", async () => {
  const context = createContext(stored);

  await new McpProjectGitHubService().disconnect(context, "p1");

  expect(context.services.projects.disconnectIntegration).toHaveBeenCalledWith(
    actor,
    "p1",
  );
});

it("answers not found for every action without a connection", async () => {
  const service = new McpProjectGitHubService();
  const context = createContext(null);

  for (const action of [
    service.test(context, "p1"),
    service.sync(context, "p1"),
    service.setSyncEnabled(context, "p1", true),
    service.disconnect(context, "p1"),
  ])
    await expect(action).rejects.toMatchObject({ code: "not_found" });
});
