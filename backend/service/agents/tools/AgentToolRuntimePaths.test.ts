import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as RuntimePaths from "./AgentToolRuntimePaths";
import type { AgentToolDefinition } from "./AgentToolRegistry";
import type { AgentToolLocation, AgentToolStorage } from "./AgentToolContracts";
import type { AgentToolState } from "./AgentToolStates";

type Store = Pick<AgentToolStorage, "current" | "previous">;

function location(file: string): AgentToolLocation {
  return { file, source: "managed", release: null, version: "1.2.3" };
}

function state(
  status: AgentToolState["health"]["status"],
  source: AgentToolLocation["source"],
): AgentToolState {
  return {
    location: { ...location("/managed/bin/node"), source },
    health: { status, diagnostic: "ready", version: "24.0.0" },
    dependency: null,
    checkedAt: null,
  };
}

describe("managed Node.js binding", () => {
  let paths: typeof RuntimePaths;

  beforeEach(async () => {
    vi.resetModules();
    paths = await import("./AgentToolRuntimePaths");
  });

  it("defaults to the Node.js that runs Pages", () => {
    expect(paths.agentNodeDirectory()).toBe(path.dirname(process.execPath));
  });

  it("binds a ready managed generation", () => {
    paths.bindManagedNode(state("ready", "managed"));
    expect(paths.agentNodeDirectory()).toBe("/managed/bin");
  });

  it("keeps the published generation during a transitional state", () => {
    paths.bindManagedNode(state("ready", "managed"));
    for (const status of ["installing", "updating", "repairing"] as const)
      paths.bindManagedNode(state(status, "system"));
    expect(paths.agentNodeDirectory()).toBe("/managed/bin");
  });

  it("falls back for system locations, other states and a missing location", () => {
    paths.bindManagedNode(state("ready", "managed"));
    paths.bindManagedNode(state("ready", "system"));
    expect(paths.agentNodeDirectory()).toBe(path.dirname(process.execPath));
    paths.bindManagedNode(state("ready", "managed"));
    paths.bindManagedNode(state("missing_dependency", "managed"));
    expect(paths.agentNodeDirectory()).toBe(path.dirname(process.execPath));
    paths.bindManagedNode(state("ready", "managed"));
    paths.bindManagedNode({ ...state("ready", "managed"), location: null });
    expect(paths.agentNodeDirectory()).toBe(path.dirname(process.execPath));
  });
});

describe("managedInterpreterProfiles", () => {
  let paths: typeof RuntimePaths;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.resetModules();
    paths = await import("./AgentToolRuntimePaths");
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("has no profiles before the runtimes are registered", async () => {
    await expect(paths.managedInterpreterProfiles()).resolves.toEqual([]);
  });

  it("lists the runtimes with their current and retained generations", async () => {
    const store: Store = {
      current: vi.fn(async (tool: AgentToolDefinition) =>
        tool.id === "node" ? location("/node/current") : null,
      ),
      previous: vi.fn(async () => location("/node/previous")),
    };
    paths.registerManagedRuntimes(store);
    await expect(paths.managedInterpreterProfiles()).resolves.toEqual([
      {
        id: `${paths.MANAGED_INTERPRETER_PREFIX}node`,
        name: "Node.js (Pages)",
        path: "/node/current",
        version: "1.2.3",
        retainedPaths: ["/node/current", "/node/previous"],
      },
    ]);
  });

  it("retains only the current generation without a previous one", async () => {
    paths.registerManagedRuntimes({
      current: async (tool) => (tool.id === "python" ? location("/py") : null),
      previous: async () => null,
    });
    const profiles = await paths.managedInterpreterProfiles();
    expect(profiles).toEqual([
      expect.objectContaining({ id: "pages-python", retainedPaths: ["/py"] }),
    ]);
  });

  it("warns with the error code and skips an unreadable runtime", async () => {
    paths.registerManagedRuntimes({
      current: async (tool) => {
        if (tool.id === "node")
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        if (tool.id === "python") throw new Error("broken");
        return null;
      },
      previous: async () => null,
    });
    await expect(paths.managedInterpreterProfiles()).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "[pages] Managed runtime node cannot be read (EACCES).",
    );
    expect(warn).toHaveBeenCalledWith(
      "[pages] Managed runtime python cannot be read (invalid).",
    );
  });

  it("reports a thrown non-error as invalid", async () => {
    paths.registerManagedRuntimes({
      current: async () => {
        throw "failure";
      },
      previous: async () => null,
    });
    await paths.managedInterpreterProfiles();
    expect(warn).toHaveBeenCalledWith(
      "[pages] Managed runtime node cannot be read (invalid).",
    );
  });
});
