import { expect, it, vi } from "vitest";

import { readOpenDocument } from "./ChatOpenDocumentText";

const archive = vi.hoisted(() => ({ content: null as string | null }));

vi.mock("./ChatZipArchive", () => ({
  ChatZipArchive: class {
    /** Reads the mocked document content. */
    public text(name: string): string | null {
      return name === "content.xml" ? archive.content : null;
    }
  },
}));

function readOf(
  format: "text" | "presentation" | "spreadsheet",
  xml: string | null,
): ReturnType<typeof readOpenDocument> {
  archive.content = xml;
  return readOpenDocument(format, Buffer.alloc(0));
}

function cell(text: string, attributes = ""): string {
  return `<table:table-cell ${attributes}><text:p>${text}</text:p></table:table-cell>`;
}

function row(cells: string, attributes = ""): string {
  return `<table:table-row ${attributes}>${cells}</table:table-row>`;
}

it("reads a text document as one section", () => {
  const document = readOf(
    "text",
    [
      "ignored",
      "<text:h>Title</text:h>",
      '<text:p>A<text:tab/>B<text:line-break/>C<text:s text:c="3"/>D<text:s/>E<text:s text:c="x"/>F<text:s text:c="500"/>G&amp;<text:span>s</text:span></text:p>',
      "<text:p/>",
      "<text:p>   </text:p>",
      "<text:s/><text:tab/>",
      "<text:p><text:p>in</text:p>out</text:p>",
      "<text:p>a<text:line-break/><text:line-break/><text:line-break/>b</text:p>",
    ].join(""),
  );

  expect(document.isTruncated).toBe(false);
  expect(document.sections).toHaveLength(1);
  expect(document.sections[0]).toMatchObject({ kind: "document", number: 1 });
  expect(document.sections[0]?.text).toBe(
    `Title\nA\tB\nC   D E F${" ".repeat(100)}G&s\ninout\na\n\nb`,
  );
});

it("splits a text document at soft page breaks", () => {
  const document = readOf(
    "text",
    "<text:p>one</text:p><text:soft-page-break/><text:soft-page-break/><text:p>two</text:p>",
  );

  expect(document.sections).toEqual([
    { kind: "page", number: 1, text: "one" },
    { kind: "page", number: 2, text: "two" },
  ]);
});

it("reads an empty or missing content part as no text", () => {
  expect(readOf("text", null).sections).toEqual([]);
  expect(readOf("text", "").sheets).toEqual([]);
});

it("reads slides of a presentation", () => {
  const slides = Array.from(
    { length: 202 },
    (_, index) =>
      `<draw:page>${index === 1 ? "" : `<text:p>s${index + 1}</text:p>`}</draw:page>`,
  ).join("");
  const document = readOf("presentation", `<text:p>stray</text:p>${slides}`);

  expect(document.isTruncated).toBe(true);
  expect(document.sections).toHaveLength(199);
  expect(document.sections[0]).toEqual({
    kind: "slide",
    number: 1,
    text: "s1",
  });
  expect(document.sections[1]?.number).toBe(3);
});

it("reads a presentation within the limit without truncation", () => {
  const document = readOf(
    "presentation",
    "<draw:page><text:p>a</text:p></draw:page>",
  );

  expect(document.isTruncated).toBe(false);
  expect(document.sections).toHaveLength(1);
});

it("reads the sheets of a spreadsheet", () => {
  const document = readOf(
    "spreadsheet",
    [
      "stray text<table:table-column/>",
      '<table:table table:name="Data">',
      row(`${cell("a")}${cell("b", 'table:number-columns-repeated="2"')}`),
      row(`${cell("c")}<table:table-cell/>`, 'table:number-rows-repeated="2"'),
      row(
        `<table:covered-table-cell><text:p>cov</text:p></table:covered-table-cell>${cell("x")}`,
      ),
      "</table:table-cell>",
      '<table:table-row table:number-rows-repeated="x"/>',
      '<table:table-row table:number-rows-repeated="5"/>',
      "</table:table>",
      "<table:table>",
      "</table:table>",
    ].join(""),
  );

  expect(document.isTruncated).toBe(false);
  expect(document.sheets).toEqual([
    {
      name: "Data",
      rows: [["a", "b", "b"], ["c"], ["c"], ["cov", "x"]],
    },
    { name: "", rows: [] },
  ]);
});

it("bounds rows, columns and sheets", () => {
  const wide = `${cell("w", 'table:number-columns-repeated="100"')}<table:table-cell table:number-columns-repeated="100"/>`;
  const fill = row(cell("f"), 'table:number-rows-repeated="999"');
  const emptyAtLimit = '<table:table-row table:number-rows-repeated="3"/>';
  const sheets = Array.from(
    { length: 201 },
    (_, index) => `<table:table table:name="s${index}"></table:table>`,
  ).join("");

  const rows = readOf(
    "spreadsheet",
    `<table:table>${row(wide)}${fill}${emptyAtLimit}</table:table>`,
  );
  const truncatedRows = readOf(
    "spreadsheet",
    `<table:table>${fill}${row(cell("f"))}${row(cell("over"))}</table:table>`,
  );
  const many = readOf("spreadsheet", sheets);

  expect(rows.isTruncated).toBe(false);
  expect(rows.sheets[0]?.rows).toHaveLength(1_000);
  expect(rows.sheets[0]?.rows[0]).toHaveLength(50);
  expect(truncatedRows.isTruncated).toBe(true);
  expect(many.isTruncated).toBe(true);
  expect(many.sheets).toHaveLength(200);
});
