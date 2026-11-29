import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { AGENT_SWARM_OPERATIONS } from "@/definition/AgentPlanSwarmOperations";
import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import { settleManagedLocalOwner } from "@/backend/agents/local/LocalOwnerControl";
import { recordServiceProgress } from "@/backend/runtime/ServiceWorkHealth";

import { answerSwarmCall } from "../swarm/SwarmRegistry";
import { PlanRunCommandWorker } from "./PlanRunCommandWorker";

import type { Database } from "@/backend/database/Database";
import type { AgentPlanRunEngine } from "../AgentPlanRunEngine";
import type { AgentPlanRemoteExecution } from "../AgentPlanRemoteExecution";

const mocks = vi.hoisted(() => ({
  commands: {
    hasAccepted: vi.fn(),
    pending: vi.fn(),
    failed: vi.fn(),
    readSnapshot: vi.fn(),
    latest: vi.fn(),
    delivered: vi.fn(),
    applied: vi.fn(),
  },
  runs: { find: vi.fn(), update: vi.fn() },
  socket: { listen: vi.fn(), close: vi.fn(), constructed: [] as unknown[][] },
}));

vi.mock("node:timers/promises", () => ({
  setTimeout: () => Promise.resolve(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  settleManagedLocalOwner: vi.fn(),
}));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<void>) =>
    work(),
}));
vi.mock(
  "@/backend/database/repositories/agent/PlanRunCommandRepository",
  () => ({
    PlanRunCommandRepository: class {
      public constructor() {
        return mocks.commands;
      }
    },
  }),
);
vi.mock("@/backend/database/repositories/agent/AgentPlanRunRepository", () => ({
  AgentPlanRunRepository: class {
    public constructor() {
      return mocks.runs;
    }
  },
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
  withLogContext: (context: unknown, work: () => void) => work(),
}));
vi.mock("@/backend/runtime/ServiceWorkHealth", () => ({
  recordServiceProgress: vi.fn(),
}));
vi.mock("@/definition/AgentPlanLoopResults", () => ({
  allPlanRunResults: vi.fn(),
}));
vi.mock("../swarm/SwarmRegistry", () => ({ answerSwarmCall: vi.fn() }));
vi.mock("../AgentPlanStartFailure", () => ({
  failedPlanStart: (run: object, code: string) => ({
    ...run,
    status: "failed",
    code,
  }),
}));
vi.mock("./RunsSocket", () => ({
  RunsSocket: class {
    public listen = mocks.socket.listen;
    public close = mocks.socket.close;

    public constructor(...args: unknown[]) {
      mocks.socket.constructed.push(args);
    }
  },
}));

const transaction = {};
const database = {
  transaction: vi.fn((work: (value: unknown) => Promise<void>) =>
    work(transaction),
  ),
};
const engine = {
  reconcileRetiredRuns: vi.fn(),
  activateScheduling: vi.fn(),
  prepareStartResources: vi.fn(),
  isActive: vi.fn(),
  adopt: vi.fn(),
  stop: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
};
const remote = { stop: vi.fn(), pause: vi.fn() };

function workerOf(): PlanRunCommandWorker {
  mocks.socket.constructed.length = 0;
  return new PlanRunCommandWorker(
    database as unknown as Database,
    engine as unknown as AgentPlanRunEngine,
    remote as unknown as AgentPlanRemoteExecution,
    "/engine.sock",
  );
}

function commandOf(action: string, status = "accepted"): unknown {
  return {
    receipt: { id: "receipt-1", runId: "run-1", action, status },
    snapshotFile: "file",
  };
}

function handlerOf(): (input: unknown) => Promise<unknown> {
  return mocks.socket.constructed[0]?.[2] as (
    input: unknown,
  ) => Promise<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  for (const group of [engine, remote, mocks.commands, mocks.runs])
    for (const mock of Object.values(group)) mock.mockReset();
  mocks.commands.hasAccepted.mockResolvedValue(false);
  mocks.commands.pending.mockResolvedValue([]);
  mocks.commands.readSnapshot.mockResolvedValue("snapshot");
  mocks.commands.applied.mockResolvedValue(undefined);
  mocks.runs.find.mockResolvedValue({ id: "run-1", status: "running" });
  vi.mocked(allPlanRunResults).mockReturnValue([]);
  engine.isActive.mockReturnValue(true);
  engine.adopt.mockResolvedValue(true);
});

