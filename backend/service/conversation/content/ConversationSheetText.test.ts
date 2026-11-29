import { expect, it } from "vitest";

import {
  SHEET_WINDOW_ROWS,
  readDelimitedSheet,
  sheetWindow,
  sheetsSearchText,
} from "./ConversationSheetText";

function rowsOf(text: string, isTabSeparated = false): string[][] {
  return readDelimitedSheet(text, isTabSeparated).sheet.rows.map((row) => [
    ...row,
  ]);
}

it("reads comma separated lines with quoted fields", () => {
  const text = 'a,"b,c","say ""hi""","line\nbreak"\r\nx,y\rz\n';
  expect(rowsOf(text)).toEqual([
    ["a", "b,c", 'say "hi"', "line\nbreak"],
    ["x", "y"],
    ["z"],
  ]);
});

it("drops a byte order mark and picks semicolons from the first line", () => {
  expect(rowsOf("﻿a;b,c;d\n1;2")).toEqual([
    ["a", "b,c", "d"],
    ["1", "2"],
  ]);
  expect(rowsOf("a,b;c")).toEqual([["a", "b;c"]]);
});

it("reads tab separated lines", () => {
  expect(rowsOf("a,b\tc\n", true)).toEqual([["a,b", "c"]]);
});

it("ignores text after a closing quote and reads an open quote to the end", () => {
  expect(rowsOf('"a"junk,b')).toEqual([["a", "b"]]);
  expect(rowsOf('"open,field')).toEqual([["open,field"]]);
});

it("keeps a row that ends with a delimiter and reads empty text", () => {
  expect(rowsOf("a,")).toEqual([["a"]]);
  expect(rowsOf("")).toEqual([]);
});

it("keeps at most 200 columns", () => {
  const line = Array.from({ length: 205 }, (_, i) => String(i)).join(",");
  expect(rowsOf(line)[0]).toHaveLength(200);
});

it("stops at 100 000 rows", () => {
  const full = readDelimitedSheet("a\n".repeat(100_000), false);
  expect(full.sheet.rows).toHaveLength(100_000);
  expect(full.isTruncated).toBe(false);
  const cut = readDelimitedSheet("a\n".repeat(100_001), false);
  expect(cut.sheet.rows).toHaveLength(100_000);
  expect(cut.isTruncated).toBe(true);
});

const sheets = [
  { name: "First", rows: [["h1", "h2"], ["a", "b"], ["c"]] },
  { name: " Second ", rows: [] },
];

it("cuts a window from the first or a named sheet", () => {
  expect(sheetWindow(sheets, {})).toEqual({
    sheet: "First",
    header: ["h1", "h2"],
    rows: [
      { number: 1, cells: ["a", "b"] },
      { number: 2, cells: ["c"] },
    ],
    totalRows: 2,
    totalColumns: 2,
    nextRow: null,
  });
  expect(sheetWindow(sheets, { sheet: "  " })?.sheet).toBe("First");
  const second = sheetWindow(sheets, { sheet: "second", fromRow: 0 });
  expect(second).toMatchObject({
    sheet: " Second ",
    header: [],
    rows: [],
    totalRows: 0,
    totalColumns: 0,
    nextRow: null,
  });
  expect(sheetWindow(sheets, { sheet: "missing" })).toBeNull();
  expect(sheetWindow([], {})).toBeNull();
});

it("starts at a row and limits the window by rows", () => {
  const rows = [["h"], ...Array.from({ length: 450 }, (_, i) => [`r${i}`])];
  const sheet = [{ name: "S", rows }];
  const first = sheetWindow(sheet, {});
  expect(first?.rows).toHaveLength(SHEET_WINDOW_ROWS);
  expect(first?.nextRow).toBe(SHEET_WINDOW_ROWS + 1);
  const later = sheetWindow(sheet, { fromRow: 401 });
  expect(later?.rows).toHaveLength(50);
  expect(later?.nextRow).toBeNull();
  const beyond = sheetWindow(sheet, { fromRow: 900 });
  expect(beyond).toMatchObject({ rows: [], nextRow: null });
});

it("limits the window by characters but keeps one row", () => {
  const wide = "x".repeat(15_000);
  const sheet = [{ name: "S", rows: [["h"], [wide], [wide], [wide]] }];
  const window = sheetWindow(sheet, {});
  expect(window?.rows).toHaveLength(1);
  expect(window?.nextRow).toBe(2);
  const huge = [{ name: "S", rows: [["h"], ["y".repeat(30_000)], ["z"]] }];
  expect(sheetWindow(huge, {})?.rows).toHaveLength(1);
});

it("joins the sheets as search text", () => {
  expect(sheetsSearchText(sheets)).toBe("First\nh1\th2\na\tb\nc\n\n Second ");
});
