import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { logCaughtError } from "@/backend/logging/Logger";
import { registerShutdownTask } from "@/backend/runtime/ProcessLifecycle";

import {
  checkPlanWriters,
  hasEndedWriter,
  hasNoLeaseWriter,
} from "./AgentPlanWriterProcesses";
import { AgentPlanWorkspaceLocks } from "./AgentPlanWorkspaceLocks";
import { sharedAgentPlanRunObservers } from "./AgentPlanRunObservers";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("@/backend/database/ReadScope", () => ({
  withoutReadScope: vi.fn((work: () => Promise<void>) => work()),
}));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: vi.fn((...args: [string, () => Promise<void>]) =>
    args[1](),
  ),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/runtime/ProcessLifecycle", () => ({
  registerShutdownTask: vi.fn(),
}));
vi.mock("./AgentPlanWriterProcesses", () => ({
  hasEndedWriter: vi.fn(async () => true),
  hasNoLeaseWriter: vi.fn(async () => true),
  checkPlanWriters: vi.fn(async () => ({ hasEnded: true })),
}));
vi.mock("./AgentPlanWriterResources", () => ({
  expandedPlanWriteResources: vi.fn(async (keys: string[]) => keys),
  planWriterResourcesCollide: vi.fn((a: string, b: string) => a === b),
}));
vi.mock("./AgentPlanRunObservers", () => ({
  sharedAgentPlanRunObservers: vi.fn(),
}));

function run(id: string, status: string, planId = "plan"): never {
  return double({ id, status, planId, steps: [] });
}

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly locks: AgentPlanWorkspaceLocks;
  readonly repository: Record<string, Mock>;
  readonly resources: Record<string, Mock>;
  readonly engine: Record<string, Mock>;
}

function setup(entries: object[] = []): Setup {
  const repository = {
    list: vi.fn(async () => entries),
    release: vi.fn(
      async (...args: [unknown, (transaction: object) => Promise<void>]) =>
        args[1]({}),
    ),
    owners: vi.fn(async () => [] as object[]),
    leases: vi.fn(async () => [] as object[]),
    releaseLease: vi.fn(async () => {}),
    releaseOwner: vi.fn(async () => {}),
  };
  const resources = { checkEndedLeases: vi.fn(async () => {}) };
  const engine = { isActive: vi.fn(async () => false) };
  const locks = new AgentPlanWorkspaceLocks({
    repository: repository as never,
    resources: resources as never,
    engine: engine,
  });
  return { locks, repository, resources, engine };
}

