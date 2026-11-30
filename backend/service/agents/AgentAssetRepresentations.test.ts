import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPdfDocument } from "@/backend/service/chat/ChatPdfText";

import { assetRepresentation } from "./AgentAssetRepresentations";

import type { ChatDocumentReading } from "@/backend/service/chat/ChatDocumentReader";

vi.mock("@/backend/service/chat/ChatPdfText", () => ({
  readPdfDocument: vi.fn(),
}));

const readPdf = vi.mocked(readPdfDocument);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function chunk(type: string, size: number, declared = size): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(declared, 0);
  head.write(type, 4, "ascii");
  return Buffer.concat([head, Buffer.alloc(size + 4)]);
}

function header(width: number, height: number, length = 13): Buffer {
  const ihdr = chunk("IHDR", 13, length);
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return ihdr;
}

function png(...parts: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from(PNG_SIGNATURE), ...parts]);
}

function segment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

function frame(height: number, width: number, marker = 0xc0): Buffer {
  const payload = Buffer.alloc(9);
  payload.writeUInt16BE(height, 1);
  payload.writeUInt16BE(width, 3);
  return segment(marker, payload);
}

const START = Buffer.from([0xff, 0xd8]);
const END = Buffer.from([0xff, 0xd9]);
const SCAN = Buffer.from([0xff, 0xda, 0, 2]);

function webp(chunks: readonly Buffer[], trailing = 0): Buffer {
  const body = Buffer.concat([Buffer.from("WEBP"), ...chunks]);
  const head = Buffer.from("RIFF\0\0\0\0");
  const file = Buffer.concat([head, body, Buffer.alloc(trailing)]);
  file.writeUInt32LE(file.length - 8, 4);
  return file;
}

function riffChunk(kind: string, size: number): Buffer {
  const head = Buffer.from(`${kind}\0\0\0\0`);
  head.writeUInt32LE(size, 4);
  return Buffer.concat([head, Buffer.alloc(size + (size % 2))]);
}

beforeEach(() => {
  readPdf.mockReset();
});

describe("png images", () => {
  const idat = chunk("IDAT", 1);
  const iend = chunk("IEND", 0);

  it("accepts a complete image", async () => {
    const bytes = png(header(1, 1), idat, iend);
    const result = await assetRepresentation(bytes);
    expect(result).toEqual({
      mimeType: "image/png",
      content: {
        type: "image",
        mimeType: "image/png",
        base64: bytes.toString("base64"),
      },
    });
  });

  const cases: readonly (readonly [string, Buffer])[] = [
    ["too short", png(header(1, 1))],
    ["not an IHDR chunk", png(chunk("XXXX", 13), idat, iend)],
    ["wrong header length", png(header(1, 1, 12), idat, iend)],
    ["zero width", png(header(0, 1), idat, iend)],
    ["zero height", png(header(1, 0), idat, iend)],
    ["no pixels", png(header(1, 1), chunk("tEXt", 1), iend)],
    ["non-empty end", png(header(1, 1), idat, chunk("IEND", 1))],
    [
      "trailing bytes",
      Buffer.concat([png(header(1, 1), idat, iend), Buffer.alloc(3)]),
    ],
    ["chunk beyond the file", png(header(1, 1), idat, chunk("tEXt", 1, 500))],
    ["no end chunk", png(header(1, 1), idat, chunk("tEXt", 4))],
  ];

  for (const [label, bytes] of cases)
    it(`rejects an image with ${label}`, async () => {
      await expect(assetRepresentation(bytes)).rejects.toThrow(
        "Incomplete image",
      );
    });
});

describe("jpeg images", () => {
  it("accepts a complete image", async () => {
    const bytes = Buffer.concat([
      START,
      segment(0xe0, Buffer.alloc(4)),
      frame(2, 3, 0xc2),
      SCAN,
      END,
    ]);
    expect((await assetRepresentation(bytes)).content.type).toBe("image");
  });

  const cases: readonly (readonly [string, Buffer])[] = [
    ["too short", Buffer.concat([START, Buffer.from([0xff]), END])],
    [
      "no end marker",
      Buffer.concat([START, frame(2, 3), SCAN, Buffer.alloc(4)]),
    ],
    [
      "a broken marker",
      Buffer.concat([
        START,
        segment(0xe0, Buffer.alloc(4)),
        Buffer.from([0, 0xe0, 0, 4]),
        Buffer.alloc(6),
        END,
      ]),
    ],
    [
      "no frame",
      Buffer.concat([START, segment(0xe0, Buffer.alloc(4)), SCAN, END]),
    ],
    [
      "a length below two",
      Buffer.concat([
        START,
        Buffer.from([0xff, 0xe0, 0, 1]),
        Buffer.alloc(6),
        END,
      ]),
    ],
    [
      "a segment beyond the file",
      Buffer.concat([
        START,
        Buffer.from([0xff, 0xe0, 0xff, 0xff]),
        Buffer.alloc(6),
        END,
      ]),
    ],
    [
      "a short frame",
      Buffer.concat([START, segment(0xc0, Buffer.alloc(2)), SCAN, END]),
    ],
    ["zero height", Buffer.concat([START, frame(0, 3), SCAN, END])],
    ["zero width", Buffer.concat([START, frame(2, 0), SCAN, END])],
    ["no scan", Buffer.concat([START, segment(0xe0, Buffer.alloc(8)), END])],
  ];

  for (const [label, bytes] of cases)
    it(`rejects an image with ${label}`, async () => {
      await expect(assetRepresentation(bytes)).rejects.toThrow(
        "Incomplete image",
      );
    });
});

