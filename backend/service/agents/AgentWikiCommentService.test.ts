import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import {
  WikiAccessDeniedError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { AgentWikiCommentService } from "./AgentWikiCommentService";

import type { AgentWikiCommentDependencies } from "./AgentWikiCommentService";
import type { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type { AgentIdentity } from "@/definition/McpAuthorization";

const h = vi.hoisted(() => ({
  findUser: vi.fn(),
  resolve: vi.fn(),
  access: vi.fn(),
  findOperation: vi.fn(),
  insertOperation: vi.fn<AgentOperationKeyRepository["insert"]>(),
  require: vi.fn(),
  findComment: vi.fn(),
  listByPage: vi.fn(),
  list: vi.fn(),
  add: vi.fn(),
  edit: vi.fn(),
  resolveComment: vi.fn(),
  remove: vi.fn(),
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
    public comments = { find: h.findComment, listByPage: h.listByPage };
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
vi.mock("@/backend/service/wiki/WikiCommentService", () => ({
  COMMENT_QUOTE_LENGTH: 500,
  WikiCommentService: class {
    public list = h.list;
    public add = h.add;
    public edit = h.edit;
    public resolve = h.resolveComment;
    public remove = h.remove;
  },
}));

const identity = { userId: "u1" } as unknown as AgentIdentity;
const publish = vi.fn();
const transaction = {};

function service(channel?: "chat"): AgentWikiCommentService {
  return new AgentWikiCommentService({
    database: {
      transaction: async (task: (tx: unknown) => unknown) => task(transaction),
    },
    events: { publish },
    channel,
  } as unknown as AgentWikiCommentDependencies);
}

function comment(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "c1",
    pageId: "p1",
    parentId: null,
    authorId: "u1",
    authorName: "A",
    body: "text",
    quote: null,
    isStale: false,
    createdAt: "t",
    updatedAt: "t",
    resolvedAt: null,
    resolvedByName: null,
    canEdit: true,
    canChange: true,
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

beforeEach(() => {
  vi.resetAllMocks();
  h.findUser.mockResolvedValue({
    id: "u1",
    isActive: true,
    mustChangePassword: false,
  });
  h.resolve.mockResolvedValue({ scope: {} });
  h.access.mockReturnValue({ resolve: h.resolve });
  h.findOperation.mockResolvedValue(null);
  h.findComment.mockResolvedValue(comment());
});

describe("AgentWikiCommentService.read", () => {
  const threads = [
    { comment: comment(), replies: [comment({ id: "r1", parentId: "c1" })] },
    { comment: comment({ id: "c2", resolvedAt: "x" }), replies: [] },
  ];

  it("lists threads with replies", async () => {
    h.list.mockResolvedValue(threads);
    const response = await service().read(identity, { pageId: "p1", limit: 5 });
    expect(response.result).toMatchObject({
      pageId: "p1",
      link: "/wiki/p1",
      total: 2,
    });
    const first = (
      response.result as unknown as {
        threads: { replies: { parentId: string }[] }[];
      }
    ).threads[0];
    expect(first?.replies[0]?.parentId).toBe("c1");
  });

  it("rejects unknown parameters and bad account", async () => {
    expect(
      await failure(service().read(identity, { pageId: "p1", x: 1 })),
    ).toBeInstanceOf(AgentOperationError);
    h.findUser.mockResolvedValue(null);
    expect(
      await failure(service("chat").read(identity, { pageId: "p1" })),
    ).toBeInstanceOf(McpAuthorizationError);
  });

  it("translates list failures", async () => {
    h.list.mockRejectedValue(new WikiPageNotFoundError());
    expect(
      await failure(service().read(identity, { pageId: "p1" })),
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects an oversized response", async () => {
    h.list.mockResolvedValue([
      {
        comment: comment({
          body: "a".repeat(PAGES_AGENT_LIMITS.responseBytes),
        }),
        replies: [],
      },
    ]);
    expect(
      await failure(service().read(identity, { pageId: "p1" })),
    ).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("AgentWikiCommentService.apply add", () => {
  const add = { operationId: "op", pageId: "p1", body: "hi" };

  it("adds a comment and announces it", async () => {
    h.add.mockResolvedValue(comment());
    const response = await service().apply(identity, "wiki.comment.add", add);
    expect(response.result).toMatchObject({
      commentId: "c1",
      link: "/wiki/p1#comment-c1",
    });
    expect(h.insertOperation).toHaveBeenCalled();
    expect(h.record).toHaveBeenCalledWith(transaction, {
      type: "wiki.comments.changed",
      id: "p1",
    });
    expect(publish).toHaveBeenCalled();
  });

  it("replays a stored result without announcing", async () => {
    h.add.mockResolvedValue(comment());
    await service().apply(identity, "wiki.comment.add", add);
    const [, , stored] = h.insertOperation.mock.calls[0] ?? [];
    h.findOperation.mockResolvedValue({
      operation: "wiki.comment.add",
      fingerprint: stored?.fingerprint,
      resultJson: stored?.resultJson,
    });
    publish.mockClear();
    h.record.mockClear();
    const response = await service().apply(identity, "wiki.comment.add", add);
    expect(response.result).toMatchObject({ commentId: "c1" });
    expect(h.require).toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("conflicts on operation or fingerprint mismatch", async () => {
    h.findOperation.mockResolvedValue({
      operation: "wiki.comment.edit",
      fingerprint: "x",
      resultJson: "{}",
    });
    expect(
      await failure(service().apply(identity, "wiki.comment.add", add)),
    ).toMatchObject({ code: "CONFLICT" });
    h.findOperation.mockResolvedValue({
      operation: "wiki.comment.add",
      fingerprint: "x",
      resultJson: "{}",
    });
    expect(
      await failure(service().apply(identity, "wiki.comment.add", add)),
    ).toMatchObject({ code: "CONFLICT" });
  });
});

describe("AgentWikiCommentService.apply edit", () => {
  const edit = { operationId: "op", commentId: "c1", body: " text " };

  it("skips an unchanged text of the author", async () => {
    const response = await service().apply(identity, "wiki.comment.edit", edit);
    expect(h.edit).not.toHaveBeenCalled();
    expect(response.result).toMatchObject({ action: "edited", changed: false });
    expect(publish).not.toHaveBeenCalled();
  });

  it("writes a different text or a text of another author", async () => {
    await service().apply(identity, "wiki.comment.edit", {
      ...edit,
      body: "new",
    });
    expect(h.edit).toHaveBeenCalledTimes(1);
    h.findComment.mockResolvedValue(comment({ authorId: "other" }));
    await service().apply(identity, "wiki.comment.edit", {
      ...edit,
      operationId: "o2",
    });
    expect(h.edit).toHaveBeenCalledTimes(2);
  });

  it("reports a missing comment", async () => {
    h.findComment.mockResolvedValue(null);
    expect(
      await failure(service().apply(identity, "wiki.comment.edit", edit)),
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("AgentWikiCommentService.apply resolve", () => {
  const resolve = { operationId: "op", commentId: "c1", resolved: true };

  it("resolves an open thread", async () => {
    const response = await service().apply(
      identity,
      "wiki.comment.resolve",
      resolve,
    );
    expect(h.resolveComment).toHaveBeenCalledWith(
      expect.anything(),
      "c1",
      true,
    );
    expect(response.result).toMatchObject({
      action: "resolved",
      changed: true,
    });
  });

  it("keeps a thread already in the requested state", async () => {
    h.findComment.mockResolvedValue(comment({ resolvedAt: "x" }));
    const response = await service().apply(
      identity,
      "wiki.comment.resolve",
      resolve,
    );
    expect(h.resolveComment).not.toHaveBeenCalled();
    expect(response.result).toMatchObject({ changed: false });
  });

  it("reopens a resolved thread", async () => {
    h.findComment.mockResolvedValue(comment({ resolvedAt: "x" }));
    const response = await service().apply(identity, "wiki.comment.resolve", {
      ...resolve,
      resolved: false,
    });
    expect(response.result).toMatchObject({
      action: "reopened",
      changed: true,
    });
  });

  it("refuses to resolve a reply", async () => {
    h.findComment.mockResolvedValue(comment({ parentId: "c0" }));
    expect(
      await failure(service().apply(identity, "wiki.comment.resolve", resolve)),
    ).toMatchObject({ code: "INVALID_REQUEST" });
  });
});

describe("AgentWikiCommentService.apply delete", () => {
  it("counts the removed thread", async () => {
    h.listByPage.mockResolvedValue([
      { id: "c1", parentId: null },
      { id: "r1", parentId: "c1" },
      { id: "x", parentId: null },
    ]);
    const response = await service().apply(identity, "wiki.comment.delete", {
      operationId: "op",
      commentId: "c1",
    });
    expect(h.remove).toHaveBeenCalledWith(expect.anything(), "c1");
    expect(response.result).toMatchObject({
      action: "deleted",
      deletedComments: 2,
    });
  });
});

describe("AgentWikiCommentService error translation", () => {
  const add = { operationId: "op", pageId: "p1", body: "hi" };

  it.each([
    [new WikiPageNotFoundError(), "NOT_FOUND"],
    [new WikiValidationError("INVALID_TITLE" as never), "INVALID_REQUEST"],
    [new WikiAccessDeniedError(), "FORBIDDEN"],
  ])("maps %s", async (error, code) => {
    h.add.mockRejectedValue(error);
    expect(
      await failure(service().apply(identity, "wiki.comment.add", add)),
    ).toMatchObject({ code });
  });

  it("rethrows unknown errors and rejects bad accounts", async () => {
    const boom = new Error("boom");
    h.add.mockRejectedValue(boom);
    expect(
      await failure(service().apply(identity, "wiki.comment.add", add)),
    ).toBe(boom);
    h.findUser.mockResolvedValue({ isActive: true, mustChangePassword: true });
    expect(
      await failure(service().apply(identity, "wiki.comment.add", add)),
    ).toBeInstanceOf(McpAuthorizationError);
  });
});
