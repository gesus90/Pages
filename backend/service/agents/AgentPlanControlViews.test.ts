import { describe, expect, it } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";
import { AgentError } from "@/backend/error/AgentErrors";

import { readPlanControlEntry } from "./AgentPlanControlViews";
import { runOf } from "./recovery/AgentPlanRecoveryTestFixture";

import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";
import type { AgentPlanStartRejection } from "@/definition/AgentPlanStartRejection";
import type { AgentPlanWorkspaceConflict } from "@/definition/AgentPlanWorkspaceConflict";
import type { AgentPlanRightsView } from "@/definition/AgentPlanTeam";
import type { PlanControlReadService } from "./AgentPlanControlViews";

const rights: AgentPlanRightsView = {
  canRead: true,
  canEdit: true,
  canRun: true,
  canManageTeams: false,
  canChangeOwner: false,
  canDelete: true,
  isAdministrator: false,
  isAdminAccess: false,
};

function plan(overrides: Partial<AgentPlanView> = {}): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "user",
    projectId: "project",
    revision: 3,
    canEdit: true,
    projectName: "Project",
    github: null,
    ...overrides,
  };
}

function control(overrides: Partial<AgentPlanControl> = {}): AgentPlanControl {
  return {
    runId: null,
    status: "idle",
    canPlay: true,
    canEdit: true,
    canPause: false,
    canResume: false,
    canStop: false,
    issue: null,
    planRevision: null,
    continuationVersion: 0,
    frontierStepIds: [],
    ...overrides,
  };
}

function service(options: {
  readonly plan?: AgentPlanView;
  readonly control?: AgentPlanControl;
  readonly run?: () => Promise<AgentPlanRun>;
  readonly history?: () => Promise<AgentPlanRun>;
}): PlanControlReadService {
  const run = options.run ?? (async () => runOf({ status: "running" }));
  return {
    view: async () => options.plan ?? plan(),
    control: async () => options.control ?? control(),
    controlRun: run,
    run: options.history ?? run,
    startRejections: async () => ({ entry: null, nextBefore: null }),
  };
}

describe("readPlanControlEntry", () => {
  it("reports an idle plan the person may run, edit and delete", async () => {
    const entry = await readPlanControlEntry(service({}), "user", "plan");
    expect(entry).toMatchObject({
      planId: "plan",
      revision: 3,
      status: "idle",
      oneShot: false,
      canEdit: true,
      canDelete: true,
      canPlay: true,
      canRestart: false,
      canPause: false,
      issue: null,
      blockers: {
        delete: null,
        play: null,
        pause: "own_run_required",
        resume: "own_run_required",
        stop: "own_run_required",
      },
    });
    expect(entry).not.toHaveProperty("runId");
    expect(entry).not.toHaveProperty("scheduledDeletionAt");
    expect(entry).not.toHaveProperty("issues");
  });

  it("describes a running plan with its readable run", async () => {
    const entry = await readPlanControlEntry(
      service({
        plan: plan({
          oneShot: true,
          scheduledDeletionAt: "2026-02-01T00:00:00Z",
        }),
        control: control({
          runId: "run",
          status: "running",
          canPlay: false,
          canPause: true,
          canStop: true,
          canRestart: true,
          resumeKind: "paused",
          resumeBlock: { code: "x", action: "none" },
          issue: "plan_workspace_waiting",
        }),
        run: async () =>
          runOf({
            status: "running",
            continuation: { version: 1, planRevision: 9, adoptedAt: "then" },
          }),
      }),
      "user",
      "plan",
    );
    expect(entry).toMatchObject({
      status: "running",
      oneShot: true,
      scheduledDeletionAt: "2026-02-01T00:00:00Z",
      canEdit: false,
      canDelete: false,
      canRestart: true,
      canPause: true,
      canStop: true,
      issue: "plan_workspace_waiting",
      resumeKind: "paused",
      resumeBlock: { code: "x", action: "none" },
      runId: "run",
      planRevision: 9,
      continuationVersion: 1,
      blockers: {
        delete: "plan_busy",
        play: "plan_busy",
        pause: null,
        stop: null,
        resume: "x",
      },
    });
  });
});

describe("readPlanControlEntry, part 3", () => {
  it("names why play is unavailable", async () => {
    const busy = await readPlanControlEntry(
      service({ control: control({ status: "paused", canPlay: false }) }),
      "user",
      "plan",
    );
    expect(busy.blockers.play).toBe("plan_busy");
    const readOnly = await readPlanControlEntry(
      service({
        plan: plan({ canEdit: false, rights: { ...rights, canRun: false } }),
        control: control({ canPlay: false }),
      }),
      "user",
      "plan",
    );
    expect(readOnly).toMatchObject({
      issue: "plan_read_only",
      blockers: {
        play: "plan_read_only",
        pause: "plan_read_only",
        stop: "plan_read_only",
      },
    });
    const issue = await readPlanControlEntry(
      service({
        control: control({
          status: "failed",
          canPlay: false,
          issue: "plan_invalid",
        }),
      }),
      "user",
      "plan",
    );
    expect(issue.blockers.play).toBe("plan_invalid");
    const fallback = await readPlanControlEntry(
      service({ control: control({ status: "failed", canPlay: false }) }),
      "user",
      "plan",
    );
    expect(fallback.blockers.play).toBe("plan_run_unavailable");
  });
});

