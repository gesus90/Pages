import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationRouter } from "./AgentOperationRouter";

import type { AgentOperationDependencies } from "./AgentOperationRouter";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  findAll: vi.fn(),
  scope: vi.fn(),
  account: vi.fn(),
  read: vi.fn(),
  tree: vi.fn(),
  search: vi.fn(),
  readRange: vi.fn(),
  plan: vi.fn(),
  createAccess: vi.fn(),
  visibility: { current: null as null | ((user: User) => Promise<unknown>) },
  accountOf: {
    current: null as null | ((id: string) => Promise<unknown>),
  },
}));

vi.mock("@/backend/service/project/ProjectAccessService", () => ({
  ProjectAccessService: class {
    public findAll = mocks.findAll;
    public scope = mocks.scope;
    public account = mocks.account;
  },
}));
vi.mock("@/backend/service/wiki/WikiAccess", () => ({
  WikiAccess: class {
    public constructor(deps: {
      workItemVisibility: (user: User) => Promise<unknown>;
    }) {
      mocks.visibility.current = deps.workItemVisibility;
    }
  },
}));
vi.mock("@/backend/auth/PermissionService", () => ({
  PermissionService: class {
    public constructor(account: (id: string) => Promise<unknown>) {
      mocks.accountOf.current = account;
    }
  },
}));
vi.mock("@/backend/service/wiki/WikiReadService", () => ({
  WikiReadService: class {},
}));
vi.mock("@/backend/service/wiki/WikiSearchService", () => ({
  WikiSearchService: class {},
}));
vi.mock("@/backend/service/wiki/WikiTrashService", () => ({
  WikiTrashService: class {},
}));
vi.mock("./AgentWikiReadService", () => ({
  AgentWikiReadService: class {
    public read = mocks.read;
    public tree = mocks.tree;
    public search = mocks.search;
    public readRange = mocks.readRange;
  },
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: mocks.createAccess,
}));
vi.mock("./WikiImportPlanner", () => ({
  WikiImportPlanner: class {
    public plan = mocks.plan;
  },
}));

const identity: AgentIdentity = {
  userId: "user-1",
  isAdmin: false,
  permissions: [],
};

const actor: User = {
  id: "user-1",
  username: "agent",
  displayName: "Agent",
  role: "employee",
  isActive: true,
  mustChangePassword: false,
};

function project(id: string, name: string): object {
  return {
    id,
    name,
    description: "",
    status: "active",
    progress: 0,
    startDate: null,
    targetDate: null,
  };
}

function build(
  extra: object = {},
  user: User | null = actor,
): AgentOperationRouter {
  return new AgentOperationRouter({
    projects: {},
    wiki: { anchors: {} },
    users: { getById: async () => user },
    ...extra,
  } as unknown as AgentOperationDependencies);
}

function call(
  router: AgentOperationRouter,
  operation: string,
  parameters?: unknown,
): ReturnType<AgentOperationRouter["handle"]> {
  return router.handle(identity, { operation, parameters });
}

const invalid = { code: "INVALID_REQUEST" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findAll.mockResolvedValue([project("b", "Beta"), project("a", "Beta")]);
});

