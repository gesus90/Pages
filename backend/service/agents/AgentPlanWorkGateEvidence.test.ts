import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanWorkGate } from "./AgentPlanWorkGate";

import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

const writeParse = vi.hoisted(() => vi.fn());
const writeSafeParse = vi.hoisted(() => vi.fn());
const repo = vi.hoisted(() => ({
  basis: vi.fn(),
  find: vi.fn(),
  insert: vi.fn(),
}));
const planWorkContext = vi.hoisted(() => vi.fn());
const planWorkStep = vi.hoisted(() => vi.fn());
const planWorkIssues = vi.hoisted(() => vi.fn());
const readPlanStepTickets = vi.hoisted(() => vi.fn());
const tasks = vi.hoisted(() => ({
  actionPermissions: vi.fn(),
  getById: vi.fn(),
  getByKey: vi.fn(),
  findChecklistItems: vi.fn(),
  findAllStatuses: vi.fn(),
}));
const projects = vi.hoisted(() => ({ canWriteProject: vi.fn() }));
const isAcpProvider = vi.hoisted(() => vi.fn());
const agentRunOptionsFor = vi.hoisted(() => vi.fn());

vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: (text: string) => `digest:${text}`,
}));
vi.mock("@/backend/agents/AgentPlanWorkInput", () => ({
  planWorkWriteSchema: { safeParse: writeSafeParse, parse: writeParse },
}));
vi.mock(
  "@/backend/database/repositories/agent/AgentPlanWorkRepository",
  () => ({
    AgentPlanWorkRepository: class {
      public readonly basis = repo.basis;
      public readonly find = repo.find;
      public readonly insert = repo.insert;
    },
  }),
);
vi.mock("@/backend/agents/AgentPlanStepTickets", () => ({
  readPlanStepTickets,
}));
vi.mock("@/backend/service/task/TicketChecklist", () => ({
  materializeTicketChecklist: (...args: [string, object[]]) => ({
    items: args[1],
    contentHash: "content",
    requirementsHash: "req",
  }),
}));
vi.mock("@/definition/AgentConfiguration", () => ({
  isAcpProvider,
  agentRunOptionsFor,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentTaskAccess", () => ({
  createAgentTaskContext: () => ({ tasks, projects }),
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: (transaction: unknown) => transaction,
}));
vi.mock("./AgentPlanWorkContext", () => ({ planWorkContext, planWorkStep }));
vi.mock("./AgentPlanWorkEvaluation", () => ({
  planWorkIssues,
  planWorkScopeHash: () => "scope-hash",
}));

const SESSION = { id: "x" } as unknown as AgentPlanSessionRecord;
const actor = { id: "u", isActive: true };
const transaction = { tx: true };

function identityOf(
  reach = "write",
  run: object | null = { runId: "run", stepId: "s", reach },
): AgentIdentity {
  return { userId: "u", run } as unknown as AgentIdentity;
}

function contextOf(extra: object = {}): object {
  return {
    run: { id: "run", userId: "u", planId: "plan", origin: undefined },
    result: { status: "running" },
    key: { attemptId: "attempt", runId: "run" },
    projectId: "project",
    ticketIds: ["t1"],
    step: { id: "s", completionGate: { requiredChecks: ["check"] } },
    ...extra,
  };
}

function ticketOf(extra: object = {}): object {
  return {
    id: "t1",
    key: "T-1",
    projectId: "project",
    archivedAt: null,
    statusKey: "review",
    title: "Title",
    description: "",
    ...extra,
  };
}

const database = {
  transaction: vi.fn((work: (tx: object) => unknown) => work(transaction)),
  readTransaction: vi.fn((work: (tx: object) => unknown) => work(transaction)),
};
const users = { getById: vi.fn() };
const gate = new AgentPlanWorkGate(database as never, users);

function snapshotOf(extra: object = {}): AgentPlanSnapshot {
  return {
    steps: [
      {
        step: { id: "s", completion: "todos" },
        provider: "claude",
        template: { run: { access: "write" } },
      },
    ],
    plan: { projectId: "project" },
    ...extra,
  } as unknown as AgentPlanSnapshot;
}

