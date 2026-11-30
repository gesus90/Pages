import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  AgentWorkspacePath,
  containsWorkspacePath,
  overlapsWorkspacePath,
} from "./AgentWorkspacePath";

import type { AgentWorkspacePathOptions } from "./AgentWorkspacePath";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

let base = "";
let root = "";
let second = "";
let outside = "";
let dataDirectory = "";
let locked = "";
let readOnly = "";

interface ProtectedDirectoryProbe {
  canonicalProtectedDirectories(): Promise<readonly string[]>;
}

function service(
  overrides: Partial<AgentWorkspacePathOptions> = {},
): AgentWorkspacePath {
  return new AgentWorkspacePath({
    roots: [root],
    protectedDirectory: dataDirectory,
    ...overrides,
  });
}

beforeAll(async () => {
  const parent = pagesTempDirectory("agent-workspace-path-test");
  await mkdir(parent, { recursive: true });
  base = await realpath(await mkdtemp(path.join(parent, "case-")));
  root = path.join(base, "root");
  second = path.join(base, "second");
  outside = path.join(base, "outside");
  dataDirectory = path.join(root, "data");
  locked = path.join(root, "locked");
  readOnly = path.join(root, "read-only");
  for (const directory of [
    "a",
    "b",
    "d2",
    "d10",
    ".hidden",
    "data",
    "locked",
    "read-only",
    "open/inner",
  ])
    await mkdir(path.join(root, directory), { recursive: true });
  await mkdir(second);
  await mkdir(outside);
  await writeFile(path.join(root, "file.txt"), "x");
  await symlink(path.join(root, "a"), path.join(root, "link-in"));
  await symlink(outside, path.join(root, "link-out"));
  await symlink(dataDirectory, path.join(root, "link-data"));
  await symlink(path.join(root, "gone"), path.join(root, "broken"));
  await symlink(path.join(root, "file.txt"), path.join(root, "link-file"));
  await symlink(root, path.join(base, "root-link"));
  await chmod(locked, 0o000);
  await chmod(readOnly, 0o500);
});

afterAll(async () => {
  await chmod(locked, 0o700);
  await chmod(readOnly, 0o700);
  await rm(base, { recursive: true, force: true });
});

describe("path containment", () => {
  it("compares path segments", () => {
    expect(containsWorkspacePath("/a", "/a")).toBe(true);
    expect(containsWorkspacePath("/a", "/a/b")).toBe(true);
    expect(containsWorkspacePath("/a", "/ab")).toBe(false);
    expect(containsWorkspacePath("/a/b", "/a")).toBe(false);
    expect(overlapsWorkspacePath("/a", "/a/b")).toBe(true);
    expect(overlapsWorkspacePath("/a/b", "/a")).toBe(true);
    expect(overlapsWorkspacePath("/a", "/b")).toBe(false);
  });
});

