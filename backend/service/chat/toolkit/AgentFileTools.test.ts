import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { AGENT_FILE_TOOLS } from "./AgentFileTools";

import type { AgentToolkitJob } from "./AgentToolkitContracts";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaToolOutcome } from "../PicaToolSchemas";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({});
const base = pagesTempDirectory("agent-file-tools-test");
let root = "";
let outside = "";

beforeEach(async () => {
  await mkdir(base, { recursive: true });
  const folder = await mkdtemp(path.join(base, "case-"));
  root = path.join(folder, "work");
  outside = path.join(folder, "outside");
  await mkdir(root);
  await mkdir(outside);
});

afterEach(async () => {
  await rm(path.dirname(root), { recursive: true, force: true });
});

function jobOf(protectedDirectories?: readonly string[]): AgentToolkitJob {
  return doubleOf<AgentToolkitJob>({
    root,
    ...(protectedDirectories ? { protectedDirectories } : {}),
  });
}

async function call(
  id: string,
  input: Readonly<Record<string, unknown>>,
  job: AgentToolkitJob = jobOf(),
): Promise<PicaToolOutcome> {
  const tool = AGENT_FILE_TOOLS.find((candidate) => candidate.id === id);
  if (!tool) throw new Error(`missing ${id}`);
  return tool.execute(input, job, context);
}

function resultOf(outcome: PicaToolOutcome): Record<string, unknown> {
  return JSON.parse(outcome.result ?? "{}") as Record<string, unknown>;
}

it("reads a part of a text file", async () => {
  await writeFile(path.join(root, "a.txt"), "one\ntwo\nthree");
  const outcome = await call("datei_lesen", {
    path: "a.txt",
    offset: 2,
    limit: 1,
  });
  expect(resultOf(outcome)).toMatchObject({
    path: "a.txt",
    firstLine: 2,
    totalLines: 3,
    content: "two",
    isTruncated: true,
  });
  const whole = await call("datei_lesen", { path: "a.txt" });
  expect(resultOf(whole)).toMatchObject({ isTruncated: false });
});

it("truncates a very long read", async () => {
  await writeFile(path.join(root, "long.txt"), "x".repeat(150_000));
  const outcome = await call("datei_lesen", { path: "long.txt" });
  expect(resultOf(outcome)["isTruncated"]).toBe(true);
});

it("refuses binary, large and non-file reads", async () => {
  await writeFile(path.join(root, "b.bin"), Buffer.from([1, 0, 2]));
  await writeFile(path.join(root, "big.txt"), "x".repeat(1_000_001));
  await mkdir(path.join(root, "dir"));
  for (const name of ["b.bin", "big.txt", "dir"])
    await expect(call("datei_lesen", { path: name })).resolves.toMatchObject({
      error: "NOT_A_TEXT_FILE",
    });
  await expect(
    call("datei_lesen", { path: "missing.txt" }),
  ).resolves.toMatchObject({ error: "NOT_FOUND" });
});

it("rethrows an unexpected failure", async () => {
  await expect(call("datei_lesen", { path: "a\0b" })).resolves.toMatchObject({
    error: "INVALID_PATH",
  });
  await expect(
    call("datei_lesen", { path: "x" }, doubleOf<AgentToolkitJob>({ root: 1 })),
  ).rejects.toThrow();
});

it("lists a folder with depth, sorted and without skipped folders", async () => {
  await mkdir(path.join(root, "node_modules", "deep"), { recursive: true });
  await mkdir(path.join(root, "sub"));
  await writeFile(path.join(root, "sub", "n.txt"), "abc");
  await writeFile(path.join(root, "b.txt"), "12");
  await symlink(path.join(root, "b.txt"), path.join(root, "link"));
  const shallow = resultOf(await call("ordner_auflisten", {}));
  expect(shallow["entries"]).toEqual([
    { path: "b.txt", type: "file", size: 2 },
    { path: "link", type: "other", size: null },
    { path: "node_modules", type: "folder", size: null },
    { path: "sub", type: "folder", size: null },
  ]);
  const deep = resultOf(
    await call("ordner_auflisten", { path: ".", depth: 3 }),
  );
  const paths = (deep["entries"] as { path: string }[]).map((e) => e.path);
  expect(paths).toContain("sub/n.txt");
  expect(paths).not.toContain("node_modules/deep");
});

it("stops listing at the entry limit", async () => {
  for (let index = 0; index < 501; index += 1)
    await writeFile(path.join(root, `f${String(index).padStart(3, "0")}`), "");
  const outcome = resultOf(await call("ordner_auflisten", {}));
  expect((outcome["entries"] as unknown[]).length).toBe(500);
  expect(outcome["isTruncated"]).toBe(true);
  await mkdir(path.join(root, "zz"));
  const deep = resultOf(await call("ordner_auflisten", { depth: 2 }));
  expect((deep["entries"] as unknown[]).length).toBe(500);
});