describe("readPlanControlEntry, part 2", () => {
  it("names why an action of a readable run is unavailable", async () => {
    const rejection: AgentPlanStartRejection = {
      id: "r",
      createdAt: "2026-01-01T00:00:00Z",
      action: "play",
      planRevision: 1,
      isSavedRevision: true,
      error: "plan_invalid",
      conflict: null,
      reservation: "unknown",
      targetResolution: "local_resolved",
    };
    const entry = await readPlanControlEntry(
      service({
        control: control({
          runId: "run",
          status: "failed",
          canPlay: false,
          lastStartRejection: rejection,
          issue: "plan_invalid",
        }),
        run: async () => runOf(),
      }),
      "user",
      "plan",
    );
    expect(entry.lastStartRejection).toBe(rejection);
    expect(entry.blockers).toMatchObject({
      pause: "run_not_running",
      resume: "plan_invalid",
      stop: "run_terminal_or_stopping",
    });
    const paused = await readPlanControlEntry(
      service({
        control: control({ runId: "run", status: "paused", canResume: true }),
        run: async () => runOf({ status: "paused" }),
      }),
      "user",
      "plan",
    );
    expect(paused).toMatchObject({
      canResume: true,
      blockers: { resume: null },
    });
    const calm = await readPlanControlEntry(
      service({
        control: control({ runId: "run", status: "failed", canPlay: false }),
        run: async () => runOf(),
      }),
      "user",
      "plan",
    );
    expect(calm.blockers.resume).toBe("run_not_paused");
  });

  it("shows only known control issues", async () => {
    const issues: readonly [string, string | null][] = [
      ["plan_invalid", "plan_invalid"],
      ["accessDenied", "accessDenied"],
      ["somethingPrivate", null],
    ];
    for (const [issue, visible] of issues)
      expect(
        (
          await readPlanControlEntry(
            service({ control: control({ issue }) }),
            "user",
            "plan",
          )
        ).issue,
      ).toBe(visible);
  });

  it("blocks deleting a plan of somebody else and uses the owner as fallback right", async () => {
    const foreign = await readPlanControlEntry(
      service({ plan: plan({ ownerId: "other" }) }),
      "user",
      "plan",
    );
    expect(foreign).toMatchObject({
      canDelete: false,
      blockers: { delete: "plan_owner_required" },
    });
    const withoutRight = await readPlanControlEntry(
      service({ plan: plan({ rights: { ...rights, canDelete: false } }) }),
      "user",
      "plan",
    );
    expect(withoutRight.canDelete).toBe(false);
  });
});

describe("readPlanControlEntry, part 4", () => {
  it("restricts the entry when the history is denied", async () => {
    const entry = await readPlanControlEntry(
      service({
        control: control({
          runId: "run",
          status: "failed",
          canStop: true,
          canRestart: true,
        }),
        history: async () => {
          throw new AgentError("plan_access_denied");
        },
      }),
      "user",
      "plan",
    );
    expect(entry).toMatchObject({
      issue: "plan_access_denied",
      canPause: false,
      canResume: false,
      canRestart: true,
      runId: "run",
      blockers: { pause: "plan_access_denied", resume: "plan_access_denied" },
    });
  });

  it("skips the run read when the person may not run the plan", async () => {
    const entry = await readPlanControlEntry(
      service({
        plan: plan({ canEdit: false, rights: { ...rights, canRun: false } }),
        control: control({
          runId: "run",
          status: "running",
          issues: [
            { nodeId: "n", port: null, reason: "profileMissing" },
            {
              nodeId: "m",
              port: "p",
              reason: "remoteAssetType",
              asset: { id: "a", name: "A", cause: "c" },
            },
          ],
        }),
      }),
      "user",
      "plan",
    );
    expect(entry).not.toHaveProperty("runId");
    expect(entry).not.toHaveProperty("issues");
  });

  it("carries start issues and workspace details to a person who may run", async () => {
    const conflict: AgentPlanWorkspaceConflict = {
      kind: "reserved",
      targets: [],
      nodes: [],
    };
    const entry = await readPlanControlEntry(
      service({
        control: control({
          issues: [
            { nodeId: "n", port: null, reason: "profileMissing" },
            {
              nodeId: "m",
              port: "p",
              reason: "remoteAssetType",
              asset: { id: "a", name: "A", cause: "c" },
            },
          ],
          workspaceConflict: conflict,
        }),
      }),
      "user",
      "plan",
    );
    expect(entry.issues).toEqual([
      { nodeId: "n", port: null, problem: "profileMissing" },
      {
        nodeId: "m",
        port: "p",
        problem: "remoteAssetType",
        asset: { id: "a", name: "A", cause: "c" },
      },
    ]);
    expect(entry.workspaceConflict).toBe(conflict);
  });
});
