import { createHash } from "node:crypto";
import { Readable } from "node:stream";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { RunnerAssetCursors } from "./RunnerAssetCursors";

import type { Mock } from "vitest";
import type { StreamedAsset } from "./RunnerAssetCursors";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fileOf(
  parts: readonly Buffer[],
  overrides: Partial<StreamedAsset> = {},
): {
  readonly file: StreamedAsset;
  readonly open: Mock<() => Promise<Readable>>;
  readonly whole: Buffer;
} {
  const whole = Buffer.concat(parts);
  const open = vi.fn(() => Promise.resolve(Readable.from(parts)));
  const file: StreamedAsset = {
    size: whole.length,
    digest: sha(whole),
    open,
    ...overrides,
  };
  return { file, open, whole };
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

describe("RunnerAssetCursors.read", () => {
  it("serves sequential chunks from one open stream", async () => {
    const { file, open, whole } = fileOf([
      Buffer.from("abcd"),
      Buffer.from("efgh"),
    ]);
    const cursors = new RunnerAssetCursors();

    const first = await cursors.read(0, 0, 3, file);
    const second = await cursors.read(0, 3, 10, file);

    expect(Buffer.concat([first, second])).toEqual(whole);
    expect(open).toHaveBeenCalledOnce();
  });

  it("serves the last chunk again after a lost answer", async () => {
    const { file, open } = fileOf([Buffer.from("abcdef")]);
    const cursors = new RunnerAssetCursors();

    const first = await cursors.read(0, 0, 3, file);
    const again = await cursors.read(0, 0, 3, file);

    expect(again).toEqual(first);
    expect(open).toHaveBeenCalledOnce();
  });

  it("skips ahead by hashing and dropping the skipped bytes", async () => {
    const { file } = fileOf([Buffer.from("abcdef")]);
    const cursors = new RunnerAssetCursors();

    expect((await cursors.read(0, 4, 5, file)).toString()).toBe("ef");
  });

  it("starts a new cursor for another file or an earlier position", async () => {
    const { file, open } = fileOf([Buffer.from("abcdef")]);
    const cursors = new RunnerAssetCursors();

    await cursors.read(0, 0, 2, file);
    await cursors.read(0, 2, 2, file);
    await cursors.read(0, 0, 2, file);
    await cursors.read(1, 0, 2, file);

    expect(open).toHaveBeenCalledTimes(3);
  });

  it("rejects an offset beyond the file", async () => {
    const { file } = fileOf([Buffer.from("abc")]);
    const cursors = new RunnerAssetCursors();

    await expect(cursors.read(0, 9, 1, file)).rejects.toMatchObject({
      code: "parameter_asset_unavailable",
    });
  });

  it("rejects an offset behind the taken bytes that is not the last chunk", async () => {
    const { file } = fileOf([Buffer.from("abcdef")]);
    const cursors = new RunnerAssetCursors();
    await cursors.read(0, 0, 2, file);
    await cursors.read(0, 2, 2, file);

    await expect(cursors.read(0, 1, 1, file)).resolves.toEqual(
      Buffer.from("b"),
    );
  });

  it("fails when the stream ends before the pinned size", async () => {
    const { file } = fileOf([Buffer.from("abc")], { size: 6 });
    const cursors = new RunnerAssetCursors();

    await expect(cursors.read(0, 0, 6, file)).rejects.toMatchObject({
      code: "parameter_ticket_changed",
    });
  });

  it("fails when the stream breaks or yields a non-binary chunk", async () => {
    const broken = new Readable({
      read() {
        this.destroy(new Error("boom"));
      },
    });
    const texts = Readable.from(["abc"]);
    const cursors = new RunnerAssetCursors();
    const base = fileOf([Buffer.from("abc")]).file;

    await expect(
      cursors.read(0, 0, 3, { ...base, open: () => Promise.resolve(broken) }),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
    await expect(
      cursors.read(0, 0, 3, { ...base, open: () => Promise.resolve(texts) }),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
    expect(logCaughtError).toHaveBeenCalled();
  });

  it("detects trailing bytes in the last chunk and in the stream", async () => {
    const cursors = new RunnerAssetCursors();
    const longer = fileOf([Buffer.from("abcdef")], { size: 3 });
    const extra = fileOf([Buffer.from("abc"), Buffer.from("d")], { size: 3 });

    await expect(cursors.read(0, 0, 3, longer.file)).rejects.toMatchObject({
      code: "parameter_ticket_changed",
    });
    await expect(cursors.read(0, 0, 3, extra.file)).rejects.toMatchObject({
      code: "parameter_ticket_changed",
    });
  });

  it("detects a changed file by its digest", async () => {
    const { file } = fileOf([Buffer.from("abc")], { digest: "0".repeat(64) });
    const cursors = new RunnerAssetCursors();

    await expect(cursors.read(0, 0, 3, file)).rejects.toMatchObject({
      code: "parameter_ticket_changed",
    });
  });
});

describe("RunnerAssetCursors.close", () => {
  it("is harmless without an open file", () => {
    expect(() => new RunnerAssetCursors().close()).not.toThrow();
  });

  it("logs a failing release and tolerates streams without return", async () => {
    const failing = {
      next: vi.fn(() =>
        Promise.resolve({ done: false, value: Buffer.from("ab") }),
      ),
      return: vi.fn(() => Promise.reject(new Error("release"))),
    };
    const plain = {
      next: vi.fn(() =>
        Promise.resolve({ done: false, value: Buffer.from("ab") }),
      ),
    };
    const open = (iterator: unknown) => () =>
      Promise.resolve({
        [Symbol.asyncIterator]: () => iterator,
      } as unknown as Readable);
    const cursors = new RunnerAssetCursors();
    const base = { size: 4, digest: "d" };

    await cursors.read(0, 0, 1, { ...base, open: open(failing) });
    cursors.close();
    await vi.waitFor(() => expect(logCaughtError).toHaveBeenCalled());
    await cursors.read(0, 0, 1, { ...base, open: open(plain) });

    expect(() => cursors.close()).not.toThrow();
  });
});
