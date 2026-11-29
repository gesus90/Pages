import { expect, it } from "vitest";

import {
  isAgentBrowserTool,
  isPicaBrowserTool,
  PICA_BROWSER_SCHEMAS,
} from "./PicaBrowserContracts";

import type { PicaBrowserTool } from "./PicaBrowserContracts";

it("limits employee browsers to visual tools", () => {
  expect(isAgentBrowserTool("browser_click")).toBe(true);
  for (const tool of [
    "browser_upload",
    "browser_downloads",
    "browser_handover",
  ] satisfies PicaBrowserTool[])
    expect(isAgentBrowserTool(tool)).toBe(false);
});

it("narrows only names of the catalog", () => {
  expect(isPicaBrowserTool("browser_close")).toBe(true);
  expect(isPicaBrowserTool("toString")).toBe(false);
});

it("accepts a strict click input and rejects unknown keys", () => {
  const browserId = "123e4567-e89b-12d3-a456-426614174000";
  expect(
    PICA_BROWSER_SCHEMAS.browser_click.safeParse({ browserId, ref: "e1" })
      .success,
  ).toBe(true);
  expect(
    PICA_BROWSER_SCHEMAS.browser_click.safeParse({ browserId, cookie: "x" })
      .success,
  ).toBe(false);
});
