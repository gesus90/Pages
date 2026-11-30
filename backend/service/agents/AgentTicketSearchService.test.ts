import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { readAgentDirectory } from "./AgentDirectoryService";
import { readAgentTicketTags } from "./AgentPlanningEnrichment";
import { createAgentReadContext } from "./AgentReadContext";
import { readAgentTicketSearch } from "./AgentTicketNavigationValidation";
import { resolveAgentTicketSearchFilters } from "./AgentTicketSearchFilters";
import { AgentTicketSearchService } from "./AgentTicketSearchService";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentReadDependencies } from "./AgentReadContext";
import type * as AgentTicketSearchFiltersModule from "./AgentTicketSearchFilters";
import type * as AgentReadContextModule from "./AgentReadContext";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentDirectoryService", () => ({ readAgentDirectory: vi.fn() }));
vi.mock("./AgentPlanningEnrichment", () => ({ readAgentTicketTags: vi.fn() }));
vi.mock("./AgentTicketNavigationValidation", () => ({
  readAgentTicketSearch: vi.fn(),
}));
vi.mock(
  "./AgentTicketSearchFilters",
  async (importOriginal): Promise<Record<string, unknown>> => ({
    ...(await importOriginal<typeof AgentTicketSearchFiltersModule>()),
    resolveAgentTicketSearchFilters: vi.fn(),
  }),
);
vi.mock(
  "./AgentReadContext",
  async (importOriginal): Promise<Record<string, unknown>> => ({
    ...(await importOriginal<typeof AgentReadContextModule>()),
    createAgentReadContext: vi.fn(),
  }),
);

const identity = { userId: "u1" } as unknown as AgentIdentity;

function ticket(
  id: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    key: `K-${id}`,
    number: Number(id),
    projectId: "p1",
    type: "task",
    title: `Title ${id}`,
    priority: "high",
    statusId: "s",
    statusName: "S",
    isDone: false,
    parentId: null,
    parentKey: null,
    milestoneId: null,
    milestoneName: null,
    assigneeId: null,
    assigneeGroupId: null,
    departmentIds: [],
    description: "needle here",
    ...extra,
  };
}

describe("AgentTicketSearchService", () => {
  const findAll = vi.fn();
  const getById = vi.fn();
  const service = new AgentTicketSearchService(
    {} as unknown as AgentReadDependencies,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(readAgentTicketSearch).mockReturnValue({
      search: { projectId: "p1", text: "needle" },
      window: { limit: 10 },
    } as unknown as never);
    vi.mocked(createAgentReadContext).mockResolvedValue({
      actor: {},
      projects: { getById },
      tasks: { findAll },
    } as unknown as never);
    vi.mocked(readAgentDirectory).mockResolvedValue({
      people: [{ id: "a", name: "Ann" }],
      groups: [{ id: "g", name: "Team" }],
      departments: [],
    } as unknown as never);
    vi.mocked(resolveAgentTicketSearchFilters).mockResolvedValue({});
  });

  it("lists summaries with assignee, group and tags", async () => {
    findAll.mockResolvedValue([
      ticket("1", { assigneeId: "a", assigneeGroupId: "g" }),
      ticket("2"),
    ]);
    vi.mocked(readAgentTicketTags).mockResolvedValue(
      new Map([["1", [{ id: "t", name: "T" }]]]) as never,
    );

    const response = await service.search(identity, {});

    expect(response.result).toMatchObject({
      projectId: "p1",
      total: 2,
      tickets: [
        {
          id: "1",
          assignee: { id: "a", name: "Ann" },
          assigneeGroup: { id: "g", name: "Team" },
          tags: [{ id: "t", name: "T" }],
          snippet: "needle here",
        },
        { id: "2", assignee: null, assigneeGroup: null, tags: [] },
      ],
    });
  });

  it("logs and translates a failure", async () => {
    getById.mockRejectedValue(new Error("boom"));

    await expect(service.search(identity, {})).rejects.toThrow("boom");
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentTicketSearchService",
      expect.any(Error),
    );
  });
});
