import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { ProjectAccessDeniedError } from "@/backend/error/ProjectErrors";
import { logCaughtError } from "@/backend/logging/Logger";

import { shrinkAvatarImage } from "./PicaMobileAvatarImage";
import {
  PagesPicaMobileDashboard,
  type PicaMobileDashboardServices,
} from "./PicaMobileDashboardService";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./PicaMobileAvatarImage", () => ({ shrinkAvatarImage: vi.fn() }));

const session = { userId: "u1", sessionToken: "t" };
const bytes = Buffer.from("stored image");
const digest = createHash("sha256").update(bytes).digest("hex");
const version = digest.slice(0, 32);

function user(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "u1",
    displayName: "Ada",
    isActive: true,
    mustChangePassword: false,
    ...overrides,
  };
}

interface Doubles {
  readonly currentUser: unknown;
  readonly runs: () => Promise<unknown[]>;
  readonly projects: () => Promise<unknown[]>;
  readonly assigned: () => Promise<unknown[]>;
  readonly userService: Record<string, unknown>;
  readonly mayParticipate: boolean;
  readonly teamRuns: readonly unknown[];
  readonly tickets: (options: Record<string, unknown>) => Promise<unknown[]>;
  readonly statuses: readonly unknown[];
  readonly statusCounts: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

function dashboard(overrides: Partial<Doubles> = {}): PagesPicaMobileDashboard {
  const doubles: Doubles = {
    currentUser: user(),
    runs: async () => [],
    projects: async () => [],
    assigned: async () => [],
    userService: {},
    mayParticipate: true,
    teamRuns: [],
    tickets: async () => [],
    statuses: [],
    statusCounts: new Map(),
    ...overrides,
  };
  const services = {
    authService: { getAuthenticatedUser: async () => doubles.currentUser },
    agentPlanActiveRunService: { list: doubles.runs },
    agentPlanDashboardRunService: {
      read: async () => ({ needsAttention: [], running: doubles.teamRuns }),
    },
    permissionService: { allows: async () => doubles.mayParticipate },
    projectService: {
      findAll: doubles.projects,
      findAssigned: doubles.assigned,
    },
    taskService: {
      countWorkItemsByProject: async () =>
        new Map([["p", { done: 1, total: 2 }]]),
      countWorkItemsByProjectAndStatus: async () => doubles.statusCounts,
      findAllStatuses: async () => doubles.statuses,
      findAll: async (...args: [unknown, Record<string, unknown>]) =>
        doubles.tickets(args[1]),
    },
    userService: doubles.userService,
  } as unknown as PicaMobileDashboardServices;

  return new PagesPicaMobileDashboard(async () => services);
}

const imageService = {
  getAvatarDigest: async () => ({ mimeType: "image/png", sha256: digest }),
  getAvatar: async () => ({ mimeType: "image/png", data: bytes }),
};
const imageUser = user({ avatarType: "image" });

beforeEach(() => {
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(shrinkAvatarImage).mockReset();
  vi.mocked(shrinkAvatarImage).mockResolvedValue({
    mimeType: "image/png",
    data: Buffer.from("small"),
  });
});

describe("PagesPicaMobileDashboard.readDashboard", () => {
  it("ends the session when the account no longer holds", async () => {
    await expect(
      dashboard({ currentUser: null }).readDashboard(session),
    ).resolves.toEqual({ kind: "sessionEnded" });
  });

  it("reads profile, runs and projects", async () => {
    const outcome = await dashboard({
      currentUser: imageUser,
      userService: imageService,
      runs: async () => [
        {
          run: {
            id: "r",
            planId: "x",
            planName: "Plan",
            userId: "u1",
            status: "running",
            steps: [],
          },
          stages: [],
          canResume: false,
        },
      ],
      projects: async () => [
        { id: "q", name: "Other", updatedAt: "2026-01-01 10:00:00" },
        { id: "p", name: "Project", updatedAt: "2026-01-02 10:00:00" },
      ],
      assigned: async () => [{ project: { id: "p" } }],
    }).readDashboard(session);

    expect(outcome).toMatchObject({
      kind: "ready",
      dashboard: {
        profile: {
          accountId: "u1",
          displayName: "Ada",
          avatar: { version, mimeType: "image/png" },
        },
        runs: { status: "ready", items: [{ id: "r" }] },
        projects: {
          status: "ready",
          items: [
            {
              id: "p",
              assigned: true,
              icon: null,
              progress: { percent: 50, completed: 1, total: 2 },
              statuses: [],
            },
            { id: "q", assigned: false, progress: null },
          ],
        },
        teamRuns: { status: "ready", items: [] },
        reviewTickets: { status: "ready", items: [] },
        tasks: { status: "ready", items: [] },
      },
    });
  });

  it("leaves the avatar empty when there is none", async () => {
    await expect(dashboard().readDashboard(session)).resolves.toMatchObject({
      dashboard: { profile: { avatar: null } },
    });
  });

  it("leaves the avatar empty when its read fails", async () => {
    const failure = new Error("storage");
    const outcome = await dashboard({
      currentUser: imageUser,
      userService: {
        getAvatarDigest: async () => {
          throw failure;
        },
      },
    }).readDashboard(session);

    expect(outcome).toMatchObject({
      dashboard: { profile: { avatar: null } },
    });
    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileDashboardService",
      failure,
    );
  });
});

