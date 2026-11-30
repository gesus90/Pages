import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  artifactDirectory,
  artifactExists,
  requireArtifactId,
  writeArtifact,
} from "./AgentArtifactPath";

let root = "";

beforeEach(async () => {
  root = path.join(
    pagesTempDirectory("agent-artifact-path-test"),
    randomUUID(),
  );
  await mkdir(root, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("requireArtifactId", () => {
  it("accepts plain identifiers and refuses path syntax", () => {
    expect(() => requireArtifactId("abc-123")).not.toThrow();
    expect(() => requireArtifactId("../x")).toThrow();
    expect(() => requireArtifactId("")).toThrow();
  });
});

describe("artifactDirectory", () => {
  it("creates private nested directories and accepts existing ones", async () => {
    const base = path.join(root, "agent");
    const created = await artifactDirectory(base, ["one", "two"]);
    expect(created).toBe(path.join(base, "one", "two"));
    expect((await stat(created)).mode & 0o777).toBe(0o700);
    expect(await artifactDirectory(base, ["one", "two"])).toBe(created);
  });

  it("refuses a link and a file in place of a directory", async () => {
    await writeFile(path.join(root, "file"), "x");
    await expect(artifactDirectory(root, ["file"])).rejects.toThrow();
    await symlink(root, path.join(root, "link"));
    await expect(artifactDirectory(root, ["link"])).rejects.toThrow();
  });
});

describe("artifactExists", () => {
  it("tells present and absent files apart", async () => {
    const file = path.join(root, "a");
    expect(await artifactExists(file)).toBe(false);
    await writeFile(file, "x");
    expect(await artifactExists(file)).toBe(true);
    expect(await artifactExists(path.join(file, "below"))).toBe(false);
  });
});

describe("writeArtifact", () => {
  it("writes a read-only file without leaving temporary files", async () => {
    const file = path.join(root, "a.txt");
    await writeArtifact(file, "one");
    expect(await readFile(file, "utf8")).toBe("one");
    expect((await stat(file)).mode & 0o777).toBe(0o400);
    expect(await readdir(root)).toEqual(["a.txt"]);
  });

  it("leaves identical content untouched and replaces other content", async () => {
    const file = path.join(root, "a.txt");
    await writeArtifact(file, "one");
    const before = (await stat(file)).ino;
    await writeArtifact(file, "one");
    expect((await stat(file)).ino).toBe(before);
    await writeArtifact(file, "two");
    expect(await readFile(file, "utf8")).toBe("two");
  });

  it("does not read a directory in place of the file", async () => {
    const file = path.join(root, "dir");
    await mkdir(file);
    await expect(writeArtifact(file, "x")).rejects.toThrow();
    expect(await readdir(root)).toEqual(["dir"]);
  });

  it("tolerates an unreadable regular file", async () => {
    const file = path.join(root, "locked");
    await writeFile(file, "secret", { mode: 0o000 });
    await writeArtifact(file, "new");
    expect(await readFile(file, "utf8")).toBe("new");
  });
});
