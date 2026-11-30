import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createScriptResources,
  removeScriptResources,
  scriptEnvironment,
  scriptRuntimeDirectory,
  scriptRuntimeRoot,
} from "./AgentPlanScriptResources";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

type FileSystem = typeof fs;

const state = vi.hoisted(() => ({ root: "" }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<FileSystem>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    writeFile: vi.fn(actual.writeFile),
  };
});
vi.mock("@/backend/config/PagesTempDirectory", () => ({
  pagesTempDirectory: (name: string) => `${state.root}/${name}`,
}));
vi.mock("@/backend/agents/PlanRunTemporaryDirectory", () => ({
  planTemporaryDirectory: (scope: { runId: string }) =>
    `${state.root}/runs/${scope.runId}`,
  preparePlanTemporaryDirectory: vi.fn(async (scope: { runId: string }) => {
    const actual = await import("node:fs/promises");
    await actual.mkdir(`${state.root}/runs/${scope.runId}`, {
      recursive: true,
    });
  }),
}));
vi.mock("@/backend/agents/cli/AgentSharedEnvironment", () => ({
  sharedAgentEnvironment: (shared: string) => ({ SHARED: shared }),
  sharedPnpmBin: (shared: string) => `${shared}/bin`,
}));
vi.mock("@/backend/service/agents/tools/AgentToolRuntimePaths", () => ({
  agentNodeDirectory: () => "/node/bin",
}));
vi.mock("@/backend/logging/LogCorrelation", () => ({
  correlationEnvironment: () => ({ CORRELATION: "1" }),
}));

const instance = "11111111-1111-1111-1111-111111111111";
const scope = stubOf({ runId: "run-1", stepId: "step-1" });

beforeEach(async () => {
  state.root = await fs.mkdtemp(path.join(tmpdir(), "script-resources-"));
});

afterEach(async () => {
  vi.mocked(fs.lstat).mockRestore();
  await fs.rm(state.root, { recursive: true, force: true });
});

describe("scriptRuntimeDirectory", () => {
  it("resolves the global and the scoped location", () => {
    expect(scriptRuntimeRoot()).toBe(`${state.root}/plan-scripts`);
    expect(scriptRuntimeDirectory(instance)).toBe(
      `${state.root}/plan-scripts/pages-plan-script-${instance}`,
    );
    expect(scriptRuntimeDirectory(instance, scope)).toBe(
      `${state.root}/runs/run-1/resources-${instance}`,
    );
  });

  it("rejects an invalid instance", () => {
    expect(() => scriptRuntimeDirectory("../x")).toThrow("Invalid");
  });
});

