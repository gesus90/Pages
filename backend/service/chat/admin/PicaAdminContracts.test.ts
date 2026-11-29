import { expect, it } from "vitest";

import {
  isPicaAdminTool,
  PICA_ADMIN_SCHEMAS,
  PicaAdminError,
} from "./PicaAdminContracts";

it("recognises only the native admin tool names", () => {
  expect(isPicaAdminTool("admin_files_read")).toBe(true);
  expect(isPicaAdminTool("toString")).toBe(false);
  expect(isPicaAdminTool("other")).toBe(false);
});

it("keeps the code as message and names the error", () => {
  const error = new PicaAdminError("PATH_DENIED");

  expect(error.message).toBe("PATH_DENIED");
  expect(error.name).toBe("PicaAdminError");
  expect(error).toBeInstanceOf(Error);
});

it("rejects unknown keys in a strict schema", () => {
  expect(
    PICA_ADMIN_SCHEMAS.admin_files_find.safeParse({ directory: "", x: 1 })
      .success,
  ).toBe(false);
  expect(
    PICA_ADMIN_SCHEMAS.admin_files_find.safeParse({ directory: "" }).success,
  ).toBe(true);
});
