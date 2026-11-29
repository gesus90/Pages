import fs, {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { PicaAdminFiles, adminScope } from "./PicaAdminFiles";

import type * as FsModule from "node:fs";
import type * as PathsModule from "./PicaAdminPaths";
import type { FileHandle } from "node:fs/promises";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>();
  const readSync = vi.fn(actual.readSync);
  const writeSync = vi.fn(actual.writeSync);
  return {
    ...actual,
    default: { ...actual, readSync, writeSync },
    readSync,
    writeSync,
  };
});

const paths = vi.hoisted(() => ({ root: "" }));

vi.mock("./PicaAdminPaths", async (importOriginal) => {
  const actual = await importOriginal<typeof PathsModule>();
  const nodeFs = await import("node:fs/promises");
  const nodePath = await import("node:path");
  return {
    adminPathParts: actual.adminPathParts,
    openAdminDirectory: async (
      ...call: readonly [string, readonly string[]]
    ): Promise<FileHandle> =>
      nodeFs.open(nodePath.join(paths.root, ...call[1]), "r"),
    requireAdminFileLocation: vi.fn(),
    withAdminFile: async (input: {
      readonly relative: string;
      readonly isWritable?: boolean;
      readonly work: (file: FileHandle) => Promise<unknown>;
    }): Promise<unknown> => {
      const file = await nodeFs.open(
        nodePath.join(paths.root, input.relative),
        input.isWritable ? "r+" : "r",
      );
      try {
        return await input.work(file);
      } finally {
        await file.close();
      }
    },
  };
});

function contextOf(runId = "run"): RuntimeExecutionContext {
  return {
    userId: "u1",
    sessionId: "s1",
    runId,
    signal: new AbortController().signal,
    authorize: vi.fn(async () => undefined),
  };
}

function write(name: string, content: string | Buffer): void {
  writeFileSync(path.join(paths.root, name), content);
}

function read(name: string): string {
  return readFileSync(path.join(paths.root, name), "utf8");
}

beforeEach(() => {
  const base = pagesTempDirectory("pica-admin-files-test");
  mkdirSync(base, { recursive: true });
  paths.root = mkdtempSync(path.join(base, "case-"));
});

afterEach(() => {
  rmSync(paths.root, { force: true, recursive: true });
  vi.useRealTimers();
});

it("scopes a revision to the person, the session and the run", () => {
  expect(adminScope(contextOf("r9"))).toBe(JSON.stringify(["u1", "s1", "r9"]));
});

it("lists allowed files and directories only", async () => {
  write("a.txt", "x");
  write("bad.exe", "x");
  write(".hidden.txt", "x");
  write("secret.txt", "x");
  mkdirSync(path.join(paths.root, "sub"));
  symlinkSync(path.join(paths.root, "a.txt"), path.join(paths.root, "l.txt"));
  const context = contextOf();

  const entries = await new PicaAdminFiles().find(context, "");

  expect(entries).toEqual(
    expect.arrayContaining([
      { name: "a.txt", kind: "file" },
      { name: "sub", kind: "directory" },
    ]),
  );
  expect(entries).toHaveLength(2);
  expect(context.authorize).toHaveBeenCalled();
});

it("lists at most one hundred entries", async () => {
  for (let index = 0; index < 105; index += 1)
    write(`f${String(index)}.txt`, "");

  const entries = await new PicaAdminFiles().find(contextOf(), "");

  expect(entries).toHaveLength(100);
});

it("closes the directory when the job was aborted", async () => {
  const controller = new AbortController();
  controller.abort("x");
  const context = { ...contextOf(), signal: controller.signal };

  await expect(new PicaAdminFiles().find(context, "")).rejects.toBe("x");
});

it("reads a file and issues a revision", async () => {
  write("a.txt", "hello");

  const result = await new PicaAdminFiles().read(contextOf(), "a.txt");

  expect(result).toMatchObject({ path: "a.txt", content: "hello" });
  expect(result.revision).toMatch(/^[0-9a-f-]{36}$/u);
});

it("refuses a directory, a linked file and a file that is too large", async () => {
  mkdirSync(path.join(paths.root, "dir.txt"));
  write("a.txt", "x");
  linkSync(path.join(paths.root, "a.txt"), path.join(paths.root, "b.txt"));
  write("big.txt", "x".repeat(64_001));
  const files = new PicaAdminFiles();

  for (const name of ["dir.txt", "b.txt", "big.txt"])
    await expect(files.read(contextOf(), name)).rejects.toThrow("FILE_DENIED");
});

it("refuses content that is not UTF-8", async () => {
  write("a.txt", Buffer.from([0xff, 0xfe, 0xfd]));

  await expect(new PicaAdminFiles().read(contextOf(), "a.txt")).rejects.toThrow(
    "FILE_DENIED",
  );
});

it("refuses a file that grew beyond the limit while it was read", async () => {
  write("a.txt", "x");
  vi.mocked(fs.readSync).mockReturnValueOnce(64_001);

  await expect(new PicaAdminFiles().read(contextOf(), "a.txt")).rejects.toThrow(
    "FILE_DENIED",
  );
});

it.each([
  ["a\0b"],
  ["Bearer abcdefghijklmnop"],
  ["token: x"],
  ["-----BEGIN RSA PRIVATE KEY-----"],
])("refuses secret-like content %j", async (content) => {
  write("a.txt", content);

  await expect(new PicaAdminFiles().read(contextOf(), "a.txt")).rejects.toThrow(
    "SECRET_DENIED",
  );
});

