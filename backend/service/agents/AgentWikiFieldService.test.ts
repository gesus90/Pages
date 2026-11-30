import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import {
  WikiAccessDeniedError,
  WikiConflictError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { AgentWikiFieldService } from "./AgentWikiFieldService";

import type { AgentWikiFieldDependencies } from "./AgentWikiFieldService";
import type { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { WikiPage } from "@/definition/Wiki";

const h = vi.hoisted(() => ({
  findUser: vi.fn(),
  resolve: vi.fn(),
  access: vi.fn(),
  findSiblingIds: vi.fn(),
  findOperation: vi.fn(),
  insertOperation: vi.fn<AgentOperationKeyRepository["insert"]>(),
  require: vi.fn(),
  update: vi.fn(),
  setCover: vi.fn(),
  preview: vi.fn(),
  move: vi.fn(),
  record: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/events/PagesEventPublisher", () => ({
  recordPagesEvent: h.record,
}));
vi.mock("./AgentTransactionScope", () => ({ agentTransactionScope: vi.fn() }));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: (...args: unknown[]) => h.access(...args),
}));
vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public findById = h.findUser;
  },
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public writes = { findSiblingIds: h.findSiblingIds };
  },
}));
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = h.findOperation;
      public insert = h.insertOperation;
    },
  }),
);
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public require = h.require;
  },
}));
vi.mock("@/backend/service/wiki/WikiPageService", () => ({
  WikiPageService: class {
    public update = h.update;
  },
}));
vi.mock("@/backend/service/wiki/WikiCoverService", () => ({
  WikiCoverService: class {
    public setCover = h.setCover;
  },
}));
vi.mock("@/backend/service/wiki/WikiMoveService", () => ({
  WikiMoveService: class {
    public preview = h.preview;
    public move = h.move;
  },
}));

const identity = { userId: "u1" } as unknown as AgentIdentity;
const publish = vi.fn();
const transaction = {};

function service(channel?: "chat"): AgentWikiFieldService {
  return new AgentWikiFieldService({
    database: {
      transaction: async (task: (tx: unknown) => unknown) => task(transaction),
    },
    events: { publish },
    channel,
  } as unknown as AgentWikiFieldDependencies);
}

