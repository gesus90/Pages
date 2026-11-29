import { deflateRawSync } from "node:zlib";

import { expect, it } from "vitest";

import { ChatZipArchive } from "./ChatZipArchive";

interface PartSpec {
  readonly name: string;
  readonly stored: Buffer;
  readonly method?: number;
  readonly flags?: number;
  readonly size?: number;
  readonly compressedSize?: number;
}

const LIMITS = { entryBytes: 1_000, totalBytes: 1_500 };

function buildZip(
  parts: readonly PartSpec[],
  comment = Buffer.alloc(0),
): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const record = Buffer.concat([local, name, part.stored]);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(part.flags ?? 0, 8);
    entry.writeUInt16LE(part.method ?? 0, 10);
    entry.writeUInt32LE(part.compressedSize ?? part.stored.length, 20);
    entry.writeUInt32LE(part.size ?? part.stored.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    directory.push(Buffer.concat([entry, name]));
    locals.push(record);
    offset += record.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, central, end, comment]);
}

function stored(name: string, text: string): PartSpec {
  return { name, stored: Buffer.from(text) };
}

function failureOf(action: () => unknown): string {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof Error ? error.message : "other";
  }
  return "none";
}

it("lists names and reads stored and deflated parts", () => {
  const body = Buffer.from("hello deflate");
  const archive = new ChatZipArchive(
    buildZip(
      [
        stored("a.txt", "plain"),
        {
          name: "b.txt",
          stored: deflateRawSync(body),
          method: 8,
          size: body.length,
        },
      ],
      Buffer.from("comment"),
    ),
    LIMITS,
  );

  expect(archive.names()).toEqual(["a.txt", "b.txt"]);
  expect(archive.text("a.txt")).toBe("plain");
  expect(archive.bytes("b.txt")).toEqual(body);
  expect(archive.text("missing")).toBeNull();
  expect(archive.bytes("missing")).toBeNull();
});

it("rejects damaged directories", () => {
  const good = buildZip([stored("a", "x")]);
  const noEnd = Buffer.alloc(70_000);
  const tooMany = Buffer.from(good);
  tooMany.writeUInt16LE(0xffff, good.length - 12);
  const badStart = Buffer.from(good);
  badStart.writeUInt32LE(good.length, good.length - 6);
  const badSignature = Buffer.from(good);
  badSignature.writeUInt32LE(0, badSignature.readUInt32LE(good.length - 6));
  const outsideEnd = Buffer.from(good);
  outsideEnd.writeUInt16LE(5, good.length - 12);

  for (const archive of [
    Buffer.alloc(5),
    Buffer.alloc(30),
    noEnd,
    tooMany,
    badStart,
    badSignature,
    outsideEnd,
  ])
    expect(failureOf(() => new ChatZipArchive(archive, LIMITS))).toContain(
      "unreadable",
    );
});

it("refuses encrypted, oversized and total-exceeding parts", () => {
  const big = "y".repeat(800);
  const archive = new ChatZipArchive(
    buildZip([
      { ...stored("enc", "x"), flags: 1 },
      { ...stored("huge", "x"), size: 5_000 },
      stored("one", big),
      stored("two", big),
    ]),
    LIMITS,
  );

  expect(failureOf(() => archive.bytes("enc"))).toContain("encrypted");
  expect(failureOf(() => archive.bytes("huge"))).toContain("tooLarge");
  expect(archive.bytes("one")).toHaveLength(800);
  expect(failureOf(() => archive.bytes("two"))).toContain("tooLarge");
});

it("refuses damaged local data", () => {
  const badLocal = buildZip([stored("a", "x")]);
  badLocal.writeUInt32LE(0, 0);
  const overlong = buildZip([{ ...stored("a", "x"), compressedSize: 9_999 }]);
  const unknownMethod = buildZip([{ ...stored("a", "x"), method: 99 }]);
  const brokenDeflate = buildZip([
    { name: "a", stored: Buffer.from([1, 2, 3, 4]), method: 8, size: 10 },
  ]);
  const bomb = buildZip([
    {
      name: "a",
      stored: deflateRawSync(Buffer.alloc(5_000)),
      method: 8,
      size: 10,
    },
  ]);

  expect(
    failureOf(() => new ChatZipArchive(badLocal, LIMITS).bytes("a")),
  ).toContain("unreadable");
  expect(
    failureOf(() => new ChatZipArchive(overlong, LIMITS).bytes("a")),
  ).toContain("unreadable");
  expect(
    failureOf(() => new ChatZipArchive(unknownMethod, LIMITS).bytes("a")),
  ).toContain("unreadable");
  expect(
    failureOf(() => new ChatZipArchive(brokenDeflate, LIMITS).bytes("a")),
  ).toContain("unreadable");
  expect(
    failureOf(() => new ChatZipArchive(bomb, LIMITS).bytes("a")),
  ).toContain("tooLarge");
});

it("refuses a part whose local header lies beyond the package", () => {
  const archive = buildZip([stored("a", "x")]);
  const central = archive.length - 22 - (46 + 1);
  archive.writeUInt32LE(archive.length, central + 42);

  expect(
    failureOf(() => new ChatZipArchive(archive, LIMITS).bytes("a")),
  ).toContain("unreadable");
});
