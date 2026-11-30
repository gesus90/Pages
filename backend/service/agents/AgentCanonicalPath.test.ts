import { mkdir, rm, symlink } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { canonicalProspectivePath, isMissingPath } from "./AgentCanonicalPath";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const ROOT = pagesTempDirectory("agent-canonical-path-test");
const REAL = path.join(ROOT, "real");
const LINK = path.join(ROOT, "link");

beforeAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
  await mkdir(REAL, { recursive: true });
  await symlink(REAL, LINK);
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

describe("canonicalProspectivePath", () => {
  it("resolves an existing directory through its link", async () => {
    await expect(canonicalProspectivePath(LINK)).resolves.toBe(
      await canonicalProspectivePath(REAL),
    );
  });

  it("resolves the existing ancestors of a missing directory", async () => {
    const resolved = await canonicalProspectivePath(
      path.join(LINK, "missing", "deeper"),
    );
    expect(resolved).toBe(
      path.join(await canonicalProspectivePath(REAL), "missing", "deeper"),
    );
  });

  it("fails closed for a directory that cannot be read", async () => {
    await expect(
      canonicalProspectivePath(path.join(REAL, "file\0name")),
    ).rejects.toThrow();
  });

  it("fails when not even the root exists", async () => {
    vi.resetModules();
    vi.doMock("node:fs/promises", () => ({
      realpath: async () => {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    }));
    const isolated = await import("./AgentCanonicalPath");
    await expect(
      isolated.canonicalProspectivePath("/a/b"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    vi.doUnmock("node:fs/promises");
  });
});

describe("isMissingPath", () => {
  it("recognizes only a missing entry", () => {
    expect(
      isMissingPath(Object.assign(new Error("x"), { code: "ENOENT" })),
    ).toBe(true);
    expect(
      isMissingPath(Object.assign(new Error("x"), { code: "EACCES" })),
    ).toBe(false);
    expect(isMissingPath(new Error("x"))).toBe(false);
    expect(isMissingPath("ENOENT")).toBe(false);
  });
});
