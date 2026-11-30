import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cast,
  engineOf,
  engineSpies,
  notifyStarted,
  resetEngineMocks,
  scenario,
  snapshotOf,
  startRun,
  viewOf,
} from "./AgentPlanRunEngineTestFixture";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { hasRemotePlanTarget } from "./AgentPlanExecutionTargets";
import { completePlanDrain } from "./AgentPlanDrain";
import { retireActivePredecessor } from "./AgentPlanRunLifecycle";
import { recoveredPlanRun } from "./AgentPlanRunStart";
import { settleFailedPlanStart } from "./AgentPlanStartFailure";
import { readPlanBranchState } from "./branching/AgentPlanBranchPersistence";
import { persistPlanResourceWaits } from "./resources/PlanResourceWait";

beforeEach(resetEngineMocks);

describe("construction", () => {
  it("defers scheduling until it is activated", async () => {
    const engine = engineOf({ deferScheduling: true });
    await startRun(engine);
    expect(completePlanDrain).not.toHaveBeenCalled();
    engine.activateScheduling();
    await vi.waitFor(() => expect(completePlanDrain).toHaveBeenCalled());
  });

  it("persists the waits of resource admission through the write queue", async () => {
    const setWaitObserver = vi.fn();
    engineOf({ resources: { setWaitObserver } });
    const observer = setWaitObserver.mock.calls[0]?.[0] as (
      w: unknown,
    ) => Promise<void>;
    await observer("waiting");
    expect(persistPlanResourceWaits).toHaveBeenCalledWith(
      expect.anything(),
      "waiting",
      scenario.dependencies.runs,
    );
  });

  it("works with resources that cannot observe waits", () => {
    expect(() => engineOf({ resources: {} })).not.toThrow();
  });

  it("wires the commands and starts to the engine", async () => {
    const engine = engineOf();
    const starts = engineSpies.startArguments[0];
    await starts?.reset("run", async () => scenario.view);
    const commands = engineSpies.commandArguments[0];
    expect(commands?.isClosing()).toBe(false);
    await commands?.pump();
    expect(engine.isShuttingDown()).toBe(false);
  });
});

describe("start", () => {
  it("creates a run and returns its stored view", async () => {
    const engine = engineOf();
    const stored = { id: "stored" };
    scenario.dependencies.runs.find.mockResolvedValue(stored);
    const journal = { journal: true };
    await expect(
      engine.start(
        "user",
        scenario.snapshot as never,
        undefined,
        journal as never,
      ),
    ).resolves.toBe(stored);
    expect(scenario.dependencies.runs.prepareSnapshot).toHaveBeenCalledWith(
      "run",
      scenario.snapshot,
    );
    expect(scenario.dependencies.runs.create).toHaveBeenCalledWith(
      scenario.view,
      scenario.snapshot,
      ["workspace"],
      journal,
    );
    expect(notifyStarted).toHaveBeenCalledWith(scenario.view);
    expect(retireActivePredecessor).toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { userId: "user", origin: null } }),
    );
  });

  it("returns the launched view when the stored run is gone", async () => {
    const engine = engineOf();
    scenario.view = viewOf({ origin: { kind: "manual" } });
    await expect(
      engine.start("user", scenario.snapshot as never),
    ).resolves.toBe(scenario.view);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { userId: "user", origin: "manual" },
      }),
    );
  });

  it("records the run inside the transaction of the caller", async () => {
    const engine = engineOf();
    const recording = vi.fn(async (work: (tx: unknown) => unknown) =>
      work("tx"),
    );
    await engine.start("user", scenario.snapshot as never, recording as never);
    expect(scenario.dependencies.runs.insert).toHaveBeenCalledWith(
      "tx",
      scenario.view,
      scenario.snapshot,
      ["workspace"],
    );
    expect(scenario.dependencies.runs.create).not.toHaveBeenCalled();
  });

  it("holds the definitions of the agents until the run closes", async () => {
    const release = vi.fn();
    const hold = vi.fn().mockResolvedValue(release);
    const engine = engineOf({ files: { hold } });
    const active = await startRun(engine);
    expect(hold).toHaveBeenCalledWith(["agent"]);
    expect(active.releaseDefinition).toBe(release);
  });

  it("releases the definitions when the run cannot be stored", async () => {
    const release = vi.fn();
    const engine = engineOf({
      files: { hold: vi.fn().mockResolvedValue(release) },
    });
    const failure = new Error("db");
    scenario.dependencies.runs.create.mockRejectedValue(failure);
    await expect(engine.start("user", scenario.snapshot as never)).rejects.toBe(
      failure,
    );
    expect(release).toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalledWith("AgentPlanRunEngine", failure);
    const bare = engineOf();
    scenario.dependencies.runs.create.mockRejectedValue(failure);
    await expect(bare.start("user", scenario.snapshot as never)).rejects.toBe(
      failure,
    );
  });

  it("works without a snapshot preparation", async () => {
    const engine = engineOf();
    delete scenario.dependencies.runs.prepareSnapshot;
    await expect(
      engine.start("user", scenario.snapshot as never),
    ).resolves.toBe(scenario.view);
  });
});

