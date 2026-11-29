import { readFile, readlink, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolFiles } from "./AgentToolFiles";
import {
  createToolsRoot,
  pathExists,
  removeToolsRoot,
  writeToolsFile,
} from "./AgentToolFilesTestFixture";
import { agentToolDefinition } from "./AgentToolRegistry";

import type * as FsPromises from "node:fs/promises";
import type { AgentToolLocation } from "./AgentToolContracts";

const fsSpies = vi.hoisted(() => ({
  symlink: vi.fn(),
  rename: vi.fn(),
}));

vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof FsPromises>();
  fsSpies.symlink.mockImplementation(actual.symlink);
  fsSpies.rename.mockImplementation(actual.rename);
  return { ...actual, symlink: fsSpies.symlink, rename: fsSpies.rename };
});

const SAME = "2.0.0-00000000-0000-4000-8000-00000000000a";
const codex = agentToolDefinition("codex");
const codexAcp = agentToolDefinition("codex_acp");
const claude = agentToolDefinition("claude");
const claudeAcp = agentToolDefinition("claude_acp");
let root = "";
let files = new AgentToolFiles("/unused");

function nameOf(location: AgentToolLocation): string {
  return location.release?.split("/").at(-1) ?? "";
}

async function pairJson(): Promise<unknown> {
  const text = await readFile(path.join(root, "pairs", "codex.json"), "utf8");
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

beforeEach(async () => {
  root = await createToolsRoot();
  files = new AgentToolFiles(root);
  fsSpies.symlink.mockClear();
  fsSpies.rename.mockClear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeToolsRoot(root);
});

describe("AgentToolFiles combinations", () => {
  it("publishes both generations in one pointer file", async () => {
    const cli = await files.candidate(codex, "1.0.0");
    const adapter = await files.candidate(codexAcp, "2.0.0");
    await files.activateCombination([
      { tool: codex, location: cli },
      { tool: codexAcp, location: adapter },
    ]);
    expect(await pairJson()).toMatchObject({
      members: {
        codex: { current: nameOf(cli), approvedTarget: "1.0.0" },
        codex_acp: { current: nameOf(adapter), approvedTarget: "2.0.0" },
      },
    });
    await expect(files.currentPair(codex)).resolves.toMatchObject({
      cli: { release: cli.release },
      adapter: { release: adapter.release },
    });
    await expect(files.currentPair(codexAcp)).resolves.toMatchObject({
      cli: { release: cli.release },
    });
    await expect(files.current(codexAcp)).resolves.toMatchObject({
      release: adapter.release,
    });
  });

  it("keeps the other member when only one generation changes", async () => {
    const cli = await files.candidate(codex, "1.0.0");
    const adapter = await files.candidate(codexAcp, "2.0.0");
    await files.activateCombination([
      { tool: codex, location: cli },
      { tool: codexAcp, location: adapter },
    ]);
    const next = await files.candidate(codexAcp, "2.1.0");
    await files.activate(codexAcp, next);
    await expect(files.current(codex)).resolves.toMatchObject({
      release: cli.release,
    });
    await expect(files.current(codexAcp)).resolves.toMatchObject({
      release: next.release,
      previousRelease: nameOf(adapter),
    });
  });

  it("has no pair of a tool without adapter", async () => {
    await expect(
      files.currentPair(agentToolDefinition("node")),
    ).resolves.toBeNull();
  });

  it("refuses changes of several combinations at once", async () => {
    const first = await files.candidate(codex, "1.0.0");
    const second = await files.candidate(claude, "1.0.0");
    await expect(
      files.activateCombination([
        { tool: codex, location: first },
        { tool: claude, location: second },
      ]),
    ).rejects.toThrow("Pointer changes span several combinations");
  });

  it("removes the pointer of one member from the shared file", async () => {
    const cli = await files.candidate(codex, "1.0.0");
    await files.activate(codex, cli);
    await files.remove(codexAcp);
    await expect(files.current(codex)).resolves.toMatchObject({
      release: cli.release,
    });
    await expect(files.current(codexAcp)).resolves.toBeNull();
    await expect(pathExists(path.join(root, "codex_acp"))).resolves.toBe(false);
  });
});

describe("AgentToolFiles legacy pointers of a combination", () => {
  async function writeLegacy(): Promise<void> {
    await writeToolsFile(root, "codex/active.json", {
      current: "1.0.0-a",
      previous: null,
    });
  }

  it("reads the generations of tools that have no shared file yet", async () => {
    await writeLegacy();
    await expect(files.currentPair(codex)).resolves.toMatchObject({
      cli: { release: path.join(root, "codex", "releases", "1.0.0-a") },
      adapter: null,
    });
    await expect(files.current(codex)).resolves.toMatchObject({
      previousRelease: null,
    });
  });

  it("carries a legacy pointer into the shared file", async () => {
    await writeLegacy();
    const adapter = await files.candidate(codexAcp, "2.0.0");
    await files.activate(codexAcp, adapter);
    expect(await pairJson()).toMatchObject({
      members: {
        codex: { current: "1.0.0-a", previous: null },
        codex_acp: { current: nameOf(adapter) },
      },
    });
  });

  it("reads an empty member of the shared file as missing", async () => {
    await writeToolsFile(root, "pairs/codex.json", {
      members: { codex: { current: "1.0.0-a", previous: null } },
    });
    await expect(files.currentPair(codex)).resolves.toMatchObject({
      adapter: null,
    });
    await writeToolsFile(root, "pairs/codex.json", {
      members: { codex: null, codex_acp: null },
    });
    await expect(files.current(codex)).resolves.toBeNull();
    await writeToolsFile(root, "pairs/codex.json", {
      members: { codex: null, codex_acp: { current: SAME, previous: null } },
    });
    await expect(files.currentPair(codex)).resolves.toMatchObject({
      cli: null,
      adapter: { release: path.join(root, "codex_acp", "releases", SAME) },
    });
  });

  it.each([
    { label: "no object", content: "5" },
    { label: "an object without members", content: "{}" },
    { label: "members that are no object", content: '{"members":"x"}' },
    { label: "members that are null", content: '{"members":null}' },
  ])("rejects a shared file with $label", async ({ content }) => {
    await writeToolsFile(root, "pairs/codex.json", content);
    await expect(files.currentPair(codex)).rejects.toThrow(
      "Invalid combination pointer",
    );
  });
});

describe("AgentToolFiles terminal entry", () => {
  async function activateClaude(version: string): Promise<AgentToolLocation> {
    const cli = await files.candidate(claude, version);
    await files.activate(claude, cli);
    return cli;
  }

  const entryFile = (): string => path.join(root, "claude", "bin", "claude");

  const removeLink = (): Promise<void> => rm(entryFile(), { force: true });

  it("links the stable entry to the active generation", async () => {
    const first = await activateClaude("1.0.0");
    await expect(files.current(claude)).resolves.toMatchObject({
      terminalEntry: { path: entryFile(), isCurrent: true },
    });
    expect(
      path.resolve(path.dirname(entryFile()), await readlink(entryFile())),
    ).toBe(first.file);
    const second = await activateClaude("1.1.0");
    await expect(files.current(claude)).resolves.toMatchObject({
      terminalEntry: { isCurrent: true },
    });
    expect(
      path.resolve(path.dirname(entryFile()), await readlink(entryFile())),
    ).toBe(second.file);
  });

  it("has no terminal entry for an adapter", async () => {
    const adapter = await files.candidate(claudeAcp, "1.0.0");
    await files.activate(claudeAcp, adapter);
    await expect(files.current(claudeAcp)).resolves.not.toHaveProperty(
      "terminalEntry",
    );
  });

  it("reports an unreadable entry as not current with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await activateClaude("1.0.0");
    await removeLink();
    await writeFile(entryFile(), "plain file");
    await expect(files.current(claude)).resolves.toMatchObject({
      terminalEntry: { isCurrent: false },
    });
    expect(warn).toHaveBeenCalledWith(
      "[pages] Terminal entry of agent tool claude is unreadable.",
    );
  });

  it("reports a missing entry as not current without a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await activateClaude("1.0.0");
    await removeLink();
    await expect(files.current(claude)).resolves.toMatchObject({
      terminalEntry: { isCurrent: false },
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("AgentToolFiles terminal entry failures", () => {
  it.each([
    {
      label: "with its code",
      failure: Object.assign(new Error("x"), { code: "EACCES" }),
      code: "EACCES",
    },
    { label: "without a code", failure: new Error("x"), code: "unknown" },
    { label: "that is no error", failure: "text", code: "unknown" },
  ])(
    "keeps the activation when the link fails $label",
    async ({ failure, code }) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      fsSpies.symlink.mockRejectedValueOnce(failure);
      const cli = await files.candidate(claude, "1.0.0");
      await files.activate(claude, cli);
      expect(warn).toHaveBeenCalledWith(
        `[pages] Terminal entry of agent tool claude was not updated (${code}).`,
      );
      await expect(files.current(claude)).resolves.toMatchObject({
        release: cli.release,
        terminalEntry: { isCurrent: false },
      });
    },
  );
});
