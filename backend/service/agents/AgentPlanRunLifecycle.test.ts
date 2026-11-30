import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import {
  acquirePlanWriters,
  finalizeScheduledPlanRun,
  retireActivePredecessor,
} from "./AgentPlanRunLifecycle";
import { planWritingWorkspaces } from "./AgentPlanContinuation";
import { withGroupResults } from "./AgentPlanGroupResults";
import { requireWriterRepository } from "./AgentPlanEngineDependencies";
import {
  endedPlanRun,
  finalPlanStatus,
  hasUnconfirmedCloseout,
  interruptedPlanRun,
  requestCancellation,
} from "./AgentPlanRunState";
import { cleanupEndedPlanTemporaryDirectory } from "./AgentPlanTemporaryCleanup";
import { planRecoveryReason } from "./recovery/AgentPlanFailure";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/logging/Logger", () => ({
  withLogContext: (...[, work]: [object, () => unknown]) => work(),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("./AgentPlanTemporaryCleanup", () => ({
  cleanupEndedPlanTemporaryDirectory: vi.fn(),
}));
vi.mock("./AgentPlanContinuation", () => ({ planWritingWorkspaces: vi.fn() }));
vi.mock("./AgentPlanGroupResults", () => ({ withGroupResults: vi.fn() }));
vi.mock("./AgentPlanEngineDependencies", () => ({
  requireWriterRepository: vi.fn(),
}));
vi.mock("./AgentPlanRunState", () => ({
  requestCancellation: vi.fn(),
  finalPlanStatus: vi.fn(),
  endedPlanRun: vi.fn(),
  interruptedPlanRun: vi.fn(),
  hasUnconfirmedCloseout: vi.fn(),
}));
vi.mock("./recovery/AgentPlanFailure", () => ({ planRecoveryReason: vi.fn() }));

function activeOf(view: object = {}, overrides: object = {}): never {
  return stubOf({
    view: { id: "run-1", steps: [], status: "running", ...view },
    snapshot: {},
    logContext: {},
    controllers: new Map(),
    ...overrides,
  });
}

function writers(acquired: boolean, blocker: object | null = null): object {
  return {
    reserve: vi.fn().mockResolvedValue(acquired),
    resourceBlocker: vi.fn().mockResolvedValue(blocker),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("acquirePlanWriters", () => {
  it("needs nothing without writing workspaces", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue([]);
    expect(await acquirePlanWriters(activeOf(), stubOf({}))).toBe(true);
  });

  it("changes nothing when an acquired run was not waiting", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    vi.mocked(requireWriterRepository).mockReturnValue(writers(true) as never);
    const update = vi.fn();
    expect(
      await acquirePlanWriters(activeOf(), stubOf({ runs: { update } })),
    ).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it("clears a wait once acquired", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    vi.mocked(requireWriterRepository).mockReturnValue(writers(true) as never);
    const update = vi.fn();
    const active = activeOf({ isWaitingForWorkspace: true });
    await acquirePlanWriters(active, stubOf({ runs: { update } }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("records a new wait with the blocker reason", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    vi.mocked(requireWriterRepository).mockReturnValue(
      writers(false, { reason: "held" }) as never,
    );
    const update = vi.fn();
    const active = activeOf();
    expect(await acquirePlanWriters(active, stubOf({ runs: { update } }))).toBe(
      false,
    );
    expect(update).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logEvent).mock.calls[0]?.[0].message).toContain("held");
  });

  it("keeps the start of a live wait and logs a reserved wait", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    vi.mocked(requireWriterRepository).mockReturnValue(
      writers(false, null) as never,
    );
    const update = vi.fn();
    const active = activeOf({
      isWaitingForWorkspace: true,
      workspaceWaitingSince: "then",
      workspaceWait: { reason: "old" },
    });
    await acquirePlanWriters(active, stubOf({ runs: { update } }));
    const view = (active as unknown as { view: Record<string, unknown> }).view;
    expect(view.workspaceWaitingSince).toBe("then");
    expect(vi.mocked(logEvent).mock.calls[0]?.[0].message).toContain(
      "reserved",
    );
  });

  it("starts a new wait time when none was kept", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    vi.mocked(requireWriterRepository).mockReturnValue(
      writers(false, null) as never,
    );
    const active = activeOf({
      isWaitingForWorkspace: true,
      workspaceWait: { reason: "old" },
    });
    await acquirePlanWriters(
      active,
      stubOf({
        runs: { update: vi.fn() },
      }),
    );
    const view = (active as unknown as { view: Record<string, unknown> }).view;
    expect(typeof view.workspaceWaitingSince).toBe("string");
  });

  it("does not update an unchanged wait", async () => {
    vi.mocked(planWritingWorkspaces).mockReturnValue(stubOf(["w"]));
    vi.mocked(requireWriterRepository).mockReturnValue(
      writers(false, null) as never,
    );
    const update = vi.fn();
    await acquirePlanWriters(
      activeOf({ isWaitingForWorkspace: true }),
      stubOf({ runs: { update } }),
    );
    expect(update).not.toHaveBeenCalled();
  });
});

