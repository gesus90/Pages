import { beforeEach, expect, it, vi } from "vitest";

import { ChatZipError } from "@/backend/service/chat/ChatZipArchive";
import { readChatDocument } from "@/backend/service/chat/ChatDocumentReader";
import {
  officeMediaNames,
  readOfficeDocument,
} from "@/backend/service/chat/ChatOfficeText";
import { readOpenDocument } from "@/backend/service/chat/ChatOpenDocumentText";
import { readPdfPageImages } from "@/backend/service/chat/ChatPdfImages";

import {
  AGENT_READ_CHARACTERS,
  readDocumentForAgent,
} from "./ConversationDocumentContent";

import type {
  ChatDocument,
  ChatDocumentReading,
} from "@/backend/service/chat/ChatDocumentReader";

const archive = vi.hoisted(() => ({ bytes: vi.fn() }));

vi.mock(
  import("@/backend/service/chat/ChatDocumentReader"),
  async (original) => ({
    ...(await original()),
    readChatDocument: vi.fn(),
  }),
);
vi.mock("@/backend/service/chat/ChatOfficeText", () => ({
  OFFICE_LIMITS: { limits: true },
  officeMediaNames: vi.fn(() => []),
  readOfficeDocument: vi.fn(),
}));
vi.mock("@/backend/service/chat/ChatOpenDocumentText", () => ({
  readOpenDocument: vi.fn(),
}));
vi.mock("@/backend/service/chat/ChatPdfImages", () => ({
  readPdfPageImages: vi.fn(),
}));
vi.mock("@/backend/service/chat/ChatZipArchive", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ChatZipArchive: vi.fn(function ChatZipArchiveDouble() {
    return { bytes: archive.bytes };
  }),
}));

const bytes = Buffer.from("data");

function documentOf(overrides: Partial<ChatDocument> = {}): ChatDocument {
  return { sections: [], sheets: [], isTruncated: false, ...overrides };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(officeMediaNames).mockReturnValue([]);
});

it("reads PDF page images with a given reader", async () => {
  const pdfImages = vi.fn(async () => [Buffer.from("p1"), Buffer.from("p2")]);
  const reading = await readDocumentForAgent(
    { name: "a.pdf", kind: "pdf", bytes, request: { image: 3 } },
    { pdfImages },
  );
  expect(pdfImages).toHaveBeenCalledWith(bytes, 3);
  expect(reading.result).toEqual({
    bilder: ["Bild 1 auf Seite 3", "Bild 2 auf Seite 3"],
  });
  expect(reading.images).toHaveLength(2);
  expect(reading.images[0]?.mimeType).toBe("image/png");
  expect(reading.searchText).toBeNull();
});

it("tells when a PDF page has no images and uses the default reader", async () => {
  vi.mocked(readPdfPageImages).mockResolvedValue([]);
  const reading = await readDocumentForAgent({
    name: "a.pdf",
    kind: "pdf",
    bytes,
    request: { image: 2 },
  });
  expect(reading.result).toEqual({
    hinweis: "Auf Seite 2 ließen sich keine Bilder lesen.",
  });
  expect(reading.images).toEqual([]);
});

it("reads an embedded picture of a package", async () => {
  vi.mocked(officeMediaNames).mockReturnValue(["word/media/a.PNG"]);
  archive.bytes.mockReturnValue(Buffer.from("img"));
  const reading = await readDocumentForAgent({
    name: "a.docx",
    kind: "word",
    bytes,
    request: { image: 1 },
  });
  expect(reading.result).toEqual({ bilder: ["Bild 1 aus dem Dokument"] });
  expect(reading.images[0]).toMatchObject({ mimeType: "image/png" });
});

it("explains pictures that do not exist or cannot be read", async () => {
  vi.mocked(officeMediaNames).mockReturnValue(["m/a.png", "m/b.bmp"]);
  const ask = (image: number): ReturnType<typeof readDocumentForAgent> =>
    readDocumentForAgent({
      name: "a.docx",
      kind: "word",
      bytes,
      request: { image },
    });
  expect((await ask(5)).result).toEqual({
    hinweis: "Das Dokument hat 2 eingebettete Bilder; Bild 5 gibt es nicht.",
  });
  archive.bytes.mockReturnValue(null);
  expect((await ask(1)).result).toEqual({
    hinweis: "Das Bild ließ sich nicht lesen.",
  });
  archive.bytes.mockReturnValue(Buffer.from("x"));
  expect((await ask(2)).result).toEqual({
    hinweis: "Das Bild ließ sich nicht lesen.",
  });
});