describe("start preconditions", () => {
  it("restores the branching state of a recovered run", async () => {
    vi.mocked(readPlanBranchState).mockReturnValue("branching" as never);
    scenario.snapshot = snapshotOf({ recovery: { branching: "stored" } });
    const active = await startRun(engineOf());
    expect(readPlanBranchState).toHaveBeenCalledWith("stored");
    expect(active.branching).toBe("branching");
    scenario.snapshot = snapshotOf({ recovery: {} });
    const plain = await startRun(engineOf());
    expect(plain.branching).toBeUndefined();
  });

  it("refuses remote targets without remote execution", async () => {
    vi.mocked(hasRemotePlanTarget).mockReturnValue(true);
    await expect(
      engineOf().start("user", scenario.snapshot as never),
    ).rejects.toThrow(
      expect.objectContaining({ code: "plan_remote_unavailable" }),
    );
    vi.mocked(hasRemotePlanTarget).mockReturnValue(false);
    scenario.snapshot = snapshotOf({ steps: [{ step: {}, remoteTarget: {} }] });
    await expect(
      engineOf().start("user", scenario.snapshot as never),
    ).rejects.toThrow(
      expect.objectContaining({ code: "plan_remote_unavailable" }),
    );
    await expect(
      engineOf({ remoteExecution: {} }).start(
        "user",
        scenario.snapshot as never,
      ),
    ).resolves.toBe(scenario.view);
  });

  it("settles a start whose first scheduling failed", async () => {
    const engine = engineOf();
    const failure = new Error("pump");
    vi.mocked(completePlanDrain).mockRejectedValueOnce(failure);
    await expect(engine.start("user", scenario.snapshot as never)).rejects.toBe(
      failure,
    );
    const settle = vi.mocked(settleFailedPlanStart).mock.calls[0];
    expect(settle?.[0]).toBe("run");
    await settle?.[1].pump();
  });

  it("refuses a start while the server stops", async () => {
    const engine = engineOf();
    await engine.shutdown();
    await expect(
      engine.start("user", scenario.snapshot as never),
    ).rejects.toThrow(expect.objectContaining({ code: "plan_access_denied" }));
    await expect(
      engine.startRecovered(
        "user",
        scenario.snapshot as never,
        cast<never>({}),
        cast<never>({}),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: "plan_access_denied" }));
  });
});

describe("startRecovered", () => {
  it("starts the run of a restart or resume", async () => {
    const engine = engineOf();
    const journal = { journal: true };
    await engine.startRecovered(
      "user",
      scenario.snapshot as never,
      "recovered" as never,
      journal as never,
    );
    expect(recoveredPlanRun).toHaveBeenCalledWith(
      "user",
      scenario.snapshot,
      "recovered",
    );
    expect(scenario.dependencies.runs.create).toHaveBeenCalledWith(
      scenario.view,
      scenario.snapshot,
      ["workspace"],
      journal,
    );
  });
});

describe("delegation", () => {
  it("hands controls to the command handler", async () => {
    const engine = engineOf();
    await engine.stop("run", "journal" as never);
    await engine.pause("run", "journal" as never);
    await engine.resume("run", "snapshot" as never, "journal" as never);
    expect(engineSpies.commands.stop).toHaveBeenCalledWith("run", "journal");
    expect(engineSpies.commands.pause).toHaveBeenCalledWith("run", "journal");
    expect(engineSpies.commands.resume).toHaveBeenCalledWith(
      "run",
      "snapshot",
      "journal",
    );
  });

  it("hands resources and reconciliation to the starts", async () => {
    const engine = engineOf();
    engineSpies.starts.prepare.mockResolvedValue(["key"]);
    await expect(
      engine.prepareStartResources("start" as never, ["k"]),
    ).resolves.toEqual(["key"]);
    await engine.reconcileRetiredRuns();
    expect(engineSpies.starts.reconcile).toHaveBeenCalled();
  });

  it("reports unverified local sessions", () => {
    expect([...engineOf().unverifiedLocalSessions()]).toEqual([]);
    const engine = engineOf({
      localSessions: { unverified: () => new Set(["one"]) },
    });
    expect([...engine.unverifiedLocalSessions()]).toEqual(["one"]);
  });
});

describe("resetLogical", () => {
  it("applies the reset to the active run and aborts its nodes", async () => {
    const engine = engineOf();
    const active = await startRun(engine);
    const controller = new AbortController();
    (active.controllers as Map<string, AbortController>).set("n", controller);
    const retired = viewOf({ id: "retired" });
    await engine.resetLogical("run", async () => retired as never);
    expect(active.view).toBe(retired);
    expect(controller.signal.aborted).toBe(true);
  });

  it("only records the reset of a run this process does not drive", async () => {
    const engine = engineOf();
    const record = vi.fn().mockResolvedValue(scenario.view);
    await engine.resetLogical("other", record);
    expect(record).toHaveBeenCalled();
    expect(engine.isActive("other")).toBe(false);
  });
});