describe("AgentOperationRouter project reads", () => {
  it("lists projects sorted by name and then identifier", async () => {
    mocks.findAll.mockResolvedValue([
      project("b", "Beta"),
      project("a", "Beta"),
      project("c", "Alpha"),
    ]);
    const response = await call(build(), "projects.list");
    expect(response).toEqual({
      apiVersion: "1",
      result: {
        projects: [
          { id: "c", name: "Alpha", status: "active" },
          { id: "a", name: "Beta", status: "active" },
          { id: "b", name: "Beta", status: "active" },
        ],
        total: 3,
        truncated: false,
      },
    });
  });

  it("truncates a long project list", async () => {
    mocks.findAll.mockResolvedValue(
      Array.from({ length: 101 }, (_, index) => project(`p${index}`, "Same")),
    );
    const response = await call(build(), "projects.list", {});
    expect(response).toMatchObject({
      result: { total: 101, truncated: true },
    });
  });

  it("resolves a project by its exact name", async () => {
    mocks.findAll.mockResolvedValue([project("a", "Alpha")]);
    await expect(
      call(build(), "projects.resolve", { name: " Alpha " }),
    ).resolves.toEqual({
      apiVersion: "1",
      result: { id: "a", name: "Alpha" },
    });
  });

  it("reports an unknown name as missing", async () => {
    await expect(
      call(build(), "projects.resolve", { name: "Nothing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists the candidates of an ambiguous name", async () => {
    await expect(
      call(build(), "projects.resolve", { name: "Beta" }),
    ).rejects.toMatchObject({
      code: "AMBIGUOUS",
      details: {
        candidates: [
          { id: "a", name: "Beta" },
          { id: "b", name: "Beta" },
        ],
        truncated: false,
      },
    });
    mocks.findAll.mockResolvedValue(
      Array.from({ length: 101 }, (_, index) => project(`p${index}`, "Beta")),
    );
    await expect(
      call(build(), "projects.resolve", { name: "Beta" }),
    ).rejects.toMatchObject({ details: { truncated: true } });
  });

  it("reads a project with the revision of the management", async () => {
    const projectRevision = vi.fn(async () => 4);
    const management = {
      audited: vi.fn(
        async (
          ...args: [AgentIdentity, unknown, unknown, () => Promise<unknown>]
        ) => args[3](),
      ),
      handle: vi.fn(async () => null),
      projectRevision,
    };
    const response = await call(build({ management }), "projects.read", {
      projectId: "a",
    });
    expect(response).toMatchObject({ result: { id: "a", revision: 4 } });
    expect(management.audited).toHaveBeenCalledTimes(1);
    expect(projectRevision).toHaveBeenCalledWith(identity, "a");
  });

  it("reads a project without a management and reports a missing one", async () => {
    const response = await call(build(), "projects.read", { projectId: "a" });
    expect(response).toMatchObject({ result: { id: "a" } });
    await expect(
      call(build(), "projects.read", { projectId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("AgentOperationRouter validation", () => {
  it.each([
    {
      label: "unknown operation",
      operation: "no.such.operation",
      parameters: {},
    },
    { label: "array parameters", operation: "projects.list", parameters: [] },
    {
      label: "unknown parameter",
      operation: "projects.list",
      parameters: { extra: 1 },
    },
    {
      label: "blank text",
      operation: "projects.resolve",
      parameters: { name: "  " },
    },
    {
      label: "non-text value",
      operation: "projects.resolve",
      parameters: { name: 3 },
    },
    {
      label: "overlong text",
      operation: "projects.resolve",
      parameters: { name: "x".repeat(201) },
    },
  ])("refuses $label", async ({ operation, parameters }) => {
    await expect(call(build(), operation, parameters)).rejects.toMatchObject(
      invalid,
    );
  });

  it("refuses an inactive account, a missing one and one that must change its password", async () => {
    for (const user of [
      { ...actor, isActive: false },
      null,
      { ...actor, mustChangePassword: true },
    ])
      await expect(
        call(build({}, user), "projects.list"),
      ).rejects.toMatchObject({ status: 401 });
  });
});

describe("AgentOperationRouter wiki reads", () => {
  it("reads a page and wires the visibility and the account lookup", async () => {
    mocks.read.mockResolvedValue({ id: "page" });
    mocks.scope.mockResolvedValue({ visibility: "visible" });
    mocks.account.mockResolvedValue("account");
    await expect(
      call(build(), "wiki.page.read", { pageId: "page" }),
    ).resolves.toEqual({ apiVersion: "1", result: { id: "page" } });
    await expect(mocks.visibility.current?.(actor)).resolves.toBe("visible");
    await expect(mocks.accountOf.current?.("other")).resolves.toBe("account");
    expect(mocks.account).toHaveBeenCalledWith({ ...actor, id: "other" });
  });

  it("reads the tree and searches with and without a project", async () => {
    mocks.tree.mockResolvedValue({ nodes: [] });
    mocks.search.mockResolvedValue({ hits: [] });
    await call(build(), "wiki.tree.read", { cursor: "c", limit: 5 });
    expect(mocks.tree).toHaveBeenCalledWith(
      actor,
      undefined,
      expect.objectContaining({ cursor: "c", limit: 5 }),
    );
    await call(build(), "wiki.search", { text: "needle", projectId: "a" });
    expect(mocks.search).toHaveBeenCalledWith(
      actor,
      "needle",
      "a",
      expect.objectContaining({
        context: JSON.stringify(["user-1", "wiki.search", "a", "needle"]),
      }),
    );
  });

  it("reads a passage of a page", async () => {
    mocks.readRange.mockResolvedValue({ text: "passage" });
    await expect(
      call(build(), "wiki.page.readRange", {
        pageId: "0a8b7e0e-5b1d-4f0a-9d5c-3b7c1a2f4e6d",
        start: { line: 1 },
      }),
    ).resolves.toEqual({ apiVersion: "1", result: { text: "passage" } });
  });

  it("plans a wiki import for the actor", async () => {
    mocks.plan.mockResolvedValue({ apiVersion: "1", result: {} });
    await call(build(), "wiki.import.plan", { files: [] });
    expect(mocks.plan).toHaveBeenCalledWith(actor, { files: [] });
    expect(mocks.createAccess).toHaveBeenCalledTimes(1);
  });

  it("limits the size of a response, with a larger envelope for a page", async () => {
    mocks.read.mockResolvedValue({ content: "x".repeat(2_000_000) });
    await expect(
      call(build(), "wiki.page.read", { pageId: "page" }),
    ).resolves.toMatchObject({ apiVersion: "1" });
    mocks.read.mockResolvedValue({ content: "x".repeat(7_000_000) });
    await expect(
      call(build(), "wiki.page.read", { pageId: "page" }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    mocks.tree.mockResolvedValue({ content: "x".repeat(2_000_000) });
    await expect(call(build(), "wiki.tree.read", {})).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
  });
});

describe("AgentOperationRouter upload", () => {
  it("forwards an upload preparation to the writes", async () => {
    const prepare = vi.fn(async () => ({ apiVersion: "1" }));
    await build({ writes: { prepare } }).prepareUpload(identity, "token", {});
    expect(prepare).toHaveBeenCalledWith(identity, "token", {});
  });

  it("refuses an upload preparation without writes", async () => {
    await expect(
      build().prepareUpload(identity, "token", {}),
    ).rejects.toMatchObject(invalid);
  });
});