describe("AgentWorkspacePath.inspect", () => {
  it("reports whether roots exist", () => {
    expect(service().isConfigured()).toBe(true);
    expect(service({ roots: [] }).isConfigured()).toBe(false);
  });

  it("accepts a directory inside the roots", async () => {
    const inspected = await service().inspect(path.join(root, "a"));
    const metadata = await stat(path.join(root, "a"), { bigint: true });
    expect(inspected).toEqual({
      path: path.join(root, "a"),
      identity: `${metadata.dev}:${metadata.ino}`,
    });
  });

  it.each([
    { name: "a relative path", input: "relative/dir" },
    { name: "a parent segment", input: "/x/../y" },
    { name: "a control character", input: "/x/\u0001y" },
    { name: "an overlong path", input: `/${"a".repeat(4100)}` },
    { name: "the filesystem root", input: "/" },
    { name: "a network share", input: "//host/share" },
  ])("refuses $name", async ({ input }) => {
    await expect(service().inspect(input)).rejects.toMatchObject({
      code: "workspace_path_invalid",
    });
  });

  it("requires configured roots", async () => {
    await expect(
      service({ roots: [] }).inspect(path.join(root, "a")),
    ).rejects.toMatchObject({ code: "workspace_roots_missing" });
  });

  it("refuses locations outside the roots", async () => {
    await expect(service().inspect(outside)).rejects.toMatchObject({
      code: "workspace_path_outside_roots",
    });
    await expect(
      service().inspect(path.join(outside, "missing")),
    ).rejects.toMatchObject({ code: "workspace_path_outside_roots" });
    await expect(
      service().inspect(path.join(root, "link-out")),
    ).rejects.toMatchObject({ code: "workspace_path_outside_roots" });
  });

  it("reports a missing directory inside the roots as unavailable", async () => {
    await expect(
      service().inspect(path.join(root, "missing")),
    ).rejects.toMatchObject({ code: "workspace_path_unavailable" });
    await expect(
      service({ roots: [path.join(base, "root-link")] }).inspect(
        path.join(base, "root-link", "missing"),
      ),
    ).rejects.toMatchObject({ code: "workspace_path_unavailable" });
  });

  it("refuses instance folders and their ancestors", async () => {
    await expect(service().inspect(dataDirectory)).rejects.toMatchObject({
      code: "workspace_path_outside_roots",
    });
    await expect(service().inspect(root)).rejects.toMatchObject({
      code: "workspace_path_outside_roots",
    });
    const extra = service({
      additionalProtectedDirectories: [path.join(root, "agents", "new")],
    });
    await expect(extra.inspect(path.join(root, "a"))).resolves.toBeDefined();
    await expect(
      extra.inspect(path.join(root, "agents")),
    ).rejects.toMatchObject({ code: "workspace_path_unavailable" });
  });

  it("refuses a file", async () => {
    await expect(
      service().inspect(path.join(root, "file.txt")),
    ).rejects.toMatchObject({ code: "workspace_path_invalid" });
  });

  it("refuses a directory without access", async () => {
    await expect(service().inspect(locked)).rejects.toMatchObject({
      code: "workspace_path_unavailable",
    });
  });

  it("refuses a root that is no directory or is missing", async () => {
    await expect(
      service({ roots: [path.join(root, "file.txt")] }).inspect(
        path.join(root, "a"),
      ),
    ).rejects.toMatchObject({ code: "workspace_path_invalid" });
    await expect(
      service({ roots: [path.join(base, "none")] }).inspect(
        path.join(root, "a"),
      ),
    ).rejects.toMatchObject({ code: "workspace_path_unavailable" });
  });
});

describe("AgentWorkspacePath.resolve", () => {
  it("returns the path of an unchanged registration", async () => {
    const target = path.join(root, "a");
    const { identity } = await service().inspect(target);
    await expect(
      service().resolve({ path: target, directoryIdentity: identity }),
    ).resolves.toBe(target);
  });

  it("refuses a redirected or replaced registration", async () => {
    const target = path.join(root, "a");
    const { identity } = await service().inspect(target);
    await expect(
      service().resolve({
        path: path.join(root, "link-in"),
        directoryIdentity: identity,
      }),
    ).rejects.toMatchObject({ code: "workspace_path_changed" });
    await expect(
      service().resolve({ path: target, directoryIdentity: "0:0" }),
    ).rejects.toMatchObject({ code: "workspace_path_changed" });
  });
});

describe("AgentWorkspacePath.browse", () => {
  const request = { path: null, showHidden: false };

  it("requires configured roots", async () => {
    await expect(service({ roots: [] }).browse(request)).rejects.toMatchObject({
      code: "workspace_roots_missing",
    });
  });

  it("starts at the roots when several exist", async () => {
    const listing = await service({ roots: [root, second, root] }).browse(
      request,
    );
    expect(listing).toMatchObject({
      path: null,
      hasSeveralRoots: true,
      folders: [
        { name: root, path: root },
        { name: second, path: second },
      ],
    });
  });

  it("lists the offered directories of the first root", async () => {
    const listing = await service().browse(request);
    expect(listing.folders.map((folder) => folder.name)).toEqual([
      "a",
      "b",
      "d2",
      "d10",
      "link-in",
      "locked",
      "open",
      "read-only",
    ]);
    expect(listing).toMatchObject({
      path: root,
      hasSeveralRoots: false,
      isTruncated: false,
      selectionIssue: "workspace_path_contains_instance",
      breadcrumbs: [{ name: root, path: root }],
    });
    expect(
      listing.folders.find((folder) => folder.name === "link-in")?.path,
    ).toBe(path.join(root, "link-in"));
  });

  it("shows hidden directories on request", async () => {
    const listing = await service().browse({ path: null, showHidden: true });
    expect(listing.folders.map((folder) => folder.name)).toContain(".hidden");
  });

  it("opens a typed level with breadcrumbs", async () => {
    const listing = await service().browse({
      path: `  ${path.join(root, "open")} `,
      showHidden: false,
    });
    expect(listing).toMatchObject({
      path: path.join(root, "open"),
      folders: [{ name: "inner" }],
      selectionIssue: null,
      breadcrumbs: [
        { name: root, path: root },
        { name: "open", path: path.join(root, "open") },
      ],
    });
  });

  it("reports why a level cannot be registered", async () => {
    const listing = await service().browse({ path: root, showHidden: false });
    expect(listing.selectionIssue).toBe("workspace_path_contains_instance");
    const unreadable = service({ roots: [root, second] });
    expect(
      (await unreadable.browse({ path: second, showHidden: false }))
        .selectionIssue,
    ).toBeNull();
  });
});

