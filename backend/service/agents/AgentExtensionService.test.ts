import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transactionRun: vi.fn(),
  readExtension: vi.fn(),
  findUser: vi.fn(),
  applyProject: vi.fn(),
  applyAnchors: vi.fn(),
  applyTags: vi.fn(),
  applyDepartments: vi.fn(),
  applyInitiative: vi.fn(),
  applyPlanning: vi.fn(),
  resolveViewer: vi.fn(),
  findVisible: vi.fn(),
  findSubtreeIds: vi.fn(),
  requirePage: vi.fn(),
  trashDelete: vi.fn(),
  canManagePage: vi.fn(),
  permissions: vi.fn(),
}));

vi.mock("@/backend/auth/McpActorContext", () => ({
  agentChannelPolicy: () => ({ source: "mcp", actor: "agent" }),
}));
vi.mock("./AgentTicketTransaction", () => ({
  AgentTicketTransaction: class {
    public readonly run = mocks.transactionRun;
  },
}));
vi.mock("./AgentExtensionReads", () => ({
  readAgentExtension: mocks.readExtension,
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: (transaction: unknown) => transaction,
}));
vi.mock("./AgentTaskAccess", () => ({
  createAgentTaskContext: (...call: [unknown, unknown]) => ({
    actor: call[1],
    channel: "mcp",
  }),
}));
vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public readonly findById = mocks.findUser;
  },
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public readonly pages = {
      findVisible: mocks.findVisible,
      findSubtreeIds: mocks.findSubtreeIds,
    };
  },
}));
vi.mock("./AgentProjectOperations", () => ({
  applyAgentProject: mocks.applyProject,
}));
vi.mock("./AgentWikiAnchors", () => ({
  applyAgentWikiAnchors: mocks.applyAnchors,
}));
vi.mock("./AgentPlanningLinks", () => ({
  applyAgentTicketTags: mocks.applyTags,
  applyAgentTicketDepartments: mocks.applyDepartments,
  applyAgentMilestoneInitiative: mocks.applyInitiative,
}));
vi.mock("./AgentPlanningExtensions", () => ({
  applyAgentPlanningExtension: mocks.applyPlanning,
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: mocks.resolveViewer }),
}));
vi.mock("./AgentWikiFieldValidation", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return { ...actual, readWikiPageReference: (value: unknown) => value };
});
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public readonly require = mocks.requirePage;
  },
}));
vi.mock("@/backend/service/wiki/WikiTrashService", () => ({
  WikiTrashService: class {
    public readonly delete = mocks.trashDelete;
  },
}));
vi.mock("@/backend/service/wiki/WikiAccess", () => ({
  canManagePage: mocks.canManagePage,
}));
vi.mock("@/backend/service/project/ProjectManagementService", () => ({
  ProjectManagementService: class {
    public readonly permissions = mocks.permissions;
  },
}));

import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import {
  WikiAccessDeniedError,
  WikiConflictError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import {
  ProjectDepartmentError,
  ProjectManagementDeniedError,
} from "@/backend/error/ProjectErrors";

import { AgentExtensionService } from "./AgentExtensionService";

import type { Database } from "@/backend/database/Database";
import type { ServerCache } from "@/backend/cache/ServerCache";
import type { WikiPage } from "@/definition/Wiki";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { AgentTicketAnnouncer } from "./AgentTicketAnnouncer";
import type { AgentTaskContext } from "./AgentTaskAccess";

const identity = { userId: "user" } as unknown as AgentIdentity;
const readProjectTickets = vi.fn();
const announce = vi.fn();
const cache = {
  invalidateProjectMembership: vi.fn(),
  invalidateWorkItems: vi.fn(),
  invalidateProject: vi.fn(),
};

const tasks = {
  getById: vi.fn(async () => ({ id: "published" })),
  requireArchivableWorkItem: vi.fn(async () => undefined),
  requireArchivableMilestone: vi.fn(async () => ({ projectId: "p1" })),
};
const projects = {
  getById: vi.fn(async () => undefined),
  canWriteProject: vi.fn(async () => true),
};
const taskContext = {
  actor: { id: "user" },
  channel: "mcp",
  database: {},
  tasks,
  projects,
} as unknown as AgentTaskContext;

const scopedDatabase = {
  transaction: async (work: (transaction: unknown) => Promise<unknown>) =>
    work({}),
} as unknown as Pick<Database, "transaction">;

function createService(): AgentExtensionService {
  return new AgentExtensionService({
    database: scopedDatabase,
    planning: { readProjectTickets },
    announcer: { announce } as unknown as AgentTicketAnnouncer,
    cache: cache as unknown as ServerCache,
  });
}

async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error: unknown) {
    return error;
  }
  throw new Error("expected a failure");
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  const error = await failure(work);
  return error instanceof AgentOperationError ? error.code : "other";
}

