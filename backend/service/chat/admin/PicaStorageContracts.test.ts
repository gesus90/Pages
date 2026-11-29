import { expect, it } from "vitest";

import {
  PICA_STORAGE_DESCRIPTIONS,
  PICA_STORAGE_HINTS,
  PICA_STORAGE_READ_TOOLS,
  PICA_STORAGE_SCHEMAS,
} from "./PicaStorageContracts";

it("describes every tool and marks only the reading ones as read tools", () => {
  const tools = Object.keys(PICA_STORAGE_SCHEMAS);

  expect(Object.keys(PICA_STORAGE_DESCRIPTIONS).sort()).toEqual(
    [...tools].sort(),
  );
  expect(PICA_STORAGE_READ_TOOLS.size).toBe(8);
  expect(PICA_STORAGE_READ_TOOLS.has("storage_read")).toBe(true);
  expect(PICA_STORAGE_READ_TOOLS.has("storage_upload")).toBe(false);
});

it("explains a failed action and accepts trimmed references only", () => {
  expect(PICA_STORAGE_HINTS.failed).toBe("The action failed.");
  expect(PICA_STORAGE_SCHEMAS.storage_stat.parse({ ref: "  abc-1  " })).toEqual(
    { ref: "abc-1" },
  );
  expect(
    PICA_STORAGE_SCHEMAS.storage_stat.safeParse({ ref: "a/b" }).success,
  ).toBe(false);
  expect(
    PICA_STORAGE_SCHEMAS.storage_list.safeParse({ extra: true }).success,
  ).toBe(false);
});
