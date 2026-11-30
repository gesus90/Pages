import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { ProjectAccessDeniedError } from "@/backend/error/ProjectErrors";
import {
  WikiAccessDeniedError,
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";
import { WIKI_SCOPE } from "@/definition/Wiki";

import { wikiImportSourceFingerprint } from "./WikiImportPackage";
import {
  diagnoseWikiImportSource,
  WikiImportSourceService,
  wikiImportErrorCode,
} from "./WikiImportSourceService";

import type { AgentImportApplyInput } from "@/definition/AgentImportApply";
import type {
  AgentImportPage,
  AgentImportParent,
  AgentImportPlan,
} from "@/definition/AgentImportManifest";
import type { AgentWikiCreateDependencies } from "./AgentWikiCreateService";
import type { WikiImportSource } from "./WikiImportPackage";
import type { WikiImportRun } from "./WikiImportSourceService";

const mocks = vi.hoisted(() => ({
  findItem: vi.fn(),
  findSource: vi.fn(),
  touchSource: vi.fn(),
  insertSource: vi.fn(),
  recordItem: vi.fn(),
  create: vi.fn(),
  rollback: vi.fn(),
  publish: vi.fn(),
  resolveContext: vi.fn(),
  readParents: vi.fn(),
  requirePage: vi.fn(),
  require: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agents/AgentImportRepository", () => ({
  AgentImportRepository: class {
    public findItem = mocks.findItem;
    public findSource = mocks.findSource;
    public touchSource = mocks.touchSource;
    public insertSource = mocks.insertSource;
    public recordItem = mocks.recordItem;
  },
}));
vi.mock("./AgentWikiCreateTransaction", () => ({
  AgentWikiCreateTransaction: class {
    public create = mocks.create;
    public rollback = mocks.rollback;
    public publish = mocks.publish;
  },
}));
vi.mock("./WikiImportContext", () => ({
  resolveWikiImportContext: mocks.resolveContext,
  readWikiImportParents: mocks.readParents,
  requireWikiImportPage: mocks.requirePage,
}));
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public require = mocks.require;
  },
}));

const EXISTING: AgentImportParent = { kind: "existing", pageId: "root" };
const PLANNED: AgentImportParent = { kind: "planned", key: "dir" };

function pageOf(
  key: string,
  sourceKeys: string[],
  title = "Title",
): AgentImportPage {
  return {
    key,
    title,
    titleSource: "h1",
    sourceKeys,
    isDirectory: false,
    contentBytes: 0,
    level: 1,
    action: "create",
  };
}

const PAGE = pageOf("file:a.md", ["a.md"]);
const SOURCE: WikiImportSource = {
  sourceKey: "a.md",
  targetKey: "file:a.md",
  ordinal: 2,
  page: PAGE,
};

function planOf(overrides: Partial<AgentImportPlan> = {}): AgentImportPlan {
  return {
    pages: [PAGE, pageOf("dir", [], "Dir")],
    edges: [{ childKey: "file:a.md", parent: EXISTING }],
    errors: [],
    conflicts: [],
    ...overrides,
  } as unknown as AgentImportPlan;
}

function runOf(
  plan: AgentImportPlan = planOf(),
  parents: unknown[] = [],
): WikiImportRun {
  return {
    id: "run1",
    userId: "u1",
    projectId: "p1",
    snapshot: { plan, parents },
  } as unknown as WikiImportRun;
}

const INPUT: AgentImportApplyInput = {
  projectId: "p1",
  parentId: "root",
  operationId: "op",
  fingerprint: "f",
  manifest: {
    version: "1",
    index: [],
    files: [{ sourceKey: "a.md", content: "# T" }],
  },
  assets: [{ sourceKey: "a.md", assetIds: ["as1"] }],
};
const BARE_INPUT: AgentImportApplyInput = {
  ...INPUT,
  manifest: { version: "1", index: [], files: [] },
  assets: [],
};

const CREATED = { pageId: "pg1", link: "/wiki/pg1", assets: [] };

