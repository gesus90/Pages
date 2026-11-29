import { expect, it } from "vitest";

import {
  ZipArchiveTooLargeError,
  archiveNames,
  archiveSize,
  zipArchive,
} from "./ConversationZipArchive";

import type { ConversationArchiveEntry } from "./ConversationZipArchive";

function entryOf(name: string, text: string): ConversationArchiveEntry {
  const bytes = Buffer.from(text);
  return {
    name,
    sizeBytes: bytes.length,
    async *open() {
      yield bytes.subarray(0, 1);
      yield bytes.subarray(1);
    },
  };
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const part of source) parts.push(part);
  return Buffer.concat(parts);
}

it("numbers repeated names before the extension", () => {
  expect(
    archiveNames(["a.png", "A.PNG", "a.png", "noext", "noext", ".hid", ".hid"]),
  ).toEqual([
    "a.png",
    "A (2).PNG",
    "a (3).png",
    "noext",
    "noext (2)",
    ".hid",
    ".hid (2)",
  ]);
});

it("computes the size of an archive", () => {
  const entries = [entryOf("a.txt", "abc"), entryOf("ä.txt", "de")];
  const lengths = 5 + 6;
  expect(archiveSize(entries)).toBe(22 + 2 * (30 + 46) + 2 * lengths + 5);
});

it("writes a stored archive that lists every file", async () => {
  const archive = await collect(
    zipArchive(
      [entryOf("a.txt", "abc"), entryOf("a.txt", "de")],
      new Date(1970, 0, 1, 10, 20, 30),
    ),
  );
  expect(archive.length).toBe(
    archiveSize([entryOf("a.txt", "abc"), entryOf("a.txt", "de")]),
  );
  expect(archive.readUInt32LE(0)).toBe(0x04034b50);
  expect(archive.subarray(30, 35).toString()).toBe("a.txt");
  expect(archive.subarray(35, 38).toString()).toBe("abc");
  const end = archive.length - 22;
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);
  expect(archive.readUInt16LE(end + 10)).toBe(2);
  expect(archive.includes(Buffer.from("a (2).txt"))).toBe(true);
});

it("refuses an archive beyond 4 GB before it starts", async () => {
  const huge: ConversationArchiveEntry = {
    name: "big",
    sizeBytes: 2 ** 32,
    async *open() {
      await Promise.resolve();
      yield new Uint8Array(0);
    },
  };
  await expect(collect(zipArchive([huge], new Date()))).rejects.toBeInstanceOf(
    ZipArchiveTooLargeError,
  );
});

it("refuses an archive that grows beyond 4 GB while it is written", async () => {
  class Claimed extends Uint8Array {
    public override get byteLength(): number {
      return 0xffffffff;
    }
  }
  const lying: ConversationArchiveEntry = {
    name: "big",
    sizeBytes: 1,
    async *open() {
      await Promise.resolve();
      yield new Claimed(1);
    },
  };
  await expect(collect(zipArchive([lying], new Date()))).rejects.toBeInstanceOf(
    ZipArchiveTooLargeError,
  );
});

it("gives a file before 1980 the first DOS year", async () => {
  const archive = await collect(
    zipArchive([entryOf("a", "x")], new Date(1970, 5, 15)),
  );
  expect(archive.readUInt16LE(12) >> 9).toBe(0);
});
