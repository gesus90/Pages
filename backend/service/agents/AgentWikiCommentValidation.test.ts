import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  isAgentCommentOperation,
  readAgentWikiCommentWrite,
  readAgentWikiCommentsRead,
} from "./AgentWikiCommentValidation";

import type { AgentWikiCommentWriteOperation } from "@/definition/AgentWikiComments";

function code(
  operation: AgentWikiCommentWriteOperation,
  input: unknown,
): string | undefined {
  try {
    readAgentWikiCommentWrite(operation, input);
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : "other";
  }
  return undefined;
}

describe("isAgentCommentOperation", () => {
  it("accepts only comment operations", () => {
    expect(isAgentCommentOperation("wiki.comment.add")).toBe(true);
    expect(isAgentCommentOperation("wiki.page.move")).toBe(false);
    expect(isAgentCommentOperation(5)).toBe(false);
  });
});

describe("readAgentWikiCommentWrite", () => {
  const add = { operationId: "op", pageId: "p", body: "hi" };

  it("reads a minimal and a full add", () => {
    expect(readAgentWikiCommentWrite("wiki.comment.add", add)).toEqual({
      operation: "wiki.comment.add",
      ...add,
      parentId: null,
      quote: null,
    });
    expect(
      readAgentWikiCommentWrite("wiki.comment.add", {
        ...add,
        parentId: "c",
        quote: "q",
      }),
    ).toMatchObject({ parentId: "c", quote: "q" });
    expect(
      readAgentWikiCommentWrite("wiki.comment.add", {
        ...add,
        parentId: null,
        quote: null,
      }),
    ).toMatchObject({ parentId: null, quote: null });
  });

  it("rejects bad adds", () => {
    expect(code("wiki.comment.add", { ...add, extra: 1 })).toBe(
      "INVALID_REQUEST",
    );
    expect(code("wiki.comment.add", { operationId: "o", pageId: "p" })).toBe(
      "INVALID_REQUEST",
    );
    expect(code("wiki.comment.add", { ...add, body: 1 })).toBe(
      "INVALID_REQUEST",
    );
    expect(code("wiki.comment.add", { ...add, quote: 1 })).toBe(
      "INVALID_REQUEST",
    );
    expect(code("wiki.comment.add", { ...add, quote: "a".repeat(501) })).toBe(
      "INVALID_REQUEST",
    );
    expect(
      code("wiki.comment.add", { ...add, quote: ` ${"a".repeat(500)} ` }),
    ).toBeUndefined();
  });

  it("reads edit, resolve and delete", () => {
    const ids = { operationId: "op", commentId: "c" };
    expect(
      readAgentWikiCommentWrite("wiki.comment.edit", { ...ids, body: "b" }),
    ).toEqual({ operation: "wiki.comment.edit", ...ids, body: "b" });
    expect(
      readAgentWikiCommentWrite("wiki.comment.resolve", {
        ...ids,
        resolved: true,
      }),
    ).toMatchObject({ resolved: true });
    expect(
      readAgentWikiCommentWrite("wiki.comment.delete", {
        ...ids,
        confirmation: "yes",
      }),
    ).toEqual({ operation: "wiki.comment.delete", ...ids });
  });

  it("rejects bad resolve and edit", () => {
    const ids = { operationId: "op", commentId: "c" };
    expect(code("wiki.comment.resolve", { ...ids, resolved: "y" })).toBe(
      "INVALID_REQUEST",
    );
    expect(code("wiki.comment.edit", { ...ids, body: 1 })).toBe(
      "INVALID_REQUEST",
    );
    expect(code("wiki.comment.delete", { ...ids, extra: 1 })).toBe(
      "INVALID_REQUEST",
    );
  });
});

describe("readAgentWikiCommentsRead", () => {
  it("reads the page identifier", () => {
    expect(readAgentWikiCommentsRead({ pageId: "p" })).toBe("p");
    expect(() => readAgentWikiCommentsRead({})).toThrow(AgentOperationError);
  });
});
