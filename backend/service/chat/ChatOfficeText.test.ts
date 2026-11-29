import { beforeEach, expect, it, vi } from "vitest";

import {
  attribute,
  decodeEntities,
  OFFICE_LIMITS,
  officeMediaNames,
  readOfficeDocument,
  tokens,
} from "./ChatOfficeText";

const parts = vi.hoisted(() => ({
  failure: null as Error | null,
  files: new Map<string, string | null>(),
  limits: [] as unknown[],
}));

vi.mock("./ChatZipArchive", () => ({
  ChatZipArchive: class {
    public constructor(archive: Buffer, limits: unknown) {
      void archive;
      parts.limits.push(limits);
      if (parts.failure) throw parts.failure;
    }

    /** Lists the mocked archive entries. */
    public names(): string[] {
      return [...parts.files.keys()];
    }

    /** Reads a mocked archive entry. */
    public text(name: string): string | null {
      return parts.files.get(name) ?? null;
    }
  },
}));

const WORD =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SHEET =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SLIDES =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const BYTES = Buffer.alloc(0);

beforeEach(() => {
  parts.failure = null;
  parts.files = new Map();
  parts.limits = [];
});

function paragraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

it("decodes entities", () => {
  expect(decodeEntities("&lt;&gt;&amp;&quot;&apos;&#65;&#x42;")).toBe(
    "<>&\"'AB",
  );
  expect(decodeEntities("&#0;&#x110000;&#99999999999;")).toBe("");
});

it("splits xml into tokens and reads attributes", () => {
  const list = [...tokens('<a x="1&amp;2" /> text </a>')];
  expect(
    list.map(({ name, isEmpty, isClosing, text }) => [
      name,
      isEmpty,
      isClosing,
      text,
    ]),
  ).toEqual([
    ["a", true, false, null],
    ["", false, false, " text "],
    ["a", false, true, null],
  ]);
  expect(attribute(list[0].attributes, "x")).toBe("1&2");
  expect(attribute(list[0].attributes, "y")).toBeNull();
});

it("reads a Word document without page breaks as one section", () => {
  parts.files.set(
    "word/document.xml",
    `<w:p><w:r><w:t>Hallo &amp; </w:t><w:tab/><w:t>Welt</w:t><w:br/></w:r></w:p>` +
      `<w:p><w:t/><w:tab></w:tab><w:br></w:br><w:t>ignored</w:t></w:p>` +
      `<w:p>stray</w:p><w:p></w:p><w:p></w:p>${paragraph("Ende")}<w:p><w:r><w:t>offen`,
  );
  const document = readOfficeDocument(WORD, BYTES);
  expect(document?.sections).toEqual([
    {
      kind: "document",
      number: 1,
      text: "Hallo & \tWelt\n\t\nignored\n\nEnde\noffen",
    },
  ]);
  expect(parts.limits[0]).toBe(OFFICE_LIMITS);
});

it("reads a Word document with page breaks as pages", () => {
  parts.files.set(
    "word/document.xml",
    `${paragraph("eins")}<w:br w:type="page"/>${paragraph("zwei")}<w:lastRenderedPageBreak/><w:br w:type="page"/>${paragraph("drei")}`,
  );
  expect(readOfficeDocument(WORD, BYTES)?.sections).toEqual([
    { kind: "page", number: 1, text: "eins" },
    { kind: "page", number: 2, text: "zwei" },
    { kind: "page", number: 3, text: "drei" },
  ]);
});

it("reads an empty or missing Word document as no section", () => {
  expect(readOfficeDocument(WORD, BYTES)?.sections).toEqual([]);
});

it("reads slides in numeric order and limits them", () => {
  const slide = (text: string): string => `<a:p><a:t>${text}</a:t></a:p>`;
  parts.files.set("ppt/slides/slide10.xml", slide("zehn"));
  parts.files.set("ppt/slides/slide2.xml", slide("zwei"));
  parts.files.set("ppt/slides/slide3.xml", "");
  parts.files.set("ppt/slides/slide4.xml", null);
  parts.files.set("ppt/slides/slideX.xml", slide("ignored"));
  expect(readOfficeDocument(SLIDES, BYTES)).toEqual({
    sections: [
      { kind: "slide", number: 1, text: "zwei" },
      { kind: "slide", number: 4, text: "zehn" },
    ],
    sheets: [],
    isTruncated: false,
  });

  parts.files.clear();
  for (let index = 1; index <= 201; index += 1)
    parts.files.set(`ppt/slides/slide${index}.xml`, slide("x"));
  const limited = readOfficeDocument(SLIDES, BYTES);
  expect(limited?.sections).toHaveLength(200);
  expect(limited?.isTruncated).toBe(true);
});