it("searches text and regular expressions with a name filter", async () => {
  await mkdir(path.join(root, "sub"));
  await mkdir(path.join(root, "node_modules"));
  await writeFile(path.join(root, "sub", "a.txt"), "hello\nWorld");
  await writeFile(path.join(root, "b.md"), "hello again");
  await writeFile(path.join(root, "c.bin"), Buffer.from([0, 1]));
  await writeFile(path.join(root, "node_modules", "d.txt"), "hello");
  const plain = resultOf(await call("dateien_suchen", { text: "hello" }));
  expect((plain["matches"] as { path: string }[]).map((m) => m.path)).toEqual([
    "b.md",
    "sub/a.txt",
  ]);
  const named = resultOf(
    await call("dateien_suchen", {
      text: "^W",
      isRegex: true,
      fileName: "a.txt",
    }),
  );
  expect(named["matches"]).toEqual([
    { path: "sub/a.txt", line: 2, text: "World" },
  ]);
  const folder = resultOf(
    await call("dateien_suchen", { text: "hello", path: "sub" }),
  );
  expect(folder["matches"]).toHaveLength(1);
  await expect(
    call("dateien_suchen", { text: "(", isRegex: true }),
  ).resolves.toMatchObject({ error: "INVALID_PATTERN" });
});

it("caps the matches of a search", async () => {
  await writeFile(path.join(root, "a.txt"), "x\n".repeat(300));
  await writeFile(path.join(root, "b.txt"), "x\n");
  const outcome = resultOf(await call("dateien_suchen", { text: "x" }));
  expect((outcome["matches"] as unknown[]).length).toBe(200);
  expect(outcome["isTruncated"]).toBe(true);
});

it("writes a file and creates missing folders", async () => {
  const outcome = await call("datei_schreiben", {
    path: "new/dir/f.txt",
    content: "hi",
  });
  expect(resultOf(outcome)).toEqual({ path: "new/dir/f.txt", characters: 2 });
  await expect(
    readFile(path.join(root, "new/dir/f.txt"), "utf8"),
  ).resolves.toBe("hi");
});

it("edits a unique text, all occurrences, or refuses", async () => {
  const file = path.join(root, "e.txt");
  await writeFile(file, "a b a");
  await expect(
    call("datei_aendern", { path: "e.txt", oldText: "zzz", newText: "y" }),
  ).resolves.toMatchObject({ error: "TEXT_NOT_FOUND" });
  await expect(
    call("datei_aendern", { path: "e.txt", oldText: "a", newText: "y" }),
  ).resolves.toMatchObject({
    error: "TEXT_NOT_UNIQUE",
    result: JSON.stringify({ occurrences: 2 }),
  });
  const all = await call("datei_aendern", {
    path: "e.txt",
    oldText: "a",
    newText: "$&",
    replaceAll: true,
  });
  expect(resultOf(all)).toEqual({ path: "e.txt", replaced: 2 });
  await expect(readFile(file, "utf8")).resolves.toBe("$& b $&");
  const one = await call("datei_aendern", {
    path: "e.txt",
    oldText: "b",
    newText: "$&$&",
  });
  expect(resultOf(one)).toEqual({ path: "e.txt", replaced: 1 });
  await expect(readFile(file, "utf8")).resolves.toBe("$& $&$& $&");
  await writeFile(path.join(root, "b.bin"), Buffer.from([0]));
  await expect(
    call("datei_aendern", { path: "b.bin", oldText: "a", newText: "b" }),
  ).resolves.toMatchObject({ error: "NOT_A_TEXT_FILE" });
});

it("deletes a file or folder, never the working folder", async () => {
  await mkdir(path.join(root, "d"));
  await writeFile(path.join(root, "d", "f.txt"), "x");
  const tool = AGENT_FILE_TOOLS.find((t) => t.id === "datei_loeschen");
  expect(tool?.isConsequential?.({ path: "d" })).toBe(true);
  await expect(call("datei_loeschen", { path: "d" })).resolves.toMatchObject({
    ok: true,
  });
  await expect(call("datei_loeschen", { path: "." })).resolves.toMatchObject({
    error: "PROTECTED_PATH",
  });
  await expect(
    call("datei_loeschen", { path: "gone.txt" }),
  ).resolves.toMatchObject({ error: "NOT_FOUND" });
});

it("keeps protected folders out of reach, also through links", async () => {
  await writeFile(path.join(outside, "s.txt"), "secret");
  await symlink(outside, path.join(root, "link"));
  const job = jobOf([outside]);
  await expect(
    call("datei_lesen", { path: "link/s.txt" }, job),
  ).resolves.toMatchObject({ error: "PROTECTED_PATH" });
  await expect(
    call("datei_lesen", { path: path.join(outside, "s.txt") }),
  ).resolves.toMatchObject({ ok: true });
});