function context(canWrite = true, children: { title: string }[] = []): unknown {
  return {
    actor: { id: "u1" },
    projectId: "p1",
    viewer: { canWrite, scope: "scope" },
    wiki: { pages: { listProjectChildren: () => Promise.resolve(children) } },
  };
}

function service(): WikiImportSourceService {
  const database = {
    transaction: (run: (transaction: unknown) => Promise<unknown>) => run({}),
  };
  return new WikiImportSourceService({
    database,
  } as unknown as AgentWikiCreateDependencies);
}

async function apply(
  run = runOf(),
  source = SOURCE,
  input = INPUT,
  userId = "u1",
): Promise<void> {
  await service().apply(run, source, input, () =>
    Promise.resolve({ userId, isAdmin: false, permissions: [] }),
  );
}

function hashOf(input = INPUT, parent = EXISTING): string {
  return wikiImportSourceFingerprint(input, SOURCE, parent);
}

function mapping(overrides: Record<string, unknown> = {}): unknown {
  return {
    targetKind: "wiki",
    targetId: "pg1",
    targetRevision: 1,
    contentHash: hashOf(),
    resultJson: JSON.stringify(CREATED),
    ...overrides,
  };
}

function wikiPage(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "pg1",
    projectId: "p1",
    scope: WIKI_SCOPE.PROJECT,
    revision: 1,
    parentId: "root",
    isTemplate: false,
    title: "Title",
    ...overrides,
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.resolveContext.mockResolvedValue(context());
  mocks.readParents.mockResolvedValue([]);
  mocks.findItem.mockResolvedValue(null);
  mocks.findSource.mockResolvedValue(null);
  mocks.create.mockResolvedValue(CREATED);
  mocks.require.mockResolvedValue(wikiPage());
});

describe("wikiImportErrorCode", () => {
  it.each([
    [new AgentOperationError("CONFLICT"), "CONFLICT"],
    [new WikiPageNotFoundError(), "NOT_FOUND"],
    [new WikiValidationError("invalidSetting"), "INVALID_REQUEST"],
    [new McpAuthorizationError("invalid_token", 401), "AUTH_INVALID"],
    [new McpAuthorizationError("invalid_token", 503), "AUTH_UNAVAILABLE"],
    [new WikiAccessDeniedError(), "FORBIDDEN"],
    [new ProjectAccessDeniedError(), "FORBIDDEN"],
    [new Error("other"), null],
  ])("translates %s", (error, code) => {
    expect(wikiImportErrorCode(error)).toBe(code);
  });
});

