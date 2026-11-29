import { expect, it } from "vitest";

import {
  isPicaWriteTool,
  PICA_FILE_EXTENSIONS,
  PICA_FILE_SCHEMA,
  PICA_READ_SCHEMAS,
  PICA_TOOL_OUTCOME,
  PICA_WIKI_CONTENT_CHARACTERS,
  PICA_WRITE_SCHEMAS,
} from "./PicaToolSchemas";

it("recognizes the native writes", () => {
  expect(isPicaWriteTool("tickets_create")).toBe(true);
  expect(isPicaWriteTool("projects_list")).toBe(false);
  expect(Object.keys(PICA_READ_SCHEMAS)).toContain("projects_list");
});

it("limits the content of a wiki page write", () => {
  const input = (
    content: string,
  ): { pageId: string; expectedRevision: number; content: string } => ({
    pageId: "p1",
    expectedRevision: 1,
    content,
  });

  expect(
    PICA_WRITE_SCHEMAS.wiki_page_set_content.safeParse(input("text")).success,
  ).toBe(true);
  expect(
    PICA_WRITE_SCHEMAS.wiki_page_set_content.safeParse(
      input("x".repeat(PICA_WIKI_CONTENT_CHARACTERS + 1)),
    ).success,
  ).toBe(false);
});

it("accepts a text file name with a known extension only", () => {
  expect(PICA_FILE_EXTENSIONS.has("svg")).toBe(true);
  expect(
    PICA_FILE_SCHEMA.safeParse({ fileName: "notes.MD", content: "x" }).success,
  ).toBe(true);
  expect(
    PICA_FILE_SCHEMA.safeParse({ fileName: "run.exe", content: "x" }).success,
  ).toBe(false);
});

it("accepts a bounded outcome with images", () => {
  expect(
    PICA_TOOL_OUTCOME.safeParse({
      ok: true,
      result: null,
      error: null,
      images: [{ mimeType: "image/png", data: "AAAA" }],
    }).success,
  ).toBe(true);
  expect(
    PICA_TOOL_OUTCOME.safeParse({
      ok: true,
      result: null,
      error: null,
      extra: 1,
    }).success,
  ).toBe(false);
});