describe("retireActivePredecessor", () => {
  const restart = stubOf({ origin: { kind: "restart", runId: "old" } });

  it("ignores runs that do not restart", async () => {
    const find = vi.fn();
    await retireActivePredecessor(
      stubOf({ id: "x" }),
      new Map(),
      stubOf({ runs: { find } }),
    );
    expect(find).not.toHaveBeenCalled();
  });

  it("cancels an active predecessor and stops its remote execution", async () => {
    const abort = vi.fn();
    const prior = {
      view: { status: "running" },
      controllers: new Map([["a", { abort }]]),
    };
    const stop = vi.fn();
    const previous = { id: "old" };
    await retireActivePredecessor(
      stubOf({ ...(restart as object), startedAt: "t" }),
      new Map([["old", prior]]) as never,
      stubOf({
        runs: { find: vi.fn().mockResolvedValue(previous) },
        remoteExecution: { stop },
      }),
    );
    expect(requestCancellation).toHaveBeenCalledWith(prior);
    expect(prior.view).toMatchObject({ status: "cancelled", endedAt: "t" });
    expect(abort).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith(previous);
  });

  it("leaves ended or unknown predecessors and ones with releases", async () => {
    const stop = vi.fn();
    const ended = { view: { status: "succeeded" }, controllers: new Map() };
    await retireActivePredecessor(
      restart,
      new Map([["old", ended]]) as never,
      stubOf({
        runs: { find: vi.fn().mockResolvedValue(null) },
        remoteExecution: { stop },
      }),
    );
    await retireActivePredecessor(
      restart,
      new Map(),
      stubOf({
        runs: {
          find: vi.fn().mockResolvedValue({ resourceReleases: [{}] }),
        },
        remoteExecution: { stop },
      }),
    );
    expect(requestCancellation).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("works without a remote execution", async () => {
    await retireActivePredecessor(
      restart,
      new Map(),
      stubOf({
        runs: { find: vi.fn().mockResolvedValue({ resourceReleases: [] }) },
      }),
    );
    expect(requestCancellation).not.toHaveBeenCalled();
  });
});

function prepare(status: string): void {
  vi.mocked(withGroupResults).mockImplementation((view) => view);
  vi.mocked(finalPlanStatus).mockReturnValue(status as never);
  vi.mocked(endedPlanRun).mockImplementation((view, s) =>
    stubOf({ ...(view as object), status: s }),
  );
  vi.mocked(interruptedPlanRun).mockImplementation((view) =>
    stubOf({ ...(view as object), interrupted: true }),
  );
  vi.mocked(hasUnconfirmedCloseout).mockReturnValue(false);
  vi.mocked(cleanupEndedPlanTemporaryDirectory).mockResolvedValue(undefined);
}

function dependencies(overrides: object = {}): never {
  return stubOf({
    runs: { update: vi.fn() },
    archive: { complete: vi.fn() },
    steps: { finishPlanRun: vi.fn().mockResolvedValue(undefined) },
    resources: { resumeRun: vi.fn() },
    ...overrides,
  });
}

describe("finalizeScheduledPlanRun", () => {
  it("finalizes a successful run completely", async () => {
    prepare("succeeded");
    const release = vi.fn();
    const deps = dependencies();
    const active = activeOf({}, { releaseDefinition: release });
    await finalizeScheduledPlanRun(active, deps);
    const d = deps as unknown as Record<string, Record<string, never>>;
    expect(d.runs.update).toHaveBeenCalled();
    expect(d.archive.complete).toHaveBeenCalled();
    expect(release).toHaveBeenCalled();
    expect(d.steps.finishPlanRun).toHaveBeenCalledWith("run-1", "succeeded");
    expect(d.resources.resumeRun).toHaveBeenCalledWith("run-1");
    expect(logEvent).toHaveBeenCalled();
  });

  it.each(["failed", "waiting", "paused"])(
    "marks a run with a %s step as failed with its recovery reason",
    async (stepStatus) => {
      prepare("failed");
      vi.mocked(planRecoveryReason).mockReturnValue("reason" as never);
      const active = activeOf({ steps: [{ status: stepStatus }] });
      await finalizeScheduledPlanRun(active, dependencies());
      expect(finalPlanStatus).toHaveBeenCalledWith(active, true);
      expect(
        (active as unknown as { view: { recovery: string } }).view.recovery,
      ).toBe("reason");
    },
  );

  it("treats blocked steps as failures and skips an absent recovery", async () => {
    prepare("failed");
    vi.mocked(planRecoveryReason).mockReturnValue(undefined);
    const active = activeOf({ steps: [{ status: "ok", isBlocked: true }] });
    await finalizeScheduledPlanRun(active, dependencies());
    expect(finalPlanStatus).toHaveBeenCalledWith(active, true);
    expect("recovery" in (active as unknown as { view: object }).view).toBe(
      false,
    );
  });

  it("marks interrupted runs", async () => {
    prepare("cancelled");
    const active = activeOf({}, { isInterrupted: true });
    await finalizeScheduledPlanRun(active, dependencies());
    expect(interruptedPlanRun).toHaveBeenCalled();
  });
});

describe("finalizeScheduledPlanRun closeout", () => {
  it("keeps owners and definition while the closeout is unconfirmed", async () => {
    prepare("work_done_closeout_open");
    vi.mocked(hasUnconfirmedCloseout).mockReturnValue(true);
    const release = vi.fn();
    const deps = dependencies();
    await finalizeScheduledPlanRun(
      activeOf({}, { releaseDefinition: release }),
      deps,
    );
    expect(release).not.toHaveBeenCalled();
    expect(
      (deps as unknown as { steps: { finishPlanRun: never } }).steps
        .finishPlanRun,
    ).not.toHaveBeenCalled();
  });

  it("finishes an open closeout as failed", async () => {
    prepare("work_done_closeout_open");
    const deps = dependencies();
    await finalizeScheduledPlanRun(activeOf(), deps);
    expect(
      (deps as unknown as { steps: { finishPlanRun: never } }).steps
        .finishPlanRun,
    ).toHaveBeenCalledWith("run-1", "failed");
  });

  it("does not finish owners of a run that is not ended", async () => {
    prepare("running");
    const deps = dependencies();
    await finalizeScheduledPlanRun(activeOf(), deps);
    expect(
      (deps as unknown as { steps: { finishPlanRun: never } }).steps
        .finishPlanRun,
    ).not.toHaveBeenCalled();
  });

  it("logs failures of owner and scratch cleanup", async () => {
    prepare("succeeded");
    const error = new Error("x");
    vi.mocked(cleanupEndedPlanTemporaryDirectory).mockRejectedValue(error);
    const deps = dependencies({
      steps: { finishPlanRun: vi.fn().mockRejectedValue(error) },
    });
    await finalizeScheduledPlanRun(activeOf(), deps);
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it("works without optional dependencies", async () => {
    prepare("succeeded");
    await finalizeScheduledPlanRun(
      activeOf(),
      stubOf({
        runs: { update: vi.fn() },
        steps: {},
      }),
    );
    expect(logEvent).toHaveBeenCalled();
  });
});
