import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { pageAgentEntries } from "./AgentCursor";
import { readAgentDirectory } from "./AgentDirectoryService";
import { readIdentifier, readParameterRecord } from "./AgentParameterReader";
import {
  countAgentDescendants,
  readAgentAnchoredPages,
  readAgentInitiativeLinks,
  readAgentTicketLinks,
  readAgentTicketTags,
} from "./AgentPlanningEnrichment";
import { AgentPlanningReadService } from "./AgentPlanningReadService";
import { createAgentTaskContext } from "./AgentTaskAccess";
import { describeTicketDepartments } from "./AgentTicketDepartments";
import { translateAgentTicketError } from "./AgentTicketErrors";
import { agentTicketLink, requireAgentTicket } from "./AgentTicketLookup";
import {
  readAgentMilestonesRead,
  readAgentTicketDescriptionRange,
  readAgentTicketRead,
} from "./AgentTicketValidation";
import { agentTextVersion, indexText, readTextRange } from "./AgentTextRange";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentCursor", () => ({ pageAgentEntries: vi.fn() }));
vi.mock("./AgentDirectoryService", () => ({ readAgentDirectory: vi.fn() }));
vi.mock("./AgentParameterReader", () => ({
  readIdentifier: vi.fn(),
  readParameterRecord: vi.fn(),
}));
vi.mock("./AgentPlanningEnrichment", () => ({
  countAgentDescendants: vi.fn(),
  readAgentAnchoredPages: vi.fn(),
  readAgentInitiativeLinks: vi.fn(),
  readAgentTicketLinks: vi.fn(),
  readAgentTicketTags: vi.fn(),
}));
vi.mock("./AgentTaskAccess", () => ({ createAgentTaskContext: vi.fn() }));
vi.mock("./AgentTicketDepartments", () => ({
  describeTicketDepartments: vi.fn(),
}));
vi.mock("./AgentTicketErrors", () => ({ translateAgentTicketError: vi.fn() }));
vi.mock("./AgentTicketLookup", () => ({
  agentTicketLink: vi.fn(),
  requireAgentTicket: vi.fn(),
}));
vi.mock("./AgentTicketValidation", () => ({
  readAgentMilestonesRead: vi.fn(),
  readAgentTicketDescriptionRange: vi.fn(),
  readAgentTicketRead: vi.fn(),
}));
vi.mock("./AgentTextRange", () => ({
  agentTextVersion: vi.fn(),
  indexText: vi.fn(),
  readTextRange: vi.fn(),
}));

const identity = cast<never>({ userId: "user" });
const translated = new Error("translated");

function ticketOf(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "t1",
    key: "KEY-1",
    projectId: "p1",
    type: "task",
    title: "Title",
    description: "Text",
    priority: "high",
    statusId: "s1",
    statusName: "Open",
    isDone: false,
    parentId: null,
    parentKey: null,
    milestoneId: null,
    milestoneName: null,
    startAt: null,
    dueAt: null,
    archivedAt: null,
    assigneeId: "u1",
    assigneeGroupId: "g1",
    ...overrides,
  };
}

const statuses = [
  { id: "s1", name: "Open", isDone: false, projectId: "p1" },
  { id: "s2", name: "Global", isDone: true, projectId: null },
  { id: "s3", name: "Foreign", isDone: false, projectId: "p2" },
];

function tasksOf(): Record<string, ReturnType<typeof vi.fn>> {
  return {
    getById: vi.fn().mockResolvedValue(ticketOf()),
    getByKey: vi.fn().mockResolvedValue(ticketOf()),
    findAllStatuses: vi.fn().mockResolvedValue(statuses),
    findAll: vi.fn().mockResolvedValue([]),
    findMilestones: vi.fn().mockResolvedValue([]),
    findDependencies: vi.fn().mockResolvedValue([]),
  };
}

