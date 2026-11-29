import { lstat, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Stats } from "node:fs";
import type * as FileSystem from "node:fs/promises";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  CONVERSATION_MODEL_DIRECTORY_NAME,
  conversationModelRoot,
  createConversationModelDirectory,
} from "./ConversationModelDirectory";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystem>();
  return { ...actual, lstat: vi.fn(actual.lstat) };
});

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

let base = "";

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "model-directory-test-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(base, { recursive: true, force: true });
});

it("puts the root next to Pica's working directories", () => {
  expect(conversationModelRoot("/data/pica/work")).toBe(
    path.join("/data/pica", CONVERSATION_MODEL_DIRECTORY_NAME),
  );
});

it("creates a private session directory below the root", async () => {
  const root = path.join(base, "root");

  const directory = await createConversationModelDirectory(root, "obs-");

  expect(path.dirname(directory)).toBe(root);
  expect(path.basename(directory).startsWith("obs-")).toBe(true);
  expect((await stat(directory)).isDirectory()).toBe(true);
});

it("refuses a root that is a link", async () => {
  const target = path.join(base, "target");
  const root = path.join(base, "link");
  await createConversationModelDirectory(target, "x-");
  await symlink(target, root);

  await expect(createConversationModelDirectory(root, "x-")).rejects.toThrow(
    "not a private directory",
  );
});

it("refuses a root that is no directory", async () => {
  vi.mocked(lstat).mockResolvedValueOnce(
    doubleOf<Stats>({ isSymbolicLink: () => false, isDirectory: () => false }),
  );

  await expect(
    createConversationModelDirectory(path.join(base, "root"), "x-"),
  ).rejects.toThrow("not a private directory");
});

it("refuses a root owned by another account", async () => {
  vi.spyOn(process, "getuid").mockReturnValue(-5);

  await expect(
    createConversationModelDirectory(path.join(base, "root"), "x-"),
  ).rejects.toThrow("not a private directory");
});

it("accepts any owner where the platform has no user IDs", async () => {
  const original = process.getuid;
  Object.defineProperty(process, "getuid", {
    value: undefined,
    configurable: true,
  });

  try {
    const directory = await createConversationModelDirectory(
      path.join(base, "root"),
      "x-",
    );

    expect(directory).toContain("x-");
  } finally {
    Object.defineProperty(process, "getuid", {
      value: original,
      configurable: true,
    });
  }
});
