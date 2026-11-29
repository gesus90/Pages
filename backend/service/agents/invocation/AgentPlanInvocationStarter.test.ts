import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentPlanCallBlockedError } from "@/backend/error/AgentPlanCallBlockedError";
import { handOverPlanLocks } from "@/backend/database/repositories/agent/AgentPlanHandoverLocks";
import { logCaughtError } from "@/backend/logging/Logger";
import { requireManagementScriptExecution } from "@/backend/service/management/ManagementPlanAccess";
import { canRunPlan } from "@/definition/AgentPlanTeam";

import {
  AgentPlanInvocationStarter,
  invocationContext,
} from "./AgentPlanInvocationStarter";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agent/AgentPlanHandoverLocks", () => ({
  handOverPlanLocks: vi.fn(),
}));
vi.mock("@/backend/service/management/ManagementPlanAccess", () => ({
  requireManagementScriptExecution: vi.fn(),
}));
vi.mock("@/definition/AgentPlanTeam", () => ({ canRunPlan: vi.fn() }));
vi.mock("../AgentPlanContinuation", () => ({
  planWritingWorkspaces: () => ["ws"],
}));

const record = (overrides: object = {}): never =>
  stub<never>({
    id: "i",
    userId: "u",
    entryNodeId: "e",
    sourcePlanId: "sp",
    sourceRunId: "sr",
    sourceNodeId: "sn",
    targetPlanId: "tp",
    targetRevision: 2,
    wait: "result",
    inputs: {},
    workspace: "shared",
    decidedAt: null,
    ...overrides,
  });

interface Setup {
  readonly dependencies: {
    readonly invocations: { readonly begin: Mock; readonly hasActiveRun: Mock };
    readonly access: { readonly require: Mock };
    readonly runs: { readonly find: Mock };
    readonly preparation: { readonly prepare: Mock };
  };
  readonly engine: { readonly start: Mock; readonly isShuttingDown: Mock };
  readonly starter: AgentPlanInvocationStarter;
}

function create(options: { engine?: object | null } = {}): Setup {
  const engine =
    options.engine === undefined
      ? {
          isShuttingDown: vi.fn().mockReturnValue(false),
          start: vi.fn().mockResolvedValue({ id: "newrun" }),
        }
      : options.engine;
  const dependencies = {
    invocations: {
      begin: vi.fn().mockResolvedValue(undefined),
      hasActiveRun: vi.fn().mockResolvedValue(false),
    },
    access: {
      require: vi
        .fn()
        .mockResolvedValue({ revision: 2, rights: { canReadAllRuns: true } }),
    },
    runs: {
      find: vi
        .fn()
        .mockResolvedValue({ status: "running", stopRequested: false }),
    },
    preparation: { prepare: vi.fn().mockResolvedValue({ snapshot: true }) },
    engine: () => engine,
  };
  return {
    dependencies,
    engine: stub<Setup["engine"]>(engine),
    starter: new AgentPlanInvocationStarter(dependencies as never),
  };
}

describe("invocationContext", () => {
  it("describes the call for the called run", () => {
    expect(invocationContext(record())).toEqual({
      id: "i",
      entryNodeId: "e",
      sourcePlanId: "sp",
      sourceRunId: "sr",
      sourceNodeId: "sn",
      wait: "result",
      inputs: {},
      hasHandover: true,
    });
    expect(invocationContext(record({ workspace: "own" })).hasHandover).toBe(
      false,
    );
  });
});

