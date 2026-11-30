import { beforeEach, describe, expect, it, vi } from "vitest";

import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { createAgentCursor } from "./AgentCursor";
import { AgentSourceSearchService } from "./AgentSourceSearchService";

import type { AgentSourceSearchDependencies } from "./AgentSourceSearchService";
import type { AgentIdentity } from "@/definition/McpAuthorization";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  resolve: vi.fn(),
  scope: vi.fn(),
  account: vi.fn(),
  wikiArguments: new Array<unknown>(),
}));

vi.mock("@/backend/error/../logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: vi.fn(),
}));
vi.mock(
  "@/backend/database/repositories/search/SearchEmbeddingRepository",
  () => ({
    SearchEmbeddingRepository: vi.fn(),
  }),
);
vi.mock(
  "@/backend/database/repositories/search/SourceSearchRepository",
  () => ({
    SourceSearchRepository: vi.fn(),
  }),
);
vi.mock("@/backend/database/repositories/wiki/WikiSearchRepository", () => ({
  WikiSearchRepository: vi.fn(),
}));
vi.mock("@/backend/service/search/HybridSearchService", () => ({
  HybridSearchService: vi.fn(function (this: Record<string, unknown>) {
    this.search = mocks.search;
  }),
}));
vi.mock("@/backend/service/project/ProjectAccessService", () => ({
  ProjectAccessService: vi.fn(function (this: Record<string, unknown>) {
    this.scope = mocks.scope;
    this.account = mocks.account;
  }),
}));
vi.mock("@/backend/service/wiki/WikiAccess", () => ({
  WikiAccess: vi.fn(function (
    this: Record<string, unknown>,
    ...rest: unknown[]
  ) {
    mocks.wikiArguments = rest;
    this.resolve = mocks.resolve;
  }),
}));

const identity = { userId: "u1" } as unknown as AgentIdentity;
const activeActor = { id: "u1", isActive: true, mustChangePassword: false };
const invalid: unknown = expect.objectContaining({ code: "INVALID_REQUEST" });

function service(actor: unknown = activeActor): AgentSourceSearchService {
  return new AgentSourceSearchService({
    database: {},
    users: { getById: vi.fn(async () => actor) },
    channel: "mcp",
    createModel: null,
  } as unknown as AgentSourceSearchDependencies);
}

function cursorFor(
  payload: unknown,
  question = "q",
  projectId: string | null = null,
): string {
  const context = JSON.stringify([
    "search.sources",
    "u1",
    question,
    projectId,
    null,
  ]);
  return createAgentCursor(context, JSON.stringify(payload));
}

const position = {
  keyRank: null,
  score: 1,
  sourceType: "ticket",
  sourceId: "t1",
  sectionIndex: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue({ scope: { projectIds: ["p1"] } });
  mocks.search.mockResolvedValue({ sections: [], next: null });
});

describe("AgentSourceSearchService.handle", () => {
  it("leaves other operations to other services", async () => {
    await expect(service().handle(identity, "x", {})).resolves.toBeNull();
  });

  it("answers a search with defaults and no continuation", async () => {
    const response = await service().handle(identity, "search.sources", {
      question: "  hello  ",
    });
    expect(response).toEqual({
      apiVersion: "1",
      result: { sections: [], nextCursor: null },
    });
    expect(mocks.search).toHaveBeenCalledWith(
      expect.objectContaining({
        question: "hello",
        projectId: null,
        sourceTypes: null,
        limit: 10,
        after: null,
      }),
    );
  });

  it("treats missing parameters as invalid", async () => {
    await expect(
      service().handle(identity, "search.sources", undefined),
    ).rejects.toThrow(invalid);
  });

  it("passes a project, source kinds in catalog order and a limit", async () => {
    await service().handle(identity, "search.sources", {
      question: "q",
      projectId: " p1 ",
      sourceTypes: ["wiki_page", "ticket"],
      limit: 5,
    });
    expect(mocks.search).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p1",
        sourceTypes: ["ticket", "wiki_page"],
        limit: 5,
      }),
    );
  });

  it("hands over a cursor for the next page", async () => {
    mocks.search.mockResolvedValue({ sections: [], next: position });
    const response = await service().handle(identity, "search.sources", {
      question: "q",
    });
    expect(response?.result).toMatchObject({
      nextCursor: expect.any(String) as string,
    });
  });

  it("continues after a valid cursor", async () => {
    await service().handle(identity, "search.sources", {
      question: "q",
      cursor: cursorFor(position),
    });
    expect(mocks.search).toHaveBeenCalledWith(
      expect.objectContaining({ after: position }),
    );
  });
});

