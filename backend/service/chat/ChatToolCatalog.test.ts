import { expect, it } from "vitest";

import {
  describeChatOperations,
  isChatConfirmationOperation,
  isChatDeleteOperation,
  isChatOperation,
  isChatWriteOperation,
  listChatOperations,
  requiresChatConfirmation,
} from "./ChatToolCatalog";

it("recognizes only catalog operations", () => {
  expect(isChatOperation("wiki.search")).toBe(true);
  expect(isChatOperation("wiki.import.plan")).toBe(false);
  expect(isChatOperation(42)).toBe(false);
});

it("lists every operation of the catalog", () => {
  const operations = listChatOperations();

  expect(operations).toContain("ticket.read");
  expect(operations.every(isChatOperation)).toBe(true);
});

it("tells write operations from reads", () => {
  expect(isChatWriteOperation("admin.groups.create")).toBe(true);
  expect(isChatWriteOperation("plans.play")).toBe(true);
  expect(isChatWriteOperation("wiki.comment.add")).toBe(true);
  expect(isChatWriteOperation("ticket.archive")).toBe(true);
  expect(isChatWriteOperation("ticket.archiveSelection")).toBe(true);
  expect(isChatWriteOperation("ticket.restore")).toBe(true);
  expect(isChatWriteOperation("calendar.event.create")).toBe(true);
  expect(isChatWriteOperation("ticket.setTitle")).toBe(true);
  expect(isChatWriteOperation("wiki.search")).toBe(false);
});

it("tells deletions from other operations", () => {
  expect(isChatDeleteOperation("ticket.delete")).toBe(true);
  expect(isChatDeleteOperation("admin.groups.delete")).toBe(true);
  expect(isChatDeleteOperation("ticket.read")).toBe(false);
});

it("asks for a separate confirmation only for non-deleting administration", () => {
  expect(requiresChatConfirmation("admin.users.setActive")).toBe(true);
  expect(requiresChatConfirmation("admin.groups.delete")).toBe(false);
  expect(requiresChatConfirmation("ticket.read")).toBe(false);
});

it("consumes a legacy confirmation for non-deleting administration writes", () => {
  expect(isChatConfirmationOperation("admin.users.setActive")).toBe(true);
  expect(isChatConfirmationOperation("admin.groups.delete")).toBe(false);
  expect(isChatConfirmationOperation("ticket.read")).toBe(false);
});

it("describes the operations without the retired agent writes", () => {
  const description = describeChatOperations();

  expect(description).toContain("- `wiki.search` ");
  expect(description).not.toContain("- `agents.create`");
  expect(description).not.toContain("- `agents.delete`");
});
