import { expect, it } from "vitest";

import { McpTicketRequest } from "./McpTicketRequest";

function query(text: string): URLSearchParams {
  return new URLSearchParams(text);
}

function rejects(action: () => unknown): void {
  expect(action).toThrow(expect.objectContaining({ code: "invalid_request" }));
}

it("validates a create body strictly", () => {
  expect(
    McpTicketRequest.create({ projectId: " p1 ", dueAt: "2024-02-29" }),
  ).toEqual({ projectId: "p1", dueAt: "2024-02-29" });
  rejects(() => McpTicketRequest.create({ projectId: "p1", extra: 1 }));
  rejects(() =>
    McpTicketRequest.create({ projectId: "p1", dueAt: "2023-02-30" }),
  );
  rejects(() =>
    McpTicketRequest.create({ projectId: "p1", dueAt: "29.02.2024" }),
  );
});

it("requires a field in a patch other than expected", () => {
  expect(McpTicketRequest.patch({ title: " A " })).toEqual({ title: "A" });
  rejects(() => McpTicketRequest.patch({}));
  rejects(() => McpTicketRequest.patch({ expected: { title: "A" } }));
  expect(
    McpTicketRequest.patch({ title: "B", expected: { title: "A" } }),
  ).toEqual({ title: "B", expected: { title: "A" } });
});

it("validates the simple bodies", () => {
  expect(McpTicketRequest.position({ statusId: "s", sortOrder: 2 })).toEqual({
    statusId: "s",
    sortOrder: 2,
  });
  expect(McpTicketRequest.move({ projectId: "p" })).toEqual({ projectId: "p" });
  expect(McpTicketRequest.checklistCreate({ title: " x " })).toEqual({
    title: "x",
  });
  expect(McpTicketRequest.checklistUpdate({ isDone: true })).toEqual({
    isDone: true,
  });
  expect(McpTicketRequest.link({ type: "relates_to", target: "A-1" })).toEqual({
    type: "relates_to",
    target: "A-1",
  });
  expect(McpTicketRequest.labelCreate({ name: "n", color: "#f97316" })).toEqual(
    {
      name: "n",
      color: "#f97316",
    },
  );
  expect(McpTicketRequest.confirmation({ confirmed: true })).toEqual({
    confirmed: true,
  });
  expect(McpTicketRequest.lifecycle({ children: "keep" })).toEqual({
    children: "keep",
  });
  expect(McpTicketRequest.empty({})).toBeUndefined();
  rejects(() => McpTicketRequest.empty({ a: 1 }));
  rejects(() => McpTicketRequest.position({ statusId: "s" }));
});

it("requires a field in a label or template update", () => {
  expect(McpTicketRequest.labelUpdate({ name: "n" })).toEqual({ name: "n" });
  rejects(() => McpTicketRequest.labelUpdate({}));
  expect(McpTicketRequest.templateUpdate({ name: "n" })).toEqual({ name: "n" });
  rejects(() => McpTicketRequest.templateUpdate({}));
});

it("validates template creation", () => {
  expect(
    McpTicketRequest.templateCreate({
      ticket: "A-1",
      name: "n",
      scope: "private",
    }),
  ).toMatchObject({ ticket: "A-1" });
  rejects(() => McpTicketRequest.templateCreate({ ticket: "A-1" }));
});

it("reads a search query with defaults and coercion", () => {
  expect(McpTicketRequest.search(query("projectId=p1"))).toEqual({
    projectId: "p1",
    limit: 100,
    offset: 0,
  });
  expect(
    McpTicketRequest.search(query("projectId=p1&limit=5&offset=2&archived=1")),
  ).toMatchObject({ limit: 5, offset: 2, archived: "1" });
  rejects(() => McpTicketRequest.search(query("projectId=p1&limit=501")));
  rejects(() => McpTicketRequest.search(query("projectId=p1&projectId=p2")));
});

it("reads the options query", () => {
  expect(McpTicketRequest.options(query("projectId=p1"))).toEqual({
    projectId: "p1",
  });
  rejects(() => McpTicketRequest.options(query("")));
});
