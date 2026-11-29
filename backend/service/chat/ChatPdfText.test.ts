import { afterEach, expect, it, vi } from "vitest";

import { readPdfDocument } from "./ChatPdfText";

interface PageDouble {
  readonly items: readonly unknown[];
}

const pdf = vi.hoisted(() => ({
  getDocument: vi.fn(),
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: pdf.getDocument,
}));

const destroy = vi.fn(async () => undefined);

function openWith(pages: readonly PageDouble[], total = pages.length): void {
  pdf.getDocument.mockReturnValue({
    destroy,
    promise: Promise.resolve({
      numPages: total,
      getPage: async (number: number) => ({
        cleanup: vi.fn(),
        getTextContent: async () => ({
          items: pages[number - 1]?.items ?? [],
        }),
      }),
    }),
  });
}

function failWith(error: unknown): void {
  pdf.getDocument.mockReturnValue({
    destroy,
    promise: Promise.reject(error),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  pdf.getDocument.mockReset();
  destroy.mockClear();
});

it("reads the text of pages and cleans the layout", async () => {
  openWith([
    {
      items: [
        null,
        "text",
        { other: 1 },
        { str: 4 },
        { str: "Hello " },
        { str: "world  ", hasEOL: true },
        { str: "next", hasEOL: false },
      ],
    },
    { items: [] },
  ]);

  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "read",
    document: {
      sections: [{ kind: "page", number: 1, text: "Hello world\nnext" }],
      sheets: [],
      pages: { read: 2, total: 2 },
      isTruncated: false,
    },
  });
  expect(destroy).toHaveBeenCalledOnce();
});

it("marks a document with more pages than the limit as truncated", async () => {
  openWith(
    Array.from({ length: 200 }, () => ({ items: [{ str: "p" }] })),
    250,
  );

  const reading = await readPdfDocument(Buffer.from("pdf"));

  expect(reading).toMatchObject({
    status: "read",
    document: { pages: { read: 200, total: 250 }, isTruncated: true },
  });
});

it("stops after too many characters", async () => {
  openWith(
    [{ items: [{ str: "x".repeat(400_001) }] }, { items: [{ str: "y" }] }],
    2,
  );

  expect(await readPdfDocument(Buffer.from("pdf"))).toMatchObject({
    status: "read",
    document: { pages: { read: 1, total: 2 }, isTruncated: true },
  });
});

it("reports a scan without a text layer", async () => {
  openWith([{ items: [] }, { items: [] }]);

  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "noText",
  });
});

it("reports no text when the read part has none", async () => {
  openWith([], 250);

  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "noText",
  });
});

it("reports a document too large when the deadline passed at once", async () => {
  openWith([{ items: [{ str: "x" }] }]);
  vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(1e12);

  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "tooLarge",
  });
});

it("reports encrypted and unreadable files", async () => {
  failWith({ name: "PasswordException" });
  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "encrypted",
  });

  failWith(new Error("broken"));
  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "unreadable",
  });

  failWith("plain string");
  expect(await readPdfDocument(Buffer.from("pdf"))).toEqual({
    status: "unreadable",
  });
});
