import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { WikiPageNotFoundError } from "@/backend/error/WikiErrors";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { AgentWikiReadService } from "./AgentWikiReadService";

import type { Mock } from "vitest";
import type { WikiSearchService } from "@/backend/service/wiki/WikiSearchService";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const actor = { id: "u" } as unknown as User;

interface PageFixture {
  id: string;
  title: string;
  content: string;
  revision: number;
  parentId: null;
  scope: string;
  projectId: string;
  icon: null;
  cover: null;
}

interface SearchHit {
  id: string;
  title: string;
  snippet: string;
}

type SearchMock = Mock<
  (...args: Parameters<WikiSearchService["search"]>) => Promise<{
    results: SearchHit[];
    total: number;
  }>
>;

interface BuiltService {
  service: AgentWikiReadService;
  search: SearchMock;
  findAnchors: Mock<() => Promise<{ kind: string; targetId: string }[]>>;
}

type ServiceDependencies = ConstructorParameters<typeof AgentWikiReadService>;

function page(content = "hello\nworld"): PageFixture {
  return {
    id: "p1",
    title: "T",
    content,
    revision: 3,
    parentId: null,
    scope: "project",
    projectId: "pr",
    icon: null,
    cover: null,
  };
}

function build(options: {
  read?: ReturnType<typeof vi.fn>;
  anchors?: boolean;
  nodes?: {
    id: string;
    title: string;
    parentId: string | null;
    projectId: string;
  }[];
  results?: SearchHit[];
}): BuiltService {
  const readWithoutVisit = options.read ?? vi.fn(async () => page());
  const search = vi.fn(
    async (...[,]: Parameters<WikiSearchService["search"]>) => ({
      results: options.results ?? [],
      total: (options.results ?? []).length,
    }),
  );
  const findAnchors = vi.fn(async () => [{ kind: "milestone", targetId: "m" }]);
  const reads: unknown = {
    readWithoutVisit,
    visibleNodes: vi.fn(async () => options.nodes ?? []),
  };
  const searches: unknown = { search };
  const anchors: unknown = options.anchors ? { findAnchors } : undefined;
  const service = new AgentWikiReadService(
    reads as ServiceDependencies[0],
    searches as ServiceDependencies[1],
    anchors as ServiceDependencies[2],
  );
  return { service, search, findAnchors };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe("AgentWikiReadService.read", () => {
  it("reads a page without anchors", async () => {
    const { service } = build({});
    expect(await service.read(actor, "p1")).toMatchObject({
      id: "p1",
      anchors: [],
      revision: 3,
    });
  });

  it("reads anchors when available", async () => {
    const { service, findAnchors } = build({ anchors: true });
    expect((await service.read(actor, "p1")).anchors).toHaveLength(1);
    expect(findAnchors).toHaveBeenCalledWith("p1");
  });

  it("maps missing pages, rejects big content, rethrows others", async () => {
    const missing = build({
      read: vi.fn(async () => {
        throw new WikiPageNotFoundError();
      }),
    });
    expect(await failure(missing.service.read(actor, "x"))).toMatchObject({
      code: "NOT_FOUND",
    });
    const big = build({
      read: vi.fn(async () =>
        page("a".repeat(PAGES_AGENT_LIMITS.wikiContentBytes + 1)),
      ),
    });
    expect(await failure(big.service.read(actor, "x"))).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
    const boom = new Error("boom");
    const other = build({
      read: vi.fn(async () => {
        throw boom;
      }),
    });
    expect(await failure(other.service.read(actor, "x"))).toBe(boom);
  });
});

describe("AgentWikiReadService.readRange", () => {
  const range = {
    start: { line: 1, column: 1 },
    end: null,
    maxCharacters: 100,
  };

  it("reads a passage", async () => {
    const { service } = build({});
    expect(await service.readRange(actor, "p1", range)).toMatchObject({
      pageId: "p1",
      link: "/wiki/p1",
      revision: 3,
    });
  });

  it("maps missing pages and rethrows others", async () => {
    const missing = build({
      read: vi.fn(async () => {
        throw new WikiPageNotFoundError();
      }),
    });
    expect(
      await failure(missing.service.readRange(actor, "x", range)),
    ).toBeInstanceOf(AgentOperationError);
    const boom = new Error("boom");
    const other = build({
      read: vi.fn(async () => {
        throw boom;
      }),
    });
    expect(await failure(other.service.readRange(actor, "x", range))).toBe(
      boom,
    );
  });
});

describe("AgentWikiReadService.tree", () => {
  const nodes = [
    { id: "a", title: "A", parentId: null, projectId: "p1" },
    { id: "b", title: "B", parentId: "a", projectId: "p1" },
    { id: "c", title: "C", parentId: "hidden", projectId: "p2" },
  ];

  it("lists all nodes and hides unknown parents", async () => {
    const { service } = build({ nodes });
    const tree = await service.tree(actor);
    expect(tree.total).toBe(3);
    expect(tree.truncated).toBe(false);
    expect(tree.nodes.map((node) => node.parentId)).toEqual([null, "a", null]);
  });

  it("filters by project and honors a window", async () => {
    const { service } = build({ nodes });
    expect((await service.tree(actor, "p1")).total).toBe(2);
    const first = await service.tree(actor, undefined, {
      limit: 1,
      context: "ctx",
    });
    expect(first.truncated).toBe(true);
    expect(first.nextCursor).not.toBeNull();
  });
});

describe("AgentWikiReadService.search", () => {
  const results = [
    { id: "a", title: "A", snippet: "x".repeat(300) },
    { id: "b", title: "B", snippet: "short" },
  ];

  it("searches the instance and shortens snippets", async () => {
    const { service, search } = build({ results });
    const found = await service.search(actor, "q");
    expect(found.results[0]?.snippet).toHaveLength(
      PAGES_AGENT_LIMITS.snippetCharacters,
    );
    expect(found.truncated).toBe(false);
    expect(search.mock.calls[0]?.[1]).toMatchObject({ location: null });
  });

  it("searches a project with a window", async () => {
    const { service, search } = build({ results });
    const found = await service.search(actor, "q", "pr", {
      limit: 1,
      context: "c",
    });
    expect(found.truncated).toBe(true);
    expect(search.mock.calls[0]?.[1]).toMatchObject({ location: "project:pr" });
  });
});