describe("createScriptResources", () => {
  it("creates owner and script in a private runtime", async () => {
    const directory = await createScriptResources(instance, "code");
    expect(await fs.readFile(path.join(directory, "owner"), "utf8")).toBe(
      instance,
    );
    expect(await fs.readFile(path.join(directory, "script.cjs"), "utf8")).toBe(
      "code",
    );
  });

  it("creates the scoped runtime and accepts an identical existing one", async () => {
    const first = await createScriptResources(instance, "code", scope);
    expect(await createScriptResources(instance, "code", scope)).toBe(first);
  });

  it("refuses existing resources that differ", async () => {
    await createScriptResources(instance, "code");
    await expect(createScriptResources(instance, "other")).rejects.toThrow(
      "do not match",
    );
    const directory = scriptRuntimeDirectory(instance);
    await fs.writeFile(path.join(directory, "owner"), "someone");
    await expect(createScriptResources(instance, "code")).rejects.toThrow(
      "do not match",
    );
  });

  it("refuses an existing runtime that is not a directory", async () => {
    await fs.mkdir(scriptRuntimeRoot(), { recursive: true });
    await fs.writeFile(scriptRuntimeDirectory(instance), "file");
    await expect(createScriptResources(instance, "code")).rejects.toThrow(
      "do not match",
    );
  });

  it("refuses a runtime root of another owner or a symlink", async () => {
    const actual = await vi.importActual<FileSystem>("node:fs/promises");
    vi.mocked(fs.lstat).mockImplementationOnce(async (target) => {
      const metadata = await actual.lstat(target);
      return Object.assign(metadata, { uid: metadata.uid + 1 });
    });
    await expect(createScriptResources(instance, "code")).rejects.toThrow(
      "not a private directory",
    );
    const real = path.join(state.root, "real");
    await fs.mkdir(real);
    await fs.rm(scriptRuntimeRoot(), { recursive: true });
    await fs.symlink(real, scriptRuntimeRoot());
    await expect(createScriptResources(instance, "code")).rejects.toThrow(
      "not a private directory",
    );
  });

  it("rethrows other directory errors", async () => {
    await fs.writeFile(scriptRuntimeRoot(), "file");
    await expect(createScriptResources(instance, "code")).rejects.toThrow();
    const blocked = stubOf({ runId: "blocked", stepId: "s" });
    await fs.mkdir(`${state.root}/runs`, { recursive: true });
    await fs.writeFile(`${state.root}/runs/blocked`, "file");
    await expect(
      createScriptResources(instance, "code", blocked),
    ).rejects.toThrow();
  });

  it("rethrows a failure to create the runtime directory", async () => {
    await fs.mkdir(scriptRuntimeRoot(), { recursive: true, mode: 0o700 });
    await fs.chmod(scriptRuntimeRoot(), 0o500);
    try {
      await expect(createScriptResources(instance, "code")).rejects.toThrow(
        "EACCES",
      );
    } finally {
      await fs.chmod(scriptRuntimeRoot(), 0o700);
    }
  });

  it("removes a partly written runtime", async () => {
    vi.mocked(fs.writeFile).mockRejectedValueOnce(new Error("disk full"));
    await expect(createScriptResources(instance, "code")).rejects.toThrow(
      "disk full",
    );
    await expect(fs.lstat(scriptRuntimeDirectory(instance))).rejects.toThrow();
  });

  it("refuses a pre-existing owner of another user", async () => {
    await createScriptResources(instance, "code");
    const actual = await vi.importActual<FileSystem>("node:fs/promises");
    vi.mocked(fs.lstat).mockImplementation(async (target) => {
      const metadata = await actual.lstat(target);
      return String(target).endsWith(instance)
        ? Object.assign(metadata, { uid: metadata.uid + 1 })
        : metadata;
    });
    await expect(createScriptResources(instance, "code")).rejects.toThrow(
      "do not match",
    );
  });
});

describe("removeScriptResources", () => {
  it("removes a confirmed runtime and tolerates a missing one", async () => {
    await removeScriptResources(instance);
    const directory = await createScriptResources(instance, "code");
    await removeScriptResources(instance);
    await expect(fs.lstat(directory)).rejects.toThrow();
  });

  it("rethrows other lstat errors", async () => {
    await fs.writeFile(scriptRuntimeRoot(), "file");
    await expect(removeScriptResources(instance)).rejects.toThrow();
    vi.mocked(fs.lstat).mockRejectedValueOnce("odd");
    await expect(removeScriptResources(instance)).rejects.toBe("odd");
  });

  it("refuses a foreign directory, file or marker", async () => {
    const directory = await createScriptResources(instance, "code");
    const actual = await vi.importActual<FileSystem>("node:fs/promises");
    vi.mocked(fs.lstat).mockImplementationOnce(async (target) => {
      const metadata = await actual.lstat(target);
      return Object.assign(metadata, { uid: metadata.uid + 1 });
    });
    await expect(removeScriptResources(instance)).rejects.toThrow("ownership");
    await fs.writeFile(path.join(directory, "owner"), "other");
    await expect(removeScriptResources(instance)).rejects.toThrow("marker");
  });
});

describe("scriptEnvironment", () => {
  it("builds a plain environment", () => {
    const environment = scriptEnvironment({
      directory: "/d",
      interpreter: "/opt/node/bin/node",
      instanceId: instance,
    });
    expect(environment).toMatchObject({
      HOME: "/d",
      TMPDIR: "/d",
      XDG_CACHE_HOME: "/d/cache",
      CORRELATION: "1",
    });
    expect(environment.PATH?.split(path.delimiter)).toEqual([
      "/opt/node/bin",
      "/node/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ]);
    expect("TEMP" in environment).toBe(false);
  });

  it("adds shared and temporary locations", () => {
    const environment = scriptEnvironment({
      directory: "/d",
      interpreter: "/usr/bin/node",
      instanceId: instance,
      sharedEnvironment: "/shared",
      temporaryDirectory: "/t",
    });
    expect(environment).toMatchObject({
      SHARED: "/shared",
      TMPDIR: "/t",
      TEMP: "/t",
      TMP: "/t",
      NODE_COMPILE_CACHE: "/t/node-compile-cache",
    });
    expect(environment.PATH?.split(path.delimiter).slice(0, 2)).toEqual([
      "/shared/bin",
      "/shared/pnpm",
    ]);
    expect("XDG_CACHE_HOME" in environment).toBe(false);
  });
});
