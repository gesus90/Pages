import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { WikiAccessDeniedError } from "@/backend/error/WikiErrors";
import { WIKI_SCOPE } from "@/definition/Wiki";

import { wikiImportSourceFingerprint } from "./WikiImportPackage";
import { updateWikiImportSource } from "./WikiImportUpdateSource";

import type {
  AgentImportPage,
  AgentImportPlan,
} from "@/definition/AgentImportManifest";
import type { AgentImportUpdateInput } from "@/definition/AgentImportUpdate";
import type { WikiImportSource } from "./WikiImportPackage";
import type { WikiImportUpdateScope } from "./WikiImportUpdateSource";

const mocks = vi.hoisted(() => ({
  require: vi.fn(),
  update: vi.fn(),
  findSource: vi.fn(),
  refreshSource: vi.fn(),
  listChildren: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public require = mocks.require;
  },
}));
vi.mock("@/backend/service/wiki/WikiPageService", () => ({
  WikiPageService: class {
    public update = mocks.update;
  },
}));

const PARENT = { kind: "existing", pageId: "root" } as const;
const PAGE: AgentImportPage = {
  key: "file:a.md",
  title: "Title",
  titleSource: "h1",
  sourceKeys: ["a.md"],
  isDirectory: false,
  contentBytes: 3,
  level: 1,
  action: "create",
};
const SOURCE: WikiImportSource = {
  sourceKey: "a.md",
  targetKey: "file:a.md",
  ordinal: 0,
  page: PAGE,
};

function planOf(overrides: Partial<AgentImportPlan> = {}): AgentImportPlan {
  return {
    pages: [PAGE],
    edges: [{ childKey: "file:a.md", parent: PARENT }],
    errors: [],
    conflicts: [],
    ...overrides,
  } as unknown as AgentImportPlan;
}

function inputOf(
  overrides: Partial<AgentImportUpdateInput> = {},
): AgentImportUpdateInput {
  return {
    projectId: "p1",
    parentId: "root",
    operationId: "op",
    fingerprint: "fp",
    manifest: {
      version: "1",
      index: [],
      files: [{ sourceKey: "a.md", content: "# T" }],
    },
    updates: [{ sourceKey: "a.md", expectedRevision: 2, overwrite: false }],
    ...overrides,
  };
}

function scopeOf(input = inputOf(), plan = planOf()): WikiImportUpdateScope {
  return {
    context: {
      actor: { id: "u1" },
      viewer: { scope: "scope" },
      access: {},
      wiki: { pages: { listProjectChildren: mocks.listChildren } },
    },
    repository: {
      findSource: mocks.findSource,
      refreshSource: mocks.refreshSource,
    },
    plan,
    input,
    marker: "marker",
  } as unknown as WikiImportUpdateScope;
}

function hashOf(assetIds: string[] = []): string {
  return wikiImportSourceFingerprint(
    { ...inputOf(), assets: [{ sourceKey: "a.md", assetIds }] },
    SOURCE,
    PARENT,
  );
}

function mapping(overrides: Record<string, unknown> = {}): unknown {
  return {
    targetKind: "wiki",
    targetId: "pg1",
    targetRevision: 2,
    contentHash: hashOf(),
    resultJson: JSON.stringify({ assets: [] }),
    ...overrides,
  };
}

function wikiPage(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "pg1",
    projectId: "p1",
    scope: WIKI_SCOPE.PROJECT,
    revision: 2,
    parentId: "root",
    isTemplate: false,
    title: "Title",
    content: "# T",
    icon: "book",
    ...overrides,
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.findSource.mockResolvedValue(mapping());
  mocks.require.mockResolvedValue(wikiPage());
  mocks.listChildren.mockResolvedValue([]);
  mocks.update.mockResolvedValue({ id: "pg1", revision: 3 });
});

describe("updateWikiImportSource: rejections", () => {
  it.each([
    ["no update entry", inputOf({ updates: [] }), planOf()],
    [
      "no file",
      inputOf({ manifest: { version: "1", index: [], files: [] } }),
      planOf(),
    ],
    ["no parent edge", inputOf(), planOf({ edges: [] })],
  ])("fails a source with %s", async (name, input, plan) => {
    const item = await updateWikiImportSource(scopeOf(input, plan), SOURCE);

    expect(item).toMatchObject({
      action: "failed",
      reason: "invalid_source",
      errorCode: "INVALID_REQUEST",
    });
  });

  it("fails a source without a page", async () => {
    const item = await updateWikiImportSource(scopeOf(), {
      ...SOURCE,
      page: null,
    });

    expect(item.reason).toBe("invalid_source");
  });

  it("reports a plan conflict as a conflict result", async () => {
    const plan = planOf({
      conflicts: [
        { code: "CONFLICT", reason: "duplicate_source", sourceKeys: ["a.md"] },
      ] as never,
    });

    const item = await updateWikiImportSource(scopeOf(inputOf(), plan), SOURCE);

    expect(item).toMatchObject({
      action: "conflict",
      reason: "plan_conflict",
      errorCode: "CONFLICT",
      pageId: null,
    });
  });
});