it("explains why a document is unavailable", async () => {
  const unavailable = async (
    reading: ChatDocumentReading | { readonly status: string },
  ): Promise<unknown> => {
    vi.mocked(readChatDocument).mockResolvedValue(
      reading as ChatDocumentReading,
    );
    return (
      await readDocumentForAgent({
        name: "a.pdf",
        kind: "pdf",
        bytes,
        request: {},
      })
    ).result;
  };
  expect(await unavailable({ status: "encrypted" })).toEqual({
    hinweis:
      "Das Dokument ist verschlüsselt oder mit einem Passwort geschützt.",
  });
  expect(await unavailable({ status: "bogus" })).toEqual({
    hinweis: "Das Dokument ist beschädigt oder unlesbar.",
  });
});

it("reads text of a PDF by pages with a character limit", async () => {
  const long = "x".repeat(AGENT_READ_CHARACTERS);
  vi.mocked(readChatDocument).mockResolvedValue({
    status: "read",
    document: documentOf({
      sections: [
        { kind: "page", number: 1, text: "password=hunter2hunter2" },
        { kind: "page", number: 2, text: long },
        { kind: "page", number: 3, text: "three" },
      ],
      pages: { read: 3, total: 9 },
      isTruncated: true,
    }),
  });
  const reading = await readDocumentForAgent({
    name: "a.pdf",
    kind: "pdf",
    bytes,
    request: { to: 3 },
  });
  expect(reading.result).toMatchObject({
    seiten: 9,
    weiterAb: 2,
  });
  expect(JSON.stringify(reading.result)).toContain("länger");
  expect(JSON.stringify(reading.result)).toContain("bild =");
  const parts = (reading.result as { abschnitte: { ort: string }[] })
    .abschnitte;
  expect(parts).toHaveLength(1);
  expect(parts[0]?.ort).toBe("Seite 1");
  expect(reading.searchText).not.toContain("hunter2hunter2");
});

it("keeps a first section that exceeds the limit cut", async () => {
  vi.mocked(readChatDocument).mockResolvedValue({
    status: "read",
    document: documentOf({
      sections: [
        {
          kind: "page",
          number: 1,
          text: "x".repeat(AGENT_READ_CHARACTERS + 5),
        },
        { kind: "page", number: 0, text: "skipped" },
        { kind: "page", number: 9, text: "skipped" },
      ],
    }),
  });
  const reading = await readDocumentForAgent({
    name: "a.pdf",
    kind: "pdf",
    bytes,
    request: { from: 1, to: 5 },
  });
  const parts = (reading.result as { abschnitte: { text: string }[] })
    .abschnitte;
  expect(parts[0]?.text).toHaveLength(AGENT_READ_CHARACTERS);
  expect(reading.result).toMatchObject({ seiten: 9 });
});

it("reads slides of an Office file and counts pictures", async () => {
  vi.mocked(officeMediaNames).mockReturnValue(["a.png"]);
  vi.mocked(readOfficeDocument).mockReturnValue(
    documentOf({
      sections: [
        { kind: "slide", number: 1, text: "one" },
        { kind: "document", number: 2, text: "two" },
      ],
    }),
  );
  const reading = await readDocumentForAgent({
    name: "a.pptx",
    kind: "slides",
    bytes,
    request: {},
  });
  expect(reading.result).toMatchObject({
    folien: 2,
    eingebetteteBilder: 1,
    abschnitte: [
      { ort: "Folie 1", text: "one" },
      { ort: "Text", text: "two" },
    ],
  });
  expect(readOfficeDocument).toHaveBeenCalled();
});

it("counts nothing for a document without sections", async () => {
  vi.mocked(readOfficeDocument).mockReturnValue(
    documentOf({ sheets: [{ name: "S", rows: [["a"]] }] }),
  );
  const reading = await readDocumentForAgent({
    name: "a.docx",
    kind: "word",
    bytes,
    request: {},
  });
  expect(reading.result).toMatchObject({ seiten: 0, abschnitte: [] });
});

