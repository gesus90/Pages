import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { logCaughtError } from "@/backend/logging/Logger";

import { AgentPlanInvocations } from "./AgentPlanInvocations";

const mocks = vi.hoisted(() => ({
  findOrCreateCall: vi.fn(),
  callIdentity: vi.fn(),
  presentValues: vi.fn(),
  resolveNodeValues: vi.fn(),
  jumpFailure: vi.fn(),
  jumpOutcome: vi.fn(),
  jumpRunView: vi.fn(),
  starterStart: vi.fn(),
  starterArguments: [] as unknown[],
  waiterArguments: [] as unknown[],
  wait: vi.fn(),
  release: vi.fn(),
  cancel: vi.fn(),
  pauseWait: vi.fn(),
  hasUnconfirmedRunCloseout: vi.fn(),
  patchStep: vi.fn(),
  removeObserver: vi.fn(),
  addObserver: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanInvocationCall", () => ({
  findOrCreateCall: mocks.findOrCreateCall,
  callIdentity: mocks.callIdentity,
}));
vi.mock("./AgentPlanInvocationBindings", () => ({
  presentValues: mocks.presentValues,
  resolveNodeValues: mocks.resolveNodeValues,
}));
vi.mock("./AgentPlanInvocationOutcome", () => ({
  jumpFailure: mocks.jumpFailure,
  jumpOutcome: mocks.jumpOutcome,
  jumpRunView: mocks.jumpRunView,
}));
vi.mock("./AgentPlanInvocationStarter", () => ({
  AgentPlanInvocationStarter: class {
    public start = mocks.starterStart;
    public constructor(dependencies: unknown) {
      mocks.starterArguments.push(dependencies);
    }
  },
}));
vi.mock("./AgentPlanInvocationWait", () => ({
  AgentPlanInvocationWait: class {
    public wait = mocks.wait;
    public release = mocks.release;
    public cancel = mocks.cancel;
    public constructor(dependencies: unknown) {
      mocks.waiterArguments.push(dependencies);
    }
  },
}));
vi.mock("../AgentPlanPauseGate", () => ({
  planPauseGate: () => ({ wait: mocks.pauseWait }),
}));
vi.mock("../AgentPlanRunState", () => ({
  hasUnconfirmedRunCloseout: mocks.hasUnconfirmedRunCloseout,
  patchStep: mocks.patchStep,
}));
vi.mock("../AgentPlanRunObservers", () => ({
  sharedAgentPlanRunObservers: () => ({ add: mocks.addObserver }),
}));

const record = (overrides: object = {}): never =>
  stub<never>({
    id: "i",
    targetPlanId: "tp",
    sourceRunId: "sr",
    wait: "result",
    workspace: "own",
    handover: "none",
    start: "done",
    decidedAt: null,
    deadlineAt: null,
    state: "accepted",
    ...overrides,
  });

interface ActiveRunDouble {
  view: { id: string; steps: object[] };
  snapshot: { plan: { nodes: object[] }; invocation?: object };
  controllers: Map<string, unknown>;
  isHandingOver: boolean;
  branching?: { pending: unknown[] };
}

function activeRun(overrides: object = {}): ActiveRunDouble {
  return stub<ActiveRunDouble>({
    view: { id: "run", steps: [{ id: "j", status: "running" }] },
    snapshot: { plan: { nodes: [] }, invocation: undefined },
    controllers: new Map<string, unknown>(),
    isHandingOver: false,
    ...overrides,
  });
}

const node = (overrides: object = {}): never =>
  stub<never>({ id: "j", workspace: "own", ...overrides });

interface Setup {
  readonly service: AgentPlanInvocations;
  readonly invocations: Record<
    | "findByTargetRun"
    | "findBySource"
    | "acceptSignal"
    | "signal"
    | "pendingStarts"
    | "find"
    | "cancelStart"
    | "decide"
    | "failStart"
    | "recordTargetStatus"
    | "undecided"
    | "openTargets"
    | "waitingTargets",
    Mock
  >;
  readonly runs: { readonly find: Mock };
  readonly context: {
    readonly writes: SerialQueue;
    readonly runs: { readonly update: Mock };
    readonly authorize: Mock;
  };
}

function create(): Setup {
  const invocations = {
    findByTargetRun: vi.fn().mockResolvedValue(null),
    findBySource: vi.fn().mockResolvedValue(null),
    acceptSignal: vi.fn().mockResolvedValue(true),
    signal: vi.fn().mockResolvedValue(null),
    pendingStarts: vi.fn().mockResolvedValue([]),
    find: vi.fn().mockResolvedValue(null),
    cancelStart: vi.fn().mockResolvedValue(undefined),
    decide: vi.fn().mockResolvedValue(undefined),
    failStart: vi.fn().mockResolvedValue(undefined),
    recordTargetStatus: vi.fn().mockResolvedValue(undefined),
    undecided: vi.fn().mockResolvedValue([]),
    openTargets: vi.fn().mockResolvedValue([]),
    waitingTargets: vi.fn().mockResolvedValue([]),
  };
  const runs = { find: vi.fn().mockResolvedValue(null) };
  const service = new AgentPlanInvocations(
    stub<never>({
      invocations,
      runs,
      access: {},
      preparation: {},
    }),
  );
  const context = {
    writes: new SerialQueue(),
    runs: { update: vi.fn().mockResolvedValue(undefined) },
    authorize: vi.fn().mockResolvedValue(undefined),
  };
  return { service, invocations, runs, context };
}

