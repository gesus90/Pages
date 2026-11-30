import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanWorkGate } from "./AgentPlanWorkGate";

import type { AgentPlanWorkView } from "@/definition/AgentPlanWork";
import type { AgentIdentity } from "@/definition/McpAuthorization";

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

function writeRequest(extra: object = {}): object {
  return {
    ticketId: "t1",
    action: "scope",
    expectedRevision: 0,
    requirementsHash: "digest:" + JSON.stringify(["Title", "req"]),
    contentHash: "content",
    scope: [{ itemId: "i1", relevant: true, reason: "" }],
    note: "note",
    proofs: [],
    checks: [],
    ...extra,
  };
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

describe("handle", () => {
  it("refuses a caller without a run, an invalid input and a read-only write", async () => {
    await expect(
      gate.handle(identityOf("write", null), "ticket.work.read", {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      gate.handle(identityOf(), "ticket.work.read", {}),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    writeSafeParse.mockReturnValue({ success: false });
    await expect(
      gate.handle(identityOf(), "ticket.work.save", {}),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    writeSafeParse.mockReturnValue({ success: true, data: {} });
    await expect(
      gate.handle(identityOf("read"), "ticket.work.save", {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses an inactive or unknown person", async () => {
    for (const person of [null, { id: "u", isActive: false }]) {
      users.getById.mockResolvedValue(person);
      await expect(
        gate.handle(identityOf(), "ticket.work.read", { ticketId: "t1" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("reads a view of a step without a gate definition", async () => {
    planWorkContext.mockReturnValueOnce(contextOf({ step: { id: "s" } }));
    const view = await gate.handle(identityOf(), "ticket.work.read", {
      ticketId: "t1",
    });
    expect(view.requiredChecks).toEqual([]);
  });

  it("reads a view by id and by key", async () => {
    const view = await gate.handle(identityOf(), "ticket.work.read", {
      ticketId: " t1 ",
    });
    expect(view).toMatchObject({
      ticketId: "t1",
      ticketKey: "T-1",
      requiredChecks: ["check"],
      issues: [],
      record: null,
    });
    await gate.handle(identityOf(), "ticket.work.read", { ticketId: "T-1" });
    expect(tasks.getByKey).toHaveBeenCalledWith(actor, "T-1");
  });

  it("refuses a missing or foreign basis, a step that is not running and a stopped run", async () => {
    const read = (): Promise<AgentPlanWorkView> =>
      gate.handle(identityOf(), "ticket.work.read", { ticketId: "t1" });
    repo.basis.mockResolvedValueOnce(null);
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    repo.basis.mockResolvedValueOnce({ run: { userId: "other" } });
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    planWorkContext.mockReturnValueOnce(
      contextOf({ result: { status: "failed" } }),
    );
    await expect(read()).rejects.toMatchObject({ code: "CONFLICT" });
    repo.basis.mockResolvedValueOnce({
      run: { userId: "u", stopRequested: true },
    });
    await expect(read()).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses tickets outside the step, another project and archived ones", async () => {
    const read = (): Promise<AgentPlanWorkView> =>
      gate.handle(identityOf(), "ticket.work.read", { ticketId: "t1" });
    tasks.getById.mockResolvedValueOnce(ticketOf({ id: "other" }));
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    tasks.getById.mockResolvedValueOnce(ticketOf({ projectId: "other" }));
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
    tasks.getById.mockResolvedValueOnce(ticketOf({ archivedAt: "then" }));
    await expect(read()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("handle save", () => {
  const save = (
    request: object = writeRequest(),
  ): Promise<AgentPlanWorkView> => {
    writeSafeParse.mockReturnValue({ success: true, data: request });
    writeParse.mockReturnValue(request);
    return gate.handle(identityOf(), "ticket.work.save", request);
  };

  it("stores the scope of a work record", async () => {
    const view = await save();
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ ticketId: "t1" }),
      expect.objectContaining({ revision: 1, confirmed: false }),
    );
    expect(view.record?.scopeHash).toBe("scope-hash");
  });

  it("refuses without the right to write", async () => {
    tasks.actionPermissions.mockResolvedValueOnce({ canWrite: false });
    await expect(save()).rejects.toMatchObject({ code: "FORBIDDEN" });
    projects.canWriteProject.mockResolvedValueOnce(false);
    await expect(save()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses a stale revision or stale hashes", async () => {
    for (const stale of [
      { expectedRevision: 5 },
      { requirementsHash: "x" },
      { contentHash: "x" },
    ])
      await expect(save(writeRequest(stale))).rejects.toMatchObject({
        code: "CONFLICT",
      });
  });

  it("expects the stored revision of an existing record", async () => {
    repo.find.mockResolvedValue({ revision: 2, scope: [] });
    await expect(save()).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("handle save confirmation and scope", () => {
  const save = (
    request: object = writeRequest(),
  ): Promise<AgentPlanWorkView> => {
    writeSafeParse.mockReturnValue({ success: true, data: request });
    writeParse.mockReturnValue(request);
    return gate.handle(identityOf(), "ticket.work.save", request);
  };

  it("confirms only the stored scope without open issues", async () => {
    const scope = [{ itemId: "i1", relevant: true, reason: "" }];
    const confirm = writeRequest({ action: "confirm", scope });
    await expect(save(confirm)).rejects.toMatchObject({ code: "CONFLICT" });
    repo.find.mockResolvedValue({
      revision: 0,
      scope: [{ itemId: "other", relevant: true, reason: "" }],
    });
    await expect(save(confirm)).rejects.toMatchObject({ code: "CONFLICT" });
    repo.find.mockResolvedValue({ revision: 0, scope });
    planWorkIssues.mockReturnValue(["open"]);
    await expect(save(confirm)).rejects.toMatchObject({ code: "CONFLICT" });
    planWorkIssues.mockReturnValue([]);
    const view = await save(confirm);
    expect(view.record?.confirmed).toBe(true);
  });

  it.each([
    [
      "without a relevant item",
      [{ itemId: "i1", relevant: false, reason: "r" }],
    ],
    ["with a wrong length", []],
    [
      "with a repeated item",
      [
        { itemId: "i1", relevant: true, reason: "" },
        { itemId: "i1", relevant: true, reason: "" },
      ],
    ],
    ["with an unknown item", [{ itemId: "zzz", relevant: true, reason: "" }]],
  ])("rejects a scope %s", async (...[, scope]) => {
    tasks.findChecklistItems.mockResolvedValue(
      scope.length === 2
        ? [{ id: "i1" }, { id: "i2" }]
        : [{ id: "i1", text: "Item" }],
    );
    await expect(save(writeRequest({ scope }))).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it("rejects an irrelevant item without a reason but accepts one with it", async () => {
    tasks.findChecklistItems.mockResolvedValue([{ id: "i1" }, { id: "i2" }]);
    await expect(
      save(
        writeRequest({
          scope: [
            { itemId: "i1", relevant: true, reason: "" },
            { itemId: "i2", relevant: false, reason: "  " },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(
      save(
        writeRequest({
          scope: [
            { itemId: "i1", relevant: true, reason: "" },
            { itemId: "i2", relevant: false, reason: "why" },
          ],
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("does not validate the scope of a later action", async () => {
    await expect(
      save(writeRequest({ action: "evidence", scope: [] })),
    ).resolves.toBeDefined();
  });
});