function teamRun(overrides: Record<string, unknown> = {}): unknown {
  return {
    runId: "run",
    planId: "plan",
    planName: "Plan",
    projectId: "pr",
    projectName: "Project",
    status: "running",
    startedAt: "2026-01-02T10:00:00Z",
    isOwn: true,
    startedByName: "Ada",
    isWaitingForWorkspace: false,
    details: null,
    ...overrides,
  };
}

function ticket(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "t1",
    key: "T-1",
    title: "Title",
    statusKey: "open",
    statusName: "Open",
    projectName: "Project",
    ...overrides,
  };
}

describe("PagesPicaMobileDashboard lists", () => {
  it("lists the unfinished team runs with their step and progress", async () => {
    const outcome = await dashboard({
      teamRuns: [
        teamRun({
          details: { stepName: "Build", completedSteps: 1, totalSteps: 3 },
          isWaitingForWorkspace: true,
        }),
        teamRun({
          runId: "run2",
          status: "paused",
          startedAt: "not a time",
          details: { stepName: null, completedSteps: 0, totalSteps: 2 },
        }),
        teamRun({ runId: "run3", status: "succeeded" }),
        ...Array.from({ length: 6 }, (_, index) =>
          teamRun({ runId: `more${String(index)}` }),
        ),
      ],
    }).readDashboard(session);
    const items =
      outcome.kind === "ready" && outcome.dashboard.teamRuns?.status === "ready"
        ? outcome.dashboard.teamRuns.items
        : [];

    expect(items).toHaveLength(5);
    expect(items[0]).toEqual({
      id: "run",
      planId: "plan",
      planName: "Plan",
      projectId: "pr",
      projectName: "Project",
      status: "running",
      startedAt: "2026-01-02T10:00:00.000Z",
      isOwn: true,
      startedByName: "Ada",
      waitingForWorkspace: true,
      canOpen: true,
      step: "Build",
      done: 1,
      total: 3,
    });
    expect(items[1]).toEqual({
      id: "run2",
      planId: "plan",
      planName: "Plan",
      projectId: "pr",
      projectName: "Project",
      status: "paused",
      startedAt: "not a time",
      isOwn: true,
      startedByName: "Ada",
      waitingForWorkspace: false,
      canOpen: true,
      done: 0,
      total: 2,
    });
    expect(items[2]).toMatchObject({ id: "more0", canOpen: false });
    expect(items[2]).not.toHaveProperty("done");
  });
});

