import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import {
  materializeTicketChecklist,
  setDescriptionCheckbox,
} from "@/backend/service/task/TicketChecklist";

import {
  applyChecklistMarkers,
  planChecklistWrites,
  readChecklistBatch,
} from "./AgentChecklistBatch";
import { createAgentTaskContext } from "./AgentTaskAccess";
import { AgentTicketChecklistService } from "./AgentTicketChecklistService";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { PagesAgentWriteResponse } from "@/definition/PagesAgentWrites";

const revisionCurrent = vi.fn();
const revisionAdvance = vi.fn();

vi.mock(
  "@/backend/database/repositories/task/WorkItemChecklistRevisionRepository",
  () => ({
    WorkItemChecklistRevisionRepository: class {
      public current = revisionCurrent;
      public advance = revisionAdvance;
    },
  }),
);
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/task/TicketChecklist", () => ({
  materializeTicketChecklist: vi.fn(),
  setDescriptionCheckbox: vi.fn(() => "new description"),
}));
vi.mock("./AgentChecklistBatch", () => ({
  applyChecklistMarkers: vi.fn(() => "marked"),
  planChecklistWrites: vi.fn(),
  readChecklistBatch: vi.fn(),
}));
vi.mock("./AgentTaskAccess", () => ({ createAgentTaskContext: vi.fn() }));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: vi.fn((transaction: unknown) => transaction),
}));

const identity = { userId: "u1" } as unknown as AgentIdentity;
const tasks = {
  getById: vi.fn(),
  getByKey: vi.fn(),
  findChecklistItems: vi.fn(),
  setChecklistItemDone: vi.fn(),
  updateDescription: vi.fn(),
};
const context = { actor: { id: "u1" }, database: {}, tasks };
const ticket = { id: "t1", key: "ABC-1", description: "desc" };
const run = vi.fn();
const announce = vi.fn();
const getUser = vi.fn();
const openTransaction: DatabaseTransaction = {
  query: async () => [],
  execute: async () => {},
};

function databaseTransaction<Result>(
  work: (transaction: DatabaseTransaction) => Promise<Result>,
): Promise<Result> {
  return work(openTransaction);
}

function checklist(
  items: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    contentHash: "h",
    items,
    criteria: new Map([["c1", { id: "crit1" }]]),
    markers: new Map([["d1", 5]]),
    ...extra,
  };
}

function subject(channel?: "chat"): AgentTicketChecklistService {
  return new AgentTicketChecklistService({
    database: { transaction: databaseTransaction },
    users: { getById: getUser },
    transaction: { run } as unknown as never,
    announcer: { announce } as unknown as never,
    channel,
  });
}

function params(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    operationId: "o",
    ticketId: "ABC-1",
    itemId: "c1",
    checked: true,
    expectedRevision: "1",
    ...overrides,
  };
}

/** Runs the work the service hands to the transaction. */
function executeRun(): void {
  run.mockImplementation(
    async (job: {
      work: (c: unknown) => Promise<unknown>;
      revisit: (c: unknown, stored: unknown) => Promise<void>;
    }) => {
      await job.revisit(context, { ticketId: "t1" });

      return { actor: context.actor, ...((await job.work(context)) as object) };
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createAgentTaskContext).mockReturnValue(context as never);
  vi.mocked(applyChecklistMarkers).mockReturnValue("marked");
  vi.mocked(setDescriptionCheckbox).mockReturnValue("new description");
  getUser.mockResolvedValue({ id: "u1", isActive: true });
  tasks.getById.mockResolvedValue(ticket);
  tasks.getByKey.mockResolvedValue(ticket);
  tasks.findChecklistItems.mockResolvedValue([]);
  revisionCurrent.mockResolvedValue(1);
  revisionAdvance.mockResolvedValue(2);
  executeRun();
});