describe("AgentPlanInvocationStarter (1)", () => {
  beforeEach(() => {
    vi.mocked(canRunPlan).mockReset().mockReturnValue(true);
    vi.mocked(handOverPlanLocks).mockReset();
    vi.mocked(logCaughtError).mockReset();
    vi.mocked(requireManagementScriptExecution).mockReset();
  });

  it("starts the run and stores call and run in one journal", async () => {
    const { starter, engine, dependencies } = create();

    await expect(starter.start(record())).resolves.toEqual({
      kind: "started",
      run: { id: "newrun" },
    });
    const journal = engine.start.mock.calls[0]?.[3] as (
      t: unknown,
      run: { id: string },
    ) => Promise<void>;
    await journal("tx", { id: "newrun" });

    expect(dependencies.invocations.begin).toHaveBeenCalledWith(
      "tx",
      "i",
      "newrun",
      expect.any(String),
    );
    expect(handOverPlanLocks).toHaveBeenCalledWith("tx", {
      invocationId: "i",
      sourceRunId: "sr",
      targetRunId: "newrun",
      targetKeys: ["ws"],
    });
  });

  it("hands nothing over for an own workspace", async () => {
    const { starter, engine } = create();
    await starter.start(record({ workspace: "own" }));
    const journal = engine.start.mock.calls[0]?.[3] as (
      t: unknown,
      run: { id: string },
    ) => Promise<void>;
    await journal("tx", { id: "newrun" });

    expect(handOverPlanLocks).not.toHaveBeenCalled();
  });

  it("waits without an engine or while it shuts down", async () => {
    expect(await create({ engine: null }).starter.start(record())).toEqual({
      kind: "blocked",
      owners: [],
    });
    const shutting = create();
    shutting.engine.isShuttingDown.mockReturnValue(true);
    expect(await shutting.starter.start(record())).toEqual({
      kind: "blocked",
      owners: [],
    });
  });

  it("cancels a call whose calling run is gone, ended or stopping", async () => {
    for (const source of [
      null,
      { status: "failed" },
      { status: "running", stopRequested: true },
    ]) {
      const { starter, dependencies } = create();
      dependencies.runs.find.mockResolvedValue(source);

      expect(await starter.start(record())).toEqual({
        kind: "failed",
        code: "plan_jump_cancelled",
      });
    }
  });

  it("does not look at the calling run of a call that went on", async () => {
    const { starter, dependencies } = create();

    await starter.start(record({ decidedAt: "x" }));

    expect(dependencies.runs.find).not.toHaveBeenCalled();
  });

  it("waits while the target has an active run", async () => {
    const { starter, dependencies } = create();
    dependencies.invocations.hasActiveRun.mockResolvedValue(true);

    expect(await starter.start(record())).toEqual({
      kind: "blocked",
      owners: [],
    });
  });
});

describe("AgentPlanInvocationStarter (2)", () => {
  beforeEach(() => {
    vi.mocked(canRunPlan).mockReset().mockReturnValue(true);
    vi.mocked(handOverPlanLocks).mockReset();
    vi.mocked(logCaughtError).mockReset();
    vi.mocked(requireManagementScriptExecution).mockReset();
  });

  it.each([
    [
      "a plan that cannot be run",
      () => vi.mocked(canRunPlan).mockReturnValue(false),
      "plan_access_denied",
    ],
  ])("fails for %s", async (label, arrange, code) => {
    arrange();

    expect(await create().starter.start(record())).toEqual({
      kind: "failed",
      code,
    });
  });

  it("fails when the revision changed", async () => {
    expect(await create().starter.start(record({ targetRevision: 1 }))).toEqual(
      {
        kind: "failed",
        code: "plan_jump_interface_changed",
      },
    );
  });

  it("checks scripts for a person who reads all runs", async () => {
    const { dependencies, starter } = create();
    dependencies.access.require.mockResolvedValue({ revision: 2 });

    await starter.start(record());

    expect(requireManagementScriptExecution).toHaveBeenCalledWith(
      false,
      expect.anything(),
    );
  });

  it("names the owners of a blocked call", async () => {
    const { starter, engine } = create();
    engine.start.mockRejectedValue(new AgentPlanCallBlockedError(["o1"]));

    expect(await starter.start(record())).toEqual({
      kind: "blocked",
      owners: ["o1"],
    });
  });

  it.each([
    [new AgentError("plan_run_unavailable")],
    [new AgentError("plan_jump_start_conflict")],
    [new AgentExecutionError("plan_run_unavailable" as never)],
  ])("waits its turn after %s", async (error) => {
    const { starter, engine } = create();
    engine.start.mockRejectedValue(error);

    expect(await starter.start(record())).toEqual({
      kind: "blocked",
      owners: [],
    });
  });

  it("fails for a refusal no wait can lift", async () => {
    const { starter, engine } = create();
    engine.start.mockRejectedValue(new AgentError("plan_invalid"));

    expect(await starter.start(record())).toEqual({
      kind: "failed",
      code: "plan_invalid",
    });
  });

  it("keeps the call queued after an unexpected failure", async () => {
    const { starter, engine } = create();
    engine.start.mockRejectedValue(new Error("db"));

    expect(await starter.start(record())).toEqual({
      kind: "blocked",
      owners: [],
    });
    expect(logCaughtError).toHaveBeenCalledOnce();
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
