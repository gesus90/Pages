import { describe, expect, it } from "vitest";

import { McpWikiRequest } from "./McpWikiRequest";

function rejects(work: () => unknown): void {
  expect(work).toThrow(expect.objectContaining({ code: "invalid_request" }));
}

describe("McpWikiRequest queries", () => {
  it("parses the tree, search and read queries", () => {
    expect(
      McpWikiRequest.tree(new URLSearchParams("projectId=p&scope=project")),
    ).toEqual({ projectId: "p", scope: "project" });
    expect(McpWikiRequest.search(new URLSearchParams("text=abc"))).toEqual({
      text: "abc",
    });
    expect(McpWikiRequest.read(new URLSearchParams("backlinks=1"))).toEqual({
      withBacklinks: true,
    });
    expect(McpWikiRequest.read(new URLSearchParams(""))).toEqual({
      withBacklinks: false,
    });
  });

  it("rejects a parameter named twice and an unknown one", () => {
    rejects(() => McpWikiRequest.tree(new URLSearchParams("scope=a&scope=b")));
    rejects(() => McpWikiRequest.tree(new URLSearchParams("other=1")));
    rejects(() => McpWikiRequest.search(new URLSearchParams("")));
  });
});

describe("McpWikiRequest bodies", () => {
  it("accepts valid bodies", () => {
    expect(
      McpWikiRequest.create({ scope: "project", title: "T", projectId: "p" }),
    ).toMatchObject({ title: "T" });
    expect(McpWikiRequest.update({ expectedRevision: 1, title: "x" })).toEqual({
      expectedRevision: 1,
      title: "x",
    });
    expect(McpWikiRequest.duplicate({ title: "c" })).toEqual({ title: "c" });
    expect(McpWikiRequest.move({ expectedRevision: 0 })).toEqual({
      expectedRevision: 0,
    });
    expect(McpWikiRequest.properties({ owner: "ann" })).toEqual({
      owner: "ann",
    });
    expect(McpWikiRequest.revision({ expectedRevision: 2 })).toEqual({
      expectedRevision: 2,
    });
    expect(
      McpWikiRequest.patch({ expectedRevision: 1, oldText: "a", newText: "" }),
    ).toMatchObject({ oldText: "a" });
    expect(McpWikiRequest.delete({ confirmed: true })).toEqual({
      confirmed: true,
    });
    expect(McpWikiRequest.confirmation({})).toEqual({});
    expect(McpWikiRequest.commentCreate({ body: "b" })).toEqual({ body: "b" });
    expect(McpWikiRequest.commentEdit({ body: "b" })).toEqual({ body: "b" });
    expect(McpWikiRequest.commentResolve({ resolved: true })).toEqual({
      resolved: true,
    });
    expect(() => McpWikiRequest.empty({})).not.toThrow();
  });

  it("rejects bodies that break the schema", () => {
    rejects(() => McpWikiRequest.create({ title: "T" }));
    rejects(() => McpWikiRequest.empty({ extra: 1 }));
    rejects(() => McpWikiRequest.commentEdit({}));
  });

  it("requires at least one changed field for an update or property change", () => {
    rejects(() => McpWikiRequest.update({ expectedRevision: 1 }));
    rejects(() => McpWikiRequest.properties({}));
  });
});
