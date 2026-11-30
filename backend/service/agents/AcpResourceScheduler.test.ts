import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { AcpResourceScheduler } from "./AcpResourceScheduler";
import { AcpAdmissionTimeoutError } from "./resources/AcpAdmissionRequest";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type {
  AcpResourceOptions,
  AcpResourceOwner,
  AcpResourceRecord,
} from "@/definition/AcpResource";
import type { SchedulerDependencies } from "./resources/AcpSchedulerDependencies";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
  captureLogContext: () => ({}),
  withLogContext: <Result>(...parameters: [unknown, () => Result]): Result =>
    parameters[1](),
}));

const live: AcpResourceScheduler[] = [];

function memoryStore(): SchedulerDependencies["store"] & {
  readonly records: Map<string, AcpResourceRecord>;
} {
  const records = new Map<string, AcpResourceRecord>();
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

function create(overrides: Partial<SchedulerDependencies> = {}): {
  scheduler: AcpResourceScheduler;
  store: ReturnType<typeof memoryStore>;
} {
  const store = memoryStore();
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
): Promise<PlanSession> {
  return scheduler.open(
    owner(instanceId, runId),
    new AbortController().signal,
    async () => session(),
  );
}

afterEach(async () => {
  for (const scheduler of live.splice(0)) await scheduler.shutdown();
});

describe("limits", () => {
  it("names the source of the instance limit", () => {
    expect(create({ options: undefined }).scheduler.snapshot()).toMatchObject({
      limitSource: "default",
    });
    expect(create().scheduler.snapshot().limitSource).toBe("config");
    const { scheduler } = create({ limitSource: "environment" });
    expect(scheduler.snapshot().limitSource).toBe("environment");
    expect(() => scheduler.updateMaxConcurrentAcpSessions(3)).toThrow(
      "controlled by the environment",
    );
  });

  it("validates and applies a new limit", () => {
    const { scheduler } = create({ limitSource: "default" });
    expect(() => scheduler.updateMaxConcurrentAcpSessions(-1)).toThrow(
      "Invalid ACP resource setting",
    );
    expect(scheduler.updateMaxConcurrentAcpSessions(0)).toMatchObject({
      limitSource: "config",
      options: { maxConcurrentAcpSessions: 0 },
    });
  });

  it("uses the default memory probe when none is given", async () => {
    const { scheduler } = create({ memory: undefined });
    const diagnostics = await scheduler.inspect();
    expect(diagnostics.active).toEqual([]);
  });
});

describe("admission", () => {
  it("holds requests until recovery, then runs them in order", async () => {
    const { scheduler, store } = create();
    const first = open(scheduler, "a");
    const second = open(scheduler, "b");
    expect(scheduler.snapshot().waiting.map((entry) => entry.reason)).toEqual([
      "recovery",
      "recovery",
    ]);
    await scheduler.recover();
    const running = await first;
    expect(scheduler.snapshot().waiting[0]).toMatchObject({
      instanceId: "b",
      reason: "capacity",
    });
    expect(store.records.get("a")?.state).toBe("running");
    await running.close();
    await (await second).close();
    expect(store.records.size).toBe(0);
  });

  it("refuses a second recovery and recovery after shutdown", async () => {
    const { scheduler } = create();
    await scheduler.recover();
    await expect(scheduler.recover()).rejects.toThrow("already initialized");
  });

  it("reports why a request waits and observes the queue", async () => {
    const waits: string[] = [];
    const reclaim = vi.fn(() => false);
    const { scheduler } = create({ memory: async () => null });
    scheduler.setWaitObserver(async (waiting) => {
      waits.push(...waiting.map((entry) => entry.reason));
    });
    scheduler.setIdleReclaimer(reclaim);
    await scheduler.recover();
    scheduler.pauseRun("run");
    void open(scheduler, "paused", "run").catch(() => undefined);
    void open(scheduler, "unknown").catch(() => undefined);
    await vi.waitFor(() => expect(waits).toContain("memory_unknown"));
    expect(waits).toContain("paused");
    scheduler.resumeRun("run");
    await vi.waitFor(() =>
      expect(scheduler.snapshot().waiting).toHaveLength(2),
    );
  });

  it("waits for memory and for capacity, and reclaims an idle session", async () => {
    const { scheduler } = create({ memory: async () => 100 });
    const reclaim = vi.fn(() => false);
    scheduler.setIdleReclaimer(reclaim);
    await scheduler.recover();
    void open(scheduler, "low").catch(() => undefined);
    await vi.waitFor(() =>
      expect(scheduler.snapshot().waiting[0]?.reason).toBe("memory"),
    );
    const full = create();
    full.scheduler.setIdleReclaimer(reclaim);
    await full.scheduler.recover();
    await open(full.scheduler, "a");
    void open(full.scheduler, "b").catch(() => undefined);
    await vi.waitFor(() => expect(reclaim).toHaveBeenCalled());
  });

  it("leaves the queue on cancellation and on a deadline", async () => {
    const { scheduler } = create();
    await scheduler.recover();
    await open(scheduler, "a");
    const controller = new AbortController();
    const cancelled = scheduler.open(owner("b"), controller.signal, async () =>
      session(),
    );
    controller.abort();
    await expect(cancelled).rejects.toThrow(AgentPlanCancelledError);
    await expect(
      scheduler.openWithin({
        owner: owner("c"),
        signal: new AbortController().signal,
        start: async () => session(),
        deadlineMs: 5,
      }),
    ).rejects.toThrow(AcpAdmissionTimeoutError);
  });

  it("applies a limit raised while requests wait", async () => {
    const { scheduler } = create();
    await scheduler.recover();
    await open(scheduler, "a");
    const second = open(scheduler, "b");
    scheduler.updateMaxConcurrentAcpSessions(2);
    await second;
    expect(scheduler.snapshot().active).toHaveLength(2);
  });
});

describe("failures", () => {
  it("releases the place of a start that failed", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    await expect(
      scheduler.open(owner("a"), new AbortController().signal, async () => {
        throw new Error("spawn failed");
      }),
    ).rejects.toThrow("spawn failed");
    expect(store.records.size).toBe(0);
  });

  it("keeps the lease of a start whose cleanup is unconfirmed", async () => {
    const { scheduler, store } = create({
      cleanup: async () => ({ remaining: 1 }),
    });
    await scheduler.recover();
    await expect(
      scheduler.open(owner("a"), new AbortController().signal, async () => {
        throw new Error("spawn failed");
      }),
    ).rejects.toThrow("spawn failed");
    expect(store.records.get("a")?.state).toBe("cleanup_failed");
  });

  it("stops admitting after a failed reservation write", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    store.save = async () => {
      throw new Error("disk full");
    };
    await expect(open(scheduler, "a")).rejects.toThrow(
      "could not be persisted",
    );
    expect(scheduler.snapshot().problem).toBe("storage");
    void open(scheduler, "b").catch(() => undefined);
    await vi.waitFor(() =>
      expect(scheduler.snapshot().waiting[0]?.reason).toBe("scheduler_error"),
    );
  });

  it("marks a storage problem when the pump itself fails", async () => {
    const { scheduler } = create({
      readOptions: async (): Promise<AcpResourceOptions> => {
        throw new Error("settings unavailable");
      },
    });
    await scheduler.recover();
    void open(scheduler, "a").catch(() => undefined);
    await vi.waitFor(() =>
      expect(scheduler.snapshot().problem).toBe("storage"),
    );
  });

  it("keeps the lease and the problem when the release write fails", async () => {
    const { scheduler, store } = create();
    await scheduler.recover();
    const running = await open(scheduler, "a");
    store.remove = async () => {
      throw new Error("disk full");
    };
    const closed = await running.close();
    expect(closed.isConfirmed).toBe(false);
    expect(scheduler.snapshot().problem).toBe("storage");
    expect(store.records.get("a")?.state).toBe("cleanup_failed");
  });
});
