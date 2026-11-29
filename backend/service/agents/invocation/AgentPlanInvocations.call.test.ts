import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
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

const cancelled = { status: "cancelled", cancellation: "requested" };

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

describe("AgentPlanInvocations call (1)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores, follows and reports the outcome", async () => {
    const { service, invocations, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ wait: "continue", decidedAt: "x" }),
    );
    invocations.find.mockResolvedValue(record({ decidedAt: "x" }));
    const active = activeRun();

    const result = await service.call(
      active as never,
      node(),
      new AbortController(),
      context,
    );

    expect(result).toEqual({ outcome: true });
    expect(mocks.patchStep).toHaveBeenCalledWith(active, "j", {
      jump: { view: true },
    });
    expect(context.runs.update).toHaveBeenCalledWith(active.view);
    expect(mocks.release).toHaveBeenCalled();
  });

  it("does not write the jump of a step that is not running", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ wait: "continue", decidedAt: "x" }),
    );
    const active = activeRun();
    active.view.steps = [{ id: "j", status: "waiting" }];

    await service.call(active as never, node(), new AbortController(), context);

    expect(mocks.patchStep).not.toHaveBeenCalled();
  });

  it("waits for the decision and cancels when the wait was aborted", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(record());
    mocks.wait.mockImplementation((current: unknown) =>
      Promise.resolve(current),
    );

    const result = await service.call(
      activeRun() as never,
      node(),
      new AbortController(),
      context,
    );

    expect(result).toEqual(cancelled);
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.anything(),
      "plan_jump_cancelled",
    );
  });
});

describe("AgentPlanInvocations call (2)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("attempts a start that is still due", async () => {
    const { service, invocations, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ start: "pending", wait: "continue", decidedAt: "x" }),
    );
    invocations.find
      .mockResolvedValueOnce(record({ start: "pending" }))
      .mockResolvedValue(record({ decidedAt: "x", start: "done" }));
    mocks.starterStart.mockResolvedValue({ kind: "started", run: {} });

    await service.call(
      activeRun() as never,
      node(),
      new AbortController(),
      context,
    );

    expect(mocks.starterStart).toHaveBeenCalledOnce();
  });

  it("keeps the stored call when the register lost it", async () => {
    const { service, invocations, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ start: "pending", wait: "continue", decidedAt: "x" }),
    );
    invocations.find
      .mockResolvedValueOnce(record({ start: "pending" }))
      .mockResolvedValue(null);
    mocks.starterStart.mockResolvedValue({ kind: "started", run: {} });

    await service.call(
      activeRun() as never,
      node(),
      new AbortController(),
      context,
    );

    expect(mocks.jumpOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ decidedAt: "x" }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("returns the cancelled result when the pause gate is cancelled", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ wait: "continue", decidedAt: "x" }),
    );
    mocks.pauseWait.mockRejectedValue(new AgentPlanCancelledError());

    expect(
      await service.call(
        activeRun() as never,
        node(),
        new AbortController(),
        context,
      ),
    ).toEqual(cancelled);
  });
});

describe("AgentPlanInvocations call (3)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rethrows another failure of the pause gate", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({ wait: "continue", decidedAt: "x" }),
    );
    mocks.pauseWait.mockRejectedValue(new Error("gate"));

    await expect(
      service.call(
        activeRun() as never,
        node(),
        new AbortController(),
        context,
      ),
    ).rejects.toThrow("gate");
  });

  it("cancels and reports a call cancelled while it was prepared", async () => {
    const { service, invocations, context } = create();
    context.authorize.mockRejectedValue(new AgentPlanCancelledError());
    invocations.findBySource.mockResolvedValue(record());

    expect(
      await service.call(
        activeRun() as never,
        node(),
        new AbortController(),
        context,
      ),
    ).toEqual(cancelled);
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.anything(),
      "plan_jump_cancelled",
    );
  });

  it("turns an agent error into the failure of the node", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockRejectedValue(new AgentError("plan_jump_cycle"));
    const active = activeRun();

    const result = await service.call(
      active as never,
      node({ workspace: "shared" }),
      new AbortController(),
      context,
    );

    expect(result).toEqual({ failure: true });
    expect(mocks.jumpFailure).toHaveBeenCalledWith(
      active.snapshot.plan,
      expect.anything(),
      "plan_jump_cycle",
    );
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(active.isHandingOver).toBe(false);
  });

  it("rethrows an unexpected failure", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockRejectedValue(new Error("db"));

    await expect(
      service.call(
        activeRun() as never,
        node(),
        new AbortController(),
        context,
      ),
    ).rejects.toThrow("db");
  });
});

