import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { WikiPageNotFoundError } from "@/backend/error/WikiErrors";
import { WIKI_SCOPE } from "@/definition/Wiki";

import {
  readWikiImportParents,
  requireWikiImportPage,
  resolveWikiImportContext,
} from "./WikiImportContext";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { WikiImportContext } from "./WikiImportContext";

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public findById = mocks.findById;
  },
}));
vi.mock("@/backend/database/repositories/ProjectRepository", () => ({
  ProjectRepository: class {},
}));
vi.mock("@/backend/database/repositories/WikiRepository", () => ({
  WikiRepository: class {
    public readonly kind: string;
    public constructor(scope: unknown, kind: string) {
      this.kind = kind;
    }
  },
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: (transaction: unknown) => transaction,
}));
vi.mock("./AgentWikiAccess", () => ({
  createAgentWikiAccess: () => ({ resolve: mocks.resolve }),
}));

const TRANSACTION = {} as unknown as DatabaseTransaction;

function page(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    projectId: "p1",
    scope: WIKI_SCOPE.PROJECT,
    isTemplate: false,
    revision: 3,
    parentId: null,
    ...overrides,
  };
}

function contextOf(
  pages: Record<string, Record<string, unknown>>,
): WikiImportContext {
  return {
    projectId: "p1",
    viewer: { scope: { projectIds: ["p1"] } },
    wiki: {
      pages: {
        findVisible: (scope: unknown, id: string) =>
          Promise.resolve(pages[id] ?? null),
      },
    },
  } as unknown as WikiImportContext;
}

beforeEach(() => {
  mocks.findById.mockReset();
  mocks.resolve.mockReset();
});

describe("resolveWikiImportContext", () => {
  it.each([
    ["unknown", null],
    ["inactive", { isActive: false, mustChangePassword: false }],
    ["password-locked", { isActive: true, mustChangePassword: true }],
  ])("rejects an %s account", async (name, actor) => {
    mocks.findById.mockResolvedValue(actor);

    await expect(
      resolveWikiImportContext(TRANSACTION, "u1", "p1"),
    ).rejects.toBeInstanceOf(McpAuthorizationError);
  });

  it("rejects a project outside the viewer scope", async () => {
    mocks.findById.mockResolvedValue({
      isActive: true,
      mustChangePassword: false,
    });
    mocks.resolve.mockResolvedValue({ scope: { projectIds: ["other"] } });

    await expect(
      resolveWikiImportContext(TRANSACTION, "u1", "p1"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("resolves the transaction-local context", async () => {
    const actor = { isActive: true, mustChangePassword: false };
    const viewer = { scope: { projectIds: ["p1"] } };
    mocks.findById.mockResolvedValue(actor);
    mocks.resolve.mockResolvedValue(viewer);

    const context = await resolveWikiImportContext(TRANSACTION, "u1", "p1");

    expect(context).toMatchObject({ actor, viewer, projectId: "p1" });
    expect(context.wiki).toMatchObject({ kind: "mcp" });
  });
});

describe("readWikiImportParents", () => {
  it("returns no parents for the project root", async () => {
    await expect(readWikiImportParents(contextOf({}), null)).resolves.toEqual(
      [],
    );
  });

  it("reads the chain up to the root", async () => {
    const context = contextOf({
      a: page("a", { parentId: "b" }),
      b: page("b", { revision: 5 }),
    });

    await expect(readWikiImportParents(context, "a")).resolves.toEqual([
      { id: "a", revision: 3, parentId: "b" },
      { id: "b", revision: 5, parentId: null },
    ]);
  });

  it("propagates a missing page", async () => {
    await expect(
      readWikiImportParents(contextOf({}), "a"),
    ).rejects.toBeInstanceOf(WikiPageNotFoundError);
  });

  it.each([
    ["a foreign project", { projectId: "other" }],
    ["a non-project scope", { scope: WIKI_SCOPE.PRIVATE }],
  ])("rejects %s", async (name, overrides) => {
    await expect(
      readWikiImportParents(contextOf({ a: page("a", overrides) }), "a"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a template as the selected parent only", async () => {
    await expect(
      readWikiImportParents(
        contextOf({ a: page("a", { isTemplate: true }) }),
        "a",
      ),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(
      readWikiImportParents(
        contextOf({
          a: page("a", { parentId: "b" }),
          b: page("b", { isTemplate: true }),
        }),
        "a",
      ),
    ).resolves.toHaveLength(2);
  });
});

describe("requireWikiImportPage", () => {
  it("accepts a visible page of the project", async () => {
    await expect(
      requireWikiImportPage(contextOf({ a: page("a") }), "a"),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["a foreign project", { projectId: "other" }],
    ["a non-project scope", { scope: WIKI_SCOPE.PRIVATE }],
  ])("rejects %s", async (name, overrides) => {
    await expect(
      requireWikiImportPage(contextOf({ a: page("a", overrides) }), "a"),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });
});
