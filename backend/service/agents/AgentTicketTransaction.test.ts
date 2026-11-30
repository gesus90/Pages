import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import { ProjectRepository } from "@/backend/database/repositories/ProjectRepository";
import { TaskRepository } from "@/backend/database/repositories/TaskRepository";
import { UserRepository } from "@/backend/database/repositories/UserRepository";
import { recordPagesEvent } from "@/backend/service/events/PagesEventPublisher";
import { TaskDescriptionAssetService } from "@/backend/service/task/TaskDescriptionAssetService";

import { createAgentTaskContext } from "./AgentTaskAccess";
import { AgentTicketTransaction } from "./AgentTicketTransaction";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { PagesEvent } from "@/backend/service/events/PagesEventPublisher";
import type { AgentTicketRun } from "./AgentTicketTransaction";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agents/AgentOperationKeyRepository");
vi.mock("@/backend/database/repositories/ProjectRepository");
vi.mock("@/backend/database/repositories/TaskRepository");
vi.mock("@/backend/database/repositories/UserRepository");
vi.mock("@/backend/service/events/PagesEventPublisher");
vi.mock("@/backend/service/task/TaskDescriptionAssetService");
vi.mock("./AgentTaskAccess", () => ({ createAgentTaskContext: vi.fn() }));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: vi.fn(() => "scope"),
}));

const insertActivity = vi.fn();
const findById = vi.fn();
const findMilestoneById = vi.fn();
const findUser = vi.fn();
const findKey = vi.fn();
const insertKey = vi.fn();
const hasCapability = vi.fn();
const setDescriptionAssets = vi.fn();
const transaction = {} as unknown as DatabaseTransaction;
const database = {
  transaction: vi.fn(async (work: (t: DatabaseTransaction) => unknown) =>
    work(transaction),
  ),
};
const work = vi.fn();
const revisit = vi.fn();

function makeRun(
  overrides: Partial<AgentTicketRun<{ ok: boolean }>> = {},
): AgentTicketRun<{ ok: boolean }> {
  return {
    userId: "u1",
    operation: "ticket.create",
    request: { operationId: "op" },
    needsWriteRight: true,
    revisit,
    work,
    ...overrides,
  };
}

function outcome(event: PagesEvent | null): {
  result: { ok: boolean };
  published: null;
  event: PagesEvent | null;
} {
  return { result: { ok: true }, published: null, event };
}

beforeEach(() => {
  vi.resetAllMocks();
  database.transaction.mockImplementation(async (task) => task(transaction));
  vi.mocked(UserRepository).mockImplementation(function () {
    return { findById: findUser } as unknown as never;
  });
  vi.mocked(TaskRepository).mockImplementation(function () {
    return { findById, findMilestoneById } as unknown as never;
  });
  vi.mocked(ProjectRepository).mockImplementation(function () {
    return { insertActivity } as unknown as never;
  });
  vi.mocked(AgentOperationKeyRepository).mockImplementation(function () {
    return { find: findKey, insert: insertKey } as unknown as never;
  });
  findUser.mockResolvedValue({ id: "u1", isActive: true });
  findKey.mockResolvedValue(null);
  hasCapability.mockResolvedValue(true);
  vi.mocked(createAgentTaskContext).mockReturnValue({
    actor: { id: "u1", isActive: true },
    database: "scope",
    permissions: { hasCapability },
    tasks: { setDescriptionAssets },
  } as unknown as never);
  work.mockResolvedValue(outcome(null));
});

it("runs the work and stores the result", async () => {
  const result = await new AgentTicketTransaction(database as never).run(
    makeRun(),
  );

  expect(result.result).toEqual({ ok: true });
  expect(insertKey).toHaveBeenCalledWith(
    "u1",
    "op",
    expect.objectContaining({ operation: "ticket.create" }),
  );
  expect(recordPagesEvent).not.toHaveBeenCalled();
  expect(setDescriptionAssets).not.toHaveBeenCalled();
});

it("sets description assets when a directory is given", async () => {
  await new AgentTicketTransaction(database as never, "chat", "/dir").run(
    makeRun({ needsWriteRight: false }),
  );

  expect(TaskDescriptionAssetService).toHaveBeenCalledWith("scope", "/dir");
  expect(setDescriptionAssets).toHaveBeenCalled();
  expect(hasCapability).not.toHaveBeenCalled();
});