it("reads a workbook with shared strings, types and references", () => {
  parts.files.set(
    "xl/workbook.xml",
    `<sheet name="Eins &amp; Co" r:id="rId1"/><sheet name="Zwei" r:id="rId2"/><sheet name="Weg" r:id="rId9"/><sheet name="Ext" r:id="rId4"/><sheet r:id="rId3"/><sheet name="NoId"/></sheets></sheet>`,
  );
  parts.files.set(
    "xl/_rels/workbook.xml.rels",
    `<Relationship Id="rId1" Target="worksheets/a.xml"/>` +
      `<Relationship Id="rId2" Target="/xl/worksheets/b.xml"/>` +
      `<Relationship Id="rId4" Target="http://x" TargetMode="External"/>` +
      `<Relationship Id="rId3" Target="worksheets/c.xml"/>` +
      `<Relationship Target="worksheets/d.xml"/><Relationship Id="rId5"/></Relationships><Other/>`,
  );
  parts.files.set(
    "xl/sharedStrings.xml",
    `<si>stray<t>Alpha</t></si><si><t/><t>Be</t><t>ta</t></si>`,
  );
  parts.files.set(
    "xl/worksheets/a.xml",
    `<c><v>9</v></c><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>7</v></c><c t="b"><v>1</v></c><c r="E1" t="b"><v>0</v></c><c/></row>` +
      `<row/><row r="3"><c r="B3" t="inlineStr"><is><t>in&amp;line</t></is></c><c r="A3"><v>5</v>text</c></row></sheetData><x>hi</x>`,
  );
  parts.files.set("xl/worksheets/b.xml", `<c r="A1"><v>1</v></c></row><row>`);
  parts.files.set("xl/worksheets/c.xml", "");
  const document = readOfficeDocument(SHEET, BYTES);
  expect(document?.sheets).toEqual([
    {
      name: "Eins & Co",
      rows: [["Alpha", "", "", "WAHR", "FALSCH"], [], ["5", "in&line"]],
    },
    { name: "Zwei", rows: [] },
    { name: "", rows: [] },
  ]);
  expect(document?.isTruncated).toBe(false);
});

it("reads a workbook whose parts are missing", () => {
  expect(readOfficeDocument(SHEET, BYTES)?.sheets).toEqual([]);
  parts.files.set("xl/workbook.xml", `<sheet name="A" r:id="r1"/>`);
  parts.files.set(
    "xl/_rels/workbook.xml.rels",
    `<Relationship Id="r1" Target="gone.xml"/>`,
  );
  expect(readOfficeDocument(SHEET, BYTES)?.sheets).toEqual([
    { name: "A", rows: [] },
  ]);
});

it("reads a workbook without shared strings or relationships", () => {
  parts.files.set("xl/workbook.xml", `<sheet name="A" r:id="x"/>`);
  expect(readOfficeDocument(SHEET, BYTES)?.sheets).toEqual([]);
});

it("truncates wide sheets, long sheets and many sheets", () => {
  parts.files.set("xl/workbook.xml", `<sheet name="A" r:id="r1"/>`);
  parts.files.set(
    "xl/_rels/workbook.xml.rels",
    `<Relationship Id="r1" Target="s.xml"/>`,
  );
  parts.files.set("xl/s.xml", `<row><c r="AZ1"><v>1</v></c></row>`);
  expect(readOfficeDocument(SHEET, BYTES)?.isTruncated).toBe(true);

  parts.files.set("xl/s.xml", "<row/>".repeat(1000));
  const long = readOfficeDocument(SHEET, BYTES);
  expect(long?.isTruncated).toBe(true);
  expect(long?.sheets[0].rows).toHaveLength(1000);

  parts.files.set(
    "xl/workbook.xml",
    Array.from({ length: 201 }, () => `<sheet name="A" r:id="r1"/>`).join(""),
  );
  parts.files.set("xl/s.xml", "<row/>");
  const many = readOfficeDocument(SHEET, BYTES);
  expect(many?.sheets).toHaveLength(200);
  expect(many?.isTruncated).toBe(true);
});

it("returns null for an unknown type", () => {
  expect(readOfficeDocument("text/plain", BYTES)).toBeNull();
});

it("lists the pictures of a package in natural order", () => {
  for (const name of [
    "word/media/image10.png",
    "word/media/image2.PNG",
    "Pictures/a.jpeg",
    "word/embeddings/x.bin",
    "word/media/v.mp4",
  ])
    parts.files.set(name, "");
  expect(officeMediaNames(BYTES)).toEqual([
    "Pictures/a.jpeg",
    "word/media/image2.PNG",
    "word/media/image10.png",
  ]);
});

it("lists no pictures of an unreadable package", () => {
  parts.failure = new Error("damaged");
  expect(officeMediaNames(BYTES)).toEqual([]);
});
