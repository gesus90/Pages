import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCallBlockedError } from "@/backend/error/AgentPlanCallBlockedError";
import { registerLocalOwnerSettlement } from "@/backend/agents/local/LocalOwnerControl";

import { isCallStart } from "../invocation/AgentPlanCallStart";
import { QueuedPlanRunEngine } from "./QueuedPlanRunEngine";
import {
  notifyRuns,
  queryRunOwnership,
  releaseRunsStartResources,
  settleRunsLocalOwner,
} from "./RunsSocket";

import type { Database } from "@/backend/database/Database";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "../AgentPlanSnapshot";

const mocks = vi.hoisted(() => ({
  runs: {
    prepareSnapshot: vi.fn(),
    insert: vi.fn(),
    find: vi.fn(),
    unfinished: vi.fn(),
    resources: vi.fn(),
  },
  commands: {
    receipt: vi.fn(),
    insert: vi.fn(),
    snapshot: vi.fn(),
    latest: vi.fn(),
  },
  resources: { blockers: vi.fn(), release: vi.fn() },
}));

vi.mock("node:timers/promises", () => ({
  setTimeout: () => Promise.resolve(),
}));
vi.mock("@/backend/agents/local/LocalOwnerControl", () => ({
  registerLocalOwnerSettlement: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agent/AgentPlanRunRepository", () => ({
  AgentPlanRunRepository: class {
    public constructor() {
      return mocks.runs;
    }
  },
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
vi.mock(
  "@/backend/database/repositories/agent/AgentPlanStartResourceRepository",
  () => ({ AgentPlanStartResourceRepository: class {} }),
);
vi.mock("../AgentPlanStartResources", () => ({
  AgentPlanStartResources: class {
    public constructor() {
      return mocks.resources;
    }
  },
}));
vi.mock("../AgentPlanExecutionSnapshot", () => ({
  capturePlanExecution: (run: unknown, snapshot: unknown) => ({
    run,
    snapshot,
  }),
}));
vi.mock("../invocation/AgentPlanCallStart", () => ({ isCallStart: vi.fn() }));
vi.mock("../AgentPlanRunStart", () => ({
  initialPlanRun: (userId: string) => ({ id: "run-1", userId }),
  recoveredPlanRun: (userId: string) => ({ id: "run-2", userId }),
}));
vi.mock("../AgentPlanContinuation", () => ({
  planWritingWorkspaces: () => ["workspace"],
}));
vi.mock("./RunsSocket", () => ({
  notifyRuns: vi.fn(() => Promise.resolve(true)),
  queryRunOwnership: vi.fn(),
  releaseRunsStartResources: vi.fn(),
  settleRunsLocalOwner: vi.fn(),
}));

const transaction = {};
const database = {
  transaction: vi.fn((work: (value: unknown) => Promise<void>) =>
    work(transaction),
  ),
};
const snapshot = {} as unknown as AgentPlanSnapshot;
const RECEIPT = { id: "receipt-1" };

function engineOf(): QueuedPlanRunEngine {
  return new QueuedPlanRunEngine(database as unknown as Database, "/run.sock");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  mocks.commands.receipt.mockReturnValue(RECEIPT);
  mocks.commands.snapshot.mockResolvedValue("file");
  mocks.runs.find.mockResolvedValue({ id: "run-1", planId: "plan-1" });
  mocks.resources.blockers.mockResolvedValue([]);
  mocks.resources.release.mockResolvedValue([]);
  vi.mocked(isCallStart).mockReturnValue(false);
  vi.mocked(releaseRunsStartResources).mockResolvedValue([]);
});

describe("QueuedPlanRunEngine start", () => {
  it("registers the local owner settlement over the socket", async () => {
    engineOf();
    const settle = vi.mocked(registerLocalOwnerSettlement).mock.calls[0]?.[0];
    vi.mocked(settleRunsLocalOwner).mockResolvedValue(true);

    expect(await settle?.("instance-1")).toBe(true);
    expect(settleRunsLocalOwner).toHaveBeenCalledWith(
      "/run.sock",
      "instance-1",
    );
  });

  it("commits the run, the command and the journal in one transaction", async () => {
    const journal = vi.fn();

    const run = await engineOf().start("user-1", snapshot, undefined, journal);

    expect(run).toEqual({ id: "run-1", userId: "user-1", command: RECEIPT });
    expect(mocks.runs.insert).toHaveBeenCalledWith(
      transaction,
      { id: "run-1", userId: "user-1" },
      snapshot,
      ["workspace"],
    );
    expect(mocks.commands.insert).toHaveBeenCalledWith(transaction, RECEIPT);
    expect(journal).toHaveBeenCalledWith(transaction, {
      id: "run-1",
      userId: "user-1",
      command: RECEIPT,
    });
    expect(notifyRuns).toHaveBeenCalledWith("/run.sock");
  });

  it("hands the commit to the recording and works without a journal", async () => {
    const recording = vi.fn((create: (value: unknown) => Promise<void>) =>
      create(transaction),
    );

    await engineOf().start("user-1", snapshot, recording as unknown as never);

    expect(recording).toHaveBeenCalled();
    expect(database.transaction).not.toHaveBeenCalled();
    expect(mocks.commands.insert).toHaveBeenCalled();
  });

  it("starts a recovered run", async () => {
    const run = await engineOf().startRecovered(
      "user-1",
      snapshot,
      {} as unknown as never,
      () => Promise.resolve(),
    );

    expect(run.id).toBe("run-2");
  });

  it("refuses a start after shutdown", async () => {
    const engine = engineOf();
    await engine.shutdown();

    await expect(engine.start("user-1", snapshot)).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    expect(engine.isShuttingDown()).toBe(true);
  });
});

describe("QueuedPlanRunEngine start resources", () => {
  it("lets a call start proceed when nothing blocks it", async () => {
    vi.mocked(isCallStart).mockReturnValue(true);

    await engineOf().start("user-1", snapshot);

    expect(releaseRunsStartResources).not.toHaveBeenCalled();
  });

  it("refuses a call start that other runs block", async () => {
    vi.mocked(isCallStart).mockReturnValue(true);
    mocks.resources.blockers.mockResolvedValue([{ runId: "other" }]);

    await expect(engineOf().start("user-1", snapshot)).rejects.toBeInstanceOf(
      AgentPlanCallBlockedError,
    );
  });

  it("releases the resources of a fresh start through the owner", async () => {
    vi.mocked(releaseRunsStartResources).mockResolvedValue(["warning"]);

    const run = await engineOf().start("user-1", snapshot);

    expect(run).toMatchObject({ startCleanupUnconfirmed: ["warning"] });
  });

  it("releases the resources locally when the owner is unreachable", async () => {
    vi.mocked(releaseRunsStartResources).mockRejectedValue(new Error("socket"));
    mocks.resources.release.mockImplementation(
      async (
        runValue: unknown,
        snapshotValue: unknown,
        scope: (id: string, record: () => Promise<void>) => Promise<void>,
      ) => {
        await scope("run-1", () => Promise.resolve());
        return ["local"];
      },
    );

    const run = await engineOf().start("user-1", snapshot);

    expect(run).toMatchObject({ startCleanupUnconfirmed: ["local"] });
  });

  it("keeps the resources of a resumed run", async () => {
    const engine = engineOf();
    const resumed = {
      id: "run-1",
      origin: { kind: "resume" },
    } as unknown as AgentPlanRun;

    await (
      engine as unknown as {
        enqueueStart: (
          run: AgentPlanRun,
          snapshot: AgentPlanSnapshot,
          terms: object,
        ) => Promise<unknown>;
      }
    ).enqueueStart(resumed, snapshot, {});

    expect(releaseRunsStartResources).not.toHaveBeenCalled();
  });
});

describe("QueuedPlanRunEngine commands", () => {
  it("queues stop, pause and resume with the journal", async () => {
    const journal = vi.fn();
    const engine = engineOf();

    await engine.stop("run-1", journal);
    await engine.pause("run-1");
    await engine.resume("run-1", snapshot, journal);

    expect(
      mocks.commands.receipt.mock.calls.map(([, action]) => action),
    ).toEqual(["stop", "pause", "resume"]);
    expect(mocks.commands.insert).toHaveBeenCalledWith(
      transaction,
      RECEIPT,
      "file",
    );
    expect(journal).toHaveBeenCalledTimes(2);
    expect(mocks.commands.snapshot).toHaveBeenLastCalledWith(
      "plan-1",
      snapshot,
    );
  });

  it("refuses a command for a missing run and after shutdown", async () => {
    const engine = engineOf();
    mocks.runs.find.mockResolvedValue(undefined);

    await expect(engine.stop("run-1")).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
    await engine.shutdown();
    await expect(engine.pause("run-1")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
  });

  it("returns the committed receipt", async () => {
    mocks.commands.latest.mockResolvedValue(RECEIPT);

    expect(await engineOf().commandReceipt("run-1")).toBe(RECEIPT);
  });
});

describe("QueuedPlanRunEngine ownership", () => {
  it("records a logical reset of the same run only", async () => {
    const engine = engineOf();

    await engine.resetLogical("run-1", () =>
      Promise.resolve({ id: "run-1" } as unknown as AgentPlanRun),
    );
    await expect(
      engine.resetLogical("run-1", () =>
        Promise.resolve({ id: "other" } as unknown as AgentPlanRun),
      ),
    ).rejects.toMatchObject({ code: "plan_context_changed" });

    expect(notifyRuns).toHaveBeenCalledTimes(1);
  });

  it("asks the owner whether a run is active and assumes it is when unreachable", async () => {
    const engine = engineOf();
    vi.mocked(queryRunOwnership).mockResolvedValueOnce(false);
    vi.mocked(queryRunOwnership).mockRejectedValueOnce(new Error("socket"));

    expect(await engine.isActive("run-1")).toBe(false);
    expect(await engine.isActive("run-1")).toBe(true);
  });

  it("never adopts runs or knows local sessions", async () => {
    const engine = engineOf();

    expect(await engine.adopt()).toBe(false);
    expect(engine.unverifiedLocalSessions().size).toBe(0);
  });
});

describe("QueuedPlanRunEngine stopProject", () => {
  beforeEach(() => {
    mocks.runs.unfinished.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    mocks.runs.resources.mockImplementation((id: string) =>
      Promise.resolve({ projectId: id === "a" ? "project-1" : "project-2" }),
    );
  });

  it("stops the runs of the project and waits until they are closed", async () => {
    mocks.runs.find
      .mockResolvedValueOnce({ id: "a", planId: "p" })
      .mockResolvedValueOnce({ id: "a", status: "running" })
      .mockResolvedValueOnce({ id: "a", status: "stopped" });

    expect(await engineOf().stopProject("project-1")).toBe(true);
    expect(mocks.commands.receipt).toHaveBeenCalledWith("a", "stop");
    expect(mocks.commands.receipt).toHaveBeenCalledTimes(1);
  });

  it("treats a vanished run as closed", async () => {
    mocks.runs.find
      .mockResolvedValueOnce({ id: "a", planId: "p" })
      .mockResolvedValueOnce(undefined);

    expect(await engineOf().stopProject("project-1")).toBe(true);
  });

  it("reports false when the runs stay active past the deadline", async () => {
    mocks.runs.find.mockResolvedValue({
      id: "a",
      planId: "p",
      status: "running",
    });
    const times = [0, 0, 30_000];
    vi.spyOn(Date, "now").mockImplementation(() => times.shift() ?? 30_000);

    expect(await engineOf().stopProject("project-1")).toBe(false);
  });
});