let tasks: Record<string, ReturnType<typeof vi.fn>>;
let context: Record<string, unknown>;
const users = { getById: vi.fn() };
const service = (): AgentPlanningReadService =>
  new AgentPlanningReadService(
    cast<never>({
      database: "database",
      users,
      channel: "channel",
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  tasks = tasksOf();
  context = {
    actor: "actor",
    tasks,
    projects: { getById: vi.fn().mockResolvedValue(undefined) },
  };
  users.getById.mockResolvedValue({
    isActive: true,
    mustChangePassword: false,
  });
  vi.mocked(createAgentTaskContext).mockReturnValue(context as never);
  vi.mocked(translateAgentTicketError).mockReturnValue(translated);
  vi.mocked(readAgentDirectory).mockResolvedValue(
    cast<never>({
      people: [{ id: "u1", name: "Person" }],
      groups: [{ id: "g1", name: "Group", extra: 1 }],
      departments: [],
    }),
  );
  vi.mocked(describeTicketDepartments).mockReturnValue(
    cast<never>({
      departments: [],
    }),
  );
  vi.mocked(readAgentTicketTags).mockResolvedValue(
    new Map([["t1", [{ id: "tag" }]]]) as never,
  );
  vi.mocked(readAgentTicketLinks).mockResolvedValue(cast<never>({ links: [] }));
  vi.mocked(countAgentDescendants).mockResolvedValue(3);
  vi.mocked(readAgentInitiativeLinks).mockResolvedValue(
    cast<never>({
      milestonesByInitiative: new Map([["i1", ["m"]]]),
      initiativesByMilestone: new Map([["m1", ["i1"]]]),
    }),
  );
  vi.mocked(readAgentAnchoredPages).mockResolvedValue(
    new Map([["m1", ["page"]]]) as never,
  );
});

describe("context", () => {
  it.each([
    ["unknown", null],
    ["inactive", { isActive: false, mustChangePassword: false }],
    [
      "forced to change the password",
      { isActive: true, mustChangePassword: true },
    ],
  ])("refuses a %s account", async (name, actor) => {
    users.getById.mockResolvedValue(actor);
    vi.mocked(readAgentTicketRead).mockReturnValue({ id: "t1" });
    await expect(service().readTicket(identity, {})).rejects.toThrow(
      expect.objectContaining({ status: 401 }),
    );
  });
});

describe("readTicket", () => {
  it("reads a ticket by identifier with its enrichments", async () => {
    vi.mocked(readAgentTicketRead).mockReturnValue({ id: "t1" });
    const response = await service().readTicket(identity, { ticketId: "t1" });
    expect(response).toMatchObject({
      apiVersion: "1",
      result: {
        id: "t1",
        link: "/tasks/KEY-1",
        isArchived: false,
        statuses: [
          { id: "s1", name: "Open", isDone: false },
          { id: "s2", name: "Global", isDone: true },
        ],
        tags: [{ id: "tag" }],
        descendantCount: 3,
        assignee: { id: "u1", name: "Person" },
        assigneeGroup: { id: "g1", name: "Group" },
      },
    });
    expect(createAgentTaskContext).toHaveBeenCalledWith(
      "database",
      expect.anything(),
      "channel",
    );
  });

  it("reads a ticket by key; an archived ticket without tags or people", async () => {
    vi.mocked(readAgentTicketRead).mockReturnValue({ key: "KEY-1" });
    tasks.getByKey.mockResolvedValue(
      ticketOf({
        id: "t9",
        archivedAt: "then",
        assigneeId: null,
        assigneeGroupId: null,
      }),
    );
    const response = await service().readTicket(identity, {});
    expect(tasks.getByKey).toHaveBeenCalledWith("actor", "KEY-1");
    expect(response.result).toMatchObject({
      isArchived: true,
      tags: [],
      assignee: null,
      assigneeGroup: null,
    });
  });

  it("logs and translates a failure", async () => {
    vi.mocked(readAgentTicketRead).mockReturnValue({ id: "t1" });
    const failure = new Error("down");
    tasks.getById.mockRejectedValue(failure);
    await expect(service().readTicket(identity, {})).rejects.toBe(translated);
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanningReadService",
      failure,
    );
  });

  it("refuses a response above the payload limit", async () => {
    vi.mocked(readAgentTicketRead).mockReturnValue({ id: "t1" });
    tasks.getById.mockResolvedValue(
      ticketOf({ description: "x".repeat(5_000_000) }),
    );
    await expect(service().readTicket(identity, {})).rejects.toBe(translated);
    expect(
      vi.mocked(translateAgentTicketError).mock.calls[0]?.[0],
    ).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
  });
});

describe("readDescriptionRange", () => {
  beforeEach(() => {
    vi.mocked(readAgentTicketDescriptionRange).mockReturnValue(
      cast<never>({
        ticket: "ref",
        range: "range",
      }),
    );
  });

  it("reads one passage of the description", async () => {
    vi.mocked(requireAgentTicket).mockResolvedValue(ticketOf() as never);
    vi.mocked(agentTicketLink).mockReturnValue("/link");
    vi.mocked(agentTextVersion).mockReturnValue("v1");
    vi.mocked(indexText).mockReturnValue("index" as never);
    vi.mocked(readTextRange).mockReturnValue(cast<never>({ text: "passage" }));
    await expect(service().readDescriptionRange(identity, {})).resolves.toEqual(
      {
        apiVersion: "1",
        result: {
          ticketId: "t1",
          key: "KEY-1",
          link: "/link",
          descriptionVersion: "v1",
          text: "passage",
        },
      },
    );
    expect(readTextRange).toHaveBeenCalledWith("index", "range");
  });

  it("logs and translates a failure", async () => {
    vi.mocked(requireAgentTicket).mockRejectedValue(new Error("hidden"));
    await expect(service().readDescriptionRange(identity, {})).rejects.toBe(
      translated,
    );
    expect(logCaughtError).toHaveBeenCalled();
  });
});