interface WriteRun {
  readonly needsWriteRight: boolean;
  readonly revisit: (
    context: AgentTaskContext,
    stored: unknown,
  ) => Promise<void>;
  readonly request: Record<string, unknown>;
}

function lastRun(): WriteRun {
  const call: unknown = mocks.transactionRun.mock.calls.at(-1)?.[0];
  if (typeof call !== "object" || call === null) throw new Error("no run");
  return call as WriteRun;
}

const WRITE_PARAMETERS: Record<string, Record<string, unknown>> = {
  "wiki.page.delete": { pageId: "w1", expectedRevision: 2 },
  "projects.setName": { projectId: "p1", name: "N" },
  "projects.member.assign": {
    projectId: "p1",
    targetType: "department",
    targetId: "d1",
    role: "member",
  },
  "ticket.setAssignee": {
    ticketId: "t1",
    targetType: "person",
    targetId: "u",
    expectedAssigneeId: null,
    expectedAssigneeGroupId: null,
  },
  "ticket.assignMilestone": {
    ticketId: "t1",
    milestoneId: "m1",
    expectedMilestoneId: null,
  },
  "ticket.delete": { ticketId: "t1" },
  "milestone.delete": { projectId: "p1", milestoneId: "m1" },
  "ticket.setTags": { ticketId: "t1", tagIds: [], expectedTagIds: [] },
  "ticket.setDepartments": {
    ticketId: "t1",
    departmentIds: [],
    expectedDepartmentIds: [],
  },
  "milestone.initiative.add": {
    projectId: "p1",
    milestoneId: "m1",
    initiativeId: "i1",
  },
  "milestone.initiative.remove": {
    projectId: "p1",
    milestoneId: "m1",
    initiativeId: "i1",
  },
  "wiki.page.setAnchors": { pageId: "w1", anchors: [], expectedAnchors: [] },
};

