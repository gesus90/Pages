import { beforeEach, describe, expect, it, vi } from "vitest";

import { ServerCache } from "@/backend/cache/ServerCache";
import {
  createGitHubApiClient,
  currentGitHubSyncTime,
  GitHubSyncService,
} from "./GitHubSyncService";

import type { GitHubSyncServiceOptions } from "./GitHubSyncService";
import type { User } from "@/definition/User";
import type { WorkItemDetail } from "@/definition/Task";

const fakes = vi.hoisted(() => ({
  accessGuard: {
    requireWritableProject: vi.fn(),
    requireWritableTask: vi.fn(),
  },
  pusher: { publishTaskUpdate: vi.fn() },
  conflictResolver: { resolve: vi.fn() },
  triage: {
    importIssue: vi.fn(),
    linkIssue: vi.fn(),
    dismissIssue: vi.fn(),
  },
  pullRequests: { assign: vi.fn() },
  tester: { testConnection: vi.fn() },
  runner: { runProject: vi.fn(), runDue: vi.fn(), runSingleTask: vi.fn() },
}));

vi.mock("@/backend/service/github/GitHubSyncAccessGuard", () => ({
  GitHubSyncAccessGuard: vi.fn(function guard() {
    return fakes.accessGuard;
  }),
}));
vi.mock("@/backend/service/github/GitHubIssuePusher", () => ({
  GitHubIssuePusher: vi.fn(function pusher() {
    return fakes.pusher;
  }),
}));
vi.mock("@/backend/service/github/GitHubIssuePuller", () => ({
  GitHubIssuePuller: vi.fn(function puller() {
    return {};
  }),
}));
vi.mock("@/backend/service/github/GitHubSyncContextLoader", () => ({
  GitHubSyncContextLoader: vi.fn(function loader() {
    return {};
  }),
  parseGitHubRepository: vi.fn(),
}));
vi.mock("@/backend/service/github/GitHubConflictResolver", () => ({
  GitHubConflictResolver: vi.fn(function resolver() {
    return fakes.conflictResolver;
  }),
}));
vi.mock("@/backend/service/github/GitHubPullRequestService", () => ({
  GitHubPullRequestService: vi.fn(function service() {
    return fakes.pullRequests;
  }),
}));
vi.mock("@/backend/service/github/GitHubExternalIssueTriage", () => ({
  GitHubExternalIssueTriage: vi.fn(function triage() {
    return fakes.triage;
  }),
}));
vi.mock("@/backend/service/github/GitHubExternalIssueDetector", () => ({
  GitHubExternalIssueDetector: vi.fn(function detector() {
    return {};
  }),
}));
vi.mock("@/backend/service/github/GitHubConnectionTester", () => ({
  GitHubConnectionTester: vi.fn(function tester() {
    return fakes.tester;
  }),
}));
vi.mock("@/backend/service/github/GitHubSyncRunner", () => ({
  GitHubSyncRunner: vi.fn(function runner() {
    return fakes.runner;
  }),
}));

const ACTOR = { id: "user-1" } as unknown as User;
const VISIBILITY = { projectIds: ["p1", "p2"], departmentIds: null };

const taskService = { getById: vi.fn() };
const projectService = { getById: vi.fn(), workItemVisibility: vi.fn() };
const gitHubRepository = {
  findExternalIssues: vi.fn(),
  findPullRequestsByProject: vi.fn(),
  findExternalIssuesByProjectIds: vi.fn(),
  findPullRequestsByProjectIds: vi.fn(),
  findPullRequestsByWorkItem: vi.fn(),
};
const jobs = {
  summary: vi.fn(),
  scheduled: vi.fn(),
  publish: vi.fn(),
  task: vi.fn(),
  test: vi.fn(),
};

function createService(
  overrides: Partial<GitHubSyncServiceOptions> = {},
): GitHubSyncService {
  return new GitHubSyncService({
    taskRepository: {},
    projectRepository: {},
    gitHubRepository,
    userRepository: {},
    projectService,
    taskService,
    tokenKey: Buffer.alloc(32),
    events: {},
    ...overrides,
  } as unknown as GitHubSyncServiceOptions);
}

beforeEach(() => {
  vi.clearAllMocks();
  projectService.workItemVisibility.mockResolvedValue(VISIBILITY);
});