it("forgets expired revisions and limits the number of live ones", async () => {
  write("a.txt", "x");
  const files = new PicaAdminFiles();
  vi.useFakeTimers({ toFake: ["Date"] });
  await files.read(contextOf(), "a.txt");
  vi.setSystemTime(Date.now() + 700_000);
  for (let index = 0; index < 500; index += 1)
    await files.read(contextOf(), "a.txt");

  await expect(files.read(contextOf(), "a.txt")).rejects.toThrow(
    "RESOURCE_LIMIT",
  );
});

async function readRevision(
  files: PicaAdminFiles,
  context: RuntimeExecutionContext,
): Promise<string> {
  return (await files.read(context, "a.txt")).revision;
}

it("replaces one unique passage after a fresh read", async () => {
  write("a.txt", "hello world");
  const files = new PicaAdminFiles();
  const context = contextOf();
  const authorize = vi.fn(async () => undefined);

  const result = await files.edit(
    context,
    {
      path: "a.txt",
      revision: await readRevision(files, context),
      before: "world",
      after: "$& there and more",
    },
    authorize,
  );

  expect(result).toEqual({ path: "a.txt", status: "edited", bytes: 23 });
  expect(read("a.txt")).toBe("hello $& there and more");
  expect(authorize).toHaveBeenCalled();
});

it("shortens the file and survives partial writes", async () => {
  write("a.txt", "hello world");
  const files = new PicaAdminFiles();
  const context = contextOf();
  const revision = await readRevision(files, context);
  const actualWrite = (await vi.importActual<typeof FsModule>("node:fs"))
    .writeSync;
  vi.mocked(fs.writeSync).mockImplementationOnce(
    (...call: unknown[]): number => {
      const [descriptor, bytes, offset, , position] = call;
      if (
        typeof descriptor !== "number" ||
        !Buffer.isBuffer(bytes) ||
        typeof offset !== "number" ||
        typeof position !== "number"
      ) {
        throw new Error("Unexpected write arguments");
      }
      return actualWrite(descriptor, bytes, offset, 2, position);
    },
  );

  await files.edit(
    context,
    { path: "a.txt", revision, before: " world", after: "" },
    async () => undefined,
  );

  expect(read("a.txt")).toBe("hello");
});

it.each([
  ["a.txt", "other", "run"],
  ["b.txt", "known", "run"],
  ["a.txt", "known", "other-run"],
])("requires a revision of the same job: %s", async (target, which, run) => {
  write("a.txt", "hello");
  const files = new PicaAdminFiles();
  const revision = await readRevision(files, contextOf());

  await expect(
    files.edit(
      contextOf(run),
      {
        path: target,
        revision: which === "known" ? revision : "nope",
        before: "hello",
        after: "x",
      },
      async () => undefined,
    ),
  ).rejects.toThrow("REVISION_REQUIRED");
});

it("refuses an expired revision", async () => {
  write("a.txt", "hello");
  const files = new PicaAdminFiles();
  vi.useFakeTimers({ toFake: ["Date"] });
  const context = contextOf();
  const revision = await readRevision(files, context);
  vi.setSystemTime(Date.now() + 700_000);

  await expect(
    files.edit(
      context,
      { path: "a.txt", revision, before: "hello", after: "x" },
      async () => undefined,
    ),
  ).rejects.toThrow("REVISION_REQUIRED");
});

it("consumes the revision and reports a conflict after a change", async () => {
  write("a.txt", "hello");
  const files = new PicaAdminFiles();
  const context = contextOf();
  const revision = await readRevision(files, context);
  write("a.txt", "hellp");
  const input = { path: "a.txt", revision, before: "hellp", after: "x" };

  await expect(
    files.edit(context, input, async () => undefined),
  ).rejects.toThrow("FILE_CONFLICT");
  await expect(
    files.edit(context, input, async () => undefined),
  ).rejects.toThrow("REVISION_REQUIRED");
});

it.each([["missing"], ["l"]])(
  "refuses a passage that is not unique (%s)",
  async (before) => {
    write("a.txt", "ll ll");
    const files = new PicaAdminFiles();
    const context = contextOf();
    const revision = await readRevision(files, context);

    await expect(
      files.edit(
        context,
        { path: "a.txt", revision, before, after: "x" },
        async () => undefined,
      ),
    ).rejects.toThrow("PASSAGE_NOT_UNIQUE");
  },
);

it("refuses an edit that grows the file too far or adds a secret", async () => {
  write("a.txt", "hello");
  const files = new PicaAdminFiles();
  const context = contextOf();
  const grown = await readRevision(files, context);

  await expect(
    files.edit(
      context,
      {
        path: "a.txt",
        revision: grown,
        before: "hello",
        after: "x".repeat(64_001),
      },
      async () => undefined,
    ),
  ).rejects.toThrow("FILE_DENIED");

  const secret = await readRevision(files, context);
  await expect(
    files.edit(
      context,
      {
        path: "a.txt",
        revision: secret,
        before: "hello",
        after: "password: x",
      },
      async () => undefined,
    ),
  ).rejects.toThrow("SECRET_DENIED");
  expect(read("a.txt")).toBe("hello");
});
