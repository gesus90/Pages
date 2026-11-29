import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  PICA_WORKSPACE_DIRECTORY_NAME,
  PicaAcpWorkspace,
} from "./PicaAcpWorkspace";

import type * as FsPromises from "node:fs/promises";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    mkdir: vi.fn(actual.mkdir),
  };
});

const actualFs = await vi.importActual<typeof FsPromises>("node:fs/promises");
const SESSION = "alpha-beta-gamma-delta-epsilon";
const OTHER_SESSION = "one-two-three-four-five";

let base = "";
let root = "";

beforeAll(async () => {
  const parent = pagesTempDirectory("pica-workspace-test");
  await actualFs.mkdir(parent, { recursive: true });
  base = await mkdtemp(path.join(parent, "run-"));
});

afterAll(async () => {
  await rm(base, { force: true, recursive: true });
});

beforeEach(async () => {
  root = path.join(await mkdtemp(path.join(base, "case-")), "sessions");
});

afterEach(async () => {
  vi.restoreAllMocks();
  const fs = await import("node:fs/promises");
  vi.mocked(fs.lstat).mockReset().mockImplementation(actualFs.lstat);
  vi.mocked(fs.mkdir).mockReset().mockImplementation(actualFs.mkdir);
  vi.mocked(logCaughtError).mockClear();
});

it("names the folder of the working directories", () => {
  expect(PICA_WORKSPACE_DIRECTORY_NAME).toBe("pica-sessions");
});

it("prepares one private directory per conversation", async () => {
  const workspace = new PicaAcpWorkspace(root);
  const directory = await workspace.prepare(SESSION);
  expect(directory).toBe(path.join(root, SESSION));
  await expect(workspace.prepare(SESSION)).resolves.toBe(directory);
  await expect(workspace.prepare("../etc")).rejects.toThrow();
});

it("logs and rethrows an unexpected failure to create the directory", async () => {
  const fs = await import("node:fs/promises");
  const workspace = new PicaAcpWorkspace(root);
  const failures: unknown[] = [
    Object.assign(new Error("denied"), { code: "EACCES" }),
    new Error("plain"),
    "text",
  ];
  for (const failure of failures) {
    vi.mocked(fs.mkdir).mockImplementation((async (
      target: string,
      options: Parameters<typeof actualFs.mkdir>[1],
    ) => {
      if (String(target).endsWith(SESSION)) throw failure;
      return actualFs.mkdir(target, options);
    }) as never);
    await expect(workspace.prepare(SESSION)).rejects.toBe(failure);
  }
  expect(logCaughtError).toHaveBeenCalledTimes(3);
});

it("refuses a directory that is a link", async () => {
  const target = path.join(base, "target");
  await mkdir(target, { recursive: true });
  await mkdir(root, { recursive: true });
  await symlink(target, path.join(root, SESSION));
  await expect(new PicaAcpWorkspace(root).prepare(SESSION)).rejects.toThrow(
    "not a private directory",
  );
});

it("refuses a root owned by another account", async () => {
  vi.spyOn(process, "getuid").mockReturnValue(-5);
  await expect(new PicaAcpWorkspace(root).prepare(SESSION)).rejects.toThrow(
    "not a private directory",
  );
});

it("accepts a root when the account is unknown", async () => {
  vi.spyOn(process, "getuid").mockReturnValue(undefined as unknown as number);
  await expect(new PicaAcpWorkspace(root).prepare(SESSION)).resolves.toBe(
    path.join(root, SESSION),
  );
});

it("removes a directory of a deleted conversation", async () => {
  const workspace = new PicaAcpWorkspace(root);
  const directory = await workspace.prepare(SESSION);
  await workspace.remove(SESSION);
  await expect(readdir(directory)).rejects.toThrow();
  await expect(workspace.remove(SESSION)).resolves.toBeUndefined();
});

it("removes the workspace when the last reservation is released", async () => {
  const workspace = new PicaAcpWorkspace(root);
  const directory = await workspace.prepare(SESSION);
  const first = workspace.reserve(SESSION);
  const second = workspace.reserve(SESSION);
  await first();
  await first();
  await expect(readdir(directory)).resolves.toEqual([]);
  await second();
  await expect(readdir(directory)).rejects.toThrow();
});

it("tolerates a reservation that is already forgotten", async () => {
  const workspace = new PicaAcpWorkspace(root);
  const release = workspace.reserve(SESSION);
  Reflect.get(workspace, "pending").delete(SESSION);
  await expect(release()).resolves.toBeUndefined();
});

it("sweeps abandoned workspaces but keeps reserved ones", async () => {
  const workspace = new PicaAcpWorkspace(root);
  await workspace.prepare(SESSION);
  await workspace.prepare(OTHER_SESSION);
  await writeFile(path.join(root, "note.txt"), "keep");
  const release = workspace.reserve(SESSION);
  await workspace.sweep();
  await expect(readdir(root)).resolves.toEqual(
    expect.arrayContaining([SESSION, "note.txt"]),
  );
  expect(await readdir(root)).not.toContain(OTHER_SESSION);
  await release();
});

it("sweeps nothing without a root", async () => {
  await expect(new PicaAcpWorkspace(root).sweep()).resolves.toBeUndefined();
});

it("refuses to sweep a root that is a link or a file", async () => {
  await mkdir(path.dirname(root), { recursive: true });
  await writeFile(root, "file");
  await expect(new PicaAcpWorkspace(root).sweep()).rejects.toThrow(
    "not a private directory",
  );
});

it("rethrows an unexpected failure while looking at the root", async () => {
  const fs = await import("node:fs/promises");
  const failures: unknown[] = [
    Object.assign(new Error("denied"), { code: "EACCES" }),
    new Error("plain"),
  ];
  for (const failure of failures) {
    vi.mocked(fs.lstat).mockRejectedValueOnce(failure);
    await expect(new PicaAcpWorkspace(root).sweep()).rejects.toBe(failure);
  }
});