describe("helpers", () => {
  it("creates a client and an ISO time", () => {
    expect(createGitHubApiClient("token")).toBeDefined();
    expect(currentGitHubSyncTime()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("GitHubSyncService without a job client", () => {
  it("runs the local collaborators and invalidates the cache", async () => {
    const cache = new ServerCache();
    const github = vi.spyOn(cache, "invalidateGitHub");
    const items = vi.spyOn(cache, "invalidateWorkItems");
    const service = createService({ cache, now: () => "now" });
    const summary = { pushed: 1 };
    fakes.runner.runProject.mockResolvedValue(summary);
    fakes.runner.runDue.mockResolvedValue({ completed: 1, failed: 0 });
    fakes.runner.runSingleTask.mockResolvedValue(summary);
    fakes.triage.importIssue.mockResolvedValue("imported");
    fakes.triage.linkIssue.mockResolvedValue("linked");
    fakes.conflictResolver.resolve.mockResolvedValue("resolved");
    fakes.tester.testConnection.mockResolvedValue(true);
    taskService.getById.mockResolvedValue({ id: "t1" });

    await expect(service.syncProjectNow(ACTOR, "p1")).resolves.toBe(summary);
    await expect(service.runScheduledSyncs()).resolves.toEqual({
      completed: 1,
      failed: 0,
    });
    await expect(service.syncSingleTask(ACTOR, "t1")).resolves.toBe(summary);
    await service.publishTaskUpdate(ACTOR, {
      id: "t1",
    } as unknown as WorkItemDetail);
    await expect(service.importExternalIssue(ACTOR, "p1", 4)).resolves.toBe(
      "imported",
    );
    await expect(service.linkExternalIssue(ACTOR, "t1", "e1")).resolves.toBe(
      "linked",
    );
    await service.dismissExternalIssue(ACTOR, "e1");
    await service.assignPullRequest(ACTOR, "pr1", null);
    await expect(service.resolveConflict(ACTOR, "t1", "pages")).resolves.toBe(
      "resolved",
    );
    await expect(service.testConnection(ACTOR, "p1")).resolves.toBe(true);

    expect(fakes.pusher.publishTaskUpdate).toHaveBeenCalledWith(ACTOR, {
      id: "t1",
    });
    expect(fakes.triage.dismissIssue).toHaveBeenCalledWith(ACTOR, "e1");
    expect(fakes.pullRequests.assign).toHaveBeenCalledWith(ACTOR, "pr1", null);
    expect(github).toHaveBeenCalledTimes(9);
    expect(items).toHaveBeenCalledTimes(9);
  });

  it("invalidates the cache when the operation fails", async () => {
    const cache = new ServerCache();
    const github = vi.spyOn(cache, "invalidateGitHub");
    fakes.runner.runDue.mockRejectedValue(new Error("boom"));

    await expect(createService({ cache }).runScheduledSyncs()).rejects.toThrow(
      "boom",
    );
    expect(github).toHaveBeenCalledOnce();
  });
});

describe("GitHubSyncService with a job client", () => {
  it("delegates every operation to the jobs", async () => {
    const service = createService({ jobs: jobs as never });
    const summary = { pushed: 2 };
    jobs.summary.mockResolvedValue(summary);
    jobs.scheduled.mockResolvedValue({ completed: 2, failed: 1 });
    jobs.task.mockResolvedValue("t9");
    jobs.test.mockResolvedValue(false);
    taskService.getById.mockResolvedValue({ id: "t9" });

    await expect(service.syncProjectNow(ACTOR, "p1")).resolves.toBe(summary);
    await expect(service.syncSingleTask(ACTOR, "t1")).resolves.toBe(summary);
    await expect(service.runScheduledSyncs()).resolves.toEqual({
      completed: 2,
      failed: 1,
    });
    await service.publishTaskUpdate(ACTOR, {
      id: "t1",
    } as unknown as WorkItemDetail);
    await service.importExternalIssue(ACTOR, "p1", 4);
    await service.linkExternalIssue(ACTOR, "t1", "e1");
    await service.resolveConflict(ACTOR, "t1", "github");
    await expect(service.testConnection(ACTOR, "p1")).resolves.toBe(false);

    expect(jobs.publish).toHaveBeenCalledWith({
      operation: "publish",
      actorId: "user-1",
      targetId: "t9",
    });
    expect(jobs.task).toHaveBeenCalledTimes(3);
    expect(fakes.pusher.publishTaskUpdate).not.toHaveBeenCalled();
    expect(taskService.getById).toHaveBeenCalledWith(ACTOR, "t9");
  });
});

describe("GitHubSyncService reads", () => {
  it("reads external issues and pull requests of a project", async () => {
    gitHubRepository.findExternalIssues.mockResolvedValue(["issue"]);
    gitHubRepository.findPullRequestsByProject.mockResolvedValue(["pr"]);
    gitHubRepository.findPullRequestsByWorkItem.mockResolvedValue(["task-pr"]);
    const service = createService();

    await expect(service.findExternalIssues(ACTOR, "p1")).resolves.toEqual([
      "issue",
    ]);
    await expect(service.findPullRequests(ACTOR, "p1")).resolves.toEqual([
      "pr",
    ]);
    await expect(service.findPullRequestsForTask(ACTOR, "t1")).resolves.toEqual(
      ["task-pr"],
    );
    expect(gitHubRepository.findPullRequestsByProject).toHaveBeenCalledWith(
      "p1",
      VISIBILITY,
    );
  });

  it("caches external issues by project ids", async () => {
    const issues = new Map([["p1", []]]);
    gitHubRepository.findExternalIssuesByProjectIds.mockResolvedValue(issues);
    const service = createService({ cache: new ServerCache() });

    expect(await service.findExternalIssuesByProjects(["p1"])).toBe(issues);
    expect(await service.findExternalIssuesByProjects(["p1"])).toBe(issues);
    expect(
      gitHubRepository.findExternalIssuesByProjectIds,
    ).toHaveBeenCalledOnce();
  });

  it("caches pull requests of accessible projects only", async () => {
    const pullRequests = new Map([["p1", []]]);
    gitHubRepository.findPullRequestsByProjectIds.mockResolvedValue(
      pullRequests,
    );
    const service = createService({ cache: new ServerCache() });

    expect(
      await service.findPullRequestsByProjects(ACTOR, ["p1", "other"]),
    ).toBe(pullRequests);
    expect(
      await service.findPullRequestsByProjects(ACTOR, ["p1", "other"]),
    ).toBe(pullRequests);
    expect(
      gitHubRepository.findPullRequestsByProjectIds,
    ).toHaveBeenCalledOnce();
    expect(gitHubRepository.findPullRequestsByProjectIds).toHaveBeenCalledWith(
      ["p1"],
      VISIBILITY,
    );
  });
});
