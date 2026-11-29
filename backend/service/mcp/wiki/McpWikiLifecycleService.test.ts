import { describe, expect, it, vi } from "vitest";

import { McpWikiLifecycleService } from "./McpWikiLifecycleService";

import type { McpWikiContext } from "./McpWikiContext";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const actor = { id: "u1" };
const pageView = {
  page: {
    id: "p",
    title: "T",
    icon: null,
    scope: "project",
    projectId: null,
    projectName: null,
    parentId: null,
    ownerId: "o",
    ownerName: "Owner",
    currentUntil: null,
    content: "",
    revision: 5,
    isTemplate: false,
    anchors: [],
    breadcrumb: [],
    createdAt: "c",
    updatedAt: "u",
  },
  children: [],
  permissions: { canEdit: true, canManage: true, canComment: true },
};

function fixture(placeholder: unknown = null): {
  context: McpWikiContext;
  wiki: Record<string, ReturnType<typeof vi.fn>>;
} {
  const wiki = {
    findPlaceholder: vi.fn(async () => placeholder),
    previewDelete: vi.fn(async () => ({
      page: { id: "p", title: "T", extra: 1 },
      affected: [{ id: "q", title: "Q" }],
    })),
    delete: vi.fn(async () => undefined),
    deletePrivateAsAdministrator: vi.fn(async () => undefined),
    listTrash: vi.fn(async () => [
      {
        id: "t",
        title: "T",
        scope: "private",
        projectId: null,
        deletedAt: "d",
      },
    ]),
    restore: vi.fn(async () => undefined),
    previewPurge: vi.fn(async () => ({
      page: { id: "p", title: "T" },
      affected: [],
      attachmentCount: 2,
    })),
    purge: vi.fn(async () => undefined),
    listVersions: vi.fn(async () => [
      {
        id: "v",
        revision: 1,
        title: "T",
        authorId: "a",
        authorName: "A",
        createdAt: "c",
      },
    ]),
    getVersion: vi.fn(async () => ({
      id: "v",
      revision: 1,
      title: "T",
      authorId: "a",
      authorName: "A",
      createdAt: "c",
      content: "text",
    })),
    restoreVersion: vi.fn(async () => undefined),
  };
  const context = double({
    actor,
    services: { wiki },
    page: async () => pageView,
    pageAtRevision: async (pageId: string, revision: number) => {
      if (revision !== 5) throw new Error("conflict");
      return pageView;
    },
    atomically: async (work: () => Promise<unknown>) => work(),
    person: async (id: string, name: string) => ({
      username: id,
      displayName: name,
    }),
  }) as McpWikiContext;
  return { context, wiki };
}

describe("McpWikiLifecycleService.delete", () => {
  const service = new McpWikiLifecycleService();

  it("asks before moving a page into the trash", async () => {
    const { context, wiki } = fixture();
    await expect(
      service.delete(context, "p", { expectedRevision: 5 }),
    ).resolves.toEqual({
      confirmationRequired: true,
      page: { id: "p", title: "T" },
      affected: [{ id: "q", title: "Q" }],
    });
    expect(wiki.delete).not.toHaveBeenCalled();
  });

  it("deletes after a confirmation bound to the revision", async () => {
    const { context, wiki } = fixture();
    await expect(
      service.delete(context, "p", { expectedRevision: 5, confirmed: true }),
    ).resolves.toEqual({ deleted: true });
    expect(wiki.delete).toHaveBeenCalledWith(actor, "p");
  });

  it("needs a revision for a readable page and rejects a stale one", async () => {
    const { context } = fixture();
    await expect(service.delete(context, "p", {})).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(
      service.delete(context, "p", { expectedRevision: 4 }),
    ).rejects.toThrow("conflict");
  });

  it("handles a private placeholder of somebody else", async () => {
    const { context, wiki } = fixture({ id: "p", ownerId: "other" });
    await expect(service.delete(context, "p", {})).resolves.toEqual({
      confirmationRequired: true,
      placeholder: { id: "p", ownerId: "other" },
    });
    await expect(
      service.delete(context, "p", { confirmed: true }),
    ).resolves.toEqual({ deleted: true });
    expect(wiki.deletePrivateAsAdministrator).toHaveBeenCalledWith(actor, "p");
  });

  it("treats a placeholder owned by the actor like a normal page", async () => {
    const { context } = fixture({ id: "p", ownerId: "u1" });
    await expect(
      service.delete(context, "p", { expectedRevision: 5 }),
    ).resolves.toMatchObject({ confirmationRequired: true, affected: [{}] });
  });
});

describe("McpWikiLifecycleService trash and versions", () => {
  const service = new McpWikiLifecycleService();

  it("lists the trash and restores a page", async () => {
    const { context, wiki } = fixture();
    await expect(service.trash(context)).resolves.toEqual({
      pages: [
        {
          id: "t",
          title: "T",
          scope: "private",
          projectId: null,
          deletedAt: "d",
        },
      ],
    });
    await expect(service.restore(context, "p")).resolves.toMatchObject({
      page: { id: "p" },
    });
    expect(wiki.restore).toHaveBeenCalledWith(actor, "p");
  });

  it("asks before a purge and purges after confirmation", async () => {
    const { context, wiki } = fixture();
    await expect(service.purge(context, "p", {})).resolves.toEqual({
      confirmationRequired: true,
      page: { id: "p", title: "T" },
      affected: [],
      attachmentCount: 2,
    });
    expect(wiki.purge).not.toHaveBeenCalled();
    await expect(
      service.purge(context, "p", { confirmed: true }),
    ).resolves.toEqual({ purged: true });
  });

  it("lists and reads versions", async () => {
    const { context } = fixture();
    await expect(service.versions(context, "p")).resolves.toMatchObject({
      versions: [{ id: "v", author: { username: "a" } }],
    });
    await expect(service.version(context, "p", "v")).resolves.toMatchObject({
      version: { content: "text" },
    });
  });

  it("restores a version against the revision read", async () => {
    const { context, wiki } = fixture();
    await expect(
      service.restoreVersion(context, "p", "v", 5),
    ).resolves.toMatchObject({ page: { id: "p" } });
    expect(wiki.restoreVersion).toHaveBeenCalledWith(actor, "p", "v");
  });
});
