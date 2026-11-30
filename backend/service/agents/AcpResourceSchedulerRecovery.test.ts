import { afterEach, describe, expect, it, vi } from "vitest";

import { controlOwnedNamespace } from "@/backend/agents/cli/CliNamespaceControl";

import { AcpResourceScheduler } from "./AcpResourceScheduler";

import type * as AcpLeaseEvidence from "./resources/AcpLeaseEvidence";
import type {
  PlanSession,
  PlanSessionObserver,
} from "@/backend/agents/AgentPlanExecution";
import type {
  AcpNamespaceOwner,
  AcpResourceOptions,
  AcpResourceOwner,
  AcpResourceRecord,
} from "@/definition/AcpResource";
import type { SchedulerDependencies } from "./resources/AcpSchedulerDependencies";

vi.mock("@/backend/agents/cli/CliNamespaceControl", () => ({
  controlOwnedNamespace: vi.fn(async () => undefined),
}));
vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  listRunningWorkerUnits: async () => new Set<string>(),
}));
vi.mock("@/backend/agents/cli/CliWorkerUnitJournal", () => ({
  readJournaledWorkerUnitEnds: async () => new Map<string, boolean>(),
}));
vi.mock("./resources/AcpLeaseEvidence", async (importOriginal) => ({
  ...(await importOriginal<typeof AcpLeaseEvidence>()),
  classifyLease: async () => evidence.reason,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
  captureLogContext: () => ({}),
  withLogContext: <Result>(...parameters: [unknown, () => Result]): Result =>
    parameters[1](),
}));

const evidence = vi.hoisted(
  (): { reason: "process_alive" | "previous_boot" } => ({
    reason: "process_alive",
  }),
);
const control = vi.mocked(controlOwnedNamespace);
const live: AcpResourceScheduler[] = [];
const namespace: AcpNamespaceOwner = {
  pid: 1,
  uid: 2,
  start: 3,
  boot: "boot",
};

function memoryStore(
  seed: readonly AcpResourceRecord[] = [],
): SchedulerDependencies["store"] & {
  readonly records: Map<string, AcpResourceRecord>;
} {
  const records = new Map(seed.map((record) => [record.instanceId, record]));
  return {
    records,
    list: async () => [...records.values()],
    save: async (record) => {
      records.set(record.instanceId, record);
    },
    remove: async (instanceId) => {
      records.delete(instanceId);
    },
  };
}

function owner(
  instanceId: string,
  runId: string | null = null,
): AcpResourceOwner {
  return {
    instanceId,
    userId: "user",
    provider: "codex_cli",
    runId,
    stepId: null,
  };
}

