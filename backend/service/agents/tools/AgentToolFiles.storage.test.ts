import { chmod, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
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
import type { AgentToolOperationView } from "@/definition/AgentTools";
import type { AgentToolLocation } from "./AgentToolContracts";

const doubles = vi.hoisted(() => ({
  lstat: vi.fn(),
  initialize: vi.fn(),
  acquire: vi.fn(),
  isHeld: vi.fn(),
  saveOperation: vi.fn(),
  readOperations: vi.fn(),
}));

vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof FsPromises>();
  doubles.lstat.mockImplementation(actual.lstat);
  return { ...actual, lstat: doubles.lstat };
});
vi.mock("./AgentToolRunFiles", () => ({
  AgentToolRunFiles: vi.fn(function runFilesDouble() {
    return { initialize: doubles.initialize };
  }),
}));
vi.mock("./AgentToolUpdateLock", () => ({
  AgentToolUpdateLock: vi.fn(function updateLockDouble() {
    return {
      acquire: doubles.acquire,
      isHeld: doubles.isHeld,
      saveOperation: doubles.saveOperation,
      readOperations: doubles.readOperations,
    };
  }),
}));

const SAME_A = "24.1.0-00000000-0000-4000-8000-00000000000a";
const SAME_B = "24.1.0-00000000-0000-4000-8000-00000000000b";
const node = agentToolDefinition("node");
const codex = agentToolDefinition("codex");
let root = "";
let files = new AgentToolFiles("/unused");

beforeEach(async () => {
  vi.clearAllMocks();
  root = await createToolsRoot();
  files = new AgentToolFiles(root);
});

afterEach(async () => {
  await removeToolsRoot(root);
});

describe("AgentToolFiles delegation", () => {
  it("resolves its root", () => {
    expect(new AgentToolFiles("/a/b/../c").root).toBe("/a/c");
  });

  it("initializes through the run files", async () => {
    await files.initialize();
    expect(doubles.initialize).toHaveBeenCalledOnce();
  });

  it("hands locks and operations to the update lock", async () => {
    const release = vi.fn();
    doubles.acquire.mockResolvedValue(release);
    doubles.isHeld.mockResolvedValue(true);
    doubles.readOperations.mockResolvedValue(new Map());
    const operation: AgentToolOperationView = {
      action: "update",
      state: "running",
      phase: "resolving",
      diagnostic: null,
      retryAction: null,
      startedAt: "now",
      finishedAt: null,
    };
    await expect(files.lock("node")).resolves.toBe(release);
    await expect(files.isLocked("update_search")).resolves.toBe(true);
    files.saveOperation("node", operation);
    await expect(files.readOperations()).resolves.toEqual(new Map());
    expect(doubles.acquire).toHaveBeenCalledWith("node");
    expect(doubles.saveOperation).toHaveBeenCalledWith("node", operation);
  });
});

describe("AgentToolFiles private home and directories", () => {
  it("creates the private home of probes", async () => {
    const home = await files.home();
    expect(home).toEqual({
      root: path.join(root, "probe"),
      home: path.join(root, "probe", "home"),
      config: path.join(root, "probe", "config"),
      work: path.join(root, "probe", "work"),
    });
    await expect(pathExists(home.work)).resolves.toBe(true);
  });

  it("rejects a directory that others can write to", async () => {
    await mkdir(path.join(root, "probe"), { mode: 0o700 });
    await chmod(path.join(root, "probe"), 0o777);
    await expect(files.home()).rejects.toMatchObject({ code: "EPERM" });
  });

  it("rejects a link in place of a directory", async () => {
    const target = path.join(root, "elsewhere");
    await mkdir(target, { mode: 0o700 });
    await symlink(target, path.join(root, "probe"));
    await expect(files.home()).rejects.toThrow("Unsafe tool directory");
  });

  it("rejects a file in place of a directory", async () => {
    await writeFile(path.join(root, "probe"), "");
    await expect(files.home()).rejects.toThrow();
  });

  it("refuses paths outside the instance", async () => {
    await expect(files["directory"]("/elsewhere")).rejects.toThrow(
      "Tool path outside instance",
    );
    await expect(files["directory"](path.dirname(root))).rejects.toThrow(
      "Tool path outside instance",
    );
  });

  it("accepts the root itself", async () => {
    await expect(files["directory"](root)).resolves.toBeUndefined();
  });
});