beforeEach(() => {
  for (const mock of [
    writeParse,
    writeSafeParse,
    ...Object.values(repo),
    planWorkContext,
    planWorkStep,
    planWorkIssues,
    readPlanStepTickets,
    ...Object.values(tasks),
    projects.canWriteProject,
    isAcpProvider,
    agentRunOptionsFor,
    users.getById,
    database.transaction,
    database.readTransaction,
  ])
    mock.mockReset();
  database.transaction.mockImplementation((work) => work(transaction));
  database.readTransaction.mockImplementation((work) => work(transaction));
  users.getById.mockResolvedValue(actor);
  repo.basis.mockResolvedValue({
    run: { userId: "u", stopRequested: false },
    snapshot: {},
  });
  repo.find.mockResolvedValue(null);
  planWorkContext.mockReturnValue(contextOf());
  planWorkStep.mockReturnValue({
    id: "s",
    completion: "todos",
    completionGate: { requiredChecks: ["check"] },
  });
  planWorkIssues.mockReturnValue([]);
  readPlanStepTickets.mockReturnValue({ s: ["t1"] });
  tasks.actionPermissions.mockResolvedValue({ canWrite: true });
  tasks.getById.mockResolvedValue(ticketOf());
  tasks.getByKey.mockResolvedValue(ticketOf());
  tasks.findChecklistItems.mockResolvedValue([{ id: "i1", text: "Item" }]);
  tasks.findAllStatuses.mockResolvedValue([
    { id: "done", key: "x", isDone: true },
    { id: "review", key: "review", isDone: false },
    { id: "open", key: "open", isDone: false },
  ]);
  projects.canWriteProject.mockResolvedValue(true);
  isAcpProvider.mockReturnValue(true);
  agentRunOptionsFor.mockReturnValue({ access: "write" });
  writeSafeParse.mockImplementation((input: object) => ({
    success: true,
    data: input,
  }));
  writeParse.mockImplementation((input: object) => input);
});

describe("preflight", () => {
  const preflight = (snapshot = snapshotOf()): Promise<void> =>
    gate.preflight("u", snapshot, "s");

  it("skips a step without a completion gate", async () => {
    planWorkStep.mockReturnValue(undefined);
    await expect(preflight()).resolves.toBeUndefined();
    planWorkStep.mockReturnValue({ completionGate: undefined });
    await expect(preflight()).resolves.toBeUndefined();
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("accepts a writable step with bound tickets", async () => {
    await expect(preflight()).resolves.toBeUndefined();
  });

  it("accepts a ticket list that the plan does not name for another step", async () => {
    readPlanStepTickets.mockReturnValue({ s: ["t1"], other: [] });
    await expect(preflight()).resolves.toBeUndefined();
  });

  it("refuses a step that does not complete by todos or has no tickets", async () => {
    const noTodos = snapshotOf({
      steps: [{ step: { id: "s", completion: "text" } }],
    });
    await expect(preflight(noTodos)).rejects.toMatchObject({
      code: "plan_work_gate_unavailable",
    });
    readPlanStepTickets.mockReturnValue({});
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_work_gate_unavailable",
    });
  });

  it("falls back to the plan step of a remote node", async () => {
    const remote = snapshotOf({ steps: [] });
    planWorkStep.mockReturnValue({
      completion: "todos",
      completionGate: {},
      configuration: { provider: "claude", template: { run: undefined } },
    });
    await expect(preflight(remote)).resolves.toBeUndefined();
    planWorkStep.mockReturnValue(undefined);
    readPlanStepTickets.mockReturnValue({ s: ["t1"] });
    await expect(preflight(remote)).resolves.toBeUndefined();
  });

  it("refuses a missing provider, a foreign provider and a read-only run", async () => {
    planWorkStep.mockReturnValue({
      completion: "todos",
      completionGate: {},
    });
    const none = snapshotOf({ steps: [] });
    await expect(preflight(none)).rejects.toMatchObject({
      code: "plan_work_gate_unavailable",
    });
    isAcpProvider.mockReturnValue(false);
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_work_gate_unavailable",
    });
    isAcpProvider.mockReturnValue(true);
    agentRunOptionsFor.mockReturnValue({ access: "read_only" });
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_work_gate_unavailable",
    });
  });

  it("refuses without write rights and for foreign or archived tickets", async () => {
    tasks.actionPermissions.mockResolvedValueOnce({ canWrite: false });
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_work_gate_write_required",
    });
    projects.canWriteProject.mockResolvedValueOnce(false);
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_work_gate_write_required",
    });
    tasks.getById.mockResolvedValueOnce(ticketOf({ projectId: "other" }));
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_binding_invalid",
    });
    tasks.getById.mockResolvedValueOnce(ticketOf({ archivedAt: "then" }));
    await expect(preflight()).rejects.toMatchObject({
      code: "plan_binding_invalid",
    });
  });
});

