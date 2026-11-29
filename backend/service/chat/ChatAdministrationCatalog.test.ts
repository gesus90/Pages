import { expect, it } from "vitest";

import {
  CHAT_ADMIN_OPERATIONS,
  isChatAdminWriteOperation,
  requiresChatAdminConfirmation,
} from "./ChatAdministrationCatalog";

it("describes the administration operations", () => {
  expect(CHAT_ADMIN_OPERATIONS["admin.departments.create"]).toContain("name");
});

it("requires confirmation only for the confirmed operations", () => {
  expect(requiresChatAdminConfirmation("admin.users.create")).toBe(true);
  expect(requiresChatAdminConfirmation("admin.users.list")).toBe(false);
});

it("recognizes write operations", () => {
  expect(isChatAdminWriteOperation("admin.users.create")).toBe(true);
  expect(isChatAdminWriteOperation("admin.users.list")).toBe(false);
});
