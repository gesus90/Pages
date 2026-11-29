import { expect, it, vi } from "vitest";

import { PICA_STORAGE_HANDLERS } from "./PicaStorageHandlers";

import type { PicaStorageFiles } from "./PicaStorageHandlers";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = { userId: "u1", confirmation: "tok" };
const done = { ok: true, value: { done: true } };

function filesOf(): {
  readonly files: PicaStorageFiles;
  readonly reader: Record<string, ReturnType<typeof vi.fn>>;
  readonly writer: Record<string, ReturnType<typeof vi.fn>>;
} {
  const reader = Object.fromEntries(
    ["quota", "list", "search", "stat", "resolvePath", "read", "download"].map(
      (name) => [name, vi.fn(async () => done)],
    ),
  );
  const writer = Object.fromEntries(
    [
      "upload",
      "update",
      "copy",
      "move",
      "rename",
      "trash",
      "restore",
      "createFolder",
      "deletePermanently",
    ].map((name) => [name, vi.fn(async () => done)]),
  );
  const files = doubleOf<PicaStorageFiles>({
    capabilities: vi.fn(async () => done),
    reader,
    writer,
    isSimulation: false,
  });
  return { files, reader, writer };
}

it("runs the reading tools with defaults", async () => {
  const { files, reader } = filesOf();

  await PICA_STORAGE_HANDLERS.storage_capabilities(files, {}, actor);
  await PICA_STORAGE_HANDLERS.storage_quota(files, {}, actor);
  await PICA_STORAGE_HANDLERS.storage_list(files, {}, actor);
  await PICA_STORAGE_HANDLERS.storage_search(files, { query: "q" }, actor);
  await PICA_STORAGE_HANDLERS.storage_stat(files, { ref: "a" }, actor);
  await PICA_STORAGE_HANDLERS.storage_resolve_path(
    files,
    { path: "/a" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_read(files, { ref: "a" }, actor);

  expect(reader.list).toHaveBeenCalledWith({
    isTrash: false,
    pageSize: null,
    pageToken: null,
    ref: "root",
  });
  expect(reader.search).toHaveBeenCalledWith({
    folderRef: null,
    pageSize: null,
    pageToken: null,
    text: "q",
  });
  expect(reader.stat).toHaveBeenCalledWith("a");
  expect(reader.resolvePath).toHaveBeenCalledWith("/a");
  expect(reader.read).toHaveBeenCalledWith("a", null);
});

it("passes explicit reading parameters", async () => {
  const { files, reader } = filesOf();

  await PICA_STORAGE_HANDLERS.storage_list(
    files,
    { ref: "f", trash: true, pageSize: 5, pageToken: "p" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_search(
    files,
    { query: "q", folderRef: "f", pageSize: 2, pageToken: "t" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_read(
    files,
    { ref: "a", format: "text/plain" },
    actor,
  );

  expect(reader.list).toHaveBeenCalledWith({
    isTrash: true,
    pageSize: 5,
    pageToken: "p",
    ref: "f",
  });
  expect(reader.search).toHaveBeenCalledWith({
    folderRef: "f",
    pageSize: 2,
    pageToken: "t",
    text: "q",
  });
  expect(reader.read).toHaveBeenCalledWith("a", "text/plain");
});

function downloadOf(
  cancel: (() => Promise<void>) | undefined,
): Record<string, unknown> {
  return {
    ok: true,
    value: {
      entry: { ref: "r1" },
      fileName: "a.txt",
      media: {
        mimeType: "text/plain",
        sizeBytes: 3,
        body: cancel === undefined ? null : { cancel },
      },
    },
  };
}

it("prepares a download and cancels the opened stream", async () => {
  const { files, reader } = filesOf();
  const cancel = vi.fn(async () => undefined);
  reader.download.mockResolvedValue(downloadOf(cancel));

  const result = await PICA_STORAGE_HANDLERS.storage_download(
    files,
    { ref: "r1", format: "text/plain" },
    actor,
  );

  expect(cancel).toHaveBeenCalled();
  expect(reader.download).toHaveBeenCalledWith("r1", "text/plain");
  expect(result).toEqual({
    ok: true,
    value: {
      entry: { ref: "r1" },
      fileName: "a.txt",
      mimeType: "text/plain",
      sizeBytes: 3,
      downloadPath: "/storage-api/v1/download?ref=r1&format=text%2Fplain",
    },
  });
});

it("prepares a download without body or format", async () => {
  const { files, reader } = filesOf();
  reader.download.mockResolvedValue(downloadOf(undefined));

  const result = await PICA_STORAGE_HANDLERS.storage_download(
    files,
    { ref: "r1" },
    actor,
  );

  expect(reader.download).toHaveBeenCalledWith("r1", null);
  expect(result).toMatchObject({
    value: { downloadPath: "/storage-api/v1/download?ref=r1" },
  });
});

it("returns a failed download unchanged", async () => {
  const { files, reader } = filesOf();
  const failure = { ok: false, error: { code: "not_found" } };
  reader.download.mockResolvedValue(failure);

  await expect(
    PICA_STORAGE_HANDLERS.storage_download(files, { ref: "r1" }, actor),
  ).resolves.toBe(failure);
});

it("uploads decoded text and base64 content with defaults", async () => {
  const { files, writer } = filesOf();

  await PICA_STORAGE_HANDLERS.storage_upload(
    files,
    { name: "a", content: "hi", encoding: "text", mimeType: "text/plain" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_upload(
    files,
    {
      name: "b",
      content: "aGk=\n",
      encoding: "base64",
      mimeType: "text/plain",
      parentRef: "p",
      onConflict: "keep_both",
    },
    actor,
  );

  expect(writer.upload).toHaveBeenNthCalledWith(1, {
    bytes: new Uint8Array(Buffer.from("hi")),
    confirmation: "tok",
    mimeType: "text/plain",
    name: "a",
    onConflict: "fail",
    parentRef: "root",
    userId: "u1",
  });
  expect(writer.upload).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      bytes: new Uint8Array(Buffer.from("hi")),
      onConflict: "keep_both",
      parentRef: "p",
    }),
  );
});

it("refuses base64 content that is malformed", async () => {
  const { files, writer } = filesOf();
  const invalid = { ok: false, error: { code: "invalid_request" } };

  await expect(
    PICA_STORAGE_HANDLERS.storage_upload(
      files,
      { name: "a", content: "abc", encoding: "base64", mimeType: "x/y" },
      actor,
    ),
  ).resolves.toEqual(invalid);
  await expect(
    PICA_STORAGE_HANDLERS.storage_update(
      files,
      { ref: "a", content: "ab!d", encoding: "base64", mimeType: "x/y" },
      actor,
    ),
  ).resolves.toEqual(invalid);
  expect(writer.upload).not.toHaveBeenCalled();
});

it("updates a file", async () => {
  const { files, writer } = filesOf();

  await PICA_STORAGE_HANDLERS.storage_update(
    files,
    { ref: "a", content: "hi", encoding: "text", mimeType: "text/plain" },
    actor,
  );

  expect(writer.update).toHaveBeenCalledWith({
    bytes: new Uint8Array(Buffer.from("hi")),
    confirmation: "tok",
    mimeType: "text/plain",
    ref: "a",
    userId: "u1",
  });
});

it("copies, moves and renames with defaults and explicit values", async () => {
  const { files, writer } = filesOf();

  await PICA_STORAGE_HANDLERS.storage_copy(files, { ref: "a" }, actor);
  await PICA_STORAGE_HANDLERS.storage_copy(
    files,
    { ref: "a", name: "n", targetParentRef: "t", onConflict: "keep_both" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_move(
    files,
    { ref: "a", targetParentRef: "t" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_move(
    files,
    { ref: "a", targetParentRef: "t", onConflict: "keep_both" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_rename(
    files,
    { ref: "a", name: "n" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_rename(
    files,
    { ref: "a", name: "n", onConflict: "keep_both" },
    actor,
  );

  expect(writer.copy).toHaveBeenNthCalledWith(1, {
    name: null,
    onConflict: "fail",
    ref: "a",
    targetParentRef: null,
    userId: "u1",
  });
  expect(writer.copy).toHaveBeenNthCalledWith(2, {
    name: "n",
    onConflict: "keep_both",
    ref: "a",
    targetParentRef: "t",
    userId: "u1",
  });
  expect(writer.move).toHaveBeenNthCalledWith(1, {
    onConflict: "fail",
    ref: "a",
    targetParentRef: "t",
    userId: "u1",
  });
  expect(writer.move).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ onConflict: "keep_both" }),
  );
  expect(writer.rename).toHaveBeenNthCalledWith(1, {
    name: "n",
    onConflict: "fail",
    ref: "a",
    userId: "u1",
  });
  expect(writer.rename).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ onConflict: "keep_both" }),
  );
});

it("trashes, restores, creates folders and deletes permanently", async () => {
  const { files, writer } = filesOf();

  await PICA_STORAGE_HANDLERS.storage_trash(files, { ref: "a" }, actor);
  await PICA_STORAGE_HANDLERS.storage_restore(files, { ref: "a" }, actor);
  await PICA_STORAGE_HANDLERS.storage_create_folder(
    files,
    { name: "n" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_create_folder(
    files,
    { name: "n", parentRef: "p", onConflict: "keep_both" },
    actor,
  );
  await PICA_STORAGE_HANDLERS.storage_delete_permanently(
    files,
    { ref: "a" },
    actor,
  );

  expect(writer.trash).toHaveBeenCalledWith({
    confirmation: "tok",
    ref: "a",
    userId: "u1",
  });
  expect(writer.restore).toHaveBeenCalledWith({ ref: "a", userId: "u1" });
  expect(writer.createFolder).toHaveBeenNthCalledWith(1, {
    name: "n",
    onConflict: "fail",
    parentRef: "root",
    userId: "u1",
  });
  expect(writer.createFolder).toHaveBeenNthCalledWith(2, {
    name: "n",
    onConflict: "keep_both",
    parentRef: "p",
    userId: "u1",
  });
  expect(writer.deletePermanently).toHaveBeenCalledWith({
    confirmation: "tok",
    ref: "a",
    userId: "u1",
  });
});
