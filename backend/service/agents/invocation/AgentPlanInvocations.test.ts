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

describe("AgentPlanInvocations engine wiring", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives the starter and the waiter the attached engine", async () => {
    const { service } = create();
    const engine = { stop: vi.fn().mockResolvedValue(undefined) };
    const starter = mocks.starterArguments[0] as { engine: () => unknown };
    const waiter = mocks.waiterArguments[0] as {
      stop: (id: string) => Promise<void>;
    };

    expect(starter.engine()).toBeNull();
    await waiter.stop("r0");
    service.attach(engine as never);
    expect(starter.engine()).toBe(engine);
    await waiter.stop("r1");

    expect(engine.stop).toHaveBeenCalledExactlyOnceWith("r1");
  });
});

describe("AgentPlanInvocations start and stop", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("listens for ended runs once and reconciles", async () => {
    const { service, invocations } = create();

    await service.start();
    await service.start();

    expect(mocks.addObserver).toHaveBeenCalledOnce();
    expect(invocations.undecided).toHaveBeenCalledTimes(2);
  });

  it("reacts only to a run that stopped being active", async () => {
    const { service, invocations } = create();
    invocations.findByTargetRun.mockResolvedValue({ id: "call" });
    await service.start();
    const observer = mocks.addObserver.mock.calls[0]?.[0] as {
      runChanged: (a: object, b: object) => void;
    };

    observer.runChanged({ status: "running" }, { id: "r", status: "running" });
    observer.runChanged({ status: "failed" }, { id: "r", status: "failed" });
    expect(invocations.recordTargetStatus).not.toHaveBeenCalled();
    observer.runChanged(
      { status: "running" },
      { id: "r", status: "succeeded" },
    );
    await vi.waitFor(() => {
      expect(invocations.recordTargetStatus).toHaveBeenCalledWith(
        "r",
        "succeeded",
        expect.any(String),
      );
    });
  });

  it("stops listening and clears the retry timer", async () => {
    vi.useFakeTimers();
    const { service, invocations } = create();
    await service.start();
    invocations.pendingStarts.mockResolvedValue([record()]);
    invocations.find.mockResolvedValue(record({ start: "pending" }));
    mocks.starterStart.mockResolvedValue({ kind: "blocked", owners: [] });
    await service.drain();
    const before = invocations.pendingStarts.mock.calls.length;

    service.stop();
    service.stop();

    expect(mocks.removeObserver).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(invocations.pendingStarts).toHaveBeenCalledTimes(before);
  });
});

describe("AgentPlanInvocations runEnded", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records the status, wakes the call and drains", async () => {
    const { service, invocations } = create();
    invocations.findByTargetRun.mockResolvedValue(null);
    await service.start();
    const observer = mocks.addObserver.mock.calls[0]?.[0] as {
      runChanged: (a: object, b: object) => void;
    };
    invocations.pendingStarts.mockClear();

    observer.runChanged({ status: "running" }, { id: "r", status: "failed" });

    await vi.waitFor(() => {
      expect(invocations.pendingStarts).toHaveBeenCalledOnce();
    });
  });

  it("logs a failed record", async () => {
    const { service, invocations } = create();
    await service.start();
    const observer = mocks.addObserver.mock.calls[0]?.[0] as {
      runChanged: (a: object, b: object) => void;
    };
    invocations.recordTargetStatus.mockRejectedValue(new Error("db"));

    observer.runChanged({ status: "running" }, { id: "r", status: "failed" });

    await vi.waitFor(() => {
      expect(logCaughtError).toHaveBeenCalledOnce();
    });
  });
});

describe("AgentPlanInvocations reconcile", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels calls whose calling run is gone or ended and releases open targets", async () => {
    const { service, invocations, runs } = create();
    const calls = [
      record({ id: "a", sourceRunId: "gone" }),
      record({ id: "b", sourceRunId: "ended" }),
      record({ id: "c", sourceRunId: "live" }),
    ];
    invocations.undecided.mockResolvedValue(calls);
    runs.find.mockImplementation((id: string) =>
      Promise.resolve(
        id === "gone" ? null : { status: id === "live" ? "running" : "failed" },
      ),
    );
    invocations.openTargets.mockResolvedValue([record({ id: "o" })]);

    await service.start();

    expect(mocks.cancel).toHaveBeenCalledTimes(2);
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
