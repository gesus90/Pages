import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { AgentPlanWorkspaceConflictError } from "@/backend/error/AgentPlanWorkspaceConflictError";

import { AgentPlanControlService } from "./AgentPlanControlService";
import { planControl } from "./AgentPlanControl";
import { planStartIssues } from "@/definition/AgentPlanStart";
import { runOf, savedPlan } from "./recovery/AgentPlanRecoveryTestFixture";

import type * as StartModule from "@/definition/AgentPlanStart";
import type * as ControlModule from "./AgentPlanControl";
import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanRunResources } from "@/backend/agents/AgentPlanRunResources";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";
import type { AgentPlanRecoveryOption } from "@/definition/AgentPlanRecovery";
import type { AgentPlanWorkspaceConflict } from "@/definition/AgentPlanWorkspaceConflict";
import type { AgentPlanResumeAdvisor } from "./AgentPlanResumeAdvisor";

vi.mock("./AgentPlanControl", async (importOriginal) => {
  const actual = await importOriginal<typeof ControlModule>();
  return { ...actual, planControl: vi.fn(actual.planControl) };
});
vi.mock("@/definition/AgentPlanStart", async (importOriginal) => {
  const actual = await importOriginal<typeof StartModule>();
  return { ...actual, planStartIssues: vi.fn(actual.planStartIssues) };
});

type Dependencies = ConstructorParameters<typeof AgentPlanControlService>[0];

const actualControl = (
  await vi.importActual<typeof ControlModule>("./AgentPlanControl")
).planControl;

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

function plan(): AgentPlanView {
  return {
    ...savedPlan({
      nodes: [
        { id: "start", type: "start", x: 0, y: 0 },
        { id: "end", type: "end", x: 0, y: 0 },
      ],
      edges: [
        { from: "start", to: "end", fromPort: "flow-out", toPort: "flow-in" },
      ],
    }),
    canEdit: true,
    projectName: "Project",
    github: null,
  };
}

function storedResources(): AgentPlanRunResources {
  return {
    projectId: "project",
    workspaceIds: ["workspace"],
    taskIds: [],
    wikiIds: [],
    ticketIds: [],
    agentIds: [],
  };
}

function pausedRun(): AgentPlanRun {
  return runOf({
    status: "paused",
    pauseBoundary: {
      pausedAt: "2026-01-01T00:00:00Z",
      completedStepIds: [],
      pendingStepIds: [],
      frontierStepIds: ["start"],
    },
  });
}

function build(
  run: AgentPlanRun,
  dependencies: Partial<Dependencies> = {},
): AgentPlanControlService {
  return new AgentPlanControlService({
    access: { require: async () => plan() },
    profiles: { catalog: async () => [] },
    runs: {
      latest: async () => run,
      hasReservation: async () => false,
      findWorkspaceReservation: async () => null,
      resources: async () => storedResources(),
    },
    ...dependencies,
  });
}

function conflicting(
  conflict: AgentPlanWorkspaceConflict = CONFLICT,
): Partial<Dependencies> {
  return {
    preparation: {
      prepare: async () => {
        throw new AgentPlanWorkspaceConflictError(conflict);
      },
    },
  };
}

function overrideControl(overrides: Partial<AgentPlanControl>): void {
  vi.mocked(planControl).mockImplementationOnce((view, latest, context) => ({
    ...actualControl(view, latest, context),
    ...overrides,
  }));
}

function advisor(
  availability: () => Promise<AgentPlanRecoveryOption>,
): Dependencies["resumeAdvisor"] {
  const current: AgentPlanResumeAdvisor = {
    resumeAvailability: availability,
    resumeEnded: async () => {
      throw new Error("not used");
    },
    stopRun: async () => {},
  };
  return { current };
}

describe("continuation of a run that stopped", () => {
  it("blocks a stopped run with the cancellation", async () => {
    const control = await build(runOf({ stopRequested: true })).read(
      "executor",
      "plan",
    );
    expect(control).toMatchObject({
      canResume: false,
      resumeBlock: { code: "cancelled_by_user" },
    });
  });

  it("leaves a run without a continuation kind alone", async () => {
    const control = await build(runOf({ status: "succeeded" })).read(
      "executor",
      "plan",
    );
    expect(control).not.toHaveProperty("resumeBlock");
  });
});

