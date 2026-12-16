import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";
import { runOf } from "@/backend/service/agents/recovery/AgentPlanRecoveryTestFixture";

import { AgentPlanForcedLockReleaseRepository } from "./AgentPlanForcedLockReleaseRepository";
import { returnHandedOverPlanLocks } from "./AgentPlanHandoverLocks";

import type {
  Database,
  DatabaseTransaction,
  DatabaseValue,
} from "@/backend/database/Database";
import type { ForcedReleaseWrite } from "./AgentPlanForcedLockReleaseRepository";

const activity = vi.hoisted(() => ({ insertRecord: vi.fn(async () => {}) }));

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("./AgentPlanHandoverLocks", () => ({
  returnHandedOverPlanLocks: vi.fn(async () => {}),
}));
vi.mock("../AdministrationActivityRepository", () => ({
  AdministrationActivityRepository: class {
    public insertRecord = activity.insertRecord;
  },
}));

type Rows = readonly (readonly DatabaseValue[])[];

interface Tables {
  readonly run?: Rows;
  readonly held?: Rows;
  readonly deleted?: (resource: string) => Rows;
}

interface Fixture {
  readonly repository: AgentPlanForcedLockReleaseRepository;
  readonly execute: ReturnType<typeof vi.fn<DatabaseTransaction["execute"]>>;
  readonly commit: (() => Promise<void>)[];
}

const RUN = runOf();

function rowsFor(
  statement: string,
  parameters: Record<string, unknown> | undefined,
  tables: Tables,
): Rows {
  if (statement.includes("view_json"))
    return tables.run ?? [[JSON.stringify(RUN)]];
  if (statement.includes("DELETE"))
    return (tables.deleted ?? ((resource) => [[resource]]))(
      String(parameters?.workspace_id),
    );
  if (statement.includes("FOR UPDATE")) return tables.held ?? [["ws"]];
  return [];
}

function fixture(tables: Tables = {}, hasCommitHook = true): Fixture {
  const commit: (() => Promise<void>)[] = [];
  const execute = vi.fn<DatabaseTransaction["execute"]>(async () => {});
  const transaction: DatabaseTransaction = {
    query: async (statement, parameters) =>
      rowsFor(statement, parameters, tables).map((row) => [...row]),
    execute,
    ...(hasCommitHook
      ? {
          onCommit: (task: () => Promise<void>) => {
            commit.push(task);
          },
        }
      : {}),
  };
  const database: Pick<Database, "query" | "transaction"> = {
    query: async () => [],
    transaction: async <Result>(
      work: (connection: DatabaseTransaction) => Promise<Result>,
    ) => work(transaction),
  };
  return {
    repository: new AgentPlanForcedLockReleaseRepository(database),
    execute,
    commit,
  };
}

function writeOf(
  overrides: Partial<ForcedReleaseWrite> = {},
): ForcedReleaseWrite {
  return {
    run: RUN,
    resources: ["ws"],
    workspaceId: "ws",
    record: {
      actorId: "admin",
      source: "ui",
      logMessage: "forced",
      entry: {
        planId: "plan",
        runId: "run",
        workspaceId: "ws",
        resources: ["ws"],
        reason: "stale",
        isUnverifiedEndConfirmed: false,
        storedCloseouts: [],
        runnerFacts: [],
      },
    },
    verify: async () => {},
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("reads", () => {
  it("names the reservations of a run with their time", async () => {
    const query = vi.fn<Database["query"]>(async () => [
      ["ws", "2026-01-01T00:00:00.000Z"],
    ]);
    const repository = new AgentPlanForcedLockReleaseRepository({
      query,
      transaction: vi.fn(),
    });
    expect(await repository.holdings("run")).toEqual([
      { resource: "ws", acquiredAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(query.mock.calls[0]?.[1]).toEqual({ run_id: "run" });
  });

  it("maps every open obligation of the run and its workspace", async () => {
    const query = vi.fn<Database["query"]>(async (statement) => {
      if (statement.includes("acp_resource_leases"))
        return [
          [null, "lease"],
          ["step", "other"],
        ];
      if (statement.includes("agent_local_session_owners"))
        return [["step", "attempt", "owner"]];
      if (statement.includes("agent_workspace_cleanup"))
        return [["run", "blocked"]];
      if (statement.includes("plan_run_api_cleanup"))
        return [["step", "attempt"]];
      return [["stop"]];
    });
    const repository = new AgentPlanForcedLockReleaseRepository({
      query,
      transaction: vi.fn(),
    });
    expect(
      await repository.obstacles({ runId: "run", workspaceId: "ws" }),
    ).toEqual({
      leases: [
        { stepId: null, instanceId: "lease" },
        { stepId: "step", instanceId: "other" },
      ],
      owners: [{ stepId: "step", attemptId: "attempt", instanceId: "owner" }],
      cleanups: [{ runId: "run", blocker: "blocked" }],
      apiCleanups: [{ stepId: "step", attemptId: "attempt" }],
      commands: [{ action: "stop" }],
    });
  });
});

describe("release", () => {
  it("deletes the named reservations with audit, log and journal", async () => {
    const { repository, execute, commit } = fixture({
      held: [["b"], ["a"]],
      deleted: (resource) => (resource === "a" ? [["a"]] : []),
    });
    const journal = vi.fn(async () => {});
    const verify = vi.fn(async () => {});
    const released = await repository.release(
      writeOf({ resources: ["a", "b"], journal, verify }),
    );
    expect(released).toEqual(["a"]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(returnHandedOverPlanLocks).toHaveBeenCalledWith(
      expect.anything(),
      "run",
    );
    expect(activity.insertRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "admin",
        operation: "plans.workspace_locks.force_release",
        targetId: "run",
      }),
    );
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
      run_id: "run",
      message: "forced",
    });
    expect(journal).toHaveBeenCalledWith(expect.anything(), ["a"]);
    expect(logEvent).not.toHaveBeenCalled();
    await commit[0]?.();
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { runId: "run", source: "ui", count: 1 },
      }),
    );
  });

  it("releases without journal and commit hook", async () => {
    const { repository } = fixture({}, false);
    expect(await repository.release(writeOf())).toEqual(["ws"]);
  });

  it.each<readonly [string, Tables]>([
    ["preview_changed", { run: [] }],
    ["run_active", { run: [[JSON.stringify(runOf({ status: "running" }))]] }],
    [
      "preview_changed",
      { run: [[JSON.stringify(runOf({ planName: "Renamed" }))]] },
    ],
    ["preview_changed", { held: [["ws"], ["other"]] }],
  ])("refuses with %s and deletes nothing", async (code, tables) => {
    const { repository, execute } = fixture(tables);
    await expect(repository.release(writeOf())).rejects.toMatchObject({
      name: "AgentPlanForcedReleaseError",
      refusal: { code },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(activity.insertRecord).not.toHaveBeenCalled();
  });

  it("keeps everything when the check inside the transaction refuses", async () => {
    const { repository } = fixture();
    await expect(
      repository.release(
        writeOf({
          verify: async () => {
            throw new Error("refused");
          },
        }),
      ),
    ).rejects.toThrow("refused");
    expect(returnHandedOverPlanLocks).not.toHaveBeenCalled();
    expect(activity.insertRecord).not.toHaveBeenCalled();
  });
});