function resetMocks(): void {
  for (const mock of Object.values(mocks))
    if (typeof mock === "function") mock.mockReset();
  mocks.starterArguments.length = 0;
  mocks.waiterArguments.length = 0;
  mocks.callIdentity.mockReturnValue({ key: "1" });
  mocks.addObserver.mockReturnValue(mocks.removeObserver);
  mocks.jumpRunView.mockReturnValue({ view: true });
  mocks.jumpOutcome.mockReturnValue({ outcome: true });
  mocks.jumpFailure.mockReturnValue({ failure: true });
  mocks.pauseWait.mockResolvedValue(undefined);
  mocks.wait.mockImplementation((current: unknown) => Promise.resolve(current));
  mocks.release.mockResolvedValue("confirmed");
  mocks.cancel.mockResolvedValue("confirmed");
  mocks.hasUnconfirmedRunCloseout.mockReturnValue(false);
  vi.mocked(logCaughtError).mockReset();
}

describe("AgentPlanInvocations drain", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts the oldest call per target plan and leaves the rest queued", async () => {
    vi.useFakeTimers();
    const { service, invocations } = create();
    invocations.pendingStarts.mockResolvedValue([
      record({ id: "a" }),
      record({ id: "b" }),
      record({ id: "c", targetPlanId: "other", workspace: "shared" }),
      record({ id: "d", targetPlanId: "third" }),
    ]);
    invocations.find.mockImplementation((id: string) =>
      Promise.resolve(
        record({
          id,
          start: "pending",
          targetPlanId: id === "d" ? "third" : "tp",
        }),
      ),
    );
    mocks.starterStart.mockResolvedValue({ kind: "started", run: {} });

    await service.drain();

    expect(mocks.starterStart).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(invocations.pendingStarts).toHaveBeenCalledTimes(2);
  });

  it("tries a blocked call again later, once", async () => {
    vi.useFakeTimers();
    const { service, invocations } = create();
    invocations.pendingStarts.mockResolvedValue([record()]);
    invocations.find.mockResolvedValue(record({ start: "pending" }));
    mocks.starterStart.mockResolvedValue({ kind: "blocked", owners: [] });

    await service.drain();
    await service.drain();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(invocations.pendingStarts).toHaveBeenCalledTimes(3);
  });

  it("logs a failed retry", async () => {
    vi.useFakeTimers();
    const { service, invocations } = create();
    invocations.pendingStarts
      .mockResolvedValueOnce([record()])
      .mockRejectedValue(new Error("db"));
    invocations.find.mockResolvedValue(record({ start: "pending" }));
    mocks.starterStart.mockResolvedValue({ kind: "blocked", owners: [] });

    await service.drain();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(logCaughtError).toHaveBeenCalledOnce();
  });

  it("hands a call over once its calling run is at rest", async () => {
    const { service, invocations, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ workspace: "shared", wait: "continue", start: "pending" }),
    );
    invocations.find.mockResolvedValue(
      record({ start: "pending", decidedAt: "x" }),
    );
    mocks.starterStart.mockResolvedValue({ kind: "started", run: {} });
    await service.call(
      activeRun() as never,
      node({ workspace: "shared" }),
      new AbortController(),
      context,
    );
    invocations.pendingStarts.mockResolvedValue([
      record({ workspace: "shared" }),
    ]);
    invocations.find.mockResolvedValue(
      record({ start: "pending", workspace: "shared" }),
    );
    mocks.starterStart.mockClear();

    await service.drain();

    expect(mocks.starterStart).toHaveBeenCalledOnce();
  });
});