describe("continuation block of an ended run", () => {
  const ended = runOf();

  it("names the plan problem that keeps the run from continuing", async () => {
    const issue = await build(
      runOf({ steps: [], controlError: "plan_step_failed" }),
    ).read("executor", "plan");
    expect(issue.resumeBlock?.code).toBe("plan_step_failed");
    const calm = await build(ended).read("executor", "plan");
    expect(calm.resumeBlock?.code).toBe("plan_run_unavailable");
    vi.mocked(planStartIssues).mockReturnValueOnce([
      { nodeId: "n", port: null, reason: "profileMissing" },
    ]);
    const invalid = await build(ended).read("executor", "plan");
    expect(invalid).toMatchObject({
      issue: "plan_invalid",
      resumeBlock: { code: "plan_invalid" },
    });
  });

  it("asks the recovery whether the run continues", async () => {
    const cases: readonly [AgentPlanRecoveryOption, string | null][] = [
      [{ available: true, reason: null }, null],
      [{ available: false, reason: "run_active" }, "run_active"],
      [{ available: false, reason: null }, "workflow_unavailable"],
    ];
    for (const [option, code] of cases) {
      overrideControl({ canResume: true });
      const control = await build(ended, {
        resumeAdvisor: advisor(async () => option),
      }).read("executor", "plan");
      expect(control.canResume).toBe(code === null);
      expect(control.resumeBlock?.code).toBe(code ?? undefined);
    }
    overrideControl({ canResume: true });
    expect(
      (
        await build(ended, { resumeAdvisor: { current: null } }).read(
          "executor",
          "plan",
        )
      ).canResume,
    ).toBe(true);
    overrideControl({ canResume: true });
    expect((await build(ended).read("executor", "plan")).canResume).toBe(true);
  });

  it("turns refusals of the recovery into blocks and rethrows the rest", async () => {
    const refusals: readonly [Error, string][] = [
      [
        new AgentPlanRecoveryError("cleanup_unconfirmed"),
        "cleanup_unconfirmed",
      ],
      [new AgentError("plan_access_denied"), "plan_access_denied"],
    ];
    for (const [error, code] of refusals) {
      overrideControl({ canResume: true });
      const control = await build(ended, {
        resumeAdvisor: advisor(async () => {
          throw error;
        }),
      }).read("executor", "plan");
      expect(control.resumeBlock?.code).toBe(code);
    }
    overrideControl({ canResume: true });
    await expect(
      build(ended, {
        resumeAdvisor: advisor(async () => {
          throw new Error("storage");
        }),
      }).read("executor", "plan"),
    ).rejects.toThrow("storage");
  });
});

describe("a workspace reserved by a run", () => {
  it("lets a paused run continue that holds the reservation itself", async () => {
    const run = pausedRun();
    const control = await build(run, {
      ...conflicting(),
      runs: {
        latest: async () => run,
        hasReservation: async () => true,
        findWorkspaceReservation: async () => null,
        workspaceReservationHolder: async () => run.id,
        resources: async () => storedResources(),
      },
    }).read("executor", "plan");
    expect(control).toMatchObject({
      canResume: true,
      issue: "plan_workspace_conflict",
    });
  });

  it("does not continue an ended run that holds the reservation itself", async () => {
    const run = runOf();
    const control = await build(run, {
      ...conflicting(),
      runs: {
        latest: async () => run,
        hasReservation: async () => true,
        findWorkspaceReservation: async () => null,
        workspaceReservationHolder: async () => run.id,
        resources: async () => storedResources(),
      },
    }).read("executor", "plan");
    expect(control.canResume).toBe(false);
    expect(control.resumeBlock?.code).toBe("plan_workspace_conflict");
  });

  it("names the other run that holds the workspace", async () => {
    const run = runOf();
    const holders: readonly [
      Partial<Dependencies["runs"]>,
      string | undefined,
    ][] = [
      [
        {
          workspaceReservationHolder: async () => "other-run",
          find: async () => runOf({ id: "other-run", userId: "executor" }),
        },
        "other-run",
      ],
      [
        {
          workspaceReservationHolder: async () => "other-run",
          find: async () => runOf({ id: "other-run", userId: "somebody" }),
        },
        undefined,
      ],
      [
        {
          workspaceReservationHolder: async () => "other-run",
          find: async () => null,
        },
        undefined,
      ],
      [{ workspaceReservationHolder: async () => "other-run" }, undefined],
      [{ workspaceReservationHolder: async () => null }, undefined],
      [{}, undefined],
    ];
    for (const [extra, holderRunId] of holders) {
      const control = await build(run, {
        ...conflicting(),
        runs: {
          latest: async () => run,
          hasReservation: async () => false,
          findWorkspaceReservation: async () => null,
          resources: async () => storedResources(),
          ...extra,
        },
      }).read("executor", "plan");
      expect(control.canResume).toBe(false);
      expect(control.resumeBlock).toMatchObject({
        code: "plan_workspace_conflict",
        ...(holderRunId ? { holderRunId } : {}),
      });
      expect(control.resumeBlock?.holderRunId).toBe(holderRunId);
    }
  });

  it("ignores a conflict between parallel writers of the plan itself", async () => {
    const run = runOf();
    const control = await build(
      run,
      conflicting({ ...CONFLICT, kind: "parallel_writers" }),
    ).read("executor", "plan");
    expect(control.resumeBlock?.code).toBe("plan_workspace_conflict");
    expect(control.workspaceConflict?.kind).toBe("parallel_writers");
  });
});
