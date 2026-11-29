import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { logCaughtError } from "@/backend/logging/Logger";
import { PLAN_SIGNAL_PAYLOAD_BINDING } from "@/definition/AgentPlanJump";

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

describe("AgentPlanInvocations signal (1)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });
  const signalNode = (overrides: object = {}): never =>
    stub<never>({ signalName: "go", bindings: {}, ...overrides });
  const reasonOf = (result: {
    signal?: { reason: string; delivered: boolean };
  }): string | undefined => result.signal?.reason;
  beforeEach(() => {
    mocks.resolveNodeValues.mockReturnValue({});
    mocks.presentValues.mockReturnValue({});
  });

  it("reports a run without a caller", async () => {
    const { service, context } = create();

    expect(
      reasonOf(
        await service.signal(activeRun() as never, signalNode(), context),
      ),
    ).toBe("no_caller");
  });

  it("delivers a message with its payload", async () => {
    const { service, invocations, context } = create();
    invocations.findByTargetRun.mockResolvedValue({ id: "call" });
    const payload = { type: "text", text: "p" };
    mocks.presentValues.mockReturnValue({
      [PLAN_SIGNAL_PAYLOAD_BINDING]: payload,
    });

    const result = await service.signal(
      activeRun() as never,
      signalNode({ payloadType: "text" }),
      context,
    );

    expect(result).toMatchObject({
      status: "succeeded",
      signal: { delivered: true, reason: "delivered", name: "go" },
    });
    expect(invocations.acceptSignal).toHaveBeenCalledWith(
      "call",
      "run",
      { name: "go", payload },
      expect.any(String),
    );
    expect(mocks.resolveNodeValues).toHaveBeenCalledWith(
      expect.anything(),
      [{ name: PLAN_SIGNAL_PAYLOAD_BINDING, type: "text" }],
      {},
    );
  });

  it("delivers without a payload type", async () => {
    const { service, invocations, context } = create();
    invocations.findByTargetRun.mockResolvedValue({ id: "call" });

    await service.signal(activeRun() as never, signalNode(), context);

    expect(mocks.resolveNodeValues).toHaveBeenCalledWith(
      expect.anything(),
      [],
      {},
    );
    expect(invocations.acceptSignal).toHaveBeenCalledWith(
      "call",
      "run",
      { name: "go", payload: null },
      expect.any(String),
    );
  });
});

describe("AgentPlanInvocations signal (2)", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });
  const signalNode = (overrides: object = {}): never =>
    stub<never>({ signalName: "go", bindings: {}, ...overrides });
  const reasonOf = (result: {
    signal?: { reason: string; delivered: boolean };
  }): string | undefined => result.signal?.reason;
  beforeEach(() => {
    mocks.resolveNodeValues.mockReturnValue({});
    mocks.presentValues.mockReturnValue({});
  });

  it("tells a repeat from a closed call", async () => {
    const { service, invocations, context } = create();
    invocations.findByTargetRun.mockResolvedValue({ id: "call" });
    invocations.acceptSignal.mockResolvedValue(false);
    invocations.signal.mockResolvedValueOnce({}).mockResolvedValueOnce(null);

    expect(
      reasonOf(
        await service.signal(activeRun() as never, signalNode(), context),
      ),
    ).toBe("duplicate");
    expect(
      reasonOf(
        await service.signal(activeRun() as never, signalNode(), context),
      ),
    ).toBe("closed");
  });

  it("fails, cancels or rethrows", async () => {
    const { service, context } = create();
    context.authorize.mockRejectedValueOnce(new AgentPlanCancelledError());
    expect(
      await service.signal(activeRun() as never, signalNode(), context),
    ).toEqual(cancelled);
    context.authorize.mockRejectedValueOnce(new AgentError("plan_invalid"));
    expect(
      await service.signal(activeRun() as never, signalNode(), context),
    ).toEqual({ status: "failed", error: "plan_invalid" });
    context.authorize.mockRejectedValueOnce(new Error("db"));
    await expect(
      service.signal(activeRun() as never, signalNode(), context),
    ).rejects.toThrow("db");
  });
});

describe("AgentPlanInvocations end", () => {
  beforeEach(resetMocks);
  afterEach(() => {
    vi.useRealTimers();
  });

  const endNode = (overrides: object = {}): never =>
    stub<never>({
      returns: [{ name: "r", type: "text" }],
      bindings: {},
      ...overrides,
    });
  const called = (): ActiveRunDouble =>
    activeRun({ snapshot: { plan: { nodes: [] }, invocation: { id: "i" } } });

  it("succeeds without a call or without declared returns", async () => {
    const { service, context } = create();
    const plain = { status: "succeeded", output: null, error: null };

    expect(await service.end(activeRun() as never, endNode(), context)).toEqual(
      plain,
    );
    expect(
      await service.end(called() as never, endNode({ returns: [] }), context),
    ).toEqual(plain);
    expect(
      await service.end(
        called() as never,
        endNode({ returns: undefined }),
        context,
      ),
    ).toEqual(plain);
  });

  it("hands the declared values back", async () => {
    const { service, context } = create();
    mocks.presentValues.mockReturnValue({ r: { type: "text", text: "v" } });

    expect(
      await service.end(
        called() as never,
        endNode({ bindings: undefined }),
        context,
      ),
    ).toEqual({
      status: "succeeded",
      output: null,
      error: null,
      returned: { r: { type: "text", text: "v" } },
    });
    expect(mocks.resolveNodeValues).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      {},
    );
  });

  it("fails when a declared value is missing", async () => {
    const { service, context } = create();
    mocks.presentValues.mockReturnValue({});

    expect(await service.end(called() as never, endNode(), context)).toEqual({
      status: "failed",
      error: "plan_jump_input_invalid",
    });
  });

  it("cancels when the run is cancelled", async () => {
    const { service, context } = create();
    context.authorize.mockRejectedValue(new AgentPlanCancelledError());

    expect(await service.end(called() as never, endNode(), context)).toEqual(
      cancelled,
    );
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
