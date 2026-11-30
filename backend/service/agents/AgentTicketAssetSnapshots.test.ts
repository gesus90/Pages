import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import * as fsPromises from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { logEvent } from "@/backend/logging/Logger";
import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import {
  digestStream,
  StreamTooLargeError,
} from "@/backend/storage/StreamDigest";

import { AgentTicketAssetSnapshots } from "./AgentTicketAssetSnapshots";

import type * as FsPromisesModule from "node:fs/promises";
import type * as StreamDigestModule from "@/backend/storage/StreamDigest";
import type {
  AgentTicketAsset,
  AgentTicketAssetSnapshot,
  AgentTicketInput,
} from "@/definition/AgentTicketParameter";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>();

  return { ...actual, open: vi.fn(actual.open) };
});
vi.mock("@/backend/storage/StreamDigest", async (importOriginal) => {
  const actual = await importOriginal<typeof StreamDigestModule>();

  return { ...actual, digestStream: vi.fn(actual.digestStream) };
});
vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("./AgentTicketAssetService", () => ({
  STREAMED_ASSET_REASON: "too-large-for-model",
}));

const openMock = vi.mocked(fsPromises.open);
const digestMock = vi.mocked(digestStream);
const logMock = vi.mocked(logEvent);

const CONTENT = Buffer.from("hello snapshot");
const ASSET: AgentTicketAsset = {
  source: "ticket",
  id: "a1",
  link: "/aufgaben/attachments/a1",
} as unknown as AgentTicketAsset;

let root: string;
let snapshots: AgentTicketAssetSnapshots;

function digestOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function original(
  bytes: Buffer = CONTENT,
): AgentTicketAssetSnapshot["original"] {
  return {
    mimeType: "text/plain",
    size: bytes.length,
    digest: digestOf(bytes),
  };
}

function snapshotOf(bytes: Buffer = CONTENT): AgentTicketAssetSnapshot {
  return { fileName: "a.txt", original: original(bytes) };
}

function bytesFile(bytes: Buffer = CONTENT): {
  readonly fileName: string;
  readonly bytes: Buffer;
  readonly original: AgentTicketAssetSnapshot["original"];
} {
  return { fileName: "a.txt", bytes, original: original(bytes) };
}

async function failure(promise: Promise<unknown>): Promise<AgentError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AgentError);

  return error as AgentError;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(await makeBase(), "snapshots-"));
  snapshots = new AgentTicketAssetSnapshots(root);
  logMock.mockClear();
});

async function makeBase(): Promise<string> {
  const base = pagesTempDirectory("test-ticket-asset-snapshots");
  await mkdir(base, { recursive: true });

  return base;
}

afterEach(async () => {
  openMock.mockReset();
  digestMock.mockReset();
  await chmod(path.join(root, "ticket-asset-snapshots"), 0o700).catch(
    () => undefined,
  );
  await rm(root, { recursive: true, force: true });
});

describe("pin and open", () => {
  it("pins bytes once and reopens the private copy", async () => {
    const first = await snapshots.pin(bytesFile(), ASSET);
    const second = await snapshots.pin(bytesFile(), ASSET);
    const stream = await snapshots.open(first, ASSET);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);

    expect(second).toEqual(first);
    expect(Buffer.concat(chunks)).toEqual(CONTENT);
  });

  it("pins from an opened stream", async () => {
    const file = {
      fileName: "a.txt",
      original: original(),
      open: async () => Readable.from([CONTENT]),
    };

    await expect(snapshots.pin(file)).resolves.toEqual(snapshotOf());
  });

  it("rejects a file without a source", async () => {
    const file = { fileName: "a.txt", original: original() };

    expect((await failure(snapshots.pin(file))).message).toBeDefined();
    await expect(readdirPending()).resolves.toEqual([]);
  });

  it.each([
    ["longer", Buffer.from("hello snapshot plus")],
    ["shorter", Buffer.from("hello")],
    ["different", Buffer.from("HELLO SNAPSHOT")],
  ])("rejects bytes that are %s than measured", async (name, bytes) => {
    const file = { fileName: "a.txt", bytes, original: original() };

    await failure(snapshots.pin(file, ASSET));
    await expect(readdirPending()).resolves.toEqual([]);
  });

  it("reports I/O failures as unavailable and logs them", async () => {
    const blocked = new AgentTicketAssetSnapshots(path.join(root, "file"));
    await writeFile(path.join(root, "file"), "x");

    await failure(blocked.pin(bytesFile(), ASSET));
    await failure(blocked.pin(bytesFile()));

    expect(logMock).toHaveBeenCalledTimes(2);
    expect(logMock.mock.calls[0][0].message).toContain("a1");
    expect(logMock.mock.calls[1][0].message).toContain("unknown");
  });
});

