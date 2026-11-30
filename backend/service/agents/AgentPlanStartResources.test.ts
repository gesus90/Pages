import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanStartCleanupError } from "@/backend/error/AgentPlanStartCleanupError";
import { logEvent } from "@/backend/logging/Logger";

import { planWritingWorkspaces } from "./AgentPlanContinuation";
import {
  attemptPlanStartCleanup,
  cleanupPlanStartOwner,
  cleanupPlanStartScratch,
} from "./AgentPlanStartCleanup";
import { AgentPlanStartResources } from "./AgentPlanStartResources";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  withLogContext: vi.fn((context: unknown, action: () => void) => action()),
}));
vi.mock("./AgentPlanContinuation", () => ({
  planWritingWorkspaces: vi.fn(() => ["workspace"]),
}));
vi.mock("./AgentPlanStartCleanup", () => ({
  attemptPlanStartCleanup: vi.fn(async (action: () => Promise<boolean>) =>
    action(),
  ),
  cleanupPlanStartOwner: vi.fn(async () => []),
  cleanupPlanStartScratch: vi.fn(),
}));

const snapshot = double({ plan: { id: "plan" }, invocation: undefined });

interface OwnerEntry {
  readonly run: {
    id: string;
    status: string;
    planName: string;
    startedAt: string;
  };
  readonly resources: string[];
}

interface Fixture {
  readonly service: AgentPlanStartResources;
  readonly repository: Record<string, Mock>;
  readonly remote: Record<string, Mock>;
  readonly localSessions: Record<string, Mock>;
  readonly resources: Record<string, Mock>;
}

function ownerOf(
  id: string,
  status = "running",
  resources = ["r"],
): OwnerEntry {
  return {
    run: { id, status, planName: `Plan ${id}`, startedAt: "t" },
    resources,
  };
}

function fixture(owners: object[] = []): Fixture {
  const repository = {
    conflicts: vi.fn(async () => owners),
    localOwners: vi.fn(async () => ["local"]),
    retire: vi.fn(async () => {}),
    complete: vi.fn(async () => {}),
  };
  const remote = { cleanupPass: vi.fn() };
  const localSessions = { forgetForcedRun: vi.fn(async () => {}) };
  const resources = { forceReleaseRun: vi.fn(async () => true) };
  const service = new AgentPlanStartResources({
    repository: repository as never,
    remote: remote,
    localSessions: localSessions,
    resources: resources,
  });
  return { service, repository, remote, localSessions, resources };
}

const fence = vi.fn(async (id: string, record: () => Promise<AgentPlanRun>) => {
  await record();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cleanupPlanStartOwner).mockResolvedValue([]);
  vi.mocked(cleanupPlanStartScratch).mockResolvedValue({
    removedRunIds: [],
    unconfirmedRunIds: [],
  });
});

describe("AgentPlanStartResources owners", () => {
  it("names only the active owners", async () => {
    const { service, repository } = fixture([
      ownerOf("a"),
      ownerOf("b", "failed"),
    ]);

    expect(await service.owners(snapshot)).toEqual([
      { runId: "a", planName: "Plan a", startedAt: "t" },
    ]);
    expect(repository.conflicts).toHaveBeenCalledWith("plan", ["workspace"]);
    expect(planWritingWorkspaces).toHaveBeenCalledWith(snapshot);
  });

  it("names every blocker except the run that hands over", async () => {
    const { service } = fixture([ownerOf("a"), ownerOf("b", "failed")]);
    const call = double({
      plan: { id: "plan" },
      invocation: { hasHandover: true, sourceRunId: "a" },
    });

    expect(await service.blockers(call)).toEqual([
      { runId: "b", planName: "Plan b", startedAt: "t" },
    ]);
    expect(await service.blockers(snapshot)).toHaveLength(2);
    expect(
      await service.blockers(
        double({
          plan: { id: "plan" },
          invocation: { hasHandover: false, sourceRunId: "a" },
        }),
      ),
    ).toHaveLength(2);
    expect(
      await service.blockers(
        double({
          plan: { id: "plan" },
          invocation: { hasHandover: true, sourceRunId: "other" },
        }),
      ),
    ).toHaveLength(2);
  });
});