it.each([
  { name: "missing", user: null },
  { name: "inactive", user: { isActive: false } },
  {
    name: "password change",
    user: { isActive: true, mustChangePassword: true },
  },
])("rejects a $name account", async ({ user }) => {
  findUser.mockResolvedValue(user);

  await expect(
    new AgentTicketTransaction(database as never).run(makeRun()),
  ).rejects.toMatchObject({ code: "invalid_token" });
});

it("forbids a call without the write right", async () => {
  hasCapability.mockResolvedValue(false);

  await expect(
    new AgentTicketTransaction(database as never).run(makeRun()),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

describe("AgentTicketTransaction stored results", () => {
  it("replays a stored result after revisiting", async () => {
    const run = makeRun();
    findKey.mockResolvedValue({
      operation: "ticket.create",
      fingerprint: fingerprintOf(run),
      resultJson: JSON.stringify({ ok: true, again: 1 }),
    });

    const result = await new AgentTicketTransaction(database as never).run(run);

    expect(result).toMatchObject({
      result: { again: 1 },
      published: null,
      event: null,
    });
    expect(revisit).toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it("conflicts on another operation or other parameters", async () => {
    findKey.mockResolvedValue({
      operation: "ticket.create",
      fingerprint: "other",
      resultJson: "{}",
    });

    await expect(
      new AgentTicketTransaction(database as never).run(makeRun()),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    findKey.mockResolvedValue({
      operation: "other",
      fingerprint: fingerprintOf(makeRun()),
      resultJson: "{}",
    });

    await expect(
      new AgentTicketTransaction(database as never).run(makeRun()),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("AgentTicketTransaction activity", () => {
  const transact = new AgentTicketTransaction(database as never, "chat");

  it("records a ticket event and the chat message", async () => {
    work.mockResolvedValue(outcome({ type: "ticket.created", id: "t1" }));
    findById.mockResolvedValue({ id: "t1", projectId: "p1" });

    await transact.run(makeRun());

    expect(recordPagesEvent).toHaveBeenCalledWith(transaction, {
      type: "ticket.created",
      id: "t1",
    });
    expect(insertActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p1",
        category: "tasks",
        workItemId: "t1",
        message: "Change via chat agent.",
      }),
    );
  });

  it("records a milestone event for MCP, including archived deletes", async () => {
    work.mockResolvedValue(outcome({ type: "milestone.changed", id: "m1" }));
    findMilestoneById.mockResolvedValue({ projectId: "p2" });

    await new AgentTicketTransaction(database as never).run(
      makeRun({ operation: "milestone.delete" }),
    );

    expect(findMilestoneById).toHaveBeenCalledWith("m1", {
      includeArchived: true,
    });
    const [activity] = insertActivity.mock.calls[0] as [object];
    expect(activity).toMatchObject({
      projectId: "p2",
      category: "planning",
      message: "Change via MCP.",
    });
    expect(activity).not.toHaveProperty("workItemId");
  });

  it("skips events of other kinds and unknown projects", async () => {
    work.mockResolvedValue(outcome({ type: "wiki.page.created", id: "x" }));
    await transact.run(makeRun());

    work.mockResolvedValue(outcome({ type: "ticket.created", id: "t1" }));
    findById.mockResolvedValue(null);
    await transact.run(makeRun());

    expect(insertActivity).not.toHaveBeenCalled();
    expect(recordPagesEvent).toHaveBeenCalledTimes(2);
  });
});

it("runs within the transaction of the caller", async () => {
  const result = await new AgentTicketTransaction(database as never).runWithin(
    transaction,
    makeRun(),
  );

  expect(result.result).toEqual({ ok: true });
  expect(database.transaction).not.toHaveBeenCalled();
});

it("logs and translates failures of runWithin", async () => {
  work.mockRejectedValue(new Error("boom"));

  await expect(
    new AgentTicketTransaction(database as never).runWithin(
      transaction,
      makeRun(),
    ),
  ).rejects.toThrow("boom");
});

function fingerprintOf(run: Pick<AgentTicketRun<unknown>, "request">): string {
  return createHash("sha256").update(JSON.stringify(run.request)).digest("hex");
}
