import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  AgentToolkitPathError,
  isInsideRoot,
  relativeToolkitPath,
  resolveToolkitPath,
} from "./AgentToolkitPaths";

const fileSystem = vi.hoisted(() => ({ isLstatBroken: false }));

vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const actual = await importOriginal();
  const lstat = new Proxy(actual.lstat, {
    apply(target, receiver, argumentsList): unknown {
      if (fileSystem.isLstatBroken) {
        return Promise.reject(
          Object.assign(new Error("gone"), { code: "ENOENT" }),
        );
      }
      const result: unknown = Reflect.apply(target, receiver, argumentsList);
      return result;
    },
  });
  return {
    ...actual,
    lstat,
  };
});

let base = "";
let root = "";
let outside = "";

beforeAll(async () => {
  const parent = pagesTempDirectory("toolkit-paths-test");
  await mkdir(parent, { recursive: true });
  base = await mkdtemp(path.join(parent, "case-"));
  root = path.join(base, "root");
  outside = path.join(base, "outside");
  await mkdir(path.join(root, "sub"), { recursive: true });
  await mkdir(path.join(outside, "locked"), { recursive: true });
  await writeFile(path.join(root, "file.txt"), "x");
  await writeFile(path.join(root, "plain"), "x");
  await symlink(outside, path.join(root, "link"));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

it("builds the error with its code", () => {
  const error = new AgentToolkitPathError("INVALID_PATH");

  expect(error.code).toBe("INVALID_PATH");
  expect(error.name).toBe("AgentToolkitPathError");
  expect(error.message).toContain("INVALID_PATH");
});

it("tells whether a path lies inside a root", () => {
  expect(isInsideRoot("/a", "/a")).toBe(true);
  expect(isInsideRoot("/a", "/a/b")).toBe(true);
  expect(isInsideRoot("/a", "/ab")).toBe(false);
});

it("refuses a NUL character", async () => {
  await expect(resolveToolkitPath(root, "a\0b")).rejects.toMatchObject({
    code: "INVALID_PATH",
  });
});

it("resolves relative, empty and not yet existing paths in the root", async () => {
  const real = path.join(base, "root");

  await expect(resolveToolkitPath(root, "")).resolves.toBe(real);
  await expect(resolveToolkitPath(root, "file.txt")).resolves.toBe(
    path.join(real, "file.txt"),
  );
  await expect(resolveToolkitPath(root, "sub/new/deep.txt")).resolves.toBe(
    path.join(real, "sub/new/deep.txt"),
  );
  await expect(resolveToolkitPath(root, "plain/child")).resolves.toBe(
    path.join(real, "plain/child"),
  );
});

it("refuses the secret store of the browser", async () => {
  await expect(
    resolveToolkitPath(root, "pages-agent-browser-x/file"),
  ).rejects.toMatchObject({ code: "PROTECTED_PATH" });
  await mkdir(path.join(outside, "pages-agent-browser-y"), { recursive: true });
  await symlink(
    path.join(outside, "pages-agent-browser-y"),
    path.join(root, "secretlink"),
  );
  await expect(resolveToolkitPath(root, "secretlink")).rejects.toMatchObject({
    code: "PROTECTED_PATH",
  });
});

it("reaches paths outside the root unless they are protected", async () => {
  const target = path.join(outside, "locked", "a.txt");

  await expect(resolveToolkitPath(root, target)).resolves.toBe(target);
  await expect(resolveToolkitPath(root, "link/x.txt")).resolves.toBe(
    path.join(root, "link/x.txt"),
  );
  await expect(
    resolveToolkitPath(root, target, [path.join(outside, "locked")]),
  ).rejects.toMatchObject({ code: "PROTECTED_PATH" });
  await expect(
    resolveToolkitPath(root, "link/locked/x", [path.join(outside, "locked")]),
  ).rejects.toMatchObject({ code: "PROTECTED_PATH" });
  await expect(
    resolveToolkitPath(root, "link/locked", [path.join(base, "missing")]),
  ).resolves.toBe(path.join(root, "link/locked"));
});

it("allows a root that itself lies in a protected folder", async () => {
  await expect(resolveToolkitPath(root, "file.txt", [base])).resolves.toBe(
    path.join(root, "file.txt"),
  );
});

it("rethrows errors other than a missing path", async () => {
  await expect(
    resolveToolkitPath(root, `${"a".repeat(300)}/b`),
  ).rejects.toMatchObject({ code: "ENAMETOOLONG" });
});

it("fails when no part of the path exists", async () => {
  await expect(
    resolveToolkitPath(path.join(root, "missing"), "x"),
  ).rejects.toMatchObject({ code: "ENOENT" });
  fileSystem.isLstatBroken = true;
  try {
    await expect(resolveToolkitPath(root, "a/b")).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    fileSystem.isLstatBroken = false;
  }
});

it("shows paths relative inside the root and absolute outside", () => {
  expect(relativeToolkitPath("/r", "/r/a/b")).toBe("a/b");
  expect(relativeToolkitPath("/r", "/r")).toBe(".");
  expect(relativeToolkitPath("/r", "/x/y")).toBe("/x/y");
});
