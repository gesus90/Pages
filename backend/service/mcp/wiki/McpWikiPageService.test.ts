import { describe, expect, it, vi } from "vitest";

import { McpWikiPageService, replaceUniquePassage } from "./McpWikiPageService";

import type { McpWikiContext } from "./McpWikiContext";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const actor = { id: "u1" };

function pageViewOf(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    page: {
      id: "p",
      title: "Title",
      icon: "star",
      scope: "project",
      projectId: "pr",
      projectName: "Pr",
      parentId: null,
      ownerId: "o",
      ownerName: "Owner",
      currentUntil: null,
      content: "alpha beta",
      revision: 5,
      isTemplate: false,
      anchors: [],
      breadcrumb: [],
      createdAt: "c",
      updatedAt: "u",
      ...overrides,
    },
    children: [],
    permissions: { canEdit: true, canManage: true, canComment: true },
  };
}

interface Stored {
  operation: string;
  fingerprint: string;
  resultJson: string;
}

function fixture(overrides: Record<string, unknown> = {}): {
  context: McpWikiContext;
  wiki: Record<string, ReturnType<typeof vi.fn>>;
  stored: Map<string, Stored>;
} {
  const stored = new Map<string, Stored>();
  const wiki = {
    navigation: vi.fn(async () => ({
      nodes: [
        { id: "n1", scope: "project", projectId: "pr" },
        { id: "n2", scope: "instance", projectId: null },
        { id: "n3", scope: "project", projectId: "other" },
      ],
      projects: [
        { id: "pr", name: "Pr", extra: 1 },
        { id: "other", name: "Other" },
      ],
      canCreate: true,
    })),
    search: vi.fn(async () => ({
      results: [{ id: "s", title: "S", extra: 1 }],
    })),
    backlinks: vi.fn(async () => ({ pages: [{ id: "b", title: "B" }] })),
    create: vi.fn(async () => ({ id: "p" })),
    duplicate: vi.fn(async () => ({ id: "copy" })),
    update: vi.fn(async () => ({ revision: 6 })),
    previewMove: vi.fn(async () => ({ visibility: "changes" })),
    move: vi.fn(async () => undefined),
    setOwner: vi.fn(async () => undefined),
    setCurrentUntil: vi.fn(async () => undefined),
    setAnchors: vi.fn(async () => undefined),
  };
  const view = pageViewOf(overrides);
  const context = double({
    actor,
    services: {
      wiki,
      operations: {
        find: async (userId: string, id: string) => stored.get(id) ?? null,
        insert: async (userId: string, id: string, value: Stored) => {
          stored.set(id, value);
        },
        removeOlder: async () => undefined,
      },
    },
    page: async () => view,
    pageAtRevision: async (pageId: string, revision: number) => {
      if (revision !== 5) throw new Error("conflict");
      return view;
    },
    atomically: async (work: () => Promise<unknown>) => work(),
    person: async (id: string, name: string) => ({
      username: id,
      displayName: name,
    }),
    requireOwnerCandidate: async (name: string) => `id-${name}`,
  }) as McpWikiContext;
  return { context, wiki, stored };
}

describe("replaceUniquePassage", () => {
  it("replaces the single occurrence", () => {
    expect(replaceUniquePassage("a b c", "b", "X")).toBe("a X c");
  });

  it("rejects a missing, repeated or overlapping passage", () => {
    expect(() => replaceUniquePassage("abc", "z", "")).toThrow(
      expect.objectContaining({ code: "text_not_found" }),
    );
    expect(() => replaceUniquePassage("b b", "b", "")).toThrow(
      expect.objectContaining({ code: "text_not_unique" }),
    );
    expect(() => replaceUniquePassage("aaa", "aa", "")).toThrow(
      expect.objectContaining({ code: "text_not_unique" }),
    );
  });
});