describe("diagnoseWikiImportSource", () => {
  it("rejects a source without a page", () => {
    expect(() =>
      diagnoseWikiImportSource(planOf(), { ...SOURCE, page: null }),
    ).toThrow(AgentOperationError);
  });

  it("rejects a source named by an error or conflict, but not by a title conflict", () => {
    const issue = (
      reason: string,
      code: string,
      targetKey: string,
    ): unknown => ({
      code,
      reason,
      sourceKeys: [],
      targetKey,
    });

    expect(() =>
      diagnoseWikiImportSource(
        planOf({
          errors: [
            issue("invalid_title", "INVALID_REQUEST", "file:a.md"),
          ] as never,
        }),
        SOURCE,
      ),
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
    expect(() =>
      diagnoseWikiImportSource(
        planOf({
          conflicts: [
            {
              code: "CONFLICT",
              reason: "duplicate_source",
              sourceKeys: ["a.md"],
            },
          ] as never,
        }),
        SOURCE,
      ),
    ).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(() =>
      diagnoseWikiImportSource(
        planOf({
          conflicts: [
            issue("title_conflict", "CONFLICT", "file:a.md"),
          ] as never,
        }),
        SOURCE,
      ),
    ).not.toThrow();
    expect(() => diagnoseWikiImportSource(planOf(), SOURCE)).not.toThrow();
  });
});

describe("WikiImportSourceService.apply", () => {
  it("creates a page, its mapping and its item", async () => {
    await apply();

    expect(mocks.create).toHaveBeenCalledWith(
      { id: "u1" },
      expect.objectContaining({
        projectId: "p1",
        parentId: "root",
        title: "Title",
        content: "# T",
        assetIds: ["as1"],
      }),
      expect.anything(),
    );
    expect(mocks.insertSource).toHaveBeenCalledWith(
      expect.objectContaining({ targetId: "pg1", contentHash: hashOf() }),
    );
    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({
        action: "created",
        pageId: "pg1",
        errorCode: null,
      }),
    );
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("creates a source without file content or assets from empty defaults", async () => {
    await apply(runOf(), SOURCE, BARE_INPUT);

    expect(mocks.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ content: "", assetIds: [] }),
      expect.anything(),
    );
  });

  it("only re-checks the page of an already recorded item", async () => {
    mocks.findItem.mockResolvedValueOnce({ pageId: "pg1" });
    await apply();
    mocks.findItem.mockResolvedValueOnce({ pageId: null });
    await apply();

    expect(mocks.requirePage).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.publish).toHaveBeenCalledTimes(2);
  });

  it("records a failure when the credential belongs to another user", async () => {
    await apply(runOf(), SOURCE, INPUT, "other");

    expect(mocks.rollback).toHaveBeenCalledTimes(1);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({ action: "failed", errorCode: "AUTH_INVALID" }),
    );
  });

  it("records a failure without write permission", async () => {
    mocks.resolveContext.mockResolvedValue(context(false));

    await apply();

    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({ action: "failed", errorCode: "FORBIDDEN" }),
    );
  });

  it("records a conflict when the parent chain changed", async () => {
    mocks.readParents.mockResolvedValue([{ id: "x" }]);

    await apply();

    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({ action: "conflict", errorCode: "CONFLICT" }),
    );
  });

  it("does not record a second outcome and rethrows unknown errors", async () => {
    mocks.readParents.mockResolvedValue([{ id: "x" }]);
    mocks.findItem
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "done" });

    await apply();

    expect(mocks.recordItem).not.toHaveBeenCalled();

    mocks.readParents.mockRejectedValue(new Error("db down"));
    await expect(apply()).rejects.toThrow("db down");
  });
});

describe("WikiImportSourceService.apply sources", () => {
  it("rejects a source the plan reports as invalid", async () => {
    await apply(runOf(planOf({ edges: [] })), { ...SOURCE, page: null });

    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({ errorCode: "INVALID_REQUEST" }),
    );
  });

  it("rejects a source without a parent edge", async () => {
    await apply(runOf(planOf({ edges: [] })));

    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({ errorCode: "INVALID_REQUEST" }),
    );
  });

  it.each([
    [
      "a planned title conflict",
      planOf({
        conflicts: [
          {
            code: "CONFLICT",
            reason: "title_conflict",
            sourceKeys: [],
            targetKey: "file:a.md",
          },
        ] as never,
      }),
      [],
    ],
    ["an existing sibling title", planOf(), [{ title: "Title" }]],
  ])("records a conflict for %s", async (name, plan, children) => {
    mocks.resolveContext.mockResolvedValue(context(true, children));

    await apply(runOf(plan));

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.recordItem).toHaveBeenCalledWith(
      "run1",
      2,
      expect.objectContaining({ action: "conflict" }),
    );
  });
});

