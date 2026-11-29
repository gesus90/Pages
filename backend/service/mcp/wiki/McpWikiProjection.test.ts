import { describe, expect, it } from "vitest";

import {
  currentPage,
  pageName,
  projectAttachment,
  projectComment,
  projectPage,
  projectSearchResult,
  projectTrashEntry,
  projectVersion,
  projectVersionSummary,
} from "./McpWikiProjection";

import type { McpWikiContext } from "./McpWikiContext";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const context = double({
  person: async (id: string, fallback: string) => ({
    username: id,
    displayName: fallback,
  }),
  page: async () => view,
}) as McpWikiContext;

const view = double({
  page: {
    id: "p",
    title: "T",
    icon: null,
    scope: "project",
    projectId: "pr",
    projectName: "Pr",
    parentId: null,
    ownerId: "o",
    ownerName: "Owner",
    currentUntil: null,
    content: "c",
    revision: 2,
    isTemplate: false,
    anchors: [{ kind: "ticket", targetId: "t", label: "L", extra: 1 }],
    breadcrumb: [{ id: "b", title: "B", extra: 1 }],
    createdAt: "a",
    updatedAt: "b",
  },
  children: [{ id: "c", title: "C", extra: 1 }],
  permissions: { canEdit: true, canManage: false, canComment: true, extra: 1 },
});

describe("McpWikiProjection", () => {
  it("names a page by identifier and title only", () => {
    expect(pageName(double({ id: "a", title: "b", extra: 1 }))).toEqual({
      id: "a",
      title: "b",
    });
  });

  it("projects a page and reads it anew", async () => {
    const projected = await projectPage(context, view);
    expect(projected).toMatchObject({
      id: "p",
      owner: { username: "o", displayName: "Owner" },
      anchors: [{ kind: "ticket", targetId: "t", label: "L" }],
      breadcrumb: [{ id: "b", title: "B" }],
      children: [{ id: "c", title: "C" }],
      permissions: { canEdit: true, canManage: false, canComment: true },
    });
    await expect(currentPage(context, "p")).resolves.toEqual({
      page: projected,
    });
  });

  it("projects search hits, trash entries and attachments without extra fields", () => {
    expect(
      Object.keys(
        projectSearchResult(double({ id: "1", extra: 1, passage: "x" })),
      ),
    ).not.toContain("extra");
    expect(
      projectTrashEntry(
        double({
          id: "1",
          title: "t",
          scope: "project",
          projectId: null,
          deletedAt: "d",
          deletedBy: "x",
        }),
      ),
    ).toEqual({
      id: "1",
      title: "t",
      scope: "project",
      projectId: null,
      deletedAt: "d",
    });
    expect(
      projectAttachment(
        double({
          id: "1",
          fileName: "f",
          contentType: "t",
          kind: "image",
          size: 3,
          createdAt: "c",
          storageName: "secret",
        }),
      ),
    ).not.toHaveProperty("storageName");
  });

  it("projects versions and comments with their people", async () => {
    const version = double({
      id: "v",
      revision: 1,
      title: "T",
      authorId: "a",
      authorName: "Author",
      createdAt: "c",
      content: "text",
    });
    const summary = await projectVersionSummary(context, version);
    expect(summary.author).toEqual({ username: "a", displayName: "Author" });
    expect(summary).not.toHaveProperty("content");
    await expect(projectVersion(context, version)).resolves.toMatchObject({
      content: "text",
    });
    await expect(
      projectComment(
        context,
        double({
          parentId: "pp",
          comment: {
            id: "c",
            authorId: "a",
            authorName: "Author",
            body: "b",
            quote: null,
            resolvedAt: null,
            createdAt: "c",
            updatedAt: "u",
          },
        }),
      ),
    ).resolves.toMatchObject({ id: "c", parentId: "pp", body: "b" });
  });
});