describe("AgentPlanInvocations call (4)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the other work of the run before it hands the workspace over", async () => {
    vi.useFakeTimers();
    const { service, invocations, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({
        workspace: "shared",
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    mocks.wait.mockResolvedValue(record({ decidedAt: "x" }));
    invocations.find.mockResolvedValue(record({ decidedAt: "x" }));
    const active = activeRun();
    active.controllers.set("j", {});
    active.controllers.set("other", {});
    active.snapshot.plan.nodes = [
      { id: "other", type: "task" },
      { id: "x", type: "jump", direction: "out" },
      { id: "y", type: "jump", direction: "in" },
    ];

    const pending = service.call(
      active as never,
      node({ workspace: "shared" }),
      new AbortController(),
      context,
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(active.isHandingOver).toBe(true);
    active.controllers.delete("other");
    await vi.advanceTimersByTimeAsync(300);

    expect(await pending).toEqual({ outcome: true });
    expect(active.isHandingOver).toBe(false);
  });

  it("waits for pending branch results", async () => {
    vi.useFakeTimers();
    const { service, invocations, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(record({ workspace: "shared" }));
    mocks.wait.mockResolvedValue(record({ decidedAt: "x" }));
    invocations.find.mockResolvedValue(record({ decidedAt: "x" }));
    const active = activeRun();
    active.branching = { pending: [1] };

    const pending = service.call(
      active as never,
      node(),
      new AbortController(),
      context,
    );
    await vi.advanceTimersByTimeAsync(300);
    active.branching.pending = [];
    await vi.advanceTimersByTimeAsync(300);

    expect(await pending).toEqual({ outcome: true });
  });
});

describe("AgentPlanInvocations call (5)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [
      "another call of the run",
      (active: ReturnType<typeof activeRun>) => {
        active.controllers.set("other", {});
        active.snapshot.plan.nodes = [
          { id: "other", type: "jump", direction: "out" },
        ];
      },
    ],
    [
      "an unconfirmed closeout",
      () => mocks.hasUnconfirmedRunCloseout.mockReturnValue(true),
    ],
  ])("cannot hand over with %s", async (label, arrange) => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(record({ workspace: "shared" }));
    const active = activeRun();
    arrange(active);

    await service.call(
      active as never,
      node({ workspace: "shared" }),
      new AbortController(),
      context,
    );

    expect(mocks.jumpFailure).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "plan_jump_handover_unavailable",
    );
  });

  it("cannot hand over after the deadline", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(
      record({
        workspace: "shared",
        deadlineAt: new Date(Date.now() - 1000).toISOString(),
      }),
    );
    const active = activeRun();
    active.controllers.set("other", {});

    await service.call(
      active as never,
      node({ workspace: "shared" }),
      new AbortController(),
      context,
    );

    expect(mocks.jumpFailure).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "plan_jump_handover_unavailable",
    );
  });
});

describe("AgentPlanInvocations call (6)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops handing over when the run is aborted", async () => {
    const { service, context } = create();
    mocks.findOrCreateCall.mockResolvedValue(record({ workspace: "shared" }));
    const controller = new AbortController();
    controller.abort();

    expect(
      await service.call(
        activeRun() as never,
        node({ workspace: "shared" }),
        controller,
        context,
      ),
    ).toEqual(cancelled);
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