describe("read", () => {
  it("reads the checklist by key or id", async () => {
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([]) as never,
    );

    const byKey = await subject("chat").read(identity, { ticketId: "ABC-1" });
    const byId = await subject().read(identity, { ticketId: "abc123def456" });

    expect(byKey).toEqual({
      apiVersion: "1",
      result: {
        ticketId: "t1",
        key: "ABC-1",
        link: "/tasks/ABC-1",
        revision: "1",
        items: [],
      },
    });
    expect(byId.apiVersion).toBe("1");
    expect(tasks.getByKey).toHaveBeenCalled();
  });

  it("rejects a bad request and an inactive account", async () => {
    await expect(subject().read(identity, { x: 1 })).rejects.toThrow(
      AgentOperationError,
    );
    getUser.mockResolvedValueOnce(null);
    await expect(
      subject().read(identity, { ticketId: "ABC-1" }),
    ).rejects.toThrow(McpAuthorizationError);
    getUser.mockResolvedValueOnce({ isActive: true, mustChangePassword: true });
    await expect(
      subject().read(identity, { ticketId: "ABC-1" }),
    ).rejects.toThrow(McpAuthorizationError);
  });

  it("translates failures", async () => {
    tasks.getByKey.mockRejectedValue(new Error("db"));

    await expect(
      subject().read(identity, { ticketId: "ABC-1" }),
    ).rejects.toThrow("db");
  });
});

describe("set", () => {
  const item = (
    source: string,
    checked: boolean,
    id = "c1",
  ): Record<string, unknown> => ({
    id,
    source,
    checked,
  });

  async function set(
    overrides: Record<string, unknown> = {},
  ): Promise<PagesAgentWriteResponse> {
    return subject().set(identity, params(overrides));
  }

  it("validates the request", async () => {
    await expect(set({ checked: "yes" })).rejects.toThrow(AgentOperationError);
  });

  it("reports an unchanged entry without an event", async () => {
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([item("criteria", true)]) as never,
    );

    const response = await set();

    expect(response.result).toMatchObject({ changed: false, revision: "1" });
    expect(announce).toHaveBeenCalled();
  });

  it("sets a criterion", async () => {
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([item("criteria", false)]) as never,
    );

    const response = await set();

    expect(response.result).toMatchObject({ changed: true, revision: "2" });
    expect(tasks.setChecklistItemDone).toHaveBeenCalledWith(
      context.actor,
      "crit1",
      true,
    );
  });

  it("sets a description checkbox and publishes the ticket", async () => {
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([item("description", false, "d1")]) as never,
    );
    tasks.updateDescription.mockResolvedValue({ ...ticket, id: "t1" });

    await set({ itemId: "d1" });

    expect(tasks.updateDescription).toHaveBeenCalledWith(context.actor, "t1", {
      description: "new description",
      baseDescription: "desc",
    });
  });

  it("refuses a stale revision and an unknown entry", async () => {
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([item("criteria", false)]) as never,
    );

    await expect(set({ expectedRevision: "9" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(set({ itemId: "zz" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses entries without their source data", async () => {
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([
        item("criteria", false, "x"),
        item("description", false, "y"),
      ]) as never,
    );

    await expect(set({ itemId: "x" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(set({ itemId: "y" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("setItems", () => {
  const batch = {
    operationId: "o",
    ticket: { key: "ABC-1" },
    expectedRevision: "1",
    items: [],
  };

  beforeEach(() => {
    vi.mocked(readChecklistBatch).mockReturnValue(batch);
    vi.mocked(materializeTicketChecklist).mockReturnValue(
      checklist([]) as never,
    );
  });

  it("returns the listing when nothing changes", async () => {
    vi.mocked(planChecklistWrites).mockReturnValue({
      criteria: [],
      markers: [],
    });

    const response = await subject().setItems(identity, {});

    expect(response.result).toMatchObject({ changedCount: 0, revision: "1" });
  });

  it("refuses a stale revision", async () => {
    vi.mocked(readChecklistBatch).mockReturnValue({
      ...batch,
      expectedRevision: "7",
    });

    await expect(subject().setItems(identity, {})).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("writes criteria only", async () => {
    vi.mocked(planChecklistWrites).mockReturnValue({
      criteria: [{ id: "crit1", isDone: true }],
      markers: [],
    });

    const response = await subject().setItems(identity, {});

    expect(response.result).toMatchObject({ changedCount: 1, revision: "2" });
    expect(tasks.setChecklistItemDone).toHaveBeenCalledWith(
      context.actor,
      "crit1",
      true,
    );
  });

  it("writes markers and criteria together", async () => {
    vi.mocked(planChecklistWrites).mockReturnValue({
      criteria: [{ id: "crit1", isDone: false }],
      markers: [{ offset: 1, checked: true }],
    });
    tasks.updateDescription.mockResolvedValue(ticket);

    const response = await subject().setItems(identity, {});

    expect(response.result).toMatchObject({ changedCount: 2 });
    expect(tasks.updateDescription).toHaveBeenCalledWith(context.actor, "t1", {
      description: "marked",
      baseDescription: "desc",
      isVerbatim: true,
    });
  });
});