describe("AgentPlanStartResources release", () => {
  const run = {
    id: "new",
    planId: "plan",
    userId: "user",
    origin: { kind: "restart", runId: "old" },
  } as unknown as AgentPlanRun;

  it("retires the named predecessor and confirms its cleanup", async () => {
    const { service, repository, localSessions, resources } = fixture([
      ownerOf("old", "running", ["r1", "r2"]),
    ]);
    vi.mocked(cleanupPlanStartOwner).mockResolvedValue([
      { kind: "local_session", instanceId: "i", processId: 5, confirmed: true },
    ] as never);

    const warnings = await service.release(run, snapshot, fence);

    expect(warnings).toEqual([]);
    expect(repository.conflicts).toHaveBeenCalledWith(
      "plan",
      ["workspace"],
      "old",
    );
    expect(repository.retire).toHaveBeenCalledWith(
      "old",
      expect.objectContaining({ targetRunId: "new", resources: ["r1", "r2"] }),
      { preserveRevision: true },
    );
    expect(cleanupPlanStartOwner).toHaveBeenCalledWith(
      expect.objectContaining({ id: "old" }),
      ["local"],
      expect.anything(),
    );
    expect(localSessions.forgetForcedRun).toHaveBeenCalledWith("old");
    expect(resources.forceReleaseRun).toHaveBeenCalledWith("old");
    expect(repository.complete).toHaveBeenCalledWith(
      "old",
      expect.objectContaining({ confirmed: true }),
      { preserveRevision: true },
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
        event: "agent.run.resources_force_released",
      }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "agent.run.process_force_ended",
        metadata: expect.objectContaining({ pid: 5, sessionId: "i" }) as object,
      }),
    );
  });

  it("returns nothing for a start without a predecessor", async () => {
    const { service, repository } = fixture([ownerOf("old")]);

    expect(
      await service.release(
        double({ ...run, origin: undefined }),
        snapshot,
        fence,
      ),
    ).toEqual([]);
    expect(repository.conflicts).not.toHaveBeenCalled();
  });

  it("skips owners that are not the predecessor or the run itself", async () => {
    const { service, repository } = fixture([ownerOf("other"), ownerOf("new")]);

    expect(
      await service.releaseResources(
        { id: "new", planId: "plan", userId: "u", sourceRunId: "new" },
        [],
        fence,
      ),
    ).toEqual([]);
    expect(repository.retire).not.toHaveBeenCalled();
  });
});

describe("AgentPlanStartResources release warnings", () => {
  const run = {
    id: "new",
    planId: "plan",
    userId: "user",
    origin: { kind: "restart", runId: "old" },
  } as unknown as AgentPlanRun;

  it("warns about unconfirmed processes and keeps the runtime", async () => {
    const { service, resources } = fixture([ownerOf("old")]);
    vi.mocked(cleanupPlanStartOwner).mockResolvedValue([
      {
        kind: "local_session",
        instanceId: "i",
        processId: 5,
        confirmed: false,
      },
    ] as never);

    expect(await service.release(run, snapshot, fence)).toEqual(["old"]);
    expect(resources.forceReleaseRun).not.toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        event: "agent.run.resources_force_released",
      }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        event: "agent.run.process_force_ended",
      }),
    );
  });

  it("warns when the runtime cannot be released", async () => {
    const { service, resources } = fixture([ownerOf("old")]);
    resources.forceReleaseRun.mockResolvedValue(false);

    expect(await service.release(run, snapshot, fence)).toEqual(["old"]);
  });

  it("works without runtime services", async () => {
    const repository = fixture([ownerOf("old")]).repository;
    const service = new AgentPlanStartResources({
      repository: repository as never,
    });

    expect(
      await service.release(
        double({ ...run, origin: { kind: "restart", runId: "old" } }),
        snapshot,
        fence,
      ),
    ).toEqual([]);
  });
});