beforeEach(() => {
  vi.mocked(hasEndedWriter).mockResolvedValue(true);
  vi.mocked(hasNoLeaseWriter).mockResolvedValue(true);
  vi.mocked(checkPlanWriters).mockResolvedValue({ hasEnded: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("start", () => {
  it("reconciles, observes terminal changes and registers shutdown", async () => {
    vi.useFakeTimers();
    const observed: {
      current?: { runChanged: (previous: never, next: never) => void };
    } = {};
    const remove = vi.fn();
    vi.mocked(sharedAgentPlanRunObservers).mockReturnValue(
      double({
        add: (added: never) => {
          observed.current = added;
          return remove;
        },
      }),
    );
    const { locks, resources } = setup();
    await locks.start();
    expect(resources.checkEndedLeases).toHaveBeenCalledTimes(1);

    observed.current?.runChanged(run("a", "running"), run("a", "running"));
    observed.current?.runChanged(run("a", "running"), run("a", "succeeded"));
    observed.current?.runChanged(run("a", "running"), run("a", "cancelled"));
    await vi.advanceTimersByTimeAsync(0);
    expect(resources.checkEndedLeases).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(resources.checkEndedLeases).toHaveBeenCalledTimes(4);

    const [task, options] = vi.mocked(registerShutdownTask).mock.calls[0];
    expect(options).toEqual({ step: "plan_workspace_locks" });
    await task();
    expect(remove).toHaveBeenCalled();
  });
});

describe("reconcile", () => {
  it("releases ended runs once and shares a running pass", async () => {
    const entries = [
      { run: run("r1", "succeeded"), resource: "x" },
      { run: run("r1", "succeeded"), resource: "y" },
      { run: run("r2", "failed"), resource: "x" },
      { run: run("r3", "cancelled"), resource: "x" },
    ];
    const { locks, repository } = setup(entries);
    const first = locks.reconcile();
    expect(locks.reconcile()).toBe(first);
    await first;
    expect(repository.release).toHaveBeenCalledTimes(2);
    await locks.reconcile();
    expect(repository.list).toHaveBeenCalledTimes(2);
  });

  it("logs a failing pass", async () => {
    const { locks, resources } = setup();
    resources.checkEndedLeases.mockRejectedValueOnce(new Error("x"));
    await locks.reconcile();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("logs unexpected release errors but not recovery errors", async () => {
    const entries = [
      { run: run("r1", "succeeded"), resource: "x" },
      { run: run("r2", "succeeded"), resource: "x" },
    ];
    const { locks, repository } = setup(entries);
    repository.release
      .mockRejectedValueOnce(new Error("unexpected"))
      .mockRejectedValueOnce(new AgentPlanRecoveryError("cleanup_unconfirmed"));
    await locks.reconcile();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

describe("views", () => {
  const now = Date.parse("2026-01-10T00:00:00Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  it("lists related locks the caller may see", async () => {
    const entries = [
      {
        run: run("own", "running"),
        resource: "r",
        acquiredAt: "2026-01-09T00:00:00Z",
      },
      {
        run: run("own", "running"),
        resource: "r2",
        acquiredAt: "2026-01-09T00:00:00Z",
      },
      {
        run: run("failed", "failed", "other"),
        resource: "shared",
        acquiredAt: "2026-01-01T00:00:00Z",
      },
      {
        run: run("closeout", "work_done_closeout_open", "other"),
        resource: "shared",
        acquiredAt: "2026-01-09T23:00:00Z",
      },
      {
        run: run("done", "succeeded", "other"),
        resource: "shared",
        acquiredAt: "2030-01-01T00:00:00Z",
      },
      {
        run: run("hidden", "failed", "other"),
        resource: "shared",
        acquiredAt: "2026-01-01T00:00:00Z",
      },
      {
        run: run("unrelated", "failed", "other"),
        resource: "elsewhere",
        acquiredAt: "2026-01-01T00:00:00Z",
      },
    ];
    const { locks } = setup(entries);
    const views = await locks.views("plan", ["shared"], async (held) =>
      (held as never as { id: string }).id === "hidden" ? null : true,
    );
    expect(views.map((view) => view.runId)).toEqual([
      "own",
      "failed",
      "closeout",
      "done",
    ]);
    expect(views[0]).toMatchObject({ reason: "active", canRelease: false });
    expect(views[1]).toMatchObject({
      reason: "resumable",
      isOverdue: true,
      canRelease: true,
    });
    expect(views[2]).toMatchObject({ reason: "resumable", isOverdue: false });
    expect(views[3]).toMatchObject({
      reason: "cleanup",
      ageMilliseconds: 0,
      isOverdue: false,
    });
  });

  it("withholds the release right without permission", async () => {
    const { locks } = setup([
      {
        run: run("r", "failed"),
        resource: "x",
        acquiredAt: "2026-01-09T00:00:00Z",
      },
    ]);
    const views = await locks.views("plan", [], async () => false);
    expect(views[0].canRelease).toBe(false);
  });
});

describe("release", () => {
  const ended = run("r", "failed");

  it("refuses an active run or live engine", async () => {
    const { locks, engine } = setup();
    await expect(locks.release(run("r", "running"))).rejects.toBeInstanceOf(
      AgentPlanRecoveryError,
    );
    engine.isActive.mockResolvedValue(true);
    await expect(locks.release(ended)).rejects.toBeInstanceOf(
      AgentPlanRecoveryError,
    );
  });

  it("releases owners and leases and forwards reason and journal", async () => {
    const { locks, repository } = setup();
    repository.owners.mockResolvedValue([{ instanceId: "o", proof: {} }]);
    repository.leases.mockResolvedValue([{ instanceId: "l" }]);
    const journal = vi.fn();
    await locks.release(ended, "why", journal);
    expect(repository.releaseOwner).toHaveBeenCalledWith({}, "o");
    expect(repository.releaseLease).toHaveBeenCalledWith(
      {},
      { instanceId: "l" },
    );
    expect(checkPlanWriters).toHaveBeenCalledWith(ended, new Set(["o", "l"]));
    expect(repository.release).toHaveBeenCalledWith(
      ended,
      expect.any(Function),
      "why",
      journal,
    );
  });

  it("uses the default reason", async () => {
    const { locks, repository } = setup();
    await locks.release(ended);
    expect(repository.release.mock.calls[0][2]).toBe("user_requested");
  });

  it("keeps the lock when an owner has no proof or has not ended", async () => {
    const { locks, repository } = setup();
    repository.owners.mockResolvedValue([{ instanceId: "o" }]);
    await expect(locks.release(ended)).rejects.toBeInstanceOf(
      AgentPlanRecoveryError,
    );
    repository.owners.mockResolvedValue([{ instanceId: "o", proof: {} }]);
    vi.mocked(hasEndedWriter).mockResolvedValue(false);
    await expect(locks.release(ended)).rejects.toBeInstanceOf(
      AgentPlanRecoveryError,
    );
  });

  it("keeps the lock when a lease or plan writer is alive", async () => {
    const { locks, repository } = setup();
    repository.leases.mockResolvedValue([{ instanceId: "l" }]);
    vi.mocked(hasNoLeaseWriter).mockResolvedValue(false);
    await expect(locks.release(ended)).rejects.toBeInstanceOf(
      AgentPlanRecoveryError,
    );
    repository.leases.mockResolvedValue([]);
    vi.mocked(checkPlanWriters).mockResolvedValue({ hasEnded: false });
    await expect(locks.release(ended)).rejects.toBeInstanceOf(
      AgentPlanRecoveryError,
    );
  });
});

describe("release blockers", () => {
  const ended = run("r", "failed");

  it.each([
    [null, undefined],
    [
      "step",
      { stepId: "step", kind: "local_session", reason: "worker_unit_active" },
    ],
  ])("names the node of a lease for step %s", async (stepId, blocker) => {
    const { locks, repository } = setup();
    repository.leases.mockResolvedValue([{ instanceId: "l", stepId }]);
    vi.mocked(hasNoLeaseWriter).mockResolvedValue(false);
    await expect(locks.release(ended)).rejects.toMatchObject({
      code: "cleanup_unconfirmed",
      cleanupFailure: blocker,
    });
  });

  it.each([
    ["session-owner", "session-node", "local_session"],
    ["script-owner", "script-node", "local_script"],
  ])("names the node of the owner %s", async (instanceId, stepId, kind) => {
    const { locks, repository } = setup();
    repository.owners.mockResolvedValue([{ instanceId }]);
    const held = double({
      id: "r",
      status: "failed",
      steps: [
        { id: "session-node", session: { instanceId: "session-owner" } },
        { id: "script-node", script: { instanceId: "script-owner" } },
      ],
    });
    await expect(locks.release(held)).rejects.toMatchObject({
      cleanupFailure: { stepId, kind, reason: "worker_unit_active" },
    });
  });
});

describe("release with runner closeout", () => {
  const open = double({
    id: "r",
    status: "failed",
    steps: [],
    runnerJobs: [{ closeout: "pending" }],
  });
  const loopOpen = double({
    id: "r",
    status: "failed",
    steps: [],
    loops: [{ cleanup: "pending", sessions: [], iterations: [] }],
  });

  function withRunner(reconcileCloseout: () => Promise<never>): {
    readonly locks: AgentPlanWorkspaceLocks;
    readonly release: Mock;
  } {
    const { repository, resources, engine } = setup();
    const locks = new AgentPlanWorkspaceLocks({
      repository: repository as never,
      resources: resources as never,
      engine: engine as never,
      runnerCloseout: { reconcileCloseout },
    });
    return { locks, release: repository.release };
  }

  it.each([
    ["claim", open],
    ["loop", loopOpen],
  ])("releases with the reconciled facts of an open %s", async (name, held) => {
    const reconciled = double({ id: "r", status: "failed", steps: [] });
    const reconcile = vi.fn(async () => reconciled);
    const { locks, release } = withRunner(reconcile);
    await locks.release(held);
    expect(reconcile).toHaveBeenCalledWith(held);
    expect(release.mock.calls[0]?.[0]).toBe(reconciled);
  });

  it("keeps the stored run when the facts are unavailable or settled", async () => {
    const reconcile = vi.fn(async (): Promise<never> => {
      throw new Error("journal");
    });
    const { locks, release } = withRunner(reconcile);
    await locks.release(open);
    expect(release.mock.calls[0]?.[0]).toBe(open);
    expect(logCaughtError).toHaveBeenCalled();
    await locks.release(run("r", "failed"));
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("views with forced release", () => {
  it.each([
    ["failed", true],
    ["running", false],
  ])("offers it for a %s holder: %s", async (status, expected) => {
    const { locks } = setup([
      {
        run: run("r", status),
        resource: "x",
        acquiredAt: "2026-01-09T00:00:00Z",
      },
    ]);
    const [view] = await locks.views("plan", [], async () => true, {
      canForceRelease: async () => true,
    });
    expect(view?.canForceRelease).toBe(expected);
  });
});

describe("views with the holder's stop", () => {
  it.each([
    ["failed", true],
    ["running", true],
    ["succeeded", false],
  ])("passes the answer for a %s holder on: %s", async (status, expected) => {
    const { locks } = setup([
      {
        run: run("r", status),
        resource: "x",
        acquiredAt: "2026-01-09T00:00:00Z",
      },
    ]);
    const [view] = await locks.views("plan", [], async () => true, {
      canStop: async (held) => held.status !== "succeeded",
    });
    expect(view?.canStop).toBe(expected);
  });

  it("offers no stop without the question", async () => {
    const { locks } = setup([
      {
        run: run("r", "failed"),
        resource: "x",
        acquiredAt: "2026-01-09T00:00:00Z",
      },
    ]);
    const [view] = await locks.views("plan", [], async () => true);
    expect(view).toMatchObject({ canForceRelease: false, canStop: false });
  });
});