describe("webp images", () => {
  it("accepts a complete image with padded chunks", async () => {
    const bytes = webp([riffChunk("VP8X", 10), riffChunk("VP8 ", 3)]);
    expect((await assetRepresentation(bytes)).mimeType).toBe("image/webp");
  });

  const cases: readonly (readonly [string, Buffer])[] = [
    ["too short", Buffer.from("RIFF\x04\0\0\0WEBP")],
    [
      "a wrong size",
      Buffer.concat([webp([riffChunk("VP8 ", 4)]), Buffer.alloc(1)]),
    ],
    ["no pixels", webp([riffChunk("VP8 ", 0), riffChunk("VP8X", 4)])],
    [
      "a chunk beyond the file",
      webp([riffChunk("VP8 ", 4), Buffer.from("VP8X\xff\0\0\0")]),
    ],
    ["trailing bytes", webp([riffChunk("VP8L", 4)], 3)],
  ];

  for (const [label, bytes] of cases)
    it(`rejects an image with ${label}`, async () => {
      await expect(assetRepresentation(bytes)).rejects.toThrow(
        "Incomplete image",
      );
    });
});

describe("pdf documents", () => {
  const pdf = Buffer.from("%PDF-1.7 body");

  function reading(
    sections: readonly string[],
    isTruncated: boolean,
  ): ChatDocumentReading {
    return {
      status: "read",
      document: {
        sections: sections.map((text, index) => ({
          kind: "page",
          number: index + 1,
          text,
        })),
        sheets: [],
        pages: { read: sections.length, total: sections.length },
        isTruncated,
      },
    };
  }

  it("extracts the text of every page", async () => {
    readPdf.mockResolvedValue(reading(["one", "two"], false));
    expect(await assetRepresentation(pdf)).toEqual({
      mimeType: "application/pdf",
      content: {
        type: "text",
        representation: "text-extract",
        text: "one\n\ntwo",
        isTruncated: false,
      },
    });
  });

  it("marks reader truncation and cuts oversized text", async () => {
    readPdf.mockResolvedValue(reading(["a"], true));
    expect((await assetRepresentation(pdf)).content).toMatchObject({
      isTruncated: true,
    });
    readPdf.mockResolvedValue(reading(["b".repeat(400_001)], false));
    const cut = await assetRepresentation(pdf);
    expect(cut.content).toMatchObject({ isTruncated: true });
    expect(cut.content.type === "text" && cut.content.text.length).toBe(
      400_000,
    );
  });

  it("names why a document has no text", async () => {
    readPdf.mockResolvedValue({ status: "encrypted" });
    expect(await assetRepresentation(pdf)).toEqual({
      mimeType: "application/pdf",
      content: { type: "file", reason: "pdf-encrypted" },
    });
  });
});

describe("other files", () => {
  it("keeps utf-8 text as source and names generic files plain text", async () => {
    expect(await assetRepresentation(Buffer.from("hello\n\tworld"))).toEqual({
      mimeType: "text/plain",
      content: {
        type: "text",
        text: "hello\n\tworld",
        representation: "source",
      },
    });
    expect(
      (await assetRepresentation(Buffer.from("<html><body>x"))).mimeType,
    ).toBe("text/html");
  });

  it("does not offer binary or invalid text to the model", async () => {
    const unsupported = {
      type: "file",
      reason: "unsupported-model-content",
    };
    expect(
      (await assetRepresentation(Buffer.from("a\u0001b"))).content,
    ).toEqual(unsupported);
    expect(
      (await assetRepresentation(Buffer.from([0xc3, 0x28]))).content,
    ).toEqual(unsupported);
  });
});
