import { beforeEach, describe, expect, it, vi } from "vitest";

import { WORK_ITEM_LIMITS } from "@/definition/Task";

import { agentTextVersion, applyTextPatch, indexText } from "./AgentTextRange";
import {
  resolveAgentTicketCreate,
  takeStatedTicketCreate,
} from "./AgentTicketCreateContext";
import { AgentTicketService } from "./AgentTicketService";
import {
  isAgentTicketFieldOperation,
  readAgentTicketCreate,
  readAgentTicketDescriptionPatch,
  readAgentTicketFieldChange,
} from "./AgentTicketValidation";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentTicketRun } from "./AgentTicketTransaction";

vi.mock("./AgentTextRange", () => ({
  agentTextVersion: vi.fn(),
  applyTextPatch: vi.fn(),
  indexText: vi.fn(),
}));
vi.mock("./AgentTicketCreateContext", () => ({
  resolveAgentTicketCreate: vi.fn(),
  takeStatedTicketCreate: vi.fn(),
}));
vi.mock("./AgentTicketValidation", () => ({
  isAgentTicketFieldOperation: vi.fn(),
  readAgentTicketCreate: vi.fn(),
  readAgentTicketDescriptionPatch: vi.fn(),
  readAgentTicketFieldChange: vi.fn(),
}));

const identity = { userId: "u1" } as unknown as AgentIdentity;

function detail(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "t1",
    key: "K-1",
    title: "Old",
    description: "old text",
    statusId: "s1",
    parentId: null,
    parentKey: null,
    ...extra,
  };
}

const tasks = {
  getById: vi.fn(),
  getByKey: vi.fn(),
  findAllStatuses: vi.fn(),
  create: vi.fn(),
  updateTitle: vi.fn(),
  updateDescription: vi.fn(),
  updateStatus: vi.fn(),
  updateParent: vi.fn(),
};
const context = { actor: { id: "actor" }, tasks };
const run = vi.fn();
const runWithin = vi.fn();
const announce = vi.fn();
const guardStatus = vi.fn();
const service = new AgentTicketService({
  transaction: { run, runWithin } as unknown as never,
  announcer: { announce } as unknown as never,
  workGate: { guardStatus },
});
const plain = new AgentTicketService({
  transaction: { run, runWithin } as unknown as never,
  announcer: { announce } as unknown as never,
});
let captured: AgentTicketRun<unknown>;

beforeEach(() => {
  vi.resetAllMocks();
  run.mockImplementation(async (value: AgentTicketRun<unknown>) => {
    captured = value;
    return {
      actor: {},
      result: { done: true },
      published: null,
      event: null,
    };
  });
  runWithin.mockImplementation(
    async (...[, value]: [unknown, AgentTicketRun<unknown>]) => {
      captured = value;
      return {
        actor: {},
        result: { done: true },
        published: null,
        event: null,
      };
    },
  );
  vi.mocked(isAgentTicketFieldOperation).mockReturnValue(false);
  vi.mocked(agentTextVersion).mockImplementation((text) => `v:${text}`);
  tasks.getById.mockResolvedValue(detail());
  tasks.getByKey.mockResolvedValue(detail());
});

async function revisit(): Promise<void> {
  await captured.revisit(context as never, { ticketId: "t1" });
  expect(tasks.getById).toHaveBeenCalledWith(context.actor, "t1");
}

async function work(): Promise<{
  result: Record<string, unknown>;
  published: unknown;
  event: unknown;
}> {
  return (await captured.work(context as never)) as never;
}

