import { expect, it } from "vitest";

import { classifyChatFile } from "./ChatFileTypes";

import type { ChatFileFacts } from "./ChatFileProbe";

const PNG_HEAD = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const ZIP_HEAD = Buffer.from("504b0304", "hex");

function factsOf(overrides: Partial<ChatFileFacts> = {}): ChatFileFacts {
  return {
    size: 0,
    head: Buffer.from("hello"),
    tail: Buffer.alloc(0),
    isText: true,
    markup: null,
    ...overrides,
  };
}

function directoryEntry(name: string): Buffer {
  const entry = Buffer.alloc(46 + name.length);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(name.length, 28);
  entry.write(name, 46);
  return entry;
}

function endRecord(entries: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

function zipFacts(names: readonly string[], prefix = 0): ChatFileFacts {
  const directory = Buffer.concat(names.map(directoryEntry));
  const tail = Buffer.concat([
    directory,
    endRecord(names.length, directory.length, prefix),
  ]);
  return factsOf({ head: ZIP_HEAD, tail, size: prefix + tail.length });
}

const never = (): boolean => false;
const always = (): boolean => true;

it("refuses executables by magic number", () => {
  const elf = factsOf({ head: Buffer.from("7f454c46", "hex") });
  expect(() => classifyChatFile("a.txt", elf, always)).toThrow();
});

it("refuses a DOS header followed by binary content only", () => {
  const binary = factsOf({ head: Buffer.from([0x4d, 0x5a, 0x00, 0x01]) });
  expect(() => classifyChatFile("a.txt", binary, always)).toThrow();
  const text = factsOf({ head: Buffer.from("MZ text") });
  expect(classifyChatFile("a.txt", text, always).contentType).toBe(
    "text/plain",
  );
  expect(classifyChatFile("a.txt", factsOf(), always).isText).toBe(true);
});

it("accepts an image whose content matches and refuses a mismatch", () => {
  expect(classifyChatFile("a.png", factsOf({ head: PNG_HEAD }), never)).toEqual(
    { contentType: "image/png", isText: false },
  );
  expect(() =>
    classifyChatFile("a.jpg", factsOf({ head: PNG_HEAD }), never),
  ).toThrow();
});

it("accepts safe SVG only", () => {
  const markup = Buffer.from("<svg/>");
  expect(
    classifyChatFile("a.svg", factsOf({ markup }), always).contentType,
  ).toBe("image/svg+xml");
  expect(() => classifyChatFile("a.svg", factsOf({ markup }), never)).toThrow();
  expect(() => classifyChatFile("a.svg", factsOf(), always)).toThrow();
  expect(() =>
    classifyChatFile("a.svg", factsOf({ markup, isText: false }), always),
  ).toThrow();
});

it("checks PDF and GLB signatures", () => {
  expect(
    classifyChatFile("a.pdf", factsOf({ head: Buffer.from("%PDF-1.7") }), never)
      .contentType,
  ).toBe("application/pdf");
  expect(() => classifyChatFile("a.pdf", factsOf(), never)).toThrow();
  expect(
    classifyChatFile("a.glb", factsOf({ head: Buffer.from("glTF....") }), never)
      .isText,
  ).toBe(false);
  expect(() => classifyChatFile("a.glb", factsOf(), never)).toThrow();
});

it("accepts an Office package with its main part", () => {
  const facts = zipFacts(["[Content_Types].xml", "word/document.xml"], 10);
  expect(classifyChatFile("a.DOCX", facts, never).contentType).toContain(
    "wordprocessingml",
  );
  expect(
    classifyChatFile(
      "a.xlsx",
      zipFacts(["[Content_Types].xml", "xl/workbook.xml"]),
      never,
    ).contentType,
  ).toContain("spreadsheetml");
  expect(
    classifyChatFile(
      "a.pptx",
      zipFacts(["[Content_Types].xml", "ppt/presentation.xml"]),
      never,
    ).contentType,
  ).toContain("presentationml");
});

it("refuses damaged, incomplete or dangerous Office packages", () => {
  const names = ["[Content_Types].xml", "word/document.xml"];
  const refuse = (facts: ChatFileFacts): void =>
    expect(() => classifyChatFile("a.docx", facts, never)).toThrow();

  refuse(factsOf({ head: Buffer.from("nope") }));
  refuse(factsOf({ head: ZIP_HEAD, tail: Buffer.alloc(5) }));
  refuse(factsOf({ head: ZIP_HEAD, tail: Buffer.alloc(40) }));
  refuse(zipFacts(["word/document.xml"]));
  refuse(zipFacts(["[Content_Types].xml"]));
  refuse(zipFacts([...names, "word/vbaProject.bin"]));
  refuse(zipFacts([...names, "tool.EXE"]));
  // Directory lies outside the kept tail.
  refuse({ ...zipFacts(names), size: zipFacts(names).size + 1000 });
  // Directory size beyond the end record.
  const directory = Buffer.concat(names.map(directoryEntry));
  refuse(
    factsOf({
      head: ZIP_HEAD,
      tail: Buffer.concat([directory, endRecord(2, directory.length + 5, 0)]),
      size: directory.length + 22,
    }),
  );
  // ZIP64 marker and too many entries.
  refuse(
    factsOf({
      head: ZIP_HEAD,
      tail: Buffer.concat([directory, endRecord(0xffff, directory.length, 0)]),
      size: directory.length + 22,
    }),
  );
  refuse(
    factsOf({
      head: ZIP_HEAD,
      tail: Buffer.concat([directory, endRecord(10_001, directory.length, 0)]),
      size: directory.length + 22,
    }),
  );
  // More entries than the directory holds: the signature check fails.
  refuse(
    factsOf({
      head: ZIP_HEAD,
      tail: Buffer.concat([directory, endRecord(3, directory.length, 0)]),
      size: directory.length + 22,
    }),
  );
  // An entry that overruns the directory.
  const broken = Buffer.from(directoryEntry("a"));
  refuse(
    factsOf({
      head: ZIP_HEAD,
      tail: Buffer.concat([broken, endRecord(1, 10, 0)]),
      size: broken.length + 22,
    }),
  );
});

it("accepts text, markdown and source files with text content", () => {
  expect(classifyChatFile("a.md", factsOf(), never).contentType).toBe(
    "text/markdown",
  );
  expect(classifyChatFile("a.ts", factsOf(), never).contentType).toBe(
    "text/plain",
  );
  expect(() =>
    classifyChatFile("a.txt", factsOf({ isText: false }), never),
  ).toThrow();
  expect(() => classifyChatFile("a.exe", factsOf(), never)).toThrow();
  expect(() => classifyChatFile("noextension", factsOf(), never)).toThrow();
});