describe("PlanRunCommandWorker lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  it("consumes the inbox, listens and schedules polling", async () => {
    vi.useFakeTimers();
    const worker = workerOf();
    const wake = mocks.socket.constructed[0]?.[1] as () => void;

    await worker.start();
    await vi.advanceTimersByTimeAsync(500);
    wake();

    expect(mocks.socket.listen).toHaveBeenCalled();
    expect(engine.activateScheduling).toHaveBeenCalled();
    await worker.stop();
    expect(mocks.socket.close).toHaveBeenCalled();
  });

  it("repeats consumption while accepted commands remain", async () => {
    mocks.commands.hasAccepted
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const worker = workerOf();

    await worker.start();

    expect(
      engine.reconcileRetiredRuns.mock.calls.length,
    ).toBeGreaterThanOrEqual(2);
    await worker.stop();
  });

  it("stops repeating once the worker closes", async () => {
    const worker = workerOf();
    mocks.commands.hasAccepted.mockImplementation(() => {
      void worker.stop();
      return Promise.resolve(true);
    });

    await worker.start();

    expect(mocks.socket.listen).toHaveBeenCalled();
  });

  it("stops without having started", async () => {
    await workerOf().stop();

    expect(mocks.socket.close).toHaveBeenCalled();
  });

  it("logs a failing poll and polls again after it", async () => {
    engine.reconcileRetiredRuns.mockRejectedValueOnce(new Error("db"));
    const worker = workerOf();
    const wake = mocks.socket.constructed[0]?.[1] as () => void;

    wake();
    wake();
    await vi.waitFor(() => expect(logCaughtError).toHaveBeenCalled());
    wake();
    await vi.waitFor(() =>
      expect(engine.activateScheduling).toHaveBeenCalled(),
    );
    await worker.stop();
  });

  it("does not poll after closing and skips activation when closed meanwhile", async () => {
    const worker = workerOf();
    const wake = mocks.socket.constructed[0]?.[1] as () => void;
    engine.reconcileRetiredRuns.mockImplementationOnce(() => {
      void worker.stop();
      return Promise.resolve();
    });

    wake();
    await vi.waitFor(() => expect(mocks.socket.close).toHaveBeenCalled());
    await worker.stop();
    wake();

    expect(engine.activateScheduling).not.toHaveBeenCalled();
    expect(engine.reconcileRetiredRuns).toHaveBeenCalledTimes(1);
  });
});

