import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentToolFiles } from "./AgentToolFiles";
import {
  createToolsRoot,
  pathExists,
  removeToolsRoot,
  writeToolsFile,
} from "./AgentToolFilesTestFixture";
import { agentToolDefinition } from "./AgentToolRegistry";

import type { AgentToolLocation } from "./AgentToolContracts";
import type { AgentToolDefinition } from "./AgentToolRegistry";

const node = agentToolDefinition("node");
let root = "";
let files = new AgentToolFiles("/unused");

async function activateNew(
  tool: AgentToolDefinition,
  version: string,
): Promise<AgentToolLocation> {
  const location = await files.candidate(tool, version);
  await files.activate(tool, location);
  return location;
}

function nameOf(location: AgentToolLocation): string {
  return location.release?.split("/").at(-1) ?? "";
}

beforeEach(async () => {
  root = await createToolsRoot();
  files = new AgentToolFiles(root);
});

afterEach(async () => {
  await removeToolsRoot(root);
});

describe("AgentToolFiles activation of a single tool", () => {
  it("has no pointer before the first activation", async () => {
    await expect(files.current(node)).resolves.toBeNull();
    await expect(files.previous(node)).resolves.toBeNull();
  });

  it("activates a generation and reads it back", async () => {
    const first = await activateNew(node, "24.1.0");
    const current = await files.current(node);
    expect(current).toMatchObject({
      file: first.file,
      release: first.release,
      source: "managed",
      version: "24.1.0",
      approvedTarget: "24.1.0",
      previousRelease: null,
    });
    expect(current).not.toHaveProperty("terminalEntry");
  });

  it("retains the previous generation of another version", async () => {
    const first = await activateNew(node, "24.1.0");
    const second = await activateNew(node, "24.2.0");
    await expect(files.current(node)).resolves.toMatchObject({
      release: second.release,
      previousRelease: nameOf(first),
    });
    await expect(files.previous(node)).resolves.toMatchObject({
      release: first.release,
    });
  });

  it("keeps the older retained generation when the version repeats", async () => {
    const first = await activateNew(node, "24.1.0");
    await activateNew(node, "24.2.0");
    const repair = await activateNew(node, "24.2.0");
    await expect(files.current(node)).resolves.toMatchObject({
      release: repair.release,
      previousRelease: nameOf(first),
    });
  });

  it("falls back to the generation name for the approved target", async () => {
    const candidate = await files.candidate(node, "24.3.0");
    await files.activate(node, { ...candidate, version: null });
    await expect(files.current(node)).resolves.toMatchObject({
      approvedTarget: "24.3.0",
    });
  });

  it("starts the retained slot empty after a first same-version repair", async () => {
    await activateNew(node, "24.1.0");
    await activateNew(node, "24.1.0");
    await expect(files.current(node)).resolves.toMatchObject({
      previousRelease: null,
    });
  });

  it.each([
    { label: "without a directory", release: null },
    { label: "outside the releases", release: "/elsewhere/node/releases/x" },
  ])("rejects a location $label", async ({ release }) => {
    const candidate = await files.candidate(node, "24.1.0");
    await expect(
      files.activate(node, { ...candidate, release }),
    ).rejects.toThrow("Invalid managed release");
  });

  it("writes nothing for an empty combination", async () => {
    await files.activateCombination([]);
    await expect(pathExists(path.join(root, "pairs"))).resolves.toBe(false);
  });
});

describe("AgentToolFiles pointer validation", () => {
  async function currentWith(content: unknown): Promise<unknown> {
    await writeToolsFile(root, "node/active.json", content);
    return files.current(node);
  }

  it.each([
    { label: "no object", content: '"x"', message: "Invalid release pointer" },
    {
      label: "no current",
      content: { previous: null },
      message: "Invalid release pointer",
    },
    {
      label: "a current that is no text",
      content: { current: 1, previous: null },
      message: "Invalid release pointer",
    },
    {
      label: "no previous",
      content: { current: "a" },
      message: "Invalid release pointer",
    },
    {
      label: "a previous that is no text",
      content: { current: "a", previous: 1 },
      message: "Invalid release pointer",
    },
    {
      label: "an approved target that is no text",
      content: { current: "a", previous: null, approvedTarget: 1 },
      message: "Invalid approved target",
    },
    {
      label: "an unsafe current name",
      content: { current: "../x", previous: null },
      message: "Invalid release name",
    },
    {
      label: "an unsafe previous name",
      content: { current: "a", previous: "b/c" },
      message: "Invalid release name",
    },
    {
      label: "a dot name",
      content: { current: ".", previous: null },
      message: "Invalid release name",
    },
    {
      label: "a dot dot name",
      content: { current: "..", previous: null },
      message: "Invalid release name",
    },
  ])("rejects $label", async ({ content, message }) => {
    await expect(currentWith(content)).rejects.toThrow(message);
  });

  it("reads a pointer without an approved target", async () => {
    await expect(
      currentWith({ current: "24.1.0-x", previous: "24.0.0-y" }),
    ).resolves.toMatchObject({
      approvedTarget: null,
      previousRelease: "24.0.0-y",
      version: null,
    });
  });

  it("reads a pointer with a stored approved target", async () => {
    await expect(
      currentWith({ current: "bundled", previous: null, approvedTarget: "5" }),
    ).resolves.toMatchObject({ approvedTarget: "5", version: null });
  });

  it("fails on unreadable JSON", async () => {
    await expect(currentWith("{")).rejects.toThrow(SyntaxError);
  });

  it("reads a pointer of a file that is a null value as missing", async () => {
    await expect(currentWith("null")).resolves.toBeNull();
  });
});

describe("AgentToolFiles locations of every tool kind", () => {
  it.each([
    { id: "codex", file: "node_modules/.bin/codex" },
    { id: "chromium", file: "browser" },
    { id: "node", file: "bin/node" },
  ] as const)("places the file of $id", async ({ id, file }) => {
    const tool = agentToolDefinition(id);
    const location = await files.candidate(tool, "1.0.0");
    expect(location.file).toBe(`${location.release}/${file}`);
    expect(location.version).toBe("1.0.0");
  });

  it("places the program of a GitHub release directly in its folder", async () => {
    const tool = agentToolDefinition("antigravity_acp");
    const location = await files.candidate(tool, "1.0.0");
    expect(location.file).toBe(`${location.release}/${tool.binary}`);
  });

  it("names a generation after the reviewed version or as bundled", async () => {
    const codex = agentToolDefinition("codex");
    expect(nameOf(await files.candidate(codex, null))).toContain(
      `${codex.version}-`,
    );
    expect(nameOf(await files.candidate(node, null))).toMatch(/^bundled-/u);
  });

  it("creates every candidate directory", async () => {
    const location = await files.candidate(node, "24.1.0");
    await expect(pathExists(location.release ?? "")).resolves.toBe(true);
  });
});
