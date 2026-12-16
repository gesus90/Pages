import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { AgentPlanWorkspaceConflictError } from "@/backend/error/AgentPlanWorkspaceConflictError";
import { RemoteError } from "@/backend/error/RemoteErrors";
import { AgentWorkspaceCleanupRepository } from "@/backend/database/repositories/agent/AgentWorkspaceCleanupRepository";

import { AgentPlanControlService } from "./AgentPlanControlService";
import { AgentPlanWorkspaceLocks } from "./AgentPlanWorkspaceLocks";
import {
  planScript,
  runOf,
  savedPlan,
  workspace,
} from "./recovery/AgentPlanRecoveryTestFixture";

import type {
  AgentPlanRun,
  AgentPlanNode,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";
import type {
  AgentPlanStartRejection,
  AgentPlanStartRejectionPage,
} from "@/definition/AgentPlanStartRejection";
import type { AgentPlanWorkspaceConflict } from "@/definition/AgentPlanWorkspaceConflict";
import type { AgentPlanRunResources } from "@/backend/agents/AgentPlanRunResources";

type Dependencies = ConstructorParameters<typeof AgentPlanControlService>[0];

const START: AgentPlanNode = { id: "start", type: "start", x: 0, y: 0 };
const END: AgentPlanNode = { id: "end", type: "end", x: 0, y: 0 };
const FLOW = {
  from: "start",
  to: "end",
  fromPort: "flow-out",
  toPort: "flow-in",
};

const CONFLICT: AgentPlanWorkspaceConflict = {
  kind: "reserved",
  targets: [
    {
      kind: "local",
      workspaceId: "w1",
      path: "/w1",
      connectionName: null,
      workspaceName: null,
    },
  ],
  nodes: [],
};

function viewOf(overrides: Partial<AgentPlanView> = {}): AgentPlanView {
  return {
    ...savedPlan({ nodes: [START, END], edges: [FLOW] }),
    canEdit: true,
    projectName: "Project",
    github: null,
    ...overrides,
  };
}

function snapshotWithScript(): AgentPlanSnapshot {
  return {
    plan: viewOf(),
    steps: [],
    scripts: [
      {
        step: planScript(),
        workspace: workspace("script"),
        inputs: {},
        taskIds: [],
        interpreter: {
          id: "profile",
          name: "Shell",
          path: "/bin/sh",
        },
      },
    ],
  };
}

function resources(
  overrides: Partial<AgentPlanRunResources> = {},
): AgentPlanRunResources {
  return {
    projectId: "project",
    workspaceIds: ["workspace"],
    taskIds: [],
    wikiIds: [],
    ticketIds: [],
    agentIds: [],
    ...overrides,
  };
}

function rejection(
  overrides: Partial<AgentPlanStartRejection> = {},
): AgentPlanStartRejection {
  return {
    id: "rejection",
    createdAt: "2026-01-01T00:00:00Z",
    action: "play",
    planRevision: 1,
    isSavedRevision: true,
    error: "plan_workspace_conflict",
    conflict: CONFLICT,
    reservation: "unknown",
    targetResolution: "local_resolved",
    ...overrides,
  };
}

interface Options {
  readonly plan?: AgentPlanView;
  readonly run?: AgentPlanRun | null;
  readonly dependencies?: Partial<Dependencies>;
}

function service(options: Options = {}): AgentPlanControlService {
  const plan = options.plan ?? viewOf();
  const run = options.run ?? null;
  return new AgentPlanControlService({
    access: { require: async () => plan },
    profiles: { catalog: async () => [] },
    runs: {
      latest: async () => run,
      hasReservation: async () => false,
      findWorkspaceReservation: async () => null,
      resources: async () => resources(),
    },
    ...options.dependencies,
  });
}

const readOnlyPlan = (): AgentPlanView =>
  viewOf({
    canEdit: false,
    rights: {
      canRead: true,
      canEdit: false,
      canRun: false,
      canManageTeams: false,
      canChangeOwner: false,
      canDelete: false,
      isAdministrator: false,
      isAdminAccess: false,
    },
  });

describe("AgentPlanControlService.read", () => {
  it("reads an idle, startable plan without optional collaborators", async () => {
    const control = await service().read("executor", "plan");
    expect(control).toMatchObject({
      status: "idle",
      canPlay: true,
      issue: null,
    });
    expect(control.workspaceLocks).toBeUndefined();
    expect(control.cleanup).toBeUndefined();
    expect(control).not.toHaveProperty("issues");
  });

  it("adds cleanup, the locks of every resource and the permission of a holder", async () => {
    const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
    const permissions: (boolean | null)[] = [];
    vi.spyOn(locks, "views").mockImplementation(
      async (planId, resourceKeys, ask) => {
        permissions.push(await ask(runOf({ planId: "held" })));
        return [];
      },
    );
    const cleanup = vi.mockObject(AgentWorkspaceCleanupRepository.prototype);
    vi.spyOn(cleanup, "forPlan").mockResolvedValue([]);
    const control = await service({
      run: runOf({
        status: "running",
        workspaceWait: {
          resource: "waiting",
          reason: "writer",
          runId: null,
          jobId: null,
          attemptId: null,
        },
      }),
      dependencies: { workspaceLocks: locks, workspaceCleanup: cleanup },
    }).read("executor", "plan");
    expect(control.cleanup).toEqual([]);
    expect(control.workspaceLocks).toEqual([]);
    expect(locks.views).toHaveBeenCalledWith(
      "plan",
      ["workspace", "waiting"],
      expect.any(Function),
      expect.any(Function),
    );
    expect(permissions).toEqual([true]);
  });
});

describe("AgentPlanControlService.read, part 2", () => {
  it("maps an unreadable holder to null and rethrows other failures", async () => {
    const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
    const answers: (boolean | null)[] = [];
    vi.spyOn(locks, "views").mockImplementation(
      async (planId, resourceKeys, ask) => {
        answers.push(await ask(runOf({ planId: "held" })));
        return [];
      },
    );
    const denied = vi
      .fn<() => Promise<AgentPlanView>>()
      .mockResolvedValueOnce(viewOf())
      .mockRejectedValueOnce(new AgentError("plan_access_denied"));
    await service({
      dependencies: { workspaceLocks: locks, access: { require: denied } },
    }).read("executor", "plan");
    expect(answers).toEqual([null]);
    const broken = vi
      .fn<() => Promise<AgentPlanView>>()
      .mockResolvedValueOnce(viewOf())
      .mockRejectedValueOnce(new Error("storage"));
    await expect(
      service({
        dependencies: { workspaceLocks: locks, access: { require: broken } },
      }).read("executor", "plan"),
    ).rejects.toThrow("storage");
  });

  it("leaves a plan the person may not run without cleanup or rejection", async () => {
    const cleanup = vi.mockObject(AgentWorkspaceCleanupRepository.prototype);
    const latest = vi.fn(async () => rejection());
    const control = await service({
      plan: readOnlyPlan(),
      dependencies: {
        workspaceCleanup: cleanup,
        startRejections: { latest },
      },
    }).read("executor", "plan");
    expect(control.cleanup).toBeUndefined();
    expect(latest).not.toHaveBeenCalled();
    expect(control).not.toHaveProperty("lastStartRejection");
  });

  it("keeps the control of a run in progress and attaches the refusal", async () => {
    const prepare = vi.fn(async () => snapshotWithScript());
    const control = await service({
      run: runOf({ status: "running" }),
      dependencies: {
        preparation: { prepare },
        startRejections: { latest: async () => rejection({ conflict: null }) },
      },
    }).read("executor", "plan");
    expect(prepare).not.toHaveBeenCalled();
    expect(control.lastStartRejection?.id).toBe("rejection");
  });

  it("marks a plan whose workspace is gone", async () => {
    const control = await service({
      plan: viewOf({ isWorkspaceMissing: true }),
      run: runOf(),
      dependencies: {
        startRejections: { latest: async () => rejection({ conflict: null }) },
      },
    }).read("executor", "plan");
    expect(control).toMatchObject({
      issue: "workspace_not_found",
      canPlay: true,
      canResume: false,
      lastStartRejection: { id: "rejection" },
    });
    const without = await service({
      plan: viewOf({ isWorkspaceMissing: true }),
    }).read("executor", "plan");
    expect(without).not.toHaveProperty("lastStartRejection");
  });
});

interface HolderAnswers {
  readonly release: boolean | null;
  readonly force: boolean | undefined;
}

/** Asks both holder questions of a read and reports the answers. */
async function holderAnswers(
  require: () => Promise<AgentPlanView>,
): Promise<HolderAnswers[]> {
  const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
  const answers: HolderAnswers[] = [];
  vi.spyOn(locks, "views").mockImplementation(
    async (planId, resourceKeys, ask, canForce) => {
      const holder = runOf({ planId: "held" });
      answers.push({
        release: await ask(holder),
        force: await canForce?.(holder),
      });
      return [];
    },
  );
  await service({
    dependencies: { workspaceLocks: locks, access: { require } },
  }).read("executor", "plan");
  return answers;
}

describe("AgentPlanControlService.read, forced release of a holder", () => {
  it("offers it to an administrator of the holder with one access read", async () => {
    const administrator = viewOf({
      rights: {
        canRead: true,
        canEdit: true,
        canRun: true,
        canManageTeams: true,
        canChangeOwner: true,
        canDelete: true,
        isAdministrator: true,
        isAdminAccess: false,
      },
    });
    const require = vi.fn(async () => administrator);
    expect(await holderAnswers(require)).toEqual([
      { release: true, force: true },
    ]);
    // One read for the plan itself and one shared by both holder questions.
    expect(require).toHaveBeenCalledTimes(2);
  });

  it("withholds it from others and from an unreadable holder", async () => {
    expect(await holderAnswers(async () => viewOf())).toEqual([
      { release: true, force: false },
    ]);
    const denied = vi
      .fn<() => Promise<AgentPlanView>>()
      .mockResolvedValueOnce(viewOf())
      .mockRejectedValueOnce(new AgentError("plan_access_denied"));
    expect(await holderAnswers(denied)).toEqual([
      { release: null, force: false },
    ]);
  });

  it("passes other failures of the force question on", async () => {
    const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
    vi.spyOn(locks, "views").mockImplementation(
      async (planId, resourceKeys, ask, canForce) => {
        await canForce?.(runOf({ planId: "held" }));
        return [];
      },
    );
    const broken = vi
      .fn<() => Promise<AgentPlanView>>()
      .mockResolvedValueOnce(viewOf())
      .mockRejectedValueOnce(new Error("storage"));
    await expect(
      service({
        dependencies: { workspaceLocks: locks, access: { require: broken } },
      }).read("executor", "plan"),
    ).rejects.toThrow("storage");
  });
});

describe("AgentPlanControlService execution issues", () => {
  it("names a plan whose start cannot reach an end", async () => {
    const control = await service({
      plan: viewOf({ nodes: [], edges: [] }),
    }).read("executor", "plan");
    expect(control).toMatchObject({
      issue: "plan_start_end_disconnected",
      canPlay: false,
      canResume: false,
    });
    expect(control.issues?.[0]?.reason).toBe("startEndDisconnected");
  });

  it("names a plan that only receives calls", async () => {
    const jump: AgentPlanNode = {
      id: "entry",
      type: "jump",
      direction: "in",
      name: "Entry",
      isEnabled: true,
      inputs: [],
      x: 0,
      y: 0,
    };
    const control = await service({
      plan: viewOf({ nodes: [jump], edges: [] }),
    }).read("executor", "plan");
    expect(control.issue).toBe("plan_manual_start_unavailable");
  });

  it("reserves the writing workspaces of the prepared plan", async () => {
    const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
    vi.spyOn(locks, "views").mockResolvedValue([]);
    await service({
      dependencies: {
        workspaceLocks: locks,
        preparation: { prepare: async () => snapshotWithScript() },
      },
    }).read("executor", "plan");
    expect(locks.views).toHaveBeenCalledWith(
      "plan",
      ["workspace", "local-directory:/workspaces/script"],
      expect.any(Function),
      expect.any(Function),
    );
  });

  it("takes the refusals of the preparation as the issue", async () => {
    const failures: readonly [Error, string][] = [
      [new AgentError("plan_invalid"), "plan_invalid"],
      [new AgentExecutionError("accessDenied"), "accessDenied"],
      [
        new AgentPlanValidationError([
          { nodeId: "n", port: null, reason: "profileMissing" },
        ]),
        "plan_invalid",
      ],
    ];
    for (const [failure, code] of failures) {
      const control = await service({
        dependencies: {
          preparation: {
            prepare: async () => {
              throw failure;
            },
          },
        },
      }).read("executor", "plan");
      expect(control.issue).toBe(code);
      expect(control.canPlay).toBe(false);
    }
    await expect(
      service({
        dependencies: {
          preparation: {
            prepare: async () => {
              throw new Error("storage");
            },
          },
        },
      }).read("executor", "plan"),
    ).rejects.toThrow("storage");
  });
});

describe("AgentPlanControlService execution issues, part 2", () => {
  it("reports a workspace conflict with its targets", async () => {
    const control = await service({
      dependencies: {
        preparation: {
          prepare: async () => {
            throw new AgentPlanWorkspaceConflictError(CONFLICT);
          },
        },
      },
    }).read("executor", "plan");
    expect(control).toMatchObject({
      issue: "plan_workspace_conflict",
      workspaceConflict: CONFLICT,
    });
  });

  it("blocks a paused run whose project, workspace or target changed", async () => {
    const boundary = {
      pausedAt: "2026-01-01T00:00:00Z",
      completedStepIds: [],
      pendingStepIds: [],
      frontierStepIds: ["start"],
    };
    const paused = runOf({ status: "paused", pauseBoundary: boundary });
    const stored: readonly Partial<AgentPlanRunResources>[] = [
      { projectId: "other" },
      { workspaceIds: ["other"] },
      {
        executionTarget: { kind: "remote", workspaceId: "w" },
      },
      {},
    ];
    const issues: (string | null)[] = [];
    for (const override of stored) {
      const control = await service({
        run: paused,
        dependencies: {
          runs: {
            latest: async () => paused,
            hasReservation: async () => false,
            findWorkspaceReservation: async () => null,
            resources: async () => resources(override),
          },
        },
      }).read("executor", "plan");
      issues.push(control.issue);
    }
    expect(issues).toEqual([
      "plan_context_changed",
      "plan_context_changed",
      "plan_context_changed",
      null,
    ]);
  });
});

describe("AgentPlanControlService.rejectionHistory", () => {
  it("refuses a person who may not run the plan", async () => {
    await expect(
      service({ plan: readOnlyPlan() }).rejectionHistory(
        "executor",
        "plan",
        null,
      ),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });

  it("needs the paged history of the repository", async () => {
    const missing: Partial<Dependencies>[] = [
      {},
      { startRejections: { latest: async () => null } },
    ];
    for (const dependencies of missing)
      await expect(
        service({ dependencies }).rejectionHistory("executor", "plan", null),
      ).rejects.toMatchObject({ code: "plan_run_unavailable" });
  });

  it("returns the page with the refusal visible to the person", async () => {
    const entry = rejection();
    const page = vi.fn(async () => ({ entry, nextBefore: "cursor" }));
    const requireAccess = vi.fn(async () => {});
    const result = await service({
      dependencies: {
        startRejections: { latest: async () => null, page },
        workspaceCatalog: { requireAccess },
      },
    }).rejectionHistory("executor", "plan", "before");
    expect(page).toHaveBeenCalledWith("executor", "plan", "before");
    expect(requireAccess).toHaveBeenCalledWith("executor", "w1", "project");
    expect(result).toEqual({ entry, nextBefore: "cursor" });
  });

  it("hides the targets of a refusal the person may no longer see", async () => {
    const entry = rejection();
    const page = async (): Promise<AgentPlanStartRejectionPage> => ({
      entry,
      nextBefore: null,
    });
    for (const error of [
      new AgentError("plan_access_denied"),
      new RemoteError("remote_access_denied"),
    ]) {
      const result = await service({
        dependencies: {
          startRejections: { latest: async () => null, page },
          workspaces: {
            requireAccess: async () => {
              throw error;
            },
          },
        },
      }).rejectionHistory("executor", "plan", null);
      expect(result.entry).toMatchObject({
        conflict: null,
        targetResolution: "unknown",
      });
    }
    const withoutCatalog = await service({
      dependencies: { startRejections: { latest: async () => null, page } },
    }).rejectionHistory("executor", "plan", null);
    expect(withoutCatalog.entry?.conflict).toBeNull();
    await expect(
      service({
        dependencies: {
          startRejections: { latest: async () => null, page },
          workspaces: {
            requireAccess: async () => {
              throw new Error("storage");
            },
          },
        },
      }).rejectionHistory("executor", "plan", null),
    ).rejects.toThrow("storage");
  });

  it("passes a refusal without a conflict through", async () => {
    const entry = rejection({ conflict: null });
    const result = await service({
      dependencies: {
        startRejections: {
          latest: async () => null,
          page: async () => ({ entry, nextBefore: null }),
        },
      },
    }).rejectionHistory("executor", "plan", null);
    expect(result.entry).toBe(entry);
    const none = await service({
      dependencies: {
        startRejections: {
          latest: async () => null,
          page: async () => ({ entry: null, nextBefore: null }),
        },
      },
    }).rejectionHistory("executor", "plan", null);
    expect(none.entry).toBeNull();
  });
});