describe("AgentWorkspacePath.browse levels", () => {
  it("reports a level that cannot be written to", async () => {
    const listing = await service().browse({
      path: readOnly,
      showHidden: false,
    });
    expect(listing.selectionIssue).toBe("workspace_path_unavailable");
  });

  it("names the deepest of nested roots first", async () => {
    const nested = path.join(root, "open");
    const listing = await service({ roots: [root, nested] }).browse({
      path: path.join(nested, "inner"),
      showHidden: false,
    });
    expect(listing.breadcrumbs[0]).toEqual({ name: nested, path: nested });
  });

  it("cuts a long level after sorting", async () => {
    const long = path.join(root, "open", "inner");
    for (let index = 0; index < 501; index += 1)
      await mkdir(path.join(long, `n${index}`));
    const listing = await service().browse({ path: long, showHidden: false });
    expect(listing.folders).toHaveLength(500);
    expect(listing.isTruncated).toBe(true);
  });

  it.each([
    {
      name: "a relative path",
      requested: () => "relative",
      code: "workspace_path_invalid",
    },
    {
      name: "a network share",
      requested: () => "//host/share",
      code: "workspace_path_invalid",
    },
    {
      name: "an outside level",
      requested: () => outside,
      code: "workspace_path_outside_roots",
    },
    {
      name: "an unknown outside level",
      requested: () => "/nonexistent-level",
      code: "workspace_path_outside_roots",
    },
    {
      name: "a missing level",
      requested: () => path.join(root, "gone"),
      code: "workspace_path_unavailable",
    },
    {
      name: "a file",
      requested: () => path.join(root, "file.txt"),
      code: "workspace_path_invalid",
    },
    {
      name: "an instance folder",
      requested: () => dataDirectory,
      code: "workspace_path_outside_roots",
    },
    {
      name: "a locked level",
      requested: () => locked,
      code: "workspace_path_denied",
    },
  ])("refuses $name", async ({ requested, code }) => {
    await expect(
      service().browse({ path: requested(), showHidden: false }),
    ).rejects.toMatchObject({ code });
  });
});

describe("AgentWorkspacePath.browse failures", () => {
  const request = { path: null, showHidden: false };

  it("reports an unreadable root as unavailable", async () => {
    await expect(
      service({ roots: [path.join(base, "none")] }).browse(request),
    ).rejects.toMatchObject({ code: "workspace_path_unavailable" });
  });

  it("classifies unexpected failures", async () => {
    const withFailure = (failure: unknown): Promise<unknown> => {
      const instance = service();
      vi.spyOn(
        instance as unknown as ProtectedDirectoryProbe,
        "canonicalProtectedDirectories",
      ).mockRejectedValue(failure);
      return instance.browse(request);
    };
    await expect(
      withFailure(Object.assign(new Error("x"), { code: "EPERM" })),
    ).rejects.toMatchObject({ code: "workspace_path_denied" });
    await expect(withFailure(new Error("x"))).rejects.toMatchObject({
      code: "workspace_path_unavailable",
    });
    await expect(withFailure("text")).rejects.toMatchObject({
      code: "workspace_path_unavailable",
    });
  });

  it("rethrows an unexpected failure of the selection check", async () => {
    const instance = service();
    vi.spyOn(instance, "inspect").mockRejectedValue(new Error("odd"));
    await expect(instance.browse(request)).rejects.toMatchObject({
      code: "workspace_path_unavailable",
    });
  });

  describe("start directory", () => {
    it.each([
      {
        name: "inside the roots",
        start: () => path.join(root, "a"),
        expected: () => path.join(root, "a"),
      },
      { name: "outside the roots", start: () => outside, expected: () => root },
      {
        name: "missing",
        start: () => path.join(base, "none"),
        expected: () => root,
      },
    ])("uses a start directory that is $name", async ({ start, expected }) => {
      const listing = await service({ startDirectory: start() }).browse(
        request,
      );
      expect(listing.path).toBe(expected());
    });
  });
});