function write(
  operation: string,
  extra: Record<string, unknown> = {},
): Promise<unknown> {
  return createService().handle(identity, operation, {
    operationId: "op",
    ...WRITE_PARAMETERS[operation],
    ...extra,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transactionRun.mockImplementation(
    async (run: { work: (context: AgentTaskContext) => Promise<object> }) => ({
      actor: { id: "user" },
      ...(await run.work(taskContext)),
    }),
  );
  const changed = { id: "r1", projectId: "p1", changed: true };
  for (const apply of [
    mocks.applyProject,
    mocks.applyAnchors,
    mocks.applyTags,
    mocks.applyDepartments,
    mocks.applyInitiative,
    mocks.applyPlanning,
  ])
    apply.mockResolvedValue(changed);
  mocks.findUser.mockResolvedValue({
    id: "user",
    isActive: true,
    mustChangePassword: false,
  });
  mocks.readExtension.mockResolvedValue({ tags: [], total: 0 });
  mocks.resolveViewer.mockResolvedValue({ scope: "scope" });
  mocks.requirePage.mockResolvedValue({
    id: "w1",
    revision: 2,
    projectId: "p1",
  });
  mocks.findSubtreeIds.mockResolvedValue(["w1", "w2"]);
  mocks.findVisible.mockResolvedValue({ id: "w1" });
  mocks.canManagePage.mockReturnValue(true);
  mocks.permissions.mockResolvedValue({ canChangeDepartments: true });
});

describe("dispatch", () => {
  it("leaves unknown operations to others", async () => {
    expect(await createService().handle(identity, "other", {})).toBeNull();
  });

  it("translates domain errors", async () => {
    const cases: [Error, string][] = [
      [new WikiPageNotFoundError(), "NOT_FOUND"],
      [new WikiAccessDeniedError(), "FORBIDDEN"],
      [new ProjectManagementDeniedError(), "FORBIDDEN"],
      [new WikiValidationError("commentRequired"), "INVALID_REQUEST"],
      [new ProjectDepartmentError("departmentRequired"), "INVALID_REQUEST"],
      [new WikiConflictError({} as unknown as WikiPage), "CONFLICT"],
    ];
    for (const [error, code] of cases) {
      mocks.readExtension.mockRejectedValueOnce(error);
      expect(
        await codeOf(createService().handle(identity, "tags.list", {})),
      ).toBe(code);
    }
    mocks.readExtension.mockRejectedValueOnce(new Error("boom"));
    expect(
      await failure(createService().handle(identity, "tags.list", {})),
    ).toEqual(new Error("boom"));
  });
});

describe("reads", () => {
  it("wraps the result and accepts a missing input", async () => {
    expect(
      await createService().handle(identity, "tags.list", undefined),
    ).toEqual({
      apiVersion: "1",
      result: { tags: [], total: 0 },
    });
  });

  it("refuses unknown parameters and non-object input", async () => {
    expect(
      await codeOf(
        createService().handle(identity, "tags.list", { projectId: "p" }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      await codeOf(createService().handle(identity, "tags.list", "text")),
    ).toBe("INVALID_REQUEST");
    expect(
      await codeOf(
        createService().handle(identity, "wiki.outline.read", {
          projectId: "p",
        }),
      ),
    ).toBe("INVALID_REQUEST");
  });

  it("accepts the selector of the operation", async () => {
    await createService().handle(identity, "wiki.outline.read", {
      pageId: "w1",
      limit: 5,
    });
    await createService().handle(identity, "projects.members.read", {
      projectId: "p1",
    });
    expect(mocks.readExtension).toHaveBeenCalledTimes(2);
  });

  it("delegates the ticket list to planning", async () => {
    readProjectTickets.mockResolvedValue({ apiVersion: "1", result: {} });
    await createService().handle(identity, "projects.tickets.list", {
      projectId: "p1",
    });
    expect(readProjectTickets).toHaveBeenCalledWith(identity, {
      projectId: "p1",
    });
  });

  it("refuses an unknown, inactive or password-bound account", async () => {
    for (const user of [
      null,
      { isActive: false, mustChangePassword: false },
      { isActive: true, mustChangePassword: true },
    ]) {
      mocks.findUser.mockResolvedValueOnce(user);
      expect(
        await failure(createService().handle(identity, "tags.list", {})),
      ).toBeInstanceOf(McpAuthorizationError);
    }
  });

  it("refuses a response above the size limit", async () => {
    mocks.readExtension.mockResolvedValue({ text: "x".repeat(1_048_577) });
    expect(
      await codeOf(createService().handle(identity, "tags.list", {})),
    ).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("writes", () => {
  it("refuses unknown and missing parameters and a bad operation id", async () => {
    expect(await codeOf(write("ticket.delete", { stray: 1 }))).toBe(
      "INVALID_REQUEST",
    );
    expect(
      await codeOf(
        createService().handle(identity, "ticket.delete", {
          operationId: "op",
        }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(await codeOf(write("ticket.delete", { operationId: 5 }))).toBe(
      "INVALID_REQUEST",
    );
  });

  it("ignores the legacy confirmation of a deletion only", async () => {
    await write("ticket.delete", { confirmation: "DELETE" });
    expect(lastRun().request).not.toHaveProperty("confirmation");
    expect(await codeOf(write("ticket.setTags", { confirmation: "x" }))).toBe(
      "INVALID_REQUEST",
    );
  });
});

describe("write effects", () => {
  it("demands the write right for ticket changes and initiative links", async () => {
    const expected: [string, boolean][] = [
      ["ticket.delete", false],
      ["ticket.setTags", true],
      ["milestone.initiative.add", true],
      ["milestone.delete", false],
      ["projects.setName", false],
    ];
    for (const [operation, needs] of expected) {
      await write(operation);
      expect(lastRun().needsWriteRight).toBe(needs);
    }
  });

  it("routes each operation to its implementation", async () => {
    const routes: [string, ReturnType<typeof vi.fn>][] = [
      ["projects.setName", mocks.applyProject],
      ["wiki.page.setAnchors", mocks.applyAnchors],
      ["ticket.setTags", mocks.applyTags],
      ["ticket.setDepartments", mocks.applyDepartments],
      ["milestone.initiative.add", mocks.applyInitiative],
      ["milestone.initiative.remove", mocks.applyInitiative],
      ["ticket.delete", mocks.applyPlanning],
    ];
    for (const [operation, apply] of routes) {
      apply.mockClear();
      await write(operation);
      expect(apply).toHaveBeenCalledOnce();
    }
  });

  it("announces the result and invalidates caches by effect", async () => {
    expect(await write("ticket.setAssignee")).toEqual({
      apiVersion: "1",
      result: { id: "r1", projectId: "p1", changed: true },
    });
    expect(announce).toHaveBeenCalledWith(
      expect.objectContaining({
        published: { id: "published" },
        event: { type: "ticket.updated", id: "r1" },
      }),
    );
    expect(cache.invalidateProject).toHaveBeenCalledWith("p1");
    await write("ticket.assignMilestone");
    await write("milestone.delete");
    await write("milestone.initiative.remove");
    await write("wiki.page.setAnchors");
    const events = announce.mock.calls.map(
      (call: unknown[]) => (call[0] as { event: unknown }).event,
    );
    expect(events).toContainEqual({ type: "milestone.updated", id: "r1" });
    expect(events).toContainEqual({ type: "wiki.page.updated", id: "r1" });
  });

  it("emits no event when nothing changed, and invalidates a project change", async () => {
    mocks.applyPlanning.mockResolvedValue({
      id: "r1",
      projectId: null,
      changed: false,
    });
    await write("ticket.delete");
    expect(cache.invalidateWorkItems).not.toHaveBeenCalled();
    mocks.applyProject.mockResolvedValue({
      id: "p9",
      projectId: null,
      changed: true,
    });
    await write("projects.setName");
    expect(cache.invalidateWorkItems).toHaveBeenCalledOnce();
    expect(cache.invalidateProject).not.toHaveBeenCalled();
    mocks.applyAnchors.mockResolvedValue({
      id: "p9",
      projectId: "p1",
      changed: true,
    });
    mocks.applyTags.mockResolvedValue({
      id: "p9",
      projectId: "p1",
      changed: false,
    });
    await write("ticket.setTags");
    expect(announce).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: null }),
    );
  });
});

describe("wiki deletion", () => {
  it("moves a page and its subtree to the trash", async () => {
    expect(await write("wiki.page.delete")).toEqual({
      apiVersion: "1",
      result: {
        id: "w1",
        projectId: "p1",
        changed: true,
        affectedCount: 2,
        recursive: true,
        disposition: "trash",
      },
    });
    expect(mocks.trashDelete).toHaveBeenCalled();
  });

  it("refuses a bad or outdated expected revision", async () => {
    for (const expectedRevision of [0, 1.5, "2"])
      expect(
        await codeOf(write("wiki.page.delete", { expectedRevision })),
      ).toBe("INVALID_REQUEST");
    expect(
      await codeOf(write("wiki.page.delete", { expectedRevision: 3 })),
    ).toBe("CONFLICT");
  });
});

describe("replay authorization", () => {
  async function revisit(
    operation: string,
    stored: Record<string, unknown>,
    parameters: Record<string, unknown> = {},
  ): Promise<void> {
    await write(operation, parameters);
    await lastRun().revisit(taskContext, stored);
  }

  it("checks the project and the stored ticket", async () => {
    await revisit("ticket.setTags", { id: "t1", projectId: "p1" });
    expect(projects.getById).toHaveBeenCalled();
    expect(tasks.getById).toHaveBeenCalled();
    await revisit("ticket.delete", { id: "t1", projectId: null });
    expect(tasks.requireArchivableWorkItem).toHaveBeenCalledWith(
      taskContext.actor,
      "t1",
    );
  });

  it("checks a milestone against its project", async () => {
    await revisit("milestone.delete", { id: "m1", projectId: "p1" });
    tasks.requireArchivableMilestone.mockResolvedValueOnce({ projectId: "x" });
    expect(
      await codeOf(revisit("milestone.delete", { id: "m1", projectId: "p1" })),
    ).toBe("NOT_FOUND");
  });

  it("checks an initiative link only when it names the initiative", async () => {
    tasks.getById.mockClear();
    await revisit("milestone.initiative.add", { id: "m1", projectId: "p1" });
    expect(tasks.getById).not.toHaveBeenCalled();
    await revisit("milestone.initiative.add", {
      id: "m1",
      projectId: "p1",
      relatedId: "i1",
    });
    expect(tasks.getById).toHaveBeenCalledOnce();
  });

  it("checks project writes and department changes", async () => {
    await revisit("projects.setName", { id: "p1", projectId: null });
    projects.canWriteProject.mockResolvedValueOnce(false);
    expect(
      await codeOf(revisit("projects.setName", { id: "p1", projectId: "p1" })),
    ).toBe("FORBIDDEN");
    await revisit(
      "projects.member.assign",
      { id: "p1", projectId: "p1" },
      { targetType: "department" },
    );
    mocks.permissions.mockResolvedValueOnce({ canChangeDepartments: false });
    expect(
      await codeOf(
        revisit(
          "projects.member.assign",
          { id: "p1", projectId: "p1" },
          { targetType: "department" },
        ),
      ),
    ).toBe("FORBIDDEN");
    await revisit(
      "projects.member.assign",
      { id: "p1", projectId: "p1" },
      { targetType: "person" },
    );
  });

  it("checks that the stored wiki page is still manageable", async () => {
    await revisit("wiki.page.delete", { id: "w1", projectId: null });
    expect(mocks.findVisible).toHaveBeenLastCalledWith("scope", "w1", {
      includeDeleted: true,
    });
    await revisit("wiki.page.setAnchors", { id: "w1", projectId: null });
    expect(mocks.findVisible).toHaveBeenLastCalledWith("scope", "w1", {
      includeDeleted: false,
    });
    mocks.findVisible.mockResolvedValueOnce(null);
    expect(
      await codeOf(revisit("wiki.page.delete", { id: "w1", projectId: null })),
    ).toBe("NOT_FOUND");
    mocks.canManagePage.mockReturnValueOnce(false);
    expect(
      await codeOf(revisit("wiki.page.delete", { id: "w1", projectId: null })),
    ).toBe("FORBIDDEN");
  });
});

describe("construction", () => {
  it("runs for the chosen agent surface", () => {
    expect(
      new AgentExtensionService({
        database: scopedDatabase,
        planning: { readProjectTickets },
        announcer: { announce } as unknown as AgentTicketAnnouncer,
        cache: cache as unknown as ServerCache,
        channel: "chat",
      }),
    ).toBeInstanceOf(AgentExtensionService);
  });
});