describe("private directory and copy integrity", () => {
  it("rejects a missing private directory", async () => {
    await failure(snapshots.open(snapshotOf(), ASSET));
  });

  it("rejects a directory that is a link or a file", async () => {
    const directory = path.join(root, "ticket-asset-snapshots");
    await mkdir(path.join(root, "elsewhere"));
    await symlink(path.join(root, "elsewhere"), directory);

    await failure(snapshots.open(snapshotOf()));
    await rm(directory);
    await writeFile(directory, "x");
    await failure(snapshots.open(snapshotOf()));
  });

  it("rejects an invalid digest", async () => {
    await mkdir(path.join(root, "ticket-asset-snapshots"));
    const bad = {
      fileName: "a",
      original: { ...original(), digest: "../x" },
    } as unknown as AgentTicketAssetSnapshot;

    await failure(snapshots.open(bad));
  });

  it("rethrows a lookup failure that is not a missing file", async () => {
    await snapshots.pin(bytesFile());
    await chmod(path.join(root, "ticket-asset-snapshots"), 0o000);

    await failure(snapshots.pin(bytesFile(), ASSET));
  });

  it("detects a copy that changed in size or content", async () => {
    const snapshot = await snapshots.pin(bytesFile());
    const target = path.join(
      root,
      "ticket-asset-snapshots",
      snapshot.original.digest,
    );

    await writeFile(target, Buffer.from("HELLO SNAPSHOT"));
    await failure(snapshots.open(snapshot));
    await truncate(target, 3);
    await failure(snapshots.open(snapshot));
  });

  it("detects a copy that is replaced while it is reopened", async () => {
    const snapshot = await snapshots.pin(bytesFile());
    let calls = 0;
    openMock.mockImplementation(async (...args) => {
      const actualFs =
        await vi.importActual<typeof FsPromisesModule>("node:fs/promises");
      const file = await actualFs.open(...args);
      calls += 1;
      if (calls === 2) {
        const real = await file.stat();
        file.stat = (async () => ({
          isFile: () => true,
          dev: real.dev,
          ino: real.ino + 1,
          size: real.size,
        })) as typeof file.stat;
      }

      return file;
    });

    await failure(snapshots.open(snapshot));
  });

  it("maps an oversize digest stream to a changed ticket", async () => {
    const snapshot = await snapshots.pin(bytesFile());
    digestMock.mockRejectedValueOnce(new StreamTooLargeError());

    await failure(snapshots.open(snapshot));
    expect(logMock).not.toHaveBeenCalled();
  });
});

async function readdirPending(): Promise<string[]> {
  const { readdir } = fsPromises;
  const names = await readdir(path.join(root, "ticket-asset-snapshots"));

  return names.filter((name) => name.endsWith(".pending"));
}

describe("read", () => {
  it("reads small copies as bytes with a representation", async () => {
    const snapshot = await snapshots.pin(bytesFile());

    const result = await snapshots.read(snapshot, 1000, ASSET);

    expect(result).toMatchObject({ bytes: CONTENT, size: CONTENT.length });
    expect(result).toHaveProperty("content");
  });

  it("streams large copies", async () => {
    const snapshot = await snapshots.pin(bytesFile());

    const result = await snapshots.read(snapshot, 1, ASSET);

    expect(result).toMatchObject({ content: { type: "file" } });
    const stream = await (result as { open: () => Promise<Readable> }).open();
    stream.destroy();
  });

  it("maps read failures", async () => {
    await failure(snapshots.read(snapshotOf(), 1000, ASSET));
  });

  it.each([
    ["a text chunk", Readable.from(["text"])],
    [
      "more bytes than measured",
      Readable.from([Buffer.from("hello snapshot!!")]),
    ],
    ["fewer bytes than measured", Readable.from([Buffer.from("hello")])],
    [
      "other bytes of the same size",
      Readable.from([Buffer.from("HELLO SNAPSHOT")]),
    ],
  ])("rejects %s", async (name, stream) => {
    const snapshot = await snapshots.pin(bytesFile());
    vi.spyOn(snapshots, "open").mockResolvedValue(stream);

    await failure(snapshots.read(snapshot, 1000));
  });
});

describe("reportChanges", () => {
  function input(
    snapshotMap?: Record<string, AgentTicketAssetSnapshot>,
  ): AgentTicketInput {
    return {
      parameter: "p",
      ticket: { assets: [ASSET] },
      snapshots: snapshotMap,
    } as unknown as AgentTicketInput;
  }

  const added = [
    ASSET,
    {
      source: "wiki",
      id: "w",
      link: "/wiki/attachments/w",
    } as unknown as AgentTicketAsset,
  ];

  it("reports reference changes once per ticket", async () => {
    const subject = input();

    await snapshots.reportChanges(subject, added);
    await snapshots.reportChanges(subject, added);

    expect(logMock).toHaveBeenCalledTimes(1);
  });

  it("compares digests of the current originals", async () => {
    const stored = { "ticket:a1": snapshotOf(), "wiki:w": snapshotOf() };
    const subject = input(stored);
    const readDigest = vi.fn(async (asset: AgentTicketAsset) => {
      if (asset.source === "wiki") throw new Error("gone");

      return snapshotOf().original.digest;
    });

    await snapshots.reportChanges(subject, added, readDigest);
    await snapshots.reportChanges(subject, added, readDigest);

    expect(readDigest).toHaveBeenCalledTimes(4);
    expect(logMock).toHaveBeenCalledTimes(1);
  });

  it("skips assets without a snapshot and reuses reported references", async () => {
    const subject = input();
    const current = [ASSET];

    await snapshots.reportChanges(subject, current);
    await snapshots.reportChanges(subject, current, async () => "x");

    expect(logMock).not.toHaveBeenCalled();
  });

  it("reuses reported references when the digests change later", async () => {
    const subject = input({ "ticket:a1": snapshotOf() });

    await snapshots.reportChanges(subject, added);
    await snapshots.reportChanges(subject, added, async () => "other");

    expect(logMock).toHaveBeenCalledTimes(2);
  });
});
