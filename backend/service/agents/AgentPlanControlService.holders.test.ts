import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanControlService } from "./AgentPlanControlService";
import { AgentPlanWorkspaceLocks } from "./AgentPlanWorkspaceLocks";
import { runOf, savedPlan } from "./recovery/AgentPlanRecoveryTestFixture";

import type {
  AgentPlanNode,
  AgentPlanRun,
  AgentPlanView,
} from "@/definition/AgentPlan";

const START: AgentPlanNode = { id: "start", type: "start", x: 0, y: 0 };
const END: AgentPlanNode = { id: "end", type: "end", x: 0, y: 0 };
const FLOW = {
  from: "start",
  to: "end",
  fromPort: "flow-out",
  toPort: "flow-in",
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

function service(options: {
  run?: AgentPlanRun | null;
  dependencies: Partial<
    ConstructorParameters<typeof AgentPlanControlService>[0]
  >;
}): AgentPlanControlService {
  return new AgentPlanControlService({
    access: { require: async () => viewOf() },
    profiles: { catalog: async () => [] },
    runs: {
      latest: async () => options.run ?? null,
      hasReservation: async () => false,
      findWorkspaceReservation: async () => null,
      resources: async () => ({
        projectId: "project",
        workspaceIds: ["workspace"],
        taskIds: [],
        wikiIds: [],
        ticketIds: [],
        agentIds: [],
      }),
    },
    ...options.dependencies,
  });
}

interface HolderAnswers {
  readonly release: boolean | null;
  readonly force: boolean | undefined;
  readonly stop: boolean | undefined;
}

/** An older failed run whose runner job still lacks the proof of its end. */
const HOLDER_WITH_OPEN_JOB = runOf({
  id: "older",
  planId: "held",
  status: "failed",
  runnerJobs: [
    {
      connectionId: "00000000-0000-4000-8000-000000000001",
      jobId: "00000000-0000-4000-8000-000000000002",
      attemptId: "00000000-0000-4000-8000-000000000003",
      stepId: "step",
      ownerStepId: "step",
      status: "running",
      closeout: "pending",
    },
  ],
});

/** Asks every holder question of a read and reports the answers. */
async function holderAnswers(
  require: () => Promise<AgentPlanView>,
  holder: AgentPlanRun = runOf({ planId: "held" }),
  latest: AgentPlanRun | null = null,
): Promise<HolderAnswers[]> {
  const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
  const answers: HolderAnswers[] = [];
  vi.spyOn(locks, "views").mockImplementation(
    async (planId, resourceKeys, ask, rights) => {
      answers.push({
        release: await ask(holder),
        force: await rights?.canForceRelease?.(holder),
        stop: await rights?.canStop?.(holder),
      });
      return [];
    },
  );
  await service({
    run: latest,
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
      { release: true, force: true, stop: false },
    ]);
    // One read for the plan itself and one shared by every holder question.
    expect(require).toHaveBeenCalledTimes(2);
  });

  it("withholds it from others and from an unreadable holder", async () => {
    expect(await holderAnswers(async () => viewOf())).toEqual([
      { release: true, force: false, stop: false },
    ]);
    const denied = vi
      .fn<() => Promise<AgentPlanView>>()
      .mockResolvedValueOnce(viewOf())
      .mockRejectedValueOnce(new AgentError("plan_access_denied"));
    expect(await holderAnswers(denied)).toEqual([
      { release: null, force: false, stop: false },
    ]);
  });

  it("passes other failures of the force question on", async () => {
    const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
    vi.spyOn(locks, "views").mockImplementation(
      async (planId, resourceKeys, ask, rights) => {
        await rights?.canForceRelease?.(runOf({ planId: "held" }));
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

describe("AgentPlanControlService.read, stop of a holder", () => {
  it("offers the holder's own Stop while a newer run waits for the workspace", async () => {
    const waiting = runOf({
      id: "newer",
      status: "running",
      workspaceWait: {
        resource: "workspace",
        reason: "writer",
        runId: "older",
        jobId: null,
        attemptId: null,
      },
    });
    expect(
      await holderAnswers(async () => viewOf(), HOLDER_WITH_OPEN_JOB, waiting),
    ).toEqual([{ release: true, force: false, stop: true }]);
  });

  it("withholds it from another executor and for a run Stop cannot reach", async () => {
    const foreign = { ...HOLDER_WITH_OPEN_JOB, userId: "someone-else" };
    expect(await holderAnswers(async () => viewOf(), foreign)).toEqual([
      { release: true, force: false, stop: false },
    ]);
    const settled = runOf({ planId: "held", status: "succeeded" });
    expect(await holderAnswers(async () => viewOf(), settled)).toEqual([
      { release: true, force: false, stop: false },
    ]);
  });

  it("passes other failures of the stop question on", async () => {
    const locks = vi.mockObject(AgentPlanWorkspaceLocks.prototype);
    vi.spyOn(locks, "views").mockImplementation(
      async (planId, resourceKeys, ask, rights) => {
        await rights?.canStop?.(HOLDER_WITH_OPEN_JOB);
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