describe("AgentTicketService create", () => {
  const request = {
    operationId: "o",
    projectId: "p",
    type: "task",
    title: "T",
    description: "D",
    parent: { id: "par" },
  };
  const values = {
    projectId: "p",
    milestoneId: null,
    departmentIds: [],
    assigneeId: null,
    assigneeGroupId: null,
  };
  const created = { id: "n", key: "K-9", statusId: "st" };

  it("announces the result of a create with defaults and a stated status", async () => {
    vi.mocked(readAgentTicketCreate).mockReturnValue({
      ...request,
      statusId: "chosen",
    } as unknown as never);
    vi.mocked(resolveAgentTicketCreate).mockResolvedValue(values);
    tasks.create.mockResolvedValue(created);

    const response = await service.apply(identity, "ticket.create", {});

    expect(response).toEqual({ apiVersion: "1", result: { done: true } });
    expect(announce).toHaveBeenCalled();
    await revisit();
    const outcome = await work();
    expect(outcome.result).toEqual({
      ticketId: "n",
      key: "K-9",
      link: "/tasks/K-9",
      statusId: "st",
    });
    expect(outcome.event).toEqual({ type: "ticket.created", id: "n" });
    expect(tasks.create).toHaveBeenCalledWith(
      context.actor,
      expect.objectContaining({ statusId: "chosen", parentId: "t1" }),
    );
  });

  it.each([
    {
      name: "backlog",
      statuses: [
        { id: "x", projectId: "other", key: "backlog", isDone: false },
        { id: "a", projectId: null, key: "open", isDone: false },
        { id: "b", projectId: "p", key: "backlog", isDone: false },
      ],
      expected: "b",
    },
    {
      name: "first open",
      statuses: [
        { id: "d", projectId: "p", key: "done", isDone: true },
        { id: "o", projectId: null, key: "open", isDone: false },
      ],
      expected: "o",
    },
    {
      name: "first status",
      statuses: [{ id: "d", projectId: "p", key: "done", isDone: true }],
      expected: "d",
    },
    { name: "none", statuses: [], expected: "" },
  ])("starts in the default status: $name", async ({ statuses, expected }) => {
    vi.mocked(readAgentTicketCreate).mockReturnValue({
      ...request,
      parent: undefined,
    } as unknown as never);
    vi.mocked(resolveAgentTicketCreate).mockResolvedValue(values);
    tasks.findAllStatuses.mockResolvedValue(statuses);
    tasks.create.mockResolvedValue(created);

    await service.apply(identity, "ticket.create", {});
    await work();

    expect(tasks.create).toHaveBeenCalledWith(
      context.actor,
      expect.objectContaining({ statusId: expected, parentId: null }),
    );
  });

  it("takes the stated values within a caller transaction", async () => {
    vi.mocked(takeStatedTicketCreate).mockReturnValue(values);
    tasks.getByKey.mockResolvedValue(detail({ id: "par" }));
    tasks.create.mockResolvedValue(created);

    await service.createWithin({} as unknown as DatabaseTransaction, "u2", {
      ...request,
      statusId: "s",
      parent: { key: "K-2" },
    } as unknown as never);
    await work();

    expect(runWithin).toHaveBeenCalled();
    expect(resolveAgentTicketCreate).not.toHaveBeenCalled();
    expect(tasks.getByKey).toHaveBeenCalledWith(context.actor, "K-2");
  });
});