describe("AgentPlanStartResources reconcile", () => {
  it("does nothing without a release", async () => {
    const { service, repository } = fixture();

    await service.reconcile(double({ id: "r" }));
    await service.reconcile(double({ id: "r", resourceReleases: [] }));

    expect(repository.complete).not.toHaveBeenCalled();
  });

  it("completes the last release after a cleanup", async () => {
    const { service, repository, remote } = fixture();
    vi.mocked(cleanupPlanStartOwner).mockResolvedValue([
      { kind: "local_session", instanceId: "i", confirmed: true },
    ] as never);
    const release = {
      id: "release",
      processes: [
        { kind: "local_session", instanceId: "i" },
        { kind: "remote", instanceId: "j" },
      ],
      confirmed: false,
    };

    await service.reconcile(
      double({
        id: "run",
        resourceReleases: [{ id: "older", processes: [] }, release],
      }),
    );

    expect(cleanupPlanStartOwner).toHaveBeenCalledWith(
      expect.anything(),
      ["i"],
      remote,
    );
    expect(repository.complete).toHaveBeenCalledWith(
      "run",
      expect.objectContaining({ id: "release", confirmed: true }),
      { preserveRevision: true },
    );
  });

  it("stays unconfirmed when a process is not confirmed", async () => {
    const { service, repository } = fixture();
    vi.mocked(cleanupPlanStartOwner).mockResolvedValue([
      { confirmed: false },
    ] as never);

    await service.reconcile(
      double({
        id: "run",
        resourceReleases: [{ id: "release", processes: [] }],
      }),
    );

    expect(repository.complete).toHaveBeenCalledWith(
      "run",
      expect.objectContaining({ confirmed: false }),
      expect.anything(),
    );
    expect(attemptPlanStartCleanup).not.toHaveBeenCalled();
  });
});

describe("AgentPlanStartResources old job data", () => {
  const start = {
    id: "new",
    planId: "plan",
    userId: "user",
    sourceRunId: "old",
  };

  function withFind(owners: object[]): ReturnType<typeof fixture> & {
    readonly find: Mock;
  } {
    const built = fixture(owners);
    const find = vi.fn(async () => null);
    const service = new AgentPlanStartResources({
      repository: double({ ...built.repository, find }),
      remote: double(built.remote),
    });
    return { ...built, service, find };
  }

  it("leaves the scratch alone while another run holds the plan", async () => {
    const { service } = withFind([ownerOf("foreign")]);

    await service.releaseResources(start, ["k"], fence);

    expect(cleanupPlanStartScratch).not.toHaveBeenCalled();
  });

  it("cleans the scratch when only the predecessor or the run itself holds the plan", async () => {
    const { service, find } = withFind([ownerOf("old"), ownerOf("new")]);
    const request = vi.mocked(cleanupPlanStartScratch);
    request.mockImplementation(async (input) => {
      await input.find("x");
      await expect(input.localOwners("x")).resolves.toEqual(["local"]);
      return { removedRunIds: [], unconfirmedRunIds: [] };
    });

    await service.releaseResources(start, ["k"], fence);

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "plan", startedRunId: "new" }),
    );
    expect(find).toHaveBeenCalledWith("x");
    expect(logEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: "agent.run.temporary_data_cleanup" }),
    );
  });

  it("journals the removed runs", async () => {
    const { service } = withFind([]);
    vi.mocked(cleanupPlanStartScratch).mockResolvedValue({
      removedRunIds: ["a"],
      unconfirmedRunIds: [],
    });

    await service.releaseResources(start, [], fence);

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
        event: "agent.run.temporary_data_cleanup",
        metadata: { userId: "user", deleted: 1, pending: 0 },
      }),
    );
  });

  it("waits with a journal entry when an earlier run is unconfirmed", async () => {
    const { service } = withFind([]);
    vi.mocked(cleanupPlanStartScratch).mockResolvedValue({
      removedRunIds: [],
      unconfirmedRunIds: ["b"],
    });

    await expect(
      service.releaseResources(start, [], fence),
    ).rejects.toBeInstanceOf(AgentPlanStartCleanupError);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        metadata: expect.objectContaining({ blockedRunId: "b" }) as object,
      }),
    );
  });
});
