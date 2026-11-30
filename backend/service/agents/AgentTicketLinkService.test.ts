import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAgentTaskContext } from "./AgentTaskAccess";
import { AgentTicketLinkService } from "./AgentTicketLinkService";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { PagesAgentWriteResponse } from "@/definition/PagesAgentWrites";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentTaskAccess", () => ({ createAgentTaskContext: vi.fn() }));

const identity = { userId: "u1" } as unknown as AgentIdentity;
const tasks = {
  getById: vi.fn(),
  getByKey: vi.fn(),
  findLinks: vi.fn(),
  addLink: vi.fn(),
  removeLink: vi.fn(),
};
const context = { actor: { id: "u1" }, tasks };
const getUser = vi.fn();
const run = vi.fn();
const announce = vi.fn();

const source = { id: "t1", key: "ABC-1", archivedAt: null };
const target = { id: "t2", key: "ABC-2", archivedAt: null };

function link(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "l1",
    linkType: "blocks",
    direction: "outgoing",
    linkedWorkItemId: "t2",
    linkedWorkItemKey: "ABC-2",
    linkedWorkItemTitle: "Two",
    linkedWorkItemStatusKey: "open",
    linkedWorkItemIsDone: false,
    createdAt: "2026-01-01",
    ...overrides,
  };
}

function subject(): AgentTicketLinkService {
  return new AgentTicketLinkService({
    database: {} as unknown as never,
    users: { getById: getUser },
    transaction: { run } as unknown as never,
    announcer: { announce } as unknown as never,
  });
}

const addParams = {
  operationId: "o",
  ticketId: "ABC-1",
  targetTicketId: "ABC-2",
  linkType: "blocks",
};
const removeParams = { operationId: "o", ticketId: "ABC-1", linkId: "l1" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createAgentTaskContext).mockReturnValue(context as never);
  getUser.mockResolvedValue({ id: "u1", isActive: true });
  tasks.getByKey.mockImplementation(async (actor, key: string) =>
    key === "ABC-1" ? source : target,
  );
  tasks.getById.mockResolvedValue(source);
  tasks.findLinks.mockResolvedValue([]);
  run.mockImplementation(
    async (job: {
      work: (c: unknown) => Promise<unknown>;
      revisit: (c: unknown, stored: unknown) => Promise<void>;
    }) => {
      await job.revisit(context, { ticketId: "t1", linkedTicketId: "t2" });

      return { actor: context.actor, ...((await job.work(context)) as object) };
    },
  );
});

describe("read", () => {
  it("lists the links of a ticket", async () => {
    tasks.findLinks.mockResolvedValue([link()]);

    const response = await subject().read(identity, { ticketId: "ABC-1" });

    expect(response.result).toMatchObject({
      ticketId: "t1",
      total: 1,
      nextCursor: null,
      links: [{ id: "l1", ticket: { key: "ABC-2", isDone: false } }],
    });
  });

  it("translates failures", async () => {
    tasks.getByKey.mockRejectedValue(new Error("db"));

    await expect(
      subject().read(identity, { ticketId: "ABC-1" }),
    ).rejects.toThrow("db");
  });
});

describe("apply add", () => {
  const add = (parameters = addParams): Promise<PagesAgentWriteResponse> =>
    subject().apply(identity, "tickets.link.add", parameters);

  it("creates a link and announces it", async () => {
    tasks.addLink.mockResolvedValue([
      link({ id: "other", linkType: "relates_to" }),
      link({ id: "in", direction: "incoming" }),
      link({ id: "elsewhere", linkedWorkItemId: "t9" }),
      link(),
    ]);

    const response = await add();

    expect(response.result).toMatchObject({
      linkId: "l1",
      ticketId: "t1",
      linkedKey: "ABC-2",
      removed: false,
    });
    expect(announce).toHaveBeenCalled();
  });

  it("fails when the created link is not returned", async () => {
    tasks.addLink.mockResolvedValue([]);

    await expect(add()).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses an archived source", async () => {
    tasks.getByKey.mockResolvedValueOnce({ ...source, archivedAt: "x" });

    await expect(add()).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses an archived target and a self link", async () => {
    tasks.getByKey.mockResolvedValueOnce(source);
    tasks.getByKey.mockResolvedValueOnce({ ...target, archivedAt: "x" });
    await expect(add()).rejects.toMatchObject({ code: "INVALID_REQUEST" });

    tasks.getByKey.mockResolvedValueOnce(source);
    tasks.getByKey.mockResolvedValueOnce(source);
    await expect(add()).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it.each([
    ["the same outgoing link", link()],
    [
      "an incoming relates_to link",
      link({ linkType: "relates_to", direction: "incoming" }),
    ],
  ])("refuses %s", async (name, existing) => {
    tasks.findLinks.mockResolvedValue([existing]);

    await expect(
      add(
        existing.linkType === "relates_to"
          ? { ...addParams, linkType: "relates_to" }
          : addParams,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("accepts links that differ in type, target or direction", async () => {
    tasks.findLinks.mockResolvedValue([
      link({ linkType: "duplicates" }),
      link({ linkedWorkItemId: "t9" }),
      link({ direction: "incoming" }),
    ]);
    tasks.addLink.mockResolvedValue([link()]);

    await expect(add()).resolves.toMatchObject({ apiVersion: "1" });
  });
});

describe("apply remove", () => {
  const remove = (): Promise<PagesAgentWriteResponse> =>
    subject().apply(identity, "tickets.link.remove", removeParams);

  it("removes a visible link", async () => {
    tasks.findLinks.mockResolvedValue([link({ id: "x" }), link()]);

    const response = await remove();

    expect(response.result).toMatchObject({ linkId: "l1", removed: true });
    expect(tasks.removeLink).toHaveBeenCalledWith(context.actor, "t1", "l1");
  });

  it("reports an unknown link as missing", async () => {
    await expect(remove()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses an archived ticket", async () => {
    tasks.getByKey.mockResolvedValue({ ...source, archivedAt: "x" });

    await expect(remove()).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
