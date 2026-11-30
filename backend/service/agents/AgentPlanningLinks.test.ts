import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyAgentMilestoneInitiative,
  applyAgentTicketDepartments,
  applyAgentTicketTags,
} from "./AgentPlanningLinks";
import { readAgentDirectory } from "./AgentDirectoryService";
import { readAgentTicketRead } from "./AgentTicketValidation";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("./AgentDirectoryService", () => ({ readAgentDirectory: vi.fn() }));
vi.mock("./AgentTicketValidation", () => ({ readAgentTicketRead: vi.fn() }));

const actor = { userId: "u" };

function contextOf(overrides: Record<string, unknown> = {}): {
  context: never;
  tasks: Record<string, ReturnType<typeof vi.fn>>;
  projects: Record<string, ReturnType<typeof vi.fn>>;
} {
  const tasks = {
    getById: vi
      .fn()
      .mockResolvedValue({ id: "t1", projectId: "p1", departmentIds: ["d1"] }),
    getByKey: vi
      .fn()
      .mockResolvedValue({ id: "t2", projectId: "p1", departmentIds: [] }),
    findLabelsForWorkItems: vi
      .fn()
      .mockResolvedValue(new Map([["t1", [{ id: "a" }]]])),
    findLabels: vi.fn().mockResolvedValue([{ id: "a" }, { id: "b" }]),
    unassignLabel: vi.fn(),
    assignLabel: vi.fn(),
    setDepartments: vi.fn(),
    linkInitiativeToMilestone: vi.fn().mockResolvedValue({ isChanged: true }),
    unlinkInitiativeFromMilestone: vi
      .fn()
      .mockResolvedValue({ isChanged: false }),
    ...overrides,
  };
  const projects = { getById: vi.fn() };
  return { context: stubOf({ actor, tasks, projects }), tasks, projects };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readAgentTicketRead).mockReturnValue(stubOf({ id: "t1" }));
});

describe("applyAgentTicketTags", () => {
  it("replaces tags", async () => {
    const { context, tasks } = contextOf();
    const result = await applyAgentTicketTags(context, {
      ticketId: "t1",
      tagIds: ["b"],
      expectedTagIds: ["a"],
    });
    expect(result).toEqual({ id: "t1", projectId: "p1", changed: true });
    expect(tasks.unassignLabel).toHaveBeenCalledWith(actor, "t1", "a");
    expect(tasks.assignLabel).toHaveBeenCalledWith(actor, "t1", "b");
  });

  it("reports no change and tolerates a ticket without tags", async () => {
    const { context } = contextOf({
      findLabelsForWorkItems: vi.fn().mockResolvedValue(new Map()),
    });
    const result = await applyAgentTicketTags(context, {
      ticketId: "t1",
      tagIds: [],
      expectedTagIds: [],
    });
    expect(result.changed).toBe(false);
  });

  it("reads tickets by key", async () => {
    vi.mocked(readAgentTicketRead).mockReturnValue(stubOf({ key: "K-1" }));
    const { context, tasks } = contextOf();
    await applyAgentTicketTags(context, {
      ticketId: "K-1",
      tagIds: [],
      expectedTagIds: [],
    });
    expect(tasks.getByKey).toHaveBeenCalledWith(actor, "K-1");
  });

  it("accepts tags saved meanwhile but refuses stale conflicts", async () => {
    const { context } = contextOf();
    await expect(
      applyAgentTicketTags(context, {
        ticketId: "t1",
        tagIds: ["a"],
        expectedTagIds: ["b"],
      }),
    ).resolves.toMatchObject({ changed: false });
    await expect(
      applyAgentTicketTags(context, {
        ticketId: "t1",
        tagIds: ["b"],
        expectedTagIds: ["b"],
      }),
    ).rejects.toThrow();
  });

  it("refuses tags outside the catalog and malformed lists", async () => {
    const { context } = contextOf();
    await expect(
      applyAgentTicketTags(context, {
        ticketId: "t1",
        tagIds: ["zzz"],
        expectedTagIds: ["a"],
      }),
    ).rejects.toThrow();
    await expect(
      applyAgentTicketTags(context, {
        ticketId: "t1",
        tagIds: "a",
        expectedTagIds: [],
      }),
    ).rejects.toThrow();
    await expect(
      applyAgentTicketTags(context, {
        ticketId: "t1",
        tagIds: ["a", "a"],
        expectedTagIds: [],
      }),
    ).rejects.toThrow();
    await expect(
      applyAgentTicketTags(context, {
        ticketId: "t1",
        tagIds: Array.from({ length: 51 }, (_, i) => `t${i}`),
        expectedTagIds: [],
      }),
    ).rejects.toThrow();
  });
});

describe("applyAgentTicketDepartments", () => {
  it("sets new departments", async () => {
    vi.mocked(readAgentDirectory).mockResolvedValue(
      stubOf({
        departments: [{ id: "d2" }],
      }),
    );
    const { context, tasks } = contextOf();
    const result = await applyAgentTicketDepartments(context, {
      ticketId: "t1",
      departmentIds: ["d1", "d2"],
      expectedDepartmentIds: ["d1"],
    });
    expect(result.changed).toBe(true);
    expect(tasks.setDepartments).toHaveBeenCalledWith(actor, "t1", [
      "d1",
      "d2",
    ]);
  });

  it("changes nothing for the stored departments", async () => {
    vi.mocked(readAgentDirectory).mockResolvedValue(
      stubOf({ departments: [] }),
    );
    const { context, tasks } = contextOf();
    const result = await applyAgentTicketDepartments(context, {
      ticketId: "t1",
      departmentIds: ["d1"],
      expectedDepartmentIds: ["x"],
    });
    expect(result.changed).toBe(false);
    expect(tasks.setDepartments).not.toHaveBeenCalled();
  });

  it("refuses conflicts and invisible departments", async () => {
    vi.mocked(readAgentDirectory).mockResolvedValue(
      stubOf({ departments: [] }),
    );
    const { context } = contextOf();
    await expect(
      applyAgentTicketDepartments(context, {
        ticketId: "t1",
        departmentIds: ["d3"],
        expectedDepartmentIds: ["x"],
      }),
    ).rejects.toThrow();
    await expect(
      applyAgentTicketDepartments(context, {
        ticketId: "t1",
        departmentIds: ["d3"],
        expectedDepartmentIds: ["d1"],
      }),
    ).rejects.toThrow();
  });
});

describe("applyAgentMilestoneInitiative", () => {
  it("links and unlinks an initiative", async () => {
    const { context, tasks, projects } = contextOf();
    const params = { projectId: "p1", milestoneId: "m1", initiativeId: "t1" };
    expect(
      await applyAgentMilestoneInitiative(
        context,
        "milestone.initiative.add",
        params,
      ),
    ).toEqual({ id: "m1", projectId: "p1", changed: true, relatedId: "t1" });
    expect(
      (
        await applyAgentMilestoneInitiative(
          context,
          "milestone.initiative.remove",
          params,
        )
      ).changed,
    ).toBe(false);
    expect(projects.getById).toHaveBeenCalledWith(actor, "p1");
    expect(tasks.unlinkInitiativeFromMilestone).toHaveBeenCalled();
  });

  it("hides initiatives of other projects", async () => {
    const { context } = contextOf();
    await expect(
      applyAgentMilestoneInitiative(context, "milestone.initiative.add", {
        projectId: "other",
        milestoneId: "m1",
        initiativeId: "t1",
      }),
    ).rejects.toThrow();
  });
});