describe("PagesPicaMobileDashboard ticket lists", () => {
  it("lists review tickets and tasks of the account", async () => {
    const queries: Record<string, unknown>[] = [];
    const outcome = await dashboard({
      tickets: async (options) => {
        queries.push(options);
        return options.statusKey === "review"
          ? [ticket(), ticket({ id: "t2", key: "T-2", projectName: "" })]
          : [
              ticket({ statusKey: "in_progress", statusName: "Doing" }),
              ticket({ id: "t3", key: "T-3", projectName: "" }),
            ];
      },
    }).readDashboard(session);

    expect(queries.map((query) => query.orderBy).sort()).toEqual([
      "updated_desc",
      "work_queue",
    ]);
    expect(outcome).toMatchObject({
      dashboard: {
        reviewTickets: {
          items: [
            { id: "t1", key: "T-1", title: "Title", project: "Project" },
            { id: "t2", key: "T-2", title: "Title" },
          ],
        },
        tasks: {
          items: [
            {
              id: "t1",
              status: "Doing",
              inProgress: true,
              project: "Project",
            },
            { id: "t3", status: "Open" },
          ],
        },
      },
    });
    const tasks =
      outcome.kind === "ready" && outcome.dashboard.tasks?.status === "ready"
        ? outcome.dashboard.tasks.items
        : [];
    expect(tasks[1]).not.toHaveProperty("inProgress");
    expect(tasks[1]).not.toHaveProperty("project");
  });
});

describe("PagesPicaMobileDashboard projects", () => {
  it("refuses the projects of an account that may not take part in them", async () => {
    const outcome = await dashboard({ mayParticipate: false }).readDashboard(
      session,
    );

    expect(outcome).toMatchObject({
      dashboard: { projects: { status: "forbidden" } },
    });
  });

  it("counts the tickets of each status of the board per project", async () => {
    const outcome = await dashboard({
      projects: async () => [{ id: "p", name: "P", updatedAt: "2026-01-01" }],
      statuses: [
        { id: "s2", key: "done", name: "Done", position: 2, projectId: null },
        { id: "s1", key: "open", name: "Open", position: 1, projectId: "p" },
        { id: "s3", key: "own", name: "Own", position: 3, projectId: "other" },
      ],
      statusCounts: new Map([["p", new Map([["s1", 4]])]]),
    }).readDashboard(session);

    expect(outcome).toMatchObject({
      dashboard: {
        projects: {
          items: [
            {
              statuses: [
                { key: "open", name: "Open", count: 4 },
                { key: "done", name: "Done", count: 0 },
              ],
            },
          ],
        },
      },
    });
  });
});

describe("PagesPicaMobileDashboard sections", () => {
  it("marks refused and failed sections without stopping the others", async () => {
    const refusals = [
      new ProjectAccessDeniedError(),
      new AgentError("plan_access_denied"),
    ];

    for (const refusal of refusals) {
      const outcome = await dashboard({
        runs: async () => {
          throw refusal;
        },
      }).readDashboard(session);

      expect(outcome).toMatchObject({
        dashboard: {
          runs: { status: "forbidden" },
          projects: { status: "ready" },
        },
      });
    }

    for (const failure of [new AgentError("plan_invalid"), new Error("x")]) {
      const outcome = await dashboard({
        projects: async () => {
          throw failure;
        },
      }).readDashboard(session);

      expect(outcome).toMatchObject({
        dashboard: { runs: { status: "ready" }, projects: { status: "error" } },
      });
    }
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });
});

describe("PagesPicaMobileDashboard.readAvatar", () => {
  it("ends the session when the account no longer holds", async () => {
    await expect(
      dashboard({ currentUser: null }).readAvatar(session, version),
    ).resolves.toEqual({ kind: "sessionEnded" });
  });

  it("does not find a missing avatar or another version", async () => {
    await expect(dashboard().readAvatar(session, version)).resolves.toEqual({
      kind: "notFound",
    });
    await expect(
      dashboard({
        currentUser: imageUser,
        userService: imageService,
      }).readAvatar(session, "old"),
    ).resolves.toEqual({ kind: "notFound" });
  });

  it("delivers the current version as Base64", async () => {
    await expect(
      dashboard({
        currentUser: imageUser,
        userService: imageService,
      }).readAvatar(session, version),
    ).resolves.toEqual({
      kind: "ready",
      avatar: {
        version,
        mimeType: "image/png",
        data: Buffer.from("small").toString("base64"),
      },
    });
  });
});