describe("AgentTicketService description patch", () => {
  const request = {
    operationId: "o",
    ticket: { id: "t1" },
    expectedVersion: "v:old text",
  };

  beforeEach(() => {
    vi.mocked(isAgentTicketFieldOperation).mockReturnValue(false);
    vi.mocked(readAgentTicketDescriptionPatch).mockReturnValue(
      request as never,
    );
    vi.mocked(indexText).mockReturnValue({} as unknown as never);
  });

  it("stores a patched description", async () => {
    vi.mocked(applyTextPatch).mockReturnValue({
      text: "new",
      start: 1,
      end: 2,
      after: "tail",
    } as unknown as never);
    tasks.updateDescription.mockResolvedValue(detail({ description: "new" }));

    await service.apply(identity, "ticket.patchDescription", {});
    await revisit();
    const outcome = await work();

    expect(outcome.result).toMatchObject({
      changed: true,
      start: 1,
      end: 2,
      after: "tail",
      descriptionVersion: "v:new",
    });
    expect(outcome.event).toEqual({ type: "ticket.updated", id: "t1" });
  });

  it("reports an unchanged description without after", async () => {
    vi.mocked(applyTextPatch).mockReturnValue({
      text: "old text",
      start: 0,
      end: 0,
    } as unknown as never);
    tasks.updateDescription.mockResolvedValue(detail());

    await service.apply(identity, "ticket.patchDescription", {});
    const outcome = await work();

    expect(outcome.result).not.toHaveProperty("after");
    expect(outcome).toMatchObject({ published: null, event: null });
  });

  it("conflicts on a stale version", async () => {
    tasks.getById.mockResolvedValue(detail({ description: "other" }));

    await service.apply(identity, "ticket.patchDescription", {});

    await expect(work()).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses an oversize description", async () => {
    vi.mocked(applyTextPatch).mockReturnValue({
      text: "x".repeat(WORK_ITEM_LIMITS.descriptionLength + 1),
    } as unknown as never);

    await service.apply(identity, "ticket.patchDescription", {});

    await expect(work()).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

function field(request: Record<string, unknown>): void {
  vi.mocked(readAgentTicketFieldChange).mockReturnValue({
    operationId: "o",
    ticket: { id: "t1" },
    ...request,
  } as unknown as never);
}

describe("AgentTicketService field changes", () => {
  beforeEach(() => {
    vi.mocked(isAgentTicketFieldOperation).mockReturnValue(true);
  });

  it("changes the title", async () => {
    field({ field: "title", value: "New", expected: "Old" });
    tasks.updateTitle.mockResolvedValue(detail({ title: "New" }));

    await service.apply(identity, "ticket.setTitle", {});
    await revisit();
    const outcome = await work();

    expect(outcome.result).toMatchObject({ field: "title", changed: true });
    expect(outcome.published).toMatchObject({ title: "New" });
  });

  it("changes the description and reports no change", async () => {
    field({ field: "description", value: "old text", expected: "old text" });
    tasks.updateDescription.mockResolvedValue(detail());

    await service.apply(identity, "ticket.setDescription", {});
    const outcome = await work();

    expect(outcome.result).toMatchObject({ changed: false });
    expect(outcome).toMatchObject({ published: null, event: null });
  });

  it("guards and changes the status by id", async () => {
    field({ field: "status", value: "s2", expected: "s1" });
    tasks.updateStatus.mockResolvedValue(detail({ statusId: "s2" }));

    await service.apply(identity, "ticket.setStatus", {});
    await work();

    expect(guardStatus).toHaveBeenCalledWith(
      identity,
      { ticketId: "t1", statusId: "s2" },
      context,
    );
  });

  it("guards the status by key and reads the ticket by key", async () => {
    field({
      field: "status",
      ticket: { key: "K-1" },
      value: "s2",
      expected: "s1",
    });
    tasks.updateStatus.mockResolvedValue(detail());

    await service.apply(identity, "ticket.setStatus", {});
    await work();

    expect(guardStatus).toHaveBeenCalledWith(
      identity,
      { ticketId: "K-1", statusId: "s2" },
      context,
    );
  });

  it("changes the status without a work gate", async () => {
    field({ field: "status", value: "s2", expected: "s1" });
    tasks.updateStatus.mockResolvedValue(detail());

    await plain.apply(identity, "ticket.setStatus", {});
    await work();

    expect(guardStatus).not.toHaveBeenCalled();
  });
});

describe("AgentTicketService parent changes", () => {
  beforeEach(() => {
    vi.mocked(isAgentTicketFieldOperation).mockReturnValue(true);
  });

  it("sets a parent by key without telling GitHub", async () => {
    field({ field: "parent", value: { key: "K-2" }, expected: null });
    tasks.getByKey.mockImplementation(async (...[, key]: [unknown, string]) =>
      detail({ id: key === "K-2" ? "par" : "t1" }),
    );
    tasks.updateParent.mockResolvedValue(detail({ parentId: "par" }));

    await service.apply(identity, "ticket.setParent", {});
    const outcome = await work();

    expect(outcome.result).toMatchObject({ field: "parent", changed: true });
    expect(outcome.published).toBeNull();
    expect(tasks.updateParent).toHaveBeenCalledWith(context.actor, "t1", {
      parentId: "par",
      baseParentId: null,
    });
  });

  it("clears a parent", async () => {
    field({ field: "parent", value: null, expected: { id: "par" } });
    tasks.getById.mockResolvedValue(detail({ parentId: "par" }));
    tasks.updateParent.mockResolvedValue(detail());

    await service.apply(identity, "ticket.setParent", {});
    await work();

    expect(tasks.updateParent).toHaveBeenCalledWith(context.actor, "t1", {
      parentId: null,
      baseParentId: "par",
    });
  });

  it.each([
    { name: "no expected parent", expected: null, ticket: { parentId: "x" } },
    { name: "id match", expected: { id: "x" }, ticket: { parentId: "x" } },
    {
      name: "key match",
      expected: { key: "K-X" },
      ticket: { parentId: "x", parentKey: "k-x" },
    },
  ])("accepts an expected parent: $name", async ({ expected, ticket }) => {
    const value = null;
    field({ field: "parent", value, expected });
    tasks.getById.mockResolvedValue(detail(ticket));
    tasks.updateParent.mockResolvedValue(detail());

    await service.apply(identity, "ticket.setParent", {});

    if (expected === null) {
      tasks.getById.mockResolvedValue(detail());
    }
    await expect(work()).resolves.toBeDefined();
  });

  it("accepts a stale expectation that already equals the target", async () => {
    field({ field: "parent", value: { id: "par" }, expected: { id: "zzz" } });
    tasks.getById.mockImplementation(async (...[, id]: [unknown, string]) =>
      detail({ id, parentId: "par" }),
    );
    tasks.updateParent.mockResolvedValue(detail({ parentId: "par" }));

    await service.apply(identity, "ticket.setParent", {});

    await expect(work()).resolves.toMatchObject({
      result: { changed: false },
    });
  });

  it("accepts clearing a parent that is already gone", async () => {
    field({ field: "parent", value: null, expected: { id: "zzz" } });
    tasks.updateParent.mockResolvedValue(detail());

    await service.apply(identity, "ticket.setParent", {});

    await expect(work()).resolves.toMatchObject({
      result: { changed: false },
    });
  });

  it("conflicts on a stale expectation", async () => {
    field({ field: "parent", value: { id: "par" }, expected: { id: "zzz" } });
    tasks.getById.mockImplementation(async (...[, id]: [unknown, string]) =>
      detail({ id, parentId: id === "t1" ? "other" : null }),
    );

    await service.apply(identity, "ticket.setParent", {});

    await expect(work()).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