function lease(
  instanceId: string,
  overrides: Partial<AcpResourceRecord> = {},
): AcpResourceRecord {
  return {
    ...owner(instanceId),
    state: "cleanup_failed",
    since: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function session(overrides: Partial<PlanSession> = {}): PlanSession {
  return {
    turn: new Promise(() => undefined),
    close: vi.fn(async () => ({
      exit: null,
      endedAt: "2026-01-01T00:00:00.000Z",
      leftovers: 0,
      isConfirmed: true,
    })),
    ...overrides,
  };
}

function create(
  seed: readonly AcpResourceRecord[] = [],
  overrides: Partial<SchedulerDependencies> = {},
): { scheduler: AcpResourceScheduler; store: ReturnType<typeof memoryStore> } {
  const store = memoryStore(seed);
  const scheduler = new AcpResourceScheduler({
    store,
    memory: async () => 8192,
    cleanup: async () => ({ remaining: 0 }),
    options: { maxConcurrentAcpSessions: 1 },
    ...overrides,
  });
  live.push(scheduler);
  return { scheduler, store };
}

function open(
  scheduler: AcpResourceScheduler,
  instanceId: string,
  runId: string | null = null,
  native: PlanSession = session(),
): Promise<PlanSession> {
  return scheduler.open(
    owner(instanceId, runId),
    new AbortController().signal,
    async () => native,
  );
}

afterEach(async () => {
  vi.useRealTimers();
  control.mockClear();
  evidence.reason = "process_alive";
  for (const scheduler of live.splice(0)) await scheduler.shutdown();
});

describe("startup recovery", () => {
  it("settles stored and legacy leases by their evidence", async () => {
    const { scheduler, store } = create(
      [
        lease("gone", { state: "running" }),
        lease("kept", { state: "running" }),
        lease("held", { state: "running" }),
        lease("closing", { state: "closing" }),
        lease("blocked", { state: "running" }),
      ],
      {},
    );
    const retained = new Set(["held"]);
    const preserved = new Set(["kept", "closing"]);
    await scheduler.recover([owner("legacy")], retained, preserved, new Set());
    expect(store.records.get("kept")?.state).toBe("running");
    expect(store.records.get("closing")?.state).toBe("running");
    expect(store.records.get("held")?.state).toBe("cleanup_failed");
    expect(store.records.has("legacy")).toBe(false);
  });

  it("takes the default process cleanup and memory probe", () => {
    const { scheduler } = create([], { cleanup: undefined, memory: undefined });
    expect(scheduler.snapshot().active).toEqual([]);
  });

  it("never cleans up a lease of an unverified local owner", async () => {
    const cleanup = vi.fn(async () => ({ remaining: 0 }));
    const { scheduler, store } = create(
      [lease("local", { state: "running" })],
      {
        cleanup,
      },
    );
    await scheduler.recover([], new Set(), new Set(), new Set(["local"]));
    expect(cleanup).not.toHaveBeenCalled();
    expect(store.records.get("local")?.state).toBe("cleanup_failed");
    await expect(
      scheduler.completeAdopted("local", { isConfirmed: true }),
    ).rejects.toThrow("Unverified local lease");
  });

  it("checks uncertain leases periodically and survives a failed check", async () => {
    vi.useFakeTimers();
    const { scheduler } = create();
    const reconcile = vi
      .spyOn(scheduler, "reconcile")
      .mockRejectedValueOnce(new Error("check failed"))
      .mockResolvedValue(0);
    await scheduler.recover();
    await vi.advanceTimersByTimeAsync(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(reconcile).toHaveBeenCalledTimes(2);
    await scheduler.shutdown();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reconcile).toHaveBeenCalledTimes(2);
  });
});

describe("closing while a check runs", () => {
  it("does not schedule another check after shutdown", async () => {
    vi.useFakeTimers();
    const { scheduler } = create();
    let finish: (remaining: number) => void = () => undefined;
    const reconcile = vi.spyOn(scheduler, "reconcile").mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    await scheduler.recover();
    await vi.advanceTimersByTimeAsync(1);
    const closing = scheduler.shutdown();
    finish(0);
    await closing;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("uncertain leases", () => {
  it("releases a lease once its processes are proven gone", async () => {
    let remaining = 1;
    const { scheduler, store } = create(
      [lease("stuck", { runId: "run-x" }), lease("chat")],
      { cleanup: async () => ({ remaining }) },
    );
    await scheduler.recover();
    expect(store.records.size).toBe(2);
    expect(await scheduler.reconcile("run-x")).toBe(1);
    remaining = 0;
    expect(await scheduler.reconcile("run-x")).toBe(0);
    expect(store.records.has("stuck")).toBe(false);
    expect(await scheduler.checkEndedLeases()).toBe(1);
    evidence.reason = "previous_boot";
    expect(await scheduler.checkEndedLeases()).toBe(0);
    expect(store.records.size).toBe(0);
  });

  it("rechecks blocking leases for a waiting request", async () => {
    let remaining = 1;
    const { scheduler, store } = create([lease("stuck")], {
      cleanup: async () => ({ remaining }),
    });
    await scheduler.recover();
    remaining = 0;
    evidence.reason = "previous_boot";
    await open(scheduler, "next");
    expect(store.records.has("stuck")).toBe(false);
    expect(store.records.has("next")).toBe(true);
  });

  it("previews and cleans up leases for the administrator", async () => {
    const { scheduler, store } = create([lease("stuck")], {
      cleanup: async () => ({ remaining: 1 }),
    });
    await scheduler.recover();
    expect((await scheduler.leaseCleanup.preview()).counts.kept_active).toBe(1);
    evidence.reason = "previous_boot";
    const report = await scheduler.leaseCleanup.cleanup(new Set(["stuck"]));
    expect(report.counts.released).toBe(1);
    expect(store.records.size).toBe(0);
  });

  it("closes leases through the reconciler of the scheduler", async () => {
    const { scheduler, store } = create([], {
      cleanup: async () => ({ remaining: 0 }),
    });
    const reconciler = scheduler["reconciler"];
    await reconciler.recoverStartup(
      [
        lease("kept", { state: "running" }),
        lease("done", { state: "running" }),
      ],
      [owner("legacy")],
      { preserved: new Set(), retained: new Set(["kept"]) },
    );
    expect(store.records.get("kept")?.state).toBe("cleanup_failed");
    expect(store.records.has("done")).toBe(false);
    expect(await reconciler.settleChatLease("kept")).toBe(true);
  });

  it("proves the lease of a chat session whose closeout is unconfirmed", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    const running = await open(
      scheduler,
      "chat",
      null,
      session({
        close: async () => ({
          exit: null,
          endedAt: "2026-01-01T00:00:00.000Z",
          leftovers: 1,
          isConfirmed: false,
        }),
      }),
    );
    expect((await running.close()).isConfirmed).toBe(true);
    expect(store.records.size).toBe(0);
  });
});

describe("adopted sessions and namespaces", () => {
  it("adopts a durable session of an existing lease", async () => {
    const { scheduler } = create();
    await scheduler.recover();
    await open(scheduler, "a");
    const durable = session({ isDurable: true });
    const observer: PlanSessionObserver = {
      started: vi.fn(),
      identified: vi.fn(),
    };
    await expect(
      scheduler.adoptSession("missing", durable, observer),
    ).rejects.toThrow("cannot be adopted");
    await expect(
      scheduler.adoptSession("a", session(), observer),
    ).rejects.toThrow("cannot be adopted");
    const adopted = await scheduler.adoptSession("a", durable, observer);
    expect(adopted.isDurable).toBe(true);
  });

  it("completes only leases that are still active", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    await open(scheduler, "a");
    await scheduler.completeAdopted("unknown", { isConfirmed: true });
    await scheduler.completeAdopted("a", { isConfirmed: true });
    expect(store.records.size).toBe(0);
  });

  it("registers a namespace and controls the processes of a run", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    await open(scheduler, "a", "run");
    await scheduler.registerNamespace("a", namespace);
    expect(store.records.get("a")?.namespace).toEqual(namespace);
    expect(control).not.toHaveBeenCalled();
    scheduler.pauseRun("run");
    await scheduler.registerNamespace("a", { ...namespace });
    await scheduler.controlRun("run", "stop");
    expect(control).toHaveBeenCalledWith(namespace, "stop");
    await scheduler.controlRun("other", "resume");
  });

  it("registers a namespace for a chat lease without control", async () => {
    const { scheduler } = create();
    await scheduler.recover();
    await open(scheduler, "chat");
    await scheduler.registerNamespace("chat", namespace);
    expect(control).not.toHaveBeenCalled();
  });
});

describe("run restarts", () => {
  const old = "2020-01-01T00:00:00.000Z";

  it("prepares, releases and force-releases the leases of a run", async () => {
    const { scheduler, store } = create(
      [lease("r1", { runId: "run-r", state: "running", since: old })],
      {},
    );
    await scheduler.recover([], new Set(), new Set(["r1"]));
    const proven = await scheduler.prepareRestart("run-r");
    expect([...proven]).toEqual(["r1"]);
    const retire = vi.fn(async () => undefined);
    await scheduler.releaseRestart("run-r", proven, retire);
    expect(retire).toHaveBeenCalledOnce();
    expect(scheduler.snapshot().active).toHaveLength(0);
    expect(store.records.size).toBe(1);
    expect(await scheduler.forceReleaseRun("run-r")).toBe(true);
  });

  it("frees the reservations of a run that resumes", async () => {
    const { scheduler, store } = create(
      [lease("r1", { runId: "run-r", state: "running", since: old })],
      {},
    );
    await scheduler.recover([], new Set(), new Set(["r1"]));
    await scheduler.releaseForResume("run-r");
    expect(store.records.size).toBe(0);
    expect(scheduler.snapshot().active).toHaveLength(0);
  });

  it("force-releases the leases of a replaced run", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    await open(scheduler, "a", "run-f");
    expect(await scheduler.forceReleaseRun("run-f")).toBe(true);
    expect(store.records.size).toBe(0);
  });
});

describe("diagnostics and shutdown", () => {
  it("ignores options that were read before a newer limit", async () => {
    const readers: ((options: AcpResourceOptions) => void)[] = [];
    const { scheduler } = create([], {
      readOptions: () =>
        new Promise<AcpResourceOptions>((resolve) => {
          readers.push(resolve);
        }),
    });
    const pending = scheduler.inspect();
    await vi.waitFor(() => expect(readers).toHaveLength(1));
    scheduler.updateMaxConcurrentAcpSessions(5);
    readers[0]?.({
      maxConcurrentAcpSessions: 1,
      memoryAwareScheduling: true,
      minimumAvailableMemory: 2048,
      queueDiscipline: "fifo",
    });
    expect((await pending).options.maxConcurrentAcpSessions).toBe(5);
  });

  it("closes attached sessions but leaves detached ones", async () => {
    const { scheduler } = create([], {
      options: { maxConcurrentAcpSessions: 0 },
    });
    await scheduler.recover();
    const attached = session();
    const detached = session({ isDetached: true });
    await open(scheduler, "a", null, attached);
    await open(scheduler, "b", null, detached);
    const waiting = open(scheduler, "c");
    await scheduler.shutdown();
    await waiting.catch(() => undefined);
    expect(attached.close).toHaveBeenCalled();
    expect(detached.close).not.toHaveBeenCalled();
  });

  it("describes stored leases in the diagnostics", async () => {
    const { scheduler } = create([lease("stuck")]);
    const diagnostics = await scheduler.inspect();
    expect(diagnostics.active.map((entry) => entry.instanceId)).toEqual([
      "stuck",
    ]);
  });

  it("marks a problem when a lease transition cannot be stored", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    const running = await open(scheduler, "a");
    store.save = async () => {
      throw new Error("disk full");
    };
    await running.close();
    expect(scheduler.snapshot().problem).toBe("storage");
  });

  it("saves an active lease through the journal", async () => {
    const { scheduler, store } = create();
    const record = lease("saved", { state: "running" });
    await scheduler["saveActive"](record);
    expect(store.records.get("saved")).toEqual(record);
  });
});