describe("updateWikiImportSource: lookups", () => {
  it("reports a source that was never imported", async () => {
    mocks.findSource.mockResolvedValue(null);

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "failed",
      reason: "not_imported",
      errorCode: "NOT_FOUND",
    });
  });

  it("reports a mapping of another kind as a conflict", async () => {
    mocks.findSource.mockResolvedValue(mapping({ targetKind: "ticket" }));

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "conflict",
      reason: "plan_conflict",
    });
  });

  it.each([
    ["a foreign project", { projectId: "other" }],
    ["a private page", { scope: WIKI_SCOPE.PRIVATE }],
  ])("hides %s", async (name, fields) => {
    mocks.require.mockResolvedValue(wikiPage(fields));

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "failed",
      reason: "page_unavailable",
      errorCode: "NOT_FOUND",
    });
  });

  it("maps a forbidden page to not permitted", async () => {
    mocks.require.mockRejectedValue(new WikiAccessDeniedError());

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      reason: "not_permitted",
      errorCode: "FORBIDDEN",
    });
  });

  it("rethrows authentication and infrastructure failures", async () => {
    mocks.require.mockRejectedValue(
      new McpAuthorizationError("invalid_token", 401),
    );
    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).rejects.toBeInstanceOf(McpAuthorizationError);
    mocks.require.mockRejectedValue(
      new McpAuthorizationError("invalid_token", 503),
    );
    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).rejects.toBeInstanceOf(McpAuthorizationError);
    mocks.require.mockRejectedValue(new Error("db"));
    await expect(updateWikiImportSource(scopeOf(), SOURCE)).rejects.toThrow(
      "db",
    );
    mocks.require.mockRejectedValue(new AgentOperationError("NOT_FOUND"));
    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      reason: "page_unavailable",
    });
  });
});

describe("updateWikiImportSource: decisions", () => {
  it("leaves a template alone", async () => {
    mocks.require.mockResolvedValue(wikiPage({ isTemplate: true }));

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "conflict",
      reason: "template",
      pageId: "pg1",
      link: "/wiki/pg1",
    });
  });

  it("leaves a page at another revision alone", async () => {
    mocks.require.mockResolvedValue(wikiPage({ revision: 5 }));

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "conflict",
      reason: "stale_revision",
      revision: 5,
    });
  });
});

describe("updateWikiImportSource: unchanged", () => {
  it("skips an unchanged page without moving a current baseline", async () => {
    const item = await updateWikiImportSource(scopeOf(), SOURCE);

    expect(item).toMatchObject({ action: "skipped", reason: "unchanged" });
    expect(mocks.refreshSource).not.toHaveBeenCalled();
  });

  it("ignores line ending and byte order mark differences", async () => {
    mocks.require.mockResolvedValue(wikiPage({ content: "﻿# T\r\n" }));
    const input = inputOf({
      manifest: {
        version: "1",
        index: [],
        files: [{ sourceKey: "a.md", content: "# T\n" }],
      },
    });

    const item = await updateWikiImportSource(scopeOf(input), SOURCE);

    expect(item.reason).toBe("unchanged");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a manual edit equal to the source",
      { targetRevision: 1 },
      { revision: 2 },
    ],
    ["an outdated hash", { contentHash: "old" }, {}],
  ])("moves the baseline for %s", async (name, mappingFields, pageFields) => {
    mocks.findSource.mockResolvedValue(mapping(mappingFields));
    mocks.require.mockResolvedValue(wikiPage(pageFields));

    const item = await updateWikiImportSource(scopeOf(), SOURCE);

    expect(item.reason).toBe("unchanged");
    expect(mocks.refreshSource).toHaveBeenCalledWith({
      projectId: "p1",
      sourceKey: "a.md",
      contentHash: hashOf(),
      targetRevision: 2,
      lastRunId: "marker",
    });
  });
});

describe("updateWikiImportSource: writes", () => {
  it("protects a manual change unless overwrite is requested", async () => {
    mocks.findSource.mockResolvedValue(mapping({ targetRevision: 1 }));
    mocks.require.mockResolvedValue(wikiPage({ content: "edited" }));

    const kept = await updateWikiImportSource(scopeOf(), SOURCE);
    const overwritten = await updateWikiImportSource(
      scopeOf(
        inputOf({
          updates: [
            { sourceKey: "a.md", expectedRevision: 2, overwrite: true },
          ],
        }),
      ),
      SOURCE,
    );

    expect(kept).toMatchObject({ action: "conflict", reason: "manual_change" });
    expect(overwritten).toMatchObject({
      action: "updated",
      reason: "overwritten",
    });
  });

  it("writes a changed source and moves the baseline", async () => {
    mocks.require.mockResolvedValue(wikiPage({ content: "old" }));
    mocks.findSource.mockResolvedValue(
      mapping({
        resultJson: JSON.stringify({
          assets: [{ assetId: "b" }, { assetId: "a" }],
        }),
        contentHash: hashOf(["a", "b"]),
      }),
    );

    const item = await updateWikiImportSource(scopeOf(), SOURCE);

    expect(mocks.update).toHaveBeenCalledWith({ id: "u1" }, "pg1", {
      title: "Title",
      content: "# T",
      icon: "book",
      expectedRevision: 2,
      coalesceVersions: false,
    });
    expect(mocks.refreshSource).toHaveBeenCalledWith(
      expect.objectContaining({
        targetRevision: 3,
        contentHash: hashOf(["a", "b"]),
      }),
    );
    expect(item).toMatchObject({
      action: "updated",
      reason: "source_changed",
      revision: 3,
      link: "/wiki/pg1",
    });
  });

  it("reports a sibling that already holds the new title", async () => {
    mocks.require.mockResolvedValue(wikiPage({ title: "Old" }));
    mocks.listChildren.mockResolvedValue([
      { id: "pg1", title: "Title" },
      { id: "other", title: "Title" },
    ]);

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "conflict",
      reason: "title_conflict",
    });
  });

  it("renames a page when no sibling holds the title", async () => {
    mocks.require.mockResolvedValue(wikiPage({ title: "Old" }));
    mocks.listChildren.mockResolvedValue([
      { id: "pg1", title: "Title" },
      { id: "other", title: "Different" },
    ]);

    await expect(
      updateWikiImportSource(scopeOf(), SOURCE),
    ).resolves.toMatchObject({
      action: "updated",
    });
  });
});