describe("WikiImportSourceService.apply mappings", () => {
  describe("an existing mapping", () => {
    it("skips an unchanged page and touches the mapping", async () => {
      mocks.findSource.mockResolvedValue(mapping());

      await apply();

      expect(mocks.touchSource).toHaveBeenCalledWith("p1", "a.md", "run1");
      expect(mocks.recordItem).toHaveBeenCalledWith(
        "run1",
        2,
        expect.objectContaining({ action: "skipped", errorCode: null }),
      );
    });

    it.each([
      ["changed content", { contentHash: "other" }, {}],
      ["a changed revision", {}, { revision: 2 }],
      ["a moved page", {}, { parentId: "elsewhere" }],
      ["a template", {}, { isTemplate: true }],
    ])("records a conflict for %s", async (name, mappingFields, pageFields) => {
      mocks.findSource.mockResolvedValue(mapping(mappingFields));
      mocks.require.mockResolvedValue(wikiPage(pageFields));

      await apply();

      expect(mocks.touchSource).not.toHaveBeenCalled();
      expect(mocks.recordItem).toHaveBeenCalledWith(
        "run1",
        2,
        expect.objectContaining({
          action: "conflict",
          errorCode: "CONFLICT",
        }),
      );
    });

    it("rejects a mapping of another target kind", async () => {
      mocks.findSource.mockResolvedValue(mapping({ targetKind: "ticket" }));

      await apply();

      expect(mocks.recordItem).toHaveBeenCalledWith(
        "run1",
        2,
        expect.objectContaining({ errorCode: "CONFLICT" }),
      );
    });

    it.each([
      ["a foreign project", { projectId: "other" }],
      ["a private page", { scope: WIKI_SCOPE.PRIVATE }],
    ])("hides %s", async (name, pageFields) => {
      mocks.findSource.mockResolvedValue(mapping());
      mocks.require.mockResolvedValue(wikiPage(pageFields));

      await apply();

      expect(mocks.recordItem).toHaveBeenCalledWith(
        "run1",
        2,
        expect.objectContaining({ errorCode: "NOT_FOUND" }),
      );
    });
  });
});

describe("WikiImportSourceService.apply parents", () => {
  describe("a planned parent", () => {
    const run = (): WikiImportRun =>
      runOf(
        planOf({
          edges: [{ childKey: "file:a.md", parent: PLANNED }],
        }),
      );
    const dirMapping = (overrides: Record<string, unknown> = {}): unknown => ({
      targetKind: "wiki",
      targetId: "dirpage",
      targetRevision: 1,
      ...overrides,
    });
    const recorded = (errorCode: string | null): void => {
      expect(mocks.recordItem).toHaveBeenCalledWith(
        "run1",
        2,
        expect.objectContaining({ errorCode }),
      );
    };

    it("creates below the parent created earlier in the run", async () => {
      mocks.findSource.mockImplementation((project: string, key: string) =>
        Promise.resolve(key === "dir" ? dirMapping() : null),
      );
      mocks.require.mockResolvedValue(
        wikiPage({ id: "dirpage", title: "Dir" }),
      );

      await apply(run());

      expect(mocks.create).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ parentId: "dirpage" }),
        expect.anything(),
      );
    });

    it("rejects an unknown planned page", async () => {
      await apply(
        runOf(
          planOf({
            pages: [PAGE],
            edges: [{ childKey: "file:a.md", parent: PLANNED }],
          }),
        ),
      );

      recorded("INVALID_REQUEST");
    });

    it.each(["failed", "conflict"])(
      "rejects a parent that %s",
      async (action) => {
        mocks.findItem.mockImplementation((runId: string, key: string) =>
          Promise.resolve(key === "dir" ? { action } : null),
        );

        await apply(run());

        recorded("CONFLICT");
      },
    );

    it.each([
      ["no mapping", null],
      ["a foreign mapping", dirMapping({ targetKind: "ticket" })],
    ])("rejects a parent with %s", async (name, found) => {
      mocks.findSource.mockResolvedValue(found);

      await apply(run());

      recorded("CONFLICT");
    });

    it.each([
      ["a foreign project", { projectId: "other" }, "NOT_FOUND"],
      ["a private page", { scope: WIKI_SCOPE.PRIVATE }, "NOT_FOUND"],
      ["a template", { isTemplate: true }, "CONFLICT"],
      ["a renamed page", { title: "Other" }, "CONFLICT"],
      ["a changed revision", { revision: 9 }, "CONFLICT"],
    ])("rejects %s as parent", async (name, pageFields, code) => {
      mocks.findSource.mockResolvedValue(dirMapping());
      mocks.require.mockResolvedValue(
        wikiPage({ id: "dirpage", title: "Dir", ...pageFields }),
      );

      await apply(run());

      recorded(code);
    });
  });
});