describe("AgentSourceSearchService.handle cursors", () => {
  it.each([
    ["not an object", "5"],
    ["null", "null"],
    ["a bad key rank", JSON.stringify({ ...position, keyRank: -1 })],
    ["a bad score", JSON.stringify({ ...position, score: "x" })],
    ["an infinite score", '{"score":1e999}'],
    ["a bad kind", JSON.stringify({ ...position, sourceType: "x" })],
    ["a bad source id", JSON.stringify({ ...position, sourceId: 1 })],
    ["a bad index", JSON.stringify({ ...position, sectionIndex: 1.5 })],
    ["no JSON", "{"],
  ])("rejects a cursor with %s", async (label, raw) => {
    const context = JSON.stringify(["search.sources", "u1", "q", null, null]);
    await expect(
      service().handle(identity, "search.sources", {
        question: "q",
        cursor: createAgentCursor(context, raw),
      }),
    ).rejects.toThrow(invalid);
  });

  it("accepts a numeric key rank", async () => {
    await service().handle(identity, "search.sources", {
      question: "q",
      cursor: cursorFor({ ...position, keyRank: 2 }),
    });
    expect(mocks.search).toHaveBeenCalled();
  });

  it.each([
    ["an array", []],
    ["a string", "q"],
    ["null", null],
    ["an unknown key", { question: "q", other: 1 }],
    ["no question", {}],
    ["a number as question", { question: 1 }],
    ["an empty question", { question: "  " }],
    ["a long question", { question: "x".repeat(1001) }],
    ["an empty project", { question: "q", projectId: " " }],
    ["a number as project", { question: "q", projectId: 1 }],
    ["a long project", { question: "q", projectId: "p".repeat(201) }],
    ["no list of kinds", { question: "q", sourceTypes: "ticket" }],
    ["an empty list of kinds", { question: "q", sourceTypes: [] }],
    ["a repeated kind", { question: "q", sourceTypes: ["ticket", "ticket"] }],
    ["an unknown kind", { question: "q", sourceTypes: ["x"] }],
    ["a text limit", { question: "q", limit: "1" }],
    ["a fractional limit", { question: "q", limit: 1.5 }],
    ["a zero limit", { question: "q", limit: 0 }],
    ["a limit over the maximum", { question: "q", limit: 21 }],
    ["a non-string cursor", { question: "q", cursor: 5 }],
  ])("rejects %s", async (label, input) => {
    await expect(
      service().handle(identity, "search.sources", input),
    ).rejects.toThrow(invalid);
  });
});

describe("AgentSourceSearchService.handle access", () => {
  it.each([
    null,
    { isActive: false, mustChangePassword: false },
    { isActive: true, mustChangePassword: true },
  ])("rejects the account %j", async (actor) => {
    await expect(
      service(actor).handle(identity, "search.sources", { question: "q" }),
    ).rejects.toMatchObject({ code: "invalid_token", status: 401 });
  });

  it("hides a project outside the scope", async () => {
    await expect(
      service().handle(identity, "search.sources", {
        question: "q",
        projectId: "other",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses an oversized response", async () => {
    mocks.search.mockResolvedValue({
      sections: ["x".repeat(PAGES_AGENT_LIMITS.responseBytes)],
      next: null,
    });
    await expect(
      service().handle(identity, "search.sources", { question: "q" }),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("resolves the visibility and account of the reader through the project access", async () => {
    await service().handle(identity, "search.sources", { question: "q" });
    const [projects, permissions] = mocks.wikiArguments as [
      {
        workItemVisibility: (user: unknown) => Promise<unknown>;
      },
      { hasCapability: (user: unknown, capability: never) => Promise<boolean> },
    ];
    mocks.scope.mockResolvedValue({ visibility: "visible" });
    await expect(projects.workItemVisibility({ id: "u1" })).resolves.toBe(
      "visible",
    );
    mocks.account.mockResolvedValue({
      isActive: false,
      isAgent: true,
      hasAgentAdministratorRights: false,
      role: null,
    });
    await expect(
      permissions.hasCapability(activeActor, "x" as never),
    ).resolves.toBe(false);
    expect(mocks.account).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
    );
  });
});
