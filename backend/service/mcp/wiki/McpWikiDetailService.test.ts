import { describe, expect, it, vi } from "vitest";

import { McpWikiDetailService } from "./McpWikiDetailService";

import type { McpWikiContext } from "./McpWikiContext";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

const actor = { id: "u1" };

function commentOf(id: string): unknown {
  return {
    id,
    authorId: "a",
    authorName: "Author",
    body: `body ${id}`,
    quote: null,
    resolvedAt: null,
    createdAt: "c",
    updatedAt: "u",
  };
}

function fixture(): {
  context: McpWikiContext;
  wiki: Record<string, ReturnType<typeof vi.fn>>;
} {
  const wiki = {
    listComments: vi.fn(async () => [
      { comment: commentOf("c1"), replies: [commentOf("r1"), commentOf("r2")] },
      { comment: commentOf("c2"), replies: [] },
    ]),
    addComment: vi.fn(async () => commentOf("new")),
    editComment: vi.fn(async () => undefined),
    resolveComment: vi.fn(async () => undefined),
    removeComment: vi.fn(async () => undefined),
    getComment: vi.fn(async (actorArgument: unknown, id: string) => ({
      comment: commentOf(id),
      parentId: null,
    })),
    listAttachments: vi.fn(async () => [
      {
        id: "f",
        fileName: "n",
        contentType: "t",
        kind: "file",
        size: 1,
        createdAt: "c",
      },
    ]),
    uploadAttachment: vi.fn(async () => ({
      id: "f",
      fileName: "n",
      contentType: "t",
      kind: "file",
      size: 1,
      createdAt: "c",
      storageName: "secret",
    })),
    openAttachment: vi.fn(async () => ({ opened: true })),
    removeAttachment: vi.fn(async () => undefined),
  };
  const context = double({
    actor,
    services: { wiki },
    person: async (id: string, name: string) => ({
      username: id,
      displayName: name,
    }),
  }) as McpWikiContext;
  return { context, wiki };
}

describe("McpWikiDetailService comments", () => {
  const service = new McpWikiDetailService();

  it("lists each first comment followed by its replies", async () => {
    const { context } = fixture();
    const { comments } = await service.comments(context, "p");
    expect(comments.map((entry) => [entry.id, entry.parentId])).toEqual([
      ["c1", null],
      ["r1", "c1"],
      ["r2", "c1"],
      ["c2", null],
    ]);
  });

  it("adds a comment with defaults and with parent and quote", async () => {
    const { context, wiki } = fixture();
    const plain = await service.addComment(context, "p", { body: "b" });
    expect(plain.comment.parentId).toBeNull();
    expect(wiki.addComment).toHaveBeenLastCalledWith(actor, "p", {
      body: "b",
      parentId: null,
      quote: null,
      quotePrefix: null,
      quoteSuffix: null,
    });
    const reply = await service.addComment(context, "p", {
      body: "b",
      parentId: "c1",
      quote: "q",
    });
    expect(reply.comment.parentId).toBe("c1");
    expect(wiki.addComment).toHaveBeenLastCalledWith(
      actor,
      "p",
      expect.objectContaining({ parentId: "c1", quote: "q" }),
    );
  });

  it("edits, resolves and removes comments", async () => {
    const { context, wiki } = fixture();
    await expect(service.editComment(context, "c", "x")).resolves.toMatchObject(
      { comment: { id: "c" } },
    );
    expect(wiki.editComment).toHaveBeenCalledWith(actor, "c", "x");
    await expect(
      service.resolveComment(context, "c", true),
    ).resolves.toMatchObject({ comment: { id: "c" } });
    expect(wiki.resolveComment).toHaveBeenCalledWith(actor, "c", true);
    await expect(service.removeComment(context, "c")).resolves.toEqual({
      deleted: true,
    });
  });
});

describe("McpWikiDetailService attachments", () => {
  const service = new McpWikiDetailService();

  it("lists, uploads, opens and removes attachments", async () => {
    const { context, wiki } = fixture();
    await expect(service.attachments(context, "p")).resolves.toMatchObject({
      attachments: [{ id: "f" }],
    });
    const uploaded = await service.upload(context, "p", double({}));
    expect(uploaded.attachment).not.toHaveProperty("storageName");
    await expect(service.open(context, "f")).resolves.toEqual({ opened: true });
    await expect(service.removeAttachment(context, "f")).resolves.toEqual({
      deleted: true,
    });
    expect(wiki.removeAttachment).toHaveBeenCalledWith(actor, "f");
  });
});
