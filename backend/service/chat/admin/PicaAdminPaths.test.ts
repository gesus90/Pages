import {
  chmod,
  link,
  mkdir,
  open,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type * as nodeOs from "node:os";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof nodeOs>();
  const base = path.join(actual.homedir(), ".pages", "tmp", "admin-paths-test");
  return { ...actual, default: actual, homedir: () => base };
});

import { PicaAdminError } from "./PicaAdminContracts";
import {
  adminPathParts,
  openAdminDirectory,
  PICA_ADMIN_FILE_ROOT,
  requireAdminFileLocation,
  withAdminFile,
} from "./PicaAdminPaths";

const base = path.dirname(PICA_ADMIN_FILE_ROOT);
const userDirectory = path.join(PICA_ADMIN_FILE_ROOT, "user-1");

async function denied(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toEqual(new PicaAdminError(code));
}

beforeAll(async () => {
  await rm(base, { recursive: true, force: true });
  await mkdir(path.join(userDirectory, "docs"), { recursive: true });
  await mkdir(path.join(PICA_ADMIN_FILE_ROOT, "open-user"), {
    recursive: true,
  });
  await chmod(path.join(PICA_ADMIN_FILE_ROOT, "open-user"), 0o775);
  await writeFile(path.join(userDirectory, "docs", "note.txt"), "hello");
  await writeFile(path.join(userDirectory, "shared.txt"), "hello");
  await link(
    path.join(userDirectory, "shared.txt"),
    path.join(userDirectory, "linked.txt"),
  );
  await writeFile(path.join(userDirectory, "loose.txt"), "hello");
  await chmod(path.join(userDirectory, "loose.txt"), 0o666);
  await mkdir(path.join(userDirectory, "folder.txt"));
  await symlink("note.txt", path.join(userDirectory, "docs", "alias.txt"));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

it("splits an allowed relative path", () => {
  expect(adminPathParts("docs/note.md")).toEqual(["docs", "note.md"]);
  expect(adminPathParts("", true)).toEqual([]);
  expect(adminPathParts("docs", true)).toEqual(["docs"]);
});

it("rejects traversal, hidden, protected, long and unsupported paths", () => {
  for (const relative of [
    "../a.txt",
    ".hidden.txt",
    "a//b.txt",
    "secret.txt",
    "docs/notes.exe",
    "a/b/",
    `${"a".repeat(241)}.txt`,
  ])
    expect(() => adminPathParts(relative)).toThrow("PATH_DENIED");
  expect(() => adminPathParts("", false)).toThrow("PATH_DENIED");
  expect(() => adminPathParts("docs/file.exe", true)).not.toThrow();
});

it("opens a private user directory", async () => {
  const directory = await openAdminDirectory("user-1", ["docs"]);

  expect((await directory.stat()).isDirectory()).toBe(true);
  await directory.close();
});

it("denies bad user ids, missing, shared and foreign directories", async () => {
  await denied(openAdminDirectory("bad/id", []), "PATH_DENIED");
  await expect(openAdminDirectory("missing", [])).rejects.toThrow();
  await denied(openAdminDirectory("open-user", []), "PATH_DENIED");
  const processWithoutUid = new Proxy(process, {
    get: (target, key) =>
      key === "getuid" ? undefined : Reflect.get(target, key),
  });
  vi.stubGlobal("process", processWithoutUid);
  try {
    await denied(openAdminDirectory("user-1", []), "PATH_DENIED");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("accepts only the exact location of an opened file", async () => {
  const file = await open(path.join(userDirectory, "docs", "note.txt"));

  expect(() =>
    requireAdminFileLocation(file, "user-1", "docs/note.txt"),
  ).not.toThrow();
  expect(() => requireAdminFileLocation(file, "user-1", "other.txt")).toThrow(
    "FILE_CONFLICT",
  );
  await file.close();
});

it("runs work on a read-only file and closes it", async () => {
  const content = await withAdminFile({
    userId: "user-1",
    relative: "docs/note.txt",
    work: async (file) => (await file.readFile()).toString(),
  });

  expect(content).toBe("hello");
});

it("opens a file for writing on request", async () => {
  const written = await withAdminFile({
    userId: "user-1",
    relative: "docs/note.txt",
    isWritable: true,
    work: async (file) => {
      await file.write("!", 5);
      return "done";
    },
  });

  expect(written).toBe("done");
});

it("denies unsafe files", async () => {
  for (const relative of ["linked.txt", "loose.txt", "folder.txt"])
    await denied(
      withAdminFile({ userId: "user-1", relative, work: async () => 1 }),
      "PATH_DENIED",
    );
  await expect(
    withAdminFile({
      userId: "user-1",
      relative: "docs/alias.txt",
      work: async () => 1,
    }),
  ).rejects.toThrow();
  await expect(
    withAdminFile({
      userId: "user-1",
      relative: "missing.txt",
      work: async () => 1,
    }),
  ).rejects.toThrow();
});

it("denies a path without a file name", async () => {
  const empty = {
    length: 1,
    split: () => [],
    toString: () => "a.txt",
  } as unknown as string;

  await denied(
    withAdminFile({ userId: "user-1", relative: empty, work: async () => 1 }),
    "PATH_DENIED",
  );
});