describe("AgentToolFiles discard", () => {
  async function discardOf(release: string | null): Promise<void> {
    const candidate = await files.candidate(node, "24.1.0");
    return files.discard({ ...candidate, release });
  }

  it("removes an unpublished candidate", async () => {
    const candidate = await files.candidate(node, "24.1.0");
    await files.discard(candidate);
    await expect(pathExists(candidate.release ?? "")).resolves.toBe(false);
  });

  it.each([
    { label: "without a directory", release: null },
    {
      label: "that is too shallow",
      release: path.join(root, "node", "releases"),
    },
    {
      label: "that is too deep",
      release: path.join(root, "node", "releases", "a", "b"),
    },
    {
      label: "of an unknown tool",
      release: path.join(root, "unknown", "releases", "a"),
    },
    {
      label: "outside the releases folder",
      release: path.join(root, "node", "other", "a"),
    },
    {
      label: "with an unsafe name",
      release: path.join(root, "node", "releases", "a b"),
    },
  ])("rejects a generation $label", async ({ release }) => {
    await expect(discardOf(release)).rejects.toThrow("Invalid managed release");
  });
});

describe("AgentToolFiles prune", () => {
  const releases = (): string => path.join(root, "node", "releases");

  async function names(): Promise<string[]> {
    return (await readdir(releases())).sort();
  }

  async function activateNew(version: string): Promise<AgentToolLocation> {
    const location = await files.candidate(node, version);
    await files.activate(node, location);
    return location;
  }

  it("keeps the current and the previous generation only", async () => {
    const first = await activateNew("24.1.0");
    const second = await activateNew("24.2.0");
    const stray = await files.candidate(node, "24.0.0");
    await files.prune(node);
    expect(await names()).toEqual(
      [first, second].map((l) => path.basename(l.release ?? "")).sort(),
    );
    await expect(pathExists(stray.release ?? "")).resolves.toBe(false);
  });

  it("drops a retained generation of the same version", async () => {
    await writeToolsFile(root, "node/active.json", {
      current: SAME_A,
      previous: SAME_B,
    });
    await mkdir(path.join(releases(), SAME_A), { recursive: true });
    await mkdir(path.join(releases(), SAME_B), { recursive: true });
    await files.prune(node);
    expect(await names()).toEqual([SAME_A]);
    await expect(files.previous(node)).resolves.toBeNull();
  });

  it("rewrites the shared pointer of a combination", async () => {
    await writeToolsFile(root, "pairs/codex.json", {
      members: {
        codex: { current: SAME_A, previous: SAME_B },
        codex_acp: null,
      },
    });
    await files.prune(codex);
    await expect(files.previous(codex)).resolves.toBeNull();
  });

  it("removes every generation when nothing is published", async () => {
    await files.candidate(node, "24.1.0");
    await files.prune(node);
    expect(await names()).toEqual([]);
  });

  it("does nothing without a releases folder", async () => {
    await expect(files.prune(node)).resolves.toBeUndefined();
  });

  it("leaves a releases entry that is no directory alone", async () => {
    await writeToolsFile(root, "node/releases", "file");
    await files.prune(node);
    await expect(pathExists(releases())).resolves.toBe(true);
  });

  it("does not follow a link as releases folder", async () => {
    const target = path.join(root, "target");
    await mkdir(path.join(target, "keep"), { recursive: true });
    await mkdir(path.join(root, "node"));
    await symlink(target, releases());
    await files.prune(node);
    await expect(pathExists(path.join(target, "keep"))).resolves.toBe(true);
  });

  it("passes on unexpected errors", async () => {
    doubles.lstat.mockRejectedValueOnce(new Error("denied"));
    await expect(files.prune(node)).rejects.toThrow("denied");
  });
});

describe("AgentToolFiles removal and settings", () => {
  it("removes a tool directory without a pair file", async () => {
    await files.activate(node, await files.candidate(node, "24.1.0"));
    await files.remove(node);
    await expect(pathExists(path.join(root, "node"))).resolves.toBe(false);
  });

  it("removes a combination member without a pair file", async () => {
    await files.candidate(codex, "1.0.0");
    await files.remove(codex);
    await expect(pathExists(path.join(root, "codex"))).resolves.toBe(false);
  });

  it("removes an own pointer", async () => {
    await files.activate(node, await files.candidate(node, "24.1.0"));
    await files["writePointers"]([{ tool: node, pointer: null }]);
    await expect(files.current(node)).resolves.toBeNull();
  });

  it("reads no enabled tools before a first write", async () => {
    await expect(files.readEnabled()).resolves.toEqual([]);
  });

  it("writes every enabled tool once", async () => {
    await files.writeEnabled(["node", "codex", "node"]);
    await expect(files.readEnabled()).resolves.toEqual(["node", "codex"]);
  });

  it.each([
    { label: "no list", content: "{}" },
    { label: "an unknown tool", content: '["nothing"]' },
  ])("rejects enabled settings with $label", async ({ content }) => {
    await writeToolsFile(root, "enabled.json", content);
    await expect(files.readEnabled()).rejects.toThrow("Invalid tool settings");
  });

  it("removes the temporary file when a write fails", async () => {
    await mkdir(path.join(root, "enabled.json"));
    await expect(files.writeEnabled(["node"])).rejects.toThrow();
    const left = (await readdir(root)).filter((name) => name.endsWith(".tmp"));
    expect(left).toEqual([]);
  });
});