describe("readProjectTickets", () => {
  beforeEach(() => {
    vi.mocked(readParameterRecord).mockReturnValue({
      projectId: "p1",
      cursor: "c",
      limit: 5,
    });
    vi.mocked(readIdentifier).mockReturnValue("p1");
  });

  it("lists the tickets of the project with a cursor", async () => {
    const initiative = ticketOf({ id: "i1", type: "initiative" });
    const task = ticketOf({ id: "t1" });
    tasks.findAll.mockResolvedValue([
      initiative,
      task,
      ticketOf({ id: "x", projectId: "p2" }),
    ]);
    vi.mocked(pageAgentEntries).mockReturnValue(
      cast<never>({
        entries: [initiative, task],
        total: 2,
        nextCursor: "next",
      }),
    );
    const response = await service().readProjectTickets(identity, {});
    expect(pageAgentEntries).toHaveBeenCalledWith([initiative, task], {
      cursor: "c",
      limit: 5,
      context: JSON.stringify(["user", "projects.tickets.list", "p1"]),
    });
    expect(response.result).toMatchObject({
      projectId: "p1",
      total: 2,
      nextCursor: "next",
      tickets: [
        { id: "i1", linkedMilestones: ["m"] },
        { id: "t1", tags: [{ id: "tag" }] },
      ],
    });
    expect(
      (response.result as unknown as { tickets: Record<string, unknown>[] })
        .tickets[1],
    ).not.toHaveProperty("linkedMilestones");
  });

  it("lists an initiative without links or people", async () => {
    const initiative = ticketOf({
      id: "i9",
      type: "initiative",
      assigneeId: null,
      assigneeGroupId: null,
    });
    tasks.findAll.mockResolvedValue([initiative]);
    vi.mocked(pageAgentEntries).mockReturnValue(
      cast<never>({
        entries: [initiative],
        total: 1,
        nextCursor: null,
      }),
    );
    const response = await service().readProjectTickets(identity, {});
    expect(response.result).toMatchObject({
      tickets: [
        { linkedMilestones: [], assignee: null, assigneeGroup: null, tags: [] },
      ],
    });
  });

  it("logs and translates a failure", async () => {
    (
      context.projects as { getById: ReturnType<typeof vi.fn> }
    ).getById.mockRejectedValue(new Error("hidden"));
    await expect(service().readProjectTickets(identity, {})).rejects.toBe(
      translated,
    );
  });
});

describe("readMilestones", () => {
  beforeEach(() => {
    vi.mocked(readParameterRecord).mockReturnValue({
      projectId: "p1",
      cursor: "c",
      limit: 5,
    });
    vi.mocked(readAgentMilestonesRead).mockReturnValue("p1");
  });

  const milestone = (id: string): Record<string, unknown> => ({
    id,
    projectId: "p1",
    name: id,
    description: "",
    status: "open",
    startAt: null,
    dueAt: null,
  });

  it("reads milestones and dependencies of the project", async () => {
    tasks.findMilestones.mockResolvedValue([milestone("m1"), milestone("m2")]);
    tasks.findDependencies.mockResolvedValue([
      {
        id: "d1",
        sourceId: "m1",
        targetId: "m2",
        linkType: "blocks",
        extra: 1,
      },
    ]);
    tasks.findAll.mockResolvedValue([
      { id: "i1", key: "I-1", title: "Initiative", extra: 1 },
      { id: "i2", key: "I-2", title: "Other" },
    ]);
    vi.mocked(pageAgentEntries).mockImplementation(((entries: unknown[]) => ({
      entries,
      total: entries.length,
      nextCursor: null,
    })) as never);
    const response = await service().readMilestones(identity, {});
    expect(readAgentAnchoredPages).toHaveBeenCalledWith(context, "milestone", [
      "m1",
      "m2",
    ]);
    expect(response.result).toEqual({
      total: 3,
      nextCursor: null,
      projectId: "p1",
      milestones: [
        {
          ...milestone("m1"),
          initiatives: [{ id: "i1", key: "I-1", title: "Initiative" }],
          wikiPages: ["page"],
        },
        { ...milestone("m2"), initiatives: [], wikiPages: [] },
      ],
      dependencies: [
        { id: "d1", sourceId: "m1", targetId: "m2", linkType: "blocks" },
      ],
    });
  });

  it("logs and translates a failure", async () => {
    tasks.findMilestones.mockRejectedValue(new Error("down"));
    await expect(service().readMilestones(identity, {})).rejects.toBe(
      translated,
    );
  });

  it("refuses unknown parameters before any read", async () => {
    vi.mocked(readParameterRecord).mockReturnValue({
      projectId: "p1",
      other: 1,
    });
    await expect(service().readMilestones(identity, {})).rejects.toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST" }),
    );
    expect(users.getById).not.toHaveBeenCalled();
  });
});