describe("McpWikiPageService.tree", () => {
  const service = new McpWikiPageService();

  it("lists everything without a filter", async () => {
    const { context } = fixture();
    const tree = await service.tree(context, {});
    expect(tree.pages).toHaveLength(3);
    expect(tree.projects).toEqual([
      { id: "pr", name: "Pr" },
      { id: "other", name: "Other" },
    ]);
    expect(tree.canCreate).toBe(true);
  });

  it("narrows to a project and to a scope", async () => {
    const { context } = fixture();
    const byProject = await service.tree(context, { projectId: "pr" });
    expect(byProject.pages.map((node) => node.id)).toEqual(["n1"]);
    expect(byProject.projects).toEqual([{ id: "pr", name: "Pr" }]);
    const byScope = await service.tree(context, { scope: "instance" });
    expect(byScope.pages.map((node) => node.id)).toEqual(["n2"]);
    expect(byScope.projects).toEqual([]);
  });

  it("refuses a project of another scope and an unknown project", async () => {
    const { context } = fixture();
    await expect(
      service.tree(context, { scope: "instance", projectId: "pr" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      service.tree(context, { projectId: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("McpWikiPageService reading", () => {
  const service = new McpWikiPageService();

  it("searches with and without a project", async () => {
    const { context, wiki } = fixture();
    await expect(service.search(context, { text: "x" })).resolves.toEqual({
      results: [expect.objectContaining({ id: "s" })],
    });
    expect(wiki.search).toHaveBeenLastCalledWith(
      actor,
      expect.objectContaining({ location: null }),
    );
    await service.search(context, { text: "x", projectId: "pr" });
    expect(wiki.search).toHaveBeenLastCalledWith(
      actor,
      expect.objectContaining({ location: "project:pr" }),
    );
  });

  it("reads a page with or without backlinks", async () => {
    const { context } = fixture();
    const plain = await service.read(context, "p", false);
    expect(plain).not.toHaveProperty("backlinks");
    await expect(service.read(context, "p", true)).resolves.toMatchObject({
      backlinks: [{ id: "b", title: "B" }],
    });
  });
});

describe("McpWikiPageService writing", () => {
  const service = new McpWikiPageService();

  it("creates a page with defaults and with given values", async () => {
    const { context, wiki } = fixture();
    await service.create(context, { scope: "instance", title: "T" });
    expect(wiki.create).toHaveBeenLastCalledWith(
      actor,
      expect.objectContaining({
        parentId: null,
        projectId: null,
        content: "",
        icon: null,
      }),
    );
    const created = await service.create(context, {
      scope: "project",
      title: "T",
      projectId: "pr",
      parentId: "par",
      content: "c",
      icon: "i",
    });
    expect(created.page.id).toBe("p");
    expect(wiki.create).toHaveBeenLastCalledWith(
      actor,
      expect.objectContaining({ parentId: "par", projectId: "pr", icon: "i" }),
    );
    await expect(
      service.create(context, {
        scope: "instance",
        title: "T",
        projectId: "pr",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("duplicates with and without children", async () => {
    const { context, wiki } = fixture();
    await service.duplicate(context, "p", { title: "c" });
    expect(wiki.duplicate).toHaveBeenLastCalledWith(actor, "p", {
      title: "c",
      withChildren: false,
      isTemplate: false,
    });
    await service.duplicate(context, "p", { title: "c", withChildren: true });
    expect(wiki.duplicate).toHaveBeenLastCalledWith(
      actor,
      "p",
      expect.objectContaining({ withChildren: true }),
    );
  });

  it("moves, previews and keeps or resets the project", async () => {
    const { context, wiki } = fixture();
    await service.move(context, "p", { expectedRevision: 5 });
    expect(wiki.move).toHaveBeenLastCalledWith(actor, "p", {
      scope: "project",
      projectId: "pr",
      parentId: null,
      beforeId: null,
    });
    await service.move(context, "p", {
      expectedRevision: 5,
      scope: "instance",
      parentId: "par",
      beforeId: "bef",
    });
    expect(wiki.move).toHaveBeenLastCalledWith(actor, "p", {
      scope: "instance",
      projectId: null,
      parentId: "par",
      beforeId: "bef",
    });
    await service.move(context, "p", {
      expectedRevision: 5,
      scope: "project",
      projectId: null,
    });
    expect(wiki.move).toHaveBeenLastCalledWith(
      actor,
      "p",
      expect.objectContaining({ projectId: null }),
    );
    await expect(
      service.move(context, "p", { expectedRevision: 5, preview: true }),
    ).resolves.toEqual({ preview: { visibility: "changes" } });
    await expect(
      service.move(context, "p", {
        expectedRevision: 5,
        scope: "instance",
        projectId: "pr",
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("McpWikiPageService properties", () => {
  const service = new McpWikiPageService();

  it("sets the properties that are named", async () => {
    const { context, wiki } = fixture();
    await service.setProperties(context, "p", {});
    expect(wiki.setOwner).not.toHaveBeenCalled();
    await service.setProperties(context, "p", {
      owner: "ann",
      currentUntil: null,
      anchors: [],
    });
    expect(wiki.setOwner).toHaveBeenCalledWith(actor, "p", "id-ann");
    expect(wiki.setCurrentUntil).toHaveBeenCalledWith(actor, "p", null);
    expect(wiki.setAnchors).toHaveBeenCalledWith(actor, "p", []);
  });
});

describe("McpWikiPageService saves", () => {
  const service = new McpWikiPageService();

  it("updates fields that are named and keeps the others", async () => {
    const { context, wiki } = fixture();
    await service.update(context, "p", { expectedRevision: 5, title: "New" });
    expect(wiki.update).toHaveBeenLastCalledWith(actor, "p", {
      title: "New",
      content: "alpha beta",
      icon: "star",
      expectedRevision: 5,
      coalesceVersions: false,
    });
    await service.update(context, "p", {
      expectedRevision: 5,
      content: "c",
      icon: null,
    });
    expect(wiki.update).toHaveBeenLastCalledWith(
      actor,
      "p",
      expect.objectContaining({ title: "Title", content: "c", icon: null }),
    );
  });

  it("reports a conflict with the current revision", async () => {
    const { context, wiki } = fixture();
    await expect(
      service.update(context, "p", { expectedRevision: 4, title: "x" }),
    ).rejects.toMatchObject({ code: "conflict", revision: 5 });
    expect(wiki.update).not.toHaveBeenCalled();
  });

  it("patches one passage of the text", async () => {
    const { context, wiki } = fixture();
    await service.patch(context, "p", {
      expectedRevision: 5,
      oldText: "beta",
      newText: "gamma",
    });
    expect(wiki.update).toHaveBeenLastCalledWith(
      actor,
      "p",
      expect.objectContaining({ content: "alpha gamma", title: "Title" }),
    );
  });

  it("answers a repeated operation without saving again and refuses a reused ID", async () => {
    const { context, wiki, stored } = fixture();
    const request = {
      expectedRevision: 5,
      operationId: "op",
      title: "New",
    };
    await service.update(context, "p", request);
    expect(stored.get("op")?.resultJson).toBe('{"revision":6}');
    await service.update(context, "p", request);
    expect(wiki.update).toHaveBeenCalledTimes(1);
    await expect(
      service.update(context, "p", { ...request, title: "Other" }),
    ).rejects.toThrow();
  });
});