describe("PlanRunCommandWorker control socket", () => {
  const start = {
    version: 1,
    operation: "start_resources",
    start: { id: "r", userId: "u", planId: "p" },
    resourceKeys: ["k"],
  };

  it("settles a local owner and logs a failure", async () => {
    workerOf();
    vi.mocked(settleManagedLocalOwner).mockResolvedValueOnce(true);
    vi.mocked(settleManagedLocalOwner).mockRejectedValueOnce(new Error("x"));
    const input = { version: 1, operation: "local_owner", instanceId: "i" };

    expect(await handlerOf()(input)).toBe(true);
    await expect(handlerOf()(input)).rejects.toThrow("x");
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("prepares start resources", async () => {
    workerOf();
    engine.prepareStartResources.mockResolvedValue(["w"]);

    expect(await handlerOf()(start)).toEqual(["w"]);
    expect(engine.prepareStartResources).toHaveBeenCalledWith(start.start, [
      "k",
    ]);
  });

  it("answers swarm calls", async () => {
    workerOf();
    vi.mocked(answerSwarmCall).mockResolvedValue({ result: 1 });

    expect(
      await handlerOf()({
        version: 1,
        operation: "swarm",
        runId: "r",
        stepId: "s",
        swarmOperation: AGENT_SWARM_OPERATIONS[0],
        parameters: {},
      }),
    ).toEqual({ result: 1 });
  });

  it("answers ownership queries and rejects unknown requests", async () => {
    workerOf();
    engine.isActive.mockReturnValue(false);

    expect(
      await handlerOf()({ version: 1, operation: "ownership", runId: "r" }),
    ).toEqual({ active: false });
    expect(() => handlerOf()({ operation: "unknown" })).toThrow();
  });
});

describe("PlanRunCommandWorker consume", () => {
  async function consumeOnce(worker: PlanRunCommandWorker): Promise<void> {
    await (worker as unknown as { consume: () => Promise<void> }).consume();
  }

  it("applies every pending command and records progress", async () => {
    mocks.commands.pending.mockResolvedValue([commandOf("start", "applied")]);

    await consumeOnce(workerOf());

    expect(mocks.commands.delivered).toHaveBeenCalledWith("receipt-1");
    expect(recordServiceProgress).toHaveBeenCalledWith("runs.commands");
  });

  it("logs a failing command and continues", async () => {
    mocks.commands.pending.mockResolvedValue([commandOf("start", "applied")]);
    mocks.commands.delivered.mockRejectedValueOnce(new Error("db"));

    await consumeOnce(workerOf());

    expect(logCaughtError).toHaveBeenCalled();
  });

  it("returns early once closing", async () => {
    const worker = workerOf();
    mocks.commands.pending.mockResolvedValue([commandOf("stop")]);
    await worker.stop();

    await consumeOnce(worker);

    expect(mocks.commands.delivered).not.toHaveBeenCalled();
  });
});

async function applyOnce(action: string, status = "accepted"): Promise<void> {
  mocks.commands.pending.mockResolvedValue([commandOf(action, status)]);
  await (workerOf() as unknown as { consume: () => Promise<void> }).consume();
}

describe("PlanRunCommandWorker apply", () => {
  it("fails a command of a missing run", async () => {
    mocks.runs.find.mockResolvedValue(undefined);

    await applyOnce("stop");

    expect(mocks.commands.failed).toHaveBeenCalledWith(
      "receipt-1",
      "plan_run_unavailable",
    );
  });

  it("rejects a command whose snapshot cannot be read", async () => {
    mocks.commands.readSnapshot.mockRejectedValue(new Error("file"));

    await applyOnce("stop");

    expect(mocks.commands.failed).toHaveBeenCalledWith(
      "receipt-1",
      "plan_run_unreadable",
    );
  });

  it("applies stop and pause and delivers them to the remote side", async () => {
    mocks.runs.find.mockResolvedValue({ id: "run-1", status: "paused" });

    await applyOnce("stop");
    await applyOnce("pause");

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.pause).toHaveBeenCalled();
    expect(remote.stop).toHaveBeenCalled();
    expect(remote.pause).toHaveBeenCalled();
  });

  it("does not pause the remote side of a run that is not pausing", async () => {
    mocks.runs.find.mockResolvedValue({ id: "run-1", status: "running" });

    await applyOnce("pause");

    expect(remote.pause).not.toHaveBeenCalled();
    expect(mocks.commands.delivered).toHaveBeenCalled();
  });

  it("applies resume with its snapshot and journals through the repository", async () => {
    engine.resume.mockImplementation(
      async (
        idValue: string,
        snapshotValue: unknown,
        journal: (value: unknown, run: unknown) => Promise<void>,
      ) => journal(transaction, {}),
    );

    await applyOnce("resume");

    expect(engine.resume).toHaveBeenCalledWith(
      "run-1",
      "snapshot",
      expect.any(Function),
    );
    expect(mocks.commands.applied).toHaveBeenCalledWith(
      transaction,
      "receipt-1",
    );
  });

  it("adopts an active run without an owner before applying its start", async () => {
    engine.isActive.mockReturnValue(false);

    await applyOnce("start");

    expect(engine.adopt).toHaveBeenCalled();
    expect(mocks.commands.applied).toHaveBeenCalledWith(
      transaction,
      "receipt-1",
    );
  });

  it("applies the start of a run its engine owns or that is finished", async () => {
    await applyOnce("start");
    mocks.runs.find.mockResolvedValue({ id: "run-1", status: "completed" });
    await applyOnce("start");

    expect(engine.adopt).not.toHaveBeenCalled();
    expect(mocks.commands.applied).toHaveBeenCalledTimes(2);
  });
});

describe("PlanRunCommandWorker apply failures", () => {
  it("rethrows an unexpected failure", async () => {
    engine.stop.mockRejectedValue(new Error("boom"));

    await applyOnce("stop");

    expect(logCaughtError).toHaveBeenCalledWith(
      "PlanRunCommandWorker",
      expect.objectContaining({ message: "boom" }),
    );
    expect(mocks.commands.failed).not.toHaveBeenCalled();
  });

  it("rejects a command refused by the engine unless it was applied meanwhile", async () => {
    engine.stop.mockRejectedValueOnce(new AgentError("plan_access_denied"));
    mocks.commands.latest.mockResolvedValueOnce({
      id: "other",
      status: "applied",
    });
    await applyOnce("stop");
    engine.stop.mockRejectedValueOnce(
      new AgentPlanRecoveryError("checkpoint_invalid"),
    );
    mocks.commands.latest.mockResolvedValueOnce({
      id: "receipt-1",
      status: "applied",
    });
    await applyOnce("stop");

    expect(mocks.commands.failed).toHaveBeenCalledTimes(1);
    expect(mocks.commands.failed).toHaveBeenCalledWith(
      "receipt-1",
      "plan_access_denied",
    );
    expect(mocks.commands.delivered).not.toHaveBeenCalled();
  });
});

describe("PlanRunCommandWorker start without owner", () => {
  it("rejects the start when no process can adopt the run", async () => {
    engine.isActive.mockReturnValue(false);
    engine.adopt.mockResolvedValue(false);
    mocks.commands.latest.mockResolvedValue(null);
    mocks.commands.pending.mockResolvedValue([commandOf("start")]);

    await (workerOf() as unknown as { consume: () => Promise<void> }).consume();

    expect(mocks.runs.update).toHaveBeenCalledWith(
      expect.objectContaining({ code: "plan_run_unavailable" }),
      undefined,
      undefined,
      expect.any(Function),
    );
  });

  it("delivers to the run read before when it vanished after the transition", async () => {
    mocks.runs.find
      .mockResolvedValueOnce({ id: "run-1", status: "running" })
      .mockResolvedValueOnce(undefined);

    await applyOnce("stop");

    expect(remote.stop).toHaveBeenCalledWith({
      id: "run-1",
      status: "running",
    });
  });
});

describe("PlanRunCommandWorker start rejection", () => {
  async function rejectStart(error: Error, isOwned = false): Promise<void> {
    engine.adopt.mockRejectedValue(error);
    engine.isActive.mockReturnValueOnce(false).mockReturnValue(isOwned);
    mocks.commands.pending.mockResolvedValue([commandOf("start")]);
    mocks.commands.latest.mockResolvedValue(null);
    await (workerOf() as unknown as { consume: () => Promise<void> }).consume();
  }

  it("fails an unstarted run and logs the reason", async () => {
    mocks.runs.update.mockImplementation(
      async (
        runValue: unknown,
        firstValue: unknown,
        secondValue: unknown,
        record: (value: unknown) => Promise<void>,
      ) => record(transaction),
    );

    await rejectStart(new AgentError("plan_access_denied"));

    expect(mocks.runs.update).toHaveBeenCalled();
    expect(mocks.commands.failed).toHaveBeenCalledWith(
      "receipt-1",
      "plan_access_denied",
      transaction,
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "agent.run.completed" }),
    );
  });

  it("keeps a start whose execution is owned", async () => {
    mocks.runs.find.mockResolvedValue({ id: "run-1", status: "running" });

    await rejectStart(new AgentError("plan_access_denied"), true);

    expect(mocks.runs.update).not.toHaveBeenCalled();
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("keeps a start with a running step", async () => {
    vi.mocked(allPlanRunResults).mockReturnValue([
      { status: "running" },
    ] as unknown as never);

    await rejectStart(new AgentError("plan_access_denied"));

    expect(mocks.runs.update).not.toHaveBeenCalled();
  });

  it("closes a start of an already finished run through the failed receipt", async () => {
    mocks.runs.find.mockResolvedValue({ id: "run-1", status: "completed" });
    engine.stop.mockRejectedValue(new AgentError("plan_access_denied"));
    mocks.commands.pending.mockResolvedValue([commandOf("stop")]);
    mocks.commands.latest.mockResolvedValue(null);

    await (workerOf() as unknown as { consume: () => Promise<void> }).consume();

    expect(mocks.commands.failed).toHaveBeenCalledWith(
      "receipt-1",
      "plan_access_denied",
    );
  });

  it("logs a recovery code that is no agent error as it is", async () => {
    mocks.runs.update.mockResolvedValue(undefined);

    await rejectStart(new AgentPlanRecoveryError("checkpoint_invalid"));

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("(checkpoint_invalid)") as string,
      }),
    );
  });

  it("logs a code that is no agent error as it is", async () => {
    mocks.runs.update.mockResolvedValue(undefined);
    mocks.commands.readSnapshot.mockRejectedValue(new Error("file"));
    mocks.commands.pending.mockResolvedValue([commandOf("start")]);
    engine.isActive.mockReturnValue(false);

    await (workerOf() as unknown as { consume: () => Promise<void> }).consume();

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("plan_run_unreadable") as string,
      }),
    );
  });
});