function page(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "p1",
    title: "T",
    content: "hello",
    icon: null,
    cover: null,
    revision: 2,
    parentId: null,
    projectId: "pr",
    ownerId: "o",
    scope: "project",
    ...overrides,
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

const base = { operationId: "op", pageId: "p1", expectedRevision: 2 };

beforeEach(() => {
  vi.resetAllMocks();
  h.findUser.mockResolvedValue({
    id: "u1",
    isActive: true,
    mustChangePassword: false,
  });
  h.resolve.mockResolvedValue({
    canWrite: true,
    scope: { projectIds: ["pr"] },
  });
  h.access.mockReturnValue({ resolve: h.resolve });
  h.findOperation.mockResolvedValue(null);
  h.require.mockResolvedValue(page());
});

describe("AgentWikiFieldService account checks", () => {
  it("rejects missing, inactive and password-change accounts", async () => {
    for (const account of [
      null,
      { isActive: false, mustChangePassword: false },
      { isActive: true, mustChangePassword: true },
    ]) {
      h.findUser.mockResolvedValueOnce(account);
      expect(
        await failure(
          service().apply(identity, "wiki.page.setTitle", {
            ...base,
            title: "x",
          }),
        ),
      ).toBeInstanceOf(McpAuthorizationError);
    }
  });

  it("rejects accounts without write right", async () => {
    h.resolve.mockResolvedValue({ canWrite: false, scope: { projectIds: [] } });
    expect(
      await failure(
        service().apply(identity, "wiki.page.setTitle", {
          ...base,
          title: "x",
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("AgentWikiFieldService replay", () => {
  const params = { ...base, title: "x" };

  it("returns a stored result without announcing", async () => {
    const first = service();
    h.update.mockResolvedValue({ revision: 3 });
    await first.apply(identity, "wiki.page.setTitle", params);
    const [, , stored] = h.insertOperation.mock.calls[0] ?? [];
    h.findOperation.mockResolvedValue({
      operation: "wiki.page.setTitle",
      fingerprint: stored?.fingerprint,
      resultJson: stored?.resultJson,
    });
    publish.mockClear();
    const response = await service("chat").apply(
      identity,
      "wiki.page.setTitle",
      params,
    );
    expect(response.result).toMatchObject({ pageId: "p1", revision: 3 });
    expect(publish).not.toHaveBeenCalled();
  });

  it("conflicts on another operation or fingerprint", async () => {
    h.findOperation.mockResolvedValue({
      operation: "wiki.page.setIcon",
      fingerprint: "x",
      resultJson: "{}",
    });
    expect(
      await failure(service().apply(identity, "wiki.page.setTitle", params)),
    ).toMatchObject({ code: "CONFLICT" });
    h.findOperation.mockResolvedValue({
      operation: "wiki.page.setTitle",
      fingerprint: "other",
      resultJson: "{}",
    });
    expect(
      await failure(service().apply(identity, "wiki.page.setTitle", params)),
    ).toMatchObject({ code: "CONFLICT" });
  });
});

describe("AgentWikiFieldService fields", () => {
  it("sets title, content and icon and announces a change", async () => {
    h.update.mockResolvedValue({ revision: 3 });
    for (const [operation, extra, key] of [
      ["wiki.page.setTitle", { title: "N" }, "title"],
      ["wiki.page.setContent", { content: "N" }, "content"],
      ["wiki.page.setIcon", { icon: "i" }, "icon"],
    ] as const) {
      h.update.mockClear();
      const response = await service().apply(identity, operation, {
        ...base,
        ...extra,
      });
      expect(response.result).toMatchObject({ changed: true, revision: 3 });
      expect(h.update.mock.calls[0]?.[2][key]).toBe(Object.values(extra)[0]);
    }
    expect(h.record).toHaveBeenCalledWith(transaction, {
      type: "wiki.page.updated",
      id: "p1",
    });
    expect(publish).toHaveBeenCalledWith({
      type: "wiki.page.updated",
      id: "p1",
    });
  });

  it("reports no change when the revision stays", async () => {
    h.update.mockResolvedValue({ revision: 2 });
    publish.mockClear();
    h.record.mockClear();
    const response = await service().apply(identity, "wiki.page.setTitle", {
      ...base,
      title: "x",
    });
    expect(response.result).toMatchObject({ changed: false });
    expect(h.record).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("conflicts on a stale revision", async () => {
    h.require.mockResolvedValue(page({ revision: 9 }));
    expect(
      await failure(
        service().apply(identity, "wiki.page.setTitle", {
          ...base,
          title: "x",
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });
  });
});

describe("AgentWikiFieldService patchContent", () => {
  const patch = {
    ...base,
    start: { line: 1, column: 1 },
    end: { line: 1, column: 3 },
    expectedText: "he",
    replacementText: "HE",
  };

  it("patches a range", async () => {
    h.update.mockResolvedValue({ revision: 3 });
    const response = await service().apply(
      identity,
      "wiki.page.patchContent",
      patch,
    );
    expect(h.update.mock.calls[0]?.[2].content).toBe("HEllo");
    expect(response.result).toMatchObject({ field: "content", changed: true });
    expect(response.result).not.toHaveProperty("after");
  });

  it("returns the text after on request", async () => {
    h.update.mockResolvedValue({ revision: 2 });
    const response = await service().apply(identity, "wiki.page.patchContent", {
      ...patch,
      includeAfter: true,
    });
    expect(response.result).toHaveProperty("after");
    expect(response.result).toMatchObject({ changed: false });
  });

  it("rejects a result over the byte limit", async () => {
    expect(
      await failure(
        service().apply(identity, "wiki.page.patchContent", {
          ...patch,
          replacementText: "a".repeat(PAGES_AGENT_LIMITS.wikiContentBytes + 1),
        }),
      ),
    ).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("AgentWikiFieldService cover", () => {
  const params = {
    operationId: "op",
    pageId: "p1",
    cover: { kind: "preset", preset: "ocean" },
  };

  it("sets a cover without a revision", async () => {
    h.setCover.mockResolvedValue({ kind: "preset", preset: "ocean" });
    h.require.mockResolvedValue(page({ revision: 9 }));
    const response = await service().apply(
      identity,
      "wiki.page.setCover",
      params,
    );
    expect(response.result).toMatchObject({
      field: "cover",
      changed: true,
      revision: 9,
    });
  });

  it("detects an unchanged and a removed cover", async () => {
    h.require.mockResolvedValue(
      page({ cover: { kind: "preset", preset: "ocean" } }),
    );
    h.setCover.mockResolvedValue({ kind: "preset", preset: "ocean" });
    expect(
      (await service().apply(identity, "wiki.page.setCover", params)).result,
    ).toMatchObject({ changed: false });
    h.setCover.mockResolvedValue(null);
    h.findOperation.mockResolvedValue(null);
    expect(
      (
        await service().apply(identity, "wiki.page.setCover", {
          ...params,
          cover: null,
        })
      ).result,
    ).toMatchObject({ changed: true, cover: null });
  });
});

const move = {
  ...base,
  projectId: "pr",
  parentId: null,
  beforeId: null,
};

function setPlaces(
  before: {
    parentId: string | null;
    projectId: string | null;
    list: string[];
  },
  after: {
    parentId: string | null;
    projectId: string | null;
    list: string[];
  },
): void {
  h.require.mockResolvedValueOnce(
    page({ parentId: before.parentId, projectId: before.projectId }),
  );
  h.preview.mockResolvedValue("same");
  h.findSiblingIds
    .mockResolvedValueOnce(before.list)
    .mockResolvedValueOnce(after.list);
  h.require.mockResolvedValueOnce(
    page({
      parentId: after.parentId,
      projectId: after.projectId,
      revision: 3,
    }),
  );
}

describe("AgentWikiFieldService move", () => {
  it("reports an unchanged place", async () => {
    setPlaces(
      { parentId: null, projectId: "pr", list: ["p1"] },
      { parentId: null, projectId: "pr", list: ["p1"] },
    );
    const response = await service().apply(identity, "wiki.page.move", move);
    expect(response.result).toMatchObject({
      field: "location",
      changed: false,
      visibility: "same",
    });
    expect(h.move).toHaveBeenCalled();
  });

  it("detects a change of parent, project or index", async () => {
    setPlaces(
      { parentId: null, projectId: "pr", list: ["p1"] },
      { parentId: "x", projectId: "pr", list: ["p1"] },
    );
    expect(
      (await service().apply(identity, "wiki.page.move", move)).result,
    ).toMatchObject({ changed: true });
    setPlaces(
      { parentId: null, projectId: "pr", list: ["p1"] },
      { parentId: null, projectId: "other", list: ["p1"] },
    );
    expect(
      (
        await service().apply(identity, "wiki.page.move", {
          ...move,
          operationId: "o2",
        })
      ).result,
    ).toMatchObject({ changed: true });
    setPlaces(
      { parentId: null, projectId: "pr", list: ["p1", "b"] },
      { parentId: null, projectId: "pr", list: ["b", "p1"] },
    );
    expect(
      (
        await service().apply(identity, "wiki.page.move", {
          ...move,
          operationId: "o3",
        })
      ).result,
    ).toMatchObject({ changed: true });
  });
});

describe("AgentWikiFieldService move validation", () => {
  it("rejects an invisible project", async () => {
    expect(
      await failure(
        service().apply(identity, "wiki.page.move", {
          ...move,
          projectId: "nope",
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  it("checks parent and sibling", async () => {
    h.require
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page({ scope: "private" }));
    expect(
      await failure(
        service().apply(identity, "wiki.page.move", {
          ...move,
          parentId: "par",
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    h.require
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page({ projectId: "elsewhere" }));
    expect(
      await failure(
        service().apply(identity, "wiki.page.move", {
          ...move,
          parentId: "par",
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    h.require
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page());
    h.preview.mockResolvedValue("same");
    h.findSiblingIds.mockResolvedValue([]);
    await service().apply(identity, "wiki.page.move", {
      ...move,
      parentId: "par",
      beforeId: "sib",
    });
    expect(h.require).toHaveBeenCalledWith(expect.anything(), "sib");
  });

  it("moves into a scope without a project", async () => {
    h.require.mockResolvedValue(page({ scope: "private", projectId: null }));
    h.preview.mockResolvedValue("only-me");
    h.findSiblingIds.mockResolvedValue([]);
    await service().apply(identity, "wiki.page.move", {
      ...move,
      projectId: null,
      scope: "private",
      parentId: "par",
    });
    expect(h.move.mock.calls[0]?.[2]).toMatchObject({ scope: "private" });
  });
});

describe("AgentWikiFieldService error translation", () => {
  it.each([
    [new WikiPageNotFoundError(), "NOT_FOUND"],
    [new WikiValidationError("INVALID_TITLE" as never), "INVALID_REQUEST"],
    [new WikiAccessDeniedError(), "FORBIDDEN"],
  ])("maps %s", async (error, code) => {
    h.update.mockRejectedValue(error);
    const failed = await failure(
      service().apply(identity, "wiki.page.setTitle", { ...base, title: "x" }),
    );
    expect(failed).toBeInstanceOf(AgentOperationError);
    expect(failed).toMatchObject({ code });
  });

  it("maps a wiki conflict and rethrows unknown errors", async () => {
    const savedPage: unknown = {};
    h.update.mockRejectedValue(new WikiConflictError(savedPage as WikiPage));
    expect(
      await failure(
        service().apply(identity, "wiki.page.setTitle", {
          ...base,
          title: "x",
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });
    const boom = new Error("boom");
    h.update.mockRejectedValue(boom);
    expect(
      await failure(
        service().apply(identity, "wiki.page.setTitle", {
          ...base,
          title: "x",
        }),
      ),
    ).toBe(boom);
  });
});
