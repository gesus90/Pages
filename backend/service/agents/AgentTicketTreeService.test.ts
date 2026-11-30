import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAgentReadContext } from "./AgentReadContext";
import { readAgentTicketTree } from "./AgentTicketNavigationValidation";
import { AgentTicketTreeService } from "./AgentTicketTreeService";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentReadDependencies } from "./AgentReadContext";
import type * as AgentReadContextModule from "./AgentReadContext";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentTicketNavigationValidation", () => ({
  readAgentTicketTree: vi.fn(),
}));
vi.mock(
  "./AgentReadContext",
  async (importOriginal): Promise<Record<string, unknown>> => ({
    ...(await importOriginal<typeof AgentReadContextModule>()),
    createAgentReadContext: vi.fn(),
  }),
);

const identity = { userId: "u1" } as unknown as AgentIdentity;

function ticket(id: string, parentId: string | null): Record<string, unknown> {
  return {
    id,
    key: `K-${id}`,
    number: Number(id),
    projectId: "p1",
    type: "task",
    title: id,
    statusId: "s",
    statusName: "S",
    isDone: false,
    parentId,
    parentKey: parentId === null ? null : `K-${parentId}`,
  };
}

describe("AgentTicketTreeService", () => {
  const findAll = vi.fn();
  const getById = vi.fn();
  const getByKey = vi.fn();
  const projectGetById = vi.fn();
  const service = new AgentTicketTreeService(
    {} as unknown as AgentReadDependencies,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(createAgentReadContext).mockResolvedValue({
      actor: {},
      projects: { getById: projectGetById },
      tasks: { findAll, getById, getByKey },
    } as unknown as never);
    // 1 -> 2 -> 3, 4 is orphan whose parent is hidden, 5/6 form a cycle.
    findAll.mockResolvedValue([
      ticket("1", null),
      ticket("2", "1"),
      ticket("3", "2"),
      ticket("4", "99"),
      ticket("5", "6"),
      ticket("6", "5"),
    ]);
  });

  it("reads the whole project", async () => {
    vi.mocked(readAgentTicketTree).mockReturnValue({
      ticket: null,
      projectId: "p1",
      window: { limit: 10 },
    } as unknown as never);

    const response = await service.read(identity, {});

    expect(projectGetById).toHaveBeenCalled();
    expect(response.result).toMatchObject({
      root: null,
      path: [],
      total: 6,
      nodes: [
        { id: "1", depth: 0, childCount: 1 },
        { id: "2", depth: 1 },
        { id: "3", depth: 2, childCount: 0 },
        { id: "4", depth: 0 },
        { id: "5", depth: 1 },
        { id: "6", depth: 1 },
      ],
    });
  });

  it("reads the subtree of a ticket by id with its path", async () => {
    vi.mocked(readAgentTicketTree).mockReturnValue({
      ticket: { id: "2" },
      projectId: null,
      window: { limit: 10 },
    } as unknown as never);
    getById.mockResolvedValue(ticket("2", "1"));

    const response = await service.read(identity, {});

    expect(projectGetById).not.toHaveBeenCalled();
    expect(response.result).toMatchObject({
      root: { id: "2", depth: 1 },
      path: [{ id: "1", depth: 0 }],
      nodes: [{ id: "3", depth: 2 }],
    });
  });

  it("skips repeated descendants of a cycle", async () => {
    vi.mocked(readAgentTicketTree).mockReturnValue({
      ticket: { key: "K-5" },
      projectId: "p1",
      window: { limit: 10 },
    } as unknown as never);
    getByKey.mockResolvedValue(ticket("5", "6"));

    const response = await service.read(identity, {});

    expect(response.result).toMatchObject({
      path: [{ id: "6" }],
      nodes: [{ id: "6" }],
    });
  });

  it("rejects a missing scope", async () => {
    vi.mocked(readAgentTicketTree).mockReturnValue({
      ticket: null,
      projectId: null,
      window: {},
    } as unknown as never);

    await expect(service.read(identity, {})).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it("rejects a project that disagrees with the ticket", async () => {
    vi.mocked(readAgentTicketTree).mockReturnValue({
      ticket: { id: "2" },
      projectId: "other",
      window: {},
    } as unknown as never);
    getById.mockResolvedValue(ticket("2", null));

    await expect(service.read(identity, {})).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });
});