it("uses the OpenDocument reader for od files of every kind", async () => {
  vi.mocked(readOpenDocument).mockReturnValue(
    documentOf({ sections: [{ kind: "page", number: 1, text: "t" }] }),
  );
  for (const [name, kind, expected] of [
    ["a.odp", "slides", "presentation"],
    ["a.ods", "sheet", "spreadsheet"],
    ["a.odt", "word", "text"],
  ] as const) {
    await readDocumentForAgent({ name, kind, bytes, request: {} });
    expect(readOpenDocument).toHaveBeenLastCalledWith(expected, bytes);
  }
});

it("reports unsupported, empty and failing files", async () => {
  const read = async (): Promise<unknown> =>
    (
      await readDocumentForAgent({
        name: "a.docx",
        kind: "word",
        bytes,
        request: {},
      })
    ).result;
  vi.mocked(readOfficeDocument).mockReturnValue(null);
  expect(await read()).toEqual({
    hinweis: "Pages kann den Text dieses Formats nicht lesen.",
  });
  vi.mocked(readOfficeDocument).mockReturnValue(
    documentOf({ sheets: [{ name: "S", rows: [] }] }),
  );
  expect(JSON.stringify(await read())).toContain("keinen lesbaren Text");
  vi.mocked(readOfficeDocument).mockImplementation(() => {
    throw new ChatZipError("tooLarge");
  });
  expect(await read()).toEqual({
    hinweis: "Das Dokument ist zu groß, um es zu lesen.",
  });
  vi.mocked(readOfficeDocument).mockImplementation(() => {
    throw new Error("boom");
  });
  expect(await read()).toEqual({
    hinweis: "Das Dokument ist beschädigt oder unlesbar.",
  });
});

it("reads a CSV as a table with a window", async () => {
  const rows = Array.from({ length: 205 }, (_, i) => `r${i},v`);
  const reading = await readDocumentForAgent({
    name: "A.CSV",
    kind: "sheet",
    bytes: Buffer.from(["h1,h2", ...rows].join("\n")),
    request: { fromRow: 2 },
  });
  expect(reading.result).toMatchObject({
    blaetter: [{ name: "", zeilen: 205, spalten: 2 }],
    kopfzeile: ["h1", "h2"],
    zeilenGesamt: 205,
    spaltenGesamt: 2,
    naechsteZeile: 202,
  });
  expect(JSON.stringify(reading.result)).toContain("zeileAb 202");
  expect(reading.searchText).toContain("h1\th2");
});

it("reads a TSV with redacted cells and a limited note", async () => {
  vi.mocked(officeMediaNames).mockReturnValue([]);
  const reading = await readDocumentForAgent({
    name: "a.tsv",
    kind: "sheet",
    bytes: Buffer.from("name\tkey\nx\tpassword=hunter2hunter2"),
    request: { sheet: "" },
  });
  expect(JSON.stringify(reading.result)).not.toContain("hunter2hunter2");
  expect(reading.result).toMatchObject({ naechsteZeile: null });
  expect(reading.result).not.toHaveProperty("hinweis");
});

it("marks a truncated workbook and reports a missing sheet", async () => {
  vi.mocked(readOfficeDocument).mockReturnValue(
    documentOf({
      sheets: [{ name: "S", rows: [["h"], ["v"]] }],
      isTruncated: true,
    }),
  );
  const ask = (sheet?: string): ReturnType<typeof readDocumentForAgent> =>
    readDocumentForAgent({
      name: "a.xlsx",
      kind: "sheet",
      bytes,
      request: sheet === undefined ? {} : { sheet },
    });
  expect((await ask()).result).toMatchObject({ blatt: "S" });
  expect(JSON.stringify((await ask()).result)).toContain("Tabelle ist größer");
  expect((await ask("Nope")).result).toMatchObject({
    hinweis: "Ein Blatt „Nope“ gibt es nicht.",
  });
  vi.mocked(readOfficeDocument).mockReturnValue(
    documentOf({ sheets: [{ name: "S", rows: [["h"]] }] }),
  );
  expect((await ask()).result).toMatchObject({ blatt: "S", zeilenGesamt: 0 });
  vi.mocked(readOfficeDocument).mockReturnValue(
    documentOf({
      sheets: [
        { name: "", rows: [["a"]] },
        { name: "x", rows: [["a"]] },
      ],
    }),
  );
  expect((await ask("zz")).result).toMatchObject({
    hinweis: "Ein Blatt „zz“ gibt es nicht.",
  });
});