describe("verify", () => {
  it("returns the views that are in review without issues", async () => {
    await expect(gate.verify("run", "s", "u")).resolves.toHaveLength(1);
  });

  it("refuses an unavailable run", async () => {
    repo.basis.mockResolvedValueOnce(null);
    await expect(gate.verify("run", "s", "u")).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
    repo.basis.mockResolvedValueOnce({ run: { userId: "x" } });
    await expect(gate.verify("run", "s", "u")).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("fails without tickets, with issues and outside review", async () => {
    planWorkContext.mockReturnValueOnce(contextOf({ ticketIds: [] }));
    await expect(gate.verify("run", "s", "u")).rejects.toMatchObject({
      code: "plan_work_gate_failed",
    });
    planWorkIssues.mockReturnValueOnce(["open"]);
    await expect(gate.verify("run", "s", "u")).rejects.toMatchObject({
      code: "plan_work_gate_failed",
    });
    tasks.getById.mockResolvedValueOnce(ticketOf({ statusKey: "open" }));
    await expect(gate.verify("run", "s", "u")).rejects.toMatchObject({
      code: "plan_work_gate_failed",
    });
  });
});

describe("settle", () => {
  it("returns a result that did not succeed unchanged", async () => {
    const result = { status: "failed" } as const;
    await expect(gate.settle("run", "s", result, "u")).resolves.toBe(result);
  });

  it("accepts a succeeded step with its session record", async () => {
    repo.find.mockResolvedValue({
      note: "done",
      scope: [
        { itemId: "i1", relevant: true },
        { itemId: "i2", relevant: false },
      ],
    });
    tasks.findChecklistItems.mockResolvedValue([
      { id: "i1", text: "One" },
      { id: "i2", text: "Two" },
    ]);
    const result = (await gate.settle(
      "run",
      "s",
      { status: "succeeded", session: SESSION },
      "u",
    )) as unknown as {
      session: {
        contract: {
          todos: object[];
          completionGate: { requiredChecks: string[] };
        };
        acceptance: { verdict: string; summary: string };
      };
    };
    expect(result.session.contract.todos).toEqual([
      expect.objectContaining({ id: "T1", text: "One" }),
    ]);
    expect(result.session.contract.completionGate.requiredChecks).toEqual([
      "check",
    ]);
    expect(result.session.acceptance).toMatchObject({
      verdict: "accepted",
      summary: "done",
    });
  });

  it("accepts a succeeded step without a session or a record", async () => {
    await expect(
      gate.settle("run", "s", { status: "succeeded" }, "u"),
    ).resolves.toEqual({ status: "succeeded" });
    const result = (await gate.settle(
      "run",
      "s",
      { status: "succeeded", session: SESSION },
      "u",
    )) as unknown as { session: { acceptance: { summary: string } } };
    expect(result.session.acceptance.summary).toBe("");
  });

  it("fails a step whose evidence is missing, with the code of the failure", async () => {
    repo.basis.mockResolvedValueOnce(null);
    await expect(
      gate.settle("run", "s", { status: "succeeded" }, "u"),
    ).resolves.toEqual({ status: "failed", error: "plan_run_unavailable" });
    users.getById.mockRejectedValueOnce(new Error("db"));
    const failed = (await gate.settle(
      "run",
      "s",
      { status: "succeeded", session: SESSION },
      "u",
    )) as unknown as {
      error: string;
      session: { resultCode: number; acceptance: { issues: string[] } };
    };
    expect(failed.error).toBe("plan_work_gate_failed");
    expect(failed.session).toMatchObject({
      resultCode: -1,
      acceptance: { issues: ["plan_work_gate_failed"] },
    });
  });
});

describe("withProgress", () => {
  const todo = { id: "T1", ticket: { id: "t1", itemId: "i1" } };
  function runOf(steps: object[]): AgentPlanRun {
    return { id: "run", userId: "u", steps } as unknown as AgentPlanRun;
  }

  it("returns the run when it has no basis", async () => {
    repo.basis.mockResolvedValue(null);
    const run = runOf([]);
    await expect(gate.withProgress(run)).resolves.toBe(run);
  });

  it("keeps steps that are not running with a gate", async () => {
    const steps = [
      { id: "a", progress: { todos: [] } },
      { id: "b", execution: { attemptId: "x" } },
      { id: "c", session: { attemptId: "x" }, progress: { todos: [] } },
    ];
    planWorkStep.mockImplementation((...args: [object, string]) =>
      args[1] === "c" ? { completionGate: undefined } : { completionGate: {} },
    );
    const result = await gate.withProgress(runOf(steps));
    expect(result.steps).toEqual(steps);
  });

  it("adds fresh work and drops todos that are out of scope", async () => {
    repo.find.mockResolvedValue({
      scope: [
        { itemId: "i1", relevant: false },
        { itemId: "i9", relevant: true },
      ],
    });
    const kept = { id: "T2", ticket: { id: "other", itemId: "i1" } };
    const bare = { id: "T3" };
    const steps = [
      {
        id: "s",
        session: { instanceId: "inst" },
        progress: { todos: [todo, kept, bare] },
      },
    ];
    const result = await gate.withProgress(runOf(steps));
    const progress = result.steps[0].progress as unknown as {
      todos: object[];
      work: object[];
    };
    expect(progress.todos).toEqual([kept, bare]);
    expect(progress.work).toHaveLength(1);
  });

  it("keeps todos of a ticket without a record", async () => {
    const steps = [
      { id: "s", execution: { attemptId: "x" }, progress: { todos: [todo] } },
    ];
    const result = await gate.withProgress(runOf(steps));
    expect(
      (result.steps[0].progress as unknown as { todos: object[] }).todos,
    ).toEqual([todo]);
  });

  it("marks the progress unavailable when the work cannot be read", async () => {
    tasks.getById.mockRejectedValue(new Error("gone"));
    const steps = [
      { id: "s", execution: { attemptId: "x" }, progress: { todos: [todo] } },
    ];
    const result = await gate.withProgress(runOf(steps));
    expect(result.steps[0].progress).toMatchObject({
      availability: "unavailable",
      work: [],
      todos: [{ id: "T1", status: "missing" }],
    });
  });
});

describe("guardStatus", () => {
  const status = (statusId: string): object => ({ ticketId: "t1", statusId });

  it("ignores a call without a run and an invalid input", async () => {
    await gate.guardStatus(identityOf("write", null), status("done"));
    await gate.guardStatus(identityOf(), { ticketId: 1 });
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("checks the tickets before a move into review or done", async () => {
    await gate.guardStatus(identityOf(), status("done"));
    await gate.guardStatus(identityOf(), status("review"));
    planWorkIssues.mockReturnValue(["open"]);
    await expect(
      gate.guardStatus(identityOf(), status("done")),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("lets other statuses and unknown ones through", async () => {
    planWorkIssues.mockReturnValue(["open"]);
    await gate.guardStatus(identityOf(), status("open"));
    await gate.guardStatus(identityOf(), status("unknown"));
  });

  it("lets a step without a gate and a missing basis through", async () => {
    repo.basis.mockResolvedValueOnce(null);
    await gate.guardStatus(identityOf(), status("done"));
    planWorkStep.mockReturnValueOnce({});
    await gate.guardStatus(identityOf(), status("done"));
  });

  it("refuses a run of another person", async () => {
    repo.basis.mockResolvedValue({ run: { userId: "x" }, snapshot: {} });
    await expect(
      gate.guardStatus(identityOf(), status("done")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("uses the given task context instead of a transaction of its own", async () => {
    const context: object = { actor, database: transaction };
    await gate.guardStatus(identityOf(), status("done"), context as never);
    expect(database.transaction).not.toHaveBeenCalled();
    expect(users.getById).not.toHaveBeenCalled();
  });
});

describe("record of an earlier run", () => {
  const resumed = (extra: object = {}): object =>
    contextOf({
      result: { status: "succeeded" },
      run: {
        id: "run",
        userId: "u",
        planId: "plan",
        origin: { kind: "resume", runId: "old", reusedStepIds: ["s"] },
      },
      ...extra,
    });
  it("takes the record of the run it was resumed from", async () => {
    repo.find
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ revision: 3, scope: [] });
    repo.basis
      .mockResolvedValueOnce({ run: { userId: "u" }, snapshot: {} })
      .mockResolvedValueOnce({
        run: { userId: "u", planId: "plan" },
        snapshot: {},
      });
    const sourceContext = contextOf({
      result: { status: "succeeded" },
      run: { id: "old", userId: "u", planId: "plan" },
    });
    planWorkContext
      .mockReturnValueOnce(resumed())
      .mockReturnValueOnce(sourceContext);
    await gate.verify("run", "s", "u").catch(() => undefined);
    expect(repo.find).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a step that did not succeed", { result: { status: "failed" } }],
    ["another kind of origin", { run: { id: "r", origin: { kind: "x" } } }],
    [
      "a step that was not reused",
      {
        run: {
          id: "r",
          origin: { kind: "resume", runId: "o", reusedStepIds: [] },
        },
      },
    ],
  ])("stops at %s", async (...[, override]) => {
    planWorkContext.mockReturnValue(resumed(override));
    await gate.verify("run", "s", "u").catch(() => undefined);
    expect(repo.find).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no basis", null],
    ["another user", { run: { userId: "x", planId: "plan" } }],
    ["another plan", { run: { userId: "u", planId: "x" } }],
  ])("stops for %s of the origin run", async (...[, basis]) => {
    planWorkContext.mockReturnValue(resumed());
    repo.basis.mockReset();
    repo.basis
      .mockResolvedValueOnce({ run: { userId: "u" }, snapshot: {} })
      .mockResolvedValueOnce(basis);
    await gate.verify("run", "s", "u").catch(() => undefined);
    expect(repo.find).toHaveBeenCalledTimes(1);
  });
});

describe("record of an earlier run source checks", () => {
  const resumed = (extra: object = {}): object =>
    contextOf({
      result: { status: "succeeded" },
      run: {
        id: "run",
        userId: "u",
        planId: "plan",
        origin: { kind: "resume", runId: "old", reusedStepIds: ["s"] },
      },
      ...extra,
    });
  it.each([
    ["a source that did not succeed", { result: { status: "failed" } }],
    ["another attempt", { key: { attemptId: "other" } }],
    ["another project", { projectId: "other" }],
    ["a source without the ticket", { ticketIds: [] }],
  ])("stops at %s", async (...[, override]) => {
    repo.basis.mockResolvedValue({
      run: { userId: "u", planId: "plan" },
      snapshot: {},
    });
    planWorkContext.mockReturnValueOnce(resumed()).mockReturnValue(
      contextOf({
        result: { status: "succeeded" },
        run: { id: "old" },
        ...override,
      }),
    );
    await gate.verify("run", "s", "u").catch(() => undefined);
    expect(repo.find).toHaveBeenCalledTimes(1);
  });

  it("stops on a cycle of origin runs", async () => {
    repo.basis.mockResolvedValue({
      run: { userId: "u", planId: "plan" },
      snapshot: {},
    });
    planWorkContext.mockReturnValue(resumed());
    await gate.verify("run", "s", "u").catch(() => undefined);
    expect(repo.find).toHaveBeenCalledTimes(1);
  });
});