describe("AgentPlanInvocations attempt through drain (1)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });
  async function drainWith(options: {
    fresh: object | null;
    result?: object;
    cycle?: string[];
    targets?: Record<string, string[]>;
  }): Promise<Setup> {
    const created = create();
    created.invocations.pendingStarts.mockResolvedValue([record()]);
    created.invocations.find.mockResolvedValue(options.fresh);
    if (options.result) mocks.starterStart.mockResolvedValue(options.result);
    if (options.cycle)
      created.invocations.waitingTargets.mockImplementation((id: string) =>
        Promise.resolve(id === "o1" ? options.cycle : []),
      );
    if (options.targets) {
      const { targets } = options;
      created.invocations.waitingTargets.mockImplementation((id: string) =>
        Promise.resolve(targets[id] ?? []),
      );
    }
    vi.useFakeTimers();
    await created.service.drain();
    return created;
  }

  it("skips a call that is gone or no longer due", async () => {
    await drainWith({ fresh: null });
    await drainWith({ fresh: record({ start: "done" }) });

    expect(mocks.starterStart).not.toHaveBeenCalled();
  });

  it("withdraws a call that was decided without going on", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending", decidedAt: "x", state: "timed_out" }),
    });

    expect(invocations.cancelStart).toHaveBeenCalledWith(
      "i",
      expect.any(String),
    );
    expect(mocks.starterStart).not.toHaveBeenCalled();
  });

  it("still starts a call that went on at once", async () => {
    await drainWith({
      fresh: record({ start: "pending", decidedAt: "x", state: "accepted" }),
      result: { kind: "started", run: {} },
    });

    expect(mocks.starterStart).toHaveBeenCalledOnce();
  });

  it("ends a call that can never start", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending" }),
      result: { kind: "failed", code: "plan_x" },
    });

    expect(invocations.decide).toHaveBeenCalledWith(
      "i",
      { state: "failed", reason: "plan_x", outcome: null },
      expect.any(String),
    );
    expect(invocations.failStart).toHaveBeenCalledWith(
      "i",
      "plan_x",
      expect.any(String),
    );
  });
});

describe("AgentPlanInvocations attempt through drain (2)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });
  async function drainWith(options: {
    fresh: object | null;
    result?: object;
    cycle?: string[];
    targets?: Record<string, string[]>;
  }): Promise<Setup> {
    const created = create();
    created.invocations.pendingStarts.mockResolvedValue([record()]);
    created.invocations.find.mockResolvedValue(options.fresh);
    if (options.result) mocks.starterStart.mockResolvedValue(options.result);
    if (options.cycle)
      created.invocations.waitingTargets.mockImplementation((id: string) =>
        Promise.resolve(id === "o1" ? options.cycle : []),
      );
    if (options.targets) {
      const { targets } = options;
      created.invocations.waitingTargets.mockImplementation((id: string) =>
        Promise.resolve(targets[id] ?? []),
      );
    }
    vi.useFakeTimers();
    await created.service.drain();
    return created;
  }

  it("does not decide a call again that is decided", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending", decidedAt: "x" }),
      result: { kind: "failed", code: "plan_x" },
    });

    expect(invocations.decide).not.toHaveBeenCalled();
    expect(invocations.failStart).toHaveBeenCalled();
  });

  it("fails a call that waits in a cycle", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending" }),
      result: { kind: "blocked", owners: ["o1"] },
      cycle: ["o2", "o1", "sr"],
    });

    expect(invocations.failStart).toHaveBeenCalledWith(
      "i",
      "plan_jump_resource_cycle",
      expect.any(String),
    );
  });

  it("walks a wait cycle that does not reach the caller once per run", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending" }),
      result: { kind: "blocked", owners: ["o1", "o2"] },
      targets: { o1: ["o2"], o2: ["o1"] },
    });

    expect(invocations.waitingTargets).toHaveBeenCalledTimes(2);
    expect(invocations.failStart).not.toHaveBeenCalled();
  });

  it("keeps a call queued that waits without a cycle", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending" }),
      result: { kind: "blocked", owners: ["o1"] },
      cycle: ["o3"],
    });

    expect(invocations.failStart).not.toHaveBeenCalled();
  });
});

describe("AgentPlanInvocations attempt through drain (3)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });
  async function drainWith(options: {
    fresh: object | null;
    result?: object;
    cycle?: string[];
    targets?: Record<string, string[]>;
  }): Promise<Setup> {
    const created = create();
    created.invocations.pendingStarts.mockResolvedValue([record()]);
    created.invocations.find.mockResolvedValue(options.fresh);
    if (options.result) mocks.starterStart.mockResolvedValue(options.result);
    if (options.cycle)
      created.invocations.waitingTargets.mockImplementation((id: string) =>
        Promise.resolve(id === "o1" ? options.cycle : []),
      );
    if (options.targets) {
      const { targets } = options;
      created.invocations.waitingTargets.mockImplementation((id: string) =>
        Promise.resolve(targets[id] ?? []),
      );
    }
    vi.useFakeTimers();
    await created.service.drain();
    return created;
  }

  it("does not check a cycle for a call that goes on", async () => {
    const { invocations } = await drainWith({
      fresh: record({ start: "pending", wait: "continue" }),
      result: { kind: "blocked", owners: ["sr"] },
    });
    expect(invocations.failStart).not.toHaveBeenCalled();

    const decided = await drainWith({
      fresh: record({ start: "pending", decidedAt: "x" }),
      result: { kind: "blocked", owners: ["sr"] },
    });
    expect(decided.invocations.failStart).not.toHaveBeenCalled();
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
