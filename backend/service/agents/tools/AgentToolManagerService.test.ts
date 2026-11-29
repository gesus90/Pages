import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { requireAgentAdministrator } from "@/backend/service/agents/AgentServiceAccess";

import { AgentToolManagerService } from "./AgentToolManagerService";
import { AgentToolReadinessError } from "./AgentToolReadinessError";

import type { AccountAccess } from "@/definition/Authorization";
import type { AgentToolId } from "@/definition/AgentTools";
import type { AgentToolCombinationHost } from "./AgentToolCombinations";
import type { AgentToolHealth, AgentToolLocation } from "./AgentToolContracts";
import type { AgentToolDefinition } from "./AgentToolRegistry";
import type { AgentToolState } from "./AgentToolStates";

interface StartupInventory {
  readonly tools: readonly AgentToolDefinition[];
  readonly enabled: ReadonlySet<AgentToolId>;
  readonly ensure: (id: AgentToolId) => Promise<void>;
  readonly inspect: (id: AgentToolId) => Promise<void>;
}

interface ToolFacts {
  readonly tool: AgentToolDefinition;
  readonly enabled: boolean;
  readonly health: AgentToolHealth;
  readonly location: AgentToolLocation | null;
  readonly dependency: AgentToolId | null;
  readonly checkedAt: string | null;
  readonly lastSuccessfulCheck: string | null;
  readonly release: unknown;
  readonly operation: unknown;
  readonly connections: readonly unknown[];
  readonly activities: readonly unknown[];
  readonly authentication: readonly unknown[];
}

const hooks = vi.hoisted(() => ({
  host: null as AgentToolCombinationHost | null,
  change: vi.fn(),
  install: vi.fn(),
  hidden: new Set<string>(),
  inventories: [] as unknown[],
  inspect: vi.fn(),
  rollback: vi.fn(),
  published: vi.fn(),
  startup: vi.fn(),
  agentToolView: vi.fn(),
  updateView: vi.fn(),
  requireTarget: vi.fn(),
  bindNode: vi.fn(),
}));

vi.mock("@/backend/service/agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: vi.fn(),
}));
vi.mock("./AgentToolCombinations", async () => ({
  ...(await vi.importActual<object>("./AgentToolCombinations")),
  /** Records the host the manager lends and forwards the changes. */
  AgentToolCombinations: class {
    /** Keeps the host for the tests. */
    public constructor(host: AgentToolCombinationHost) {
      hooks.host = host;
    }
    /** Forwards a combination change. */
    public change(id: AgentToolId, action: string): Promise<void> {
      return hooks.change(id, action) as Promise<void>;
    }
    /** Forwards a combination installation. */
    public install(
      tool: AgentToolDefinition,
      version: string | null,
    ): Promise<void> {
      return hooks.install(tool, version) as Promise<void>;
    }
  },
}));
vi.mock("./AgentToolStates", async () => {
  const actual = await vi.importActual<{
    AgentToolStates: new (
      listener: ((id: AgentToolId, state: AgentToolState) => void) | null,
    ) => { get(id: AgentToolId): AgentToolState | undefined };
  }>("./AgentToolStates");
  return {
    ...actual,
    /** Hides the states of selected tools. */
    AgentToolStates: class extends actual.AgentToolStates {
      /** Reads a state unless the test hides it. */
      public override get(id: AgentToolId): AgentToolState | undefined {
        return hooks.hidden.has(id) ? undefined : super.get(id);
      }
    },
  };
});
vi.mock("./AgentToolInventory", async () => ({
  ...(await vi.importActual<object>("./AgentToolInventory")),
  inspectAgentTool: hooks.inspect,
  rollbackAgentTool: hooks.rollback,
  publishedAgentToolLocation: hooks.published,
  runAgentToolStartupInventory: hooks.startup,
}));
vi.mock("./AgentToolViews", async () => ({
  ...(await vi.importActual<object>("./AgentToolViews")),
  agentToolView: hooks.agentToolView,
}));
vi.mock("./AgentToolUpdateJobs", () => ({
  agentToolUpdateView: hooks.updateView,
  requireUpdateTarget: hooks.requireTarget,
}));
vi.mock("./AgentToolRuntimePaths", () => ({ bindManagedNode: hooks.bindNode }));

const ACTOR = { id: "admin" } as unknown as AccountAccess;

function location(
  id: string,
  extra: Partial<AgentToolLocation> = {},
): AgentToolLocation {
  return {
    file: `/tools/${id}`,
    source: "managed",
    release: null,
    version: "1.0.0",
    ...extra,
  };
}

function readyState(id: string, version = "1.0.0"): AgentToolState {
  return {
    location: location(id, { version }),
    health: { status: "ready", diagnostic: "ready", version },
    dependency: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
  };
}

function failedState(
  id: string,
  diagnostic: AgentToolHealth["diagnostic"],
  extra: Partial<AgentToolState> = {},
): AgentToolState {
  return {
    location: null,
    health: { status: "failed", diagnostic, version: null },
    dependency: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

interface Setup {
  readonly manager: AgentToolManagerService;
  readonly files: {
    readonly root: string;
    readonly initialize: Mock;
    readonly readEnabled: Mock;
    readonly writeEnabled: Mock;
    readonly current: Mock;
    readonly previous: Mock;
    readonly remove: Mock;
    readonly prune: Mock;
    readonly saveOperation: Mock;
  };
  readonly updates: Record<string, Mock>;
  readonly health: Record<string, Mock>;
}

function setup(
  options: {
    readonly files?: Record<string, unknown>;
    readonly activities?: (id: AgentToolId) => readonly unknown[];
    readonly health?: Record<string, unknown>;
  } = {},
): Setup {
  const files = {
    root: "/pages/tools",
    initialize: vi.fn().mockResolvedValue(undefined),
    readEnabled: vi.fn().mockResolvedValue([]),
    writeEnabled: vi.fn().mockResolvedValue(undefined),
    current: vi.fn().mockResolvedValue(null),
    previous: vi.fn().mockResolvedValue(null),
    remove: vi.fn().mockResolvedValue(undefined),
    prune: vi.fn().mockResolvedValue(undefined),
    saveOperation: vi.fn(),
    ...options.files,
  };
  const updates = {
    restore: vi.fn().mockResolvedValue(undefined),
    search: vi.fn().mockResolvedValue(undefined),
    view: vi.fn().mockReturnValue("release-view"),
  };
  const health = { check: vi.fn(), forget: vi.fn(), ...options.health };
  const manager = new AgentToolManagerService({
    files,
    installer: { install: vi.fn() },
    health,
    updates,
    system: vi.fn().mockResolvedValue(null),
    activities: options.activities,
  } as unknown as ConstructorParameters<typeof AgentToolManagerService>[0]);
  return { manager, files, updates, health };
}

function factsOf(manager: AgentToolManagerService, id: AgentToolId): ToolFacts {
  const facts = (manager.list(ACTOR) as unknown as ToolFacts[]).find(
    (entry) => entry.tool.id === id,
  );
  if (!facts) throw new Error("missing facts");
  return facts;
}

function inventoryAt(index: number): StartupInventory {
  return hooks.inventories[index] as StartupInventory;
}

beforeEach(() => {
  vi.resetAllMocks();
  hooks.hidden.clear();
  hooks.inventories.length = 0;
  hooks.host = null;
  hooks.inspect.mockImplementation(({ id }: { id: string }) =>
    Promise.resolve(readyState(id)),
  );
  hooks.agentToolView.mockImplementation((facts: ToolFacts) => facts);
  hooks.updateView.mockReturnValue("update-view");
  hooks.change.mockResolvedValue(undefined);
  hooks.install.mockResolvedValue(undefined);
  hooks.startup.mockImplementation((inventory: unknown) => {
    hooks.inventories.push(inventory);
    return Promise.resolve();
  });
  hooks.published.mockImplementation(
    (...input: [unknown, unknown, AgentToolLocation]) =>
      Promise.resolve(input[2]),
  );
});

describe("AgentToolManagerService accessors", () => {
  it("exposes the tools directory and the update search", () => {
    const { manager, files, updates } = setup();
    expect(manager.directory).toBe(files.root);
    expect(manager.updateSearch).toBe(updates);
  });

  it("works without an operation persistence hook", () => {
    const { manager } = setup({ files: { saveOperation: undefined } });
    manager.acceptUpdate("codex", null);
    expect(hooks.requireTarget).toHaveBeenCalled();
  });
});

describe("AgentToolManagerService.list", () => {
  it("requires an administrator and lists every tool unchecked", () => {
    const { manager, updates } = setup();
    const views = manager.list(ACTOR) as unknown as ToolFacts[];
    expect(requireAgentAdministrator).toHaveBeenCalledWith(ACTOR);
    expect(views.length).toBeGreaterThan(5);
    const enabled = views.filter((view) => view.enabled).map((v) => v.tool.id);
    expect(enabled).toEqual(["node", "bubblewrap"]);
    expect(updates.view).toHaveBeenCalledWith(views[0].tool, {
      installed: null,
      version: null,
      source: null,
    });
    expect(views[0]).toMatchObject({
      release: "release-view",
      operation: null,
      lastSuccessfulCheck: null,
      connections: [],
      activities: [],
      authentication: [],
    });
  });

  it("reports installed facts of a checked tool", async () => {
    const { manager, updates } = setup();
    await manager.ensureTool("node");
    const facts = factsOf(manager, "node");
    expect(facts.lastSuccessfulCheck).toBe("2026-01-01T00:00:00.000Z");
    expect(updates.view).toHaveBeenCalledWith(facts.tool, {
      installed: true,
      version: "1.0.0",
      source: "managed",
    });
  });

  it("falls back to the health version of a missing tool", async () => {
    const { manager, updates } = setup();
    hooks.inspect.mockResolvedValue(
      failedState("node", "not_installed", {
        health: {
          status: "failed",
          diagnostic: "not_installed",
          version: "9.9.9",
        },
      }),
    );
    await manager.manage(ACTOR, "node", "check");
    const { tool } = factsOf(manager, "node");
    expect(updates.view).toHaveBeenCalledWith(tool, {
      installed: false,
      version: "9.9.9",
      source: null,
    });
  });
});

describe("AgentToolManagerService.start", () => {
  it("restores the kept settings once", async () => {
    const { manager, files, updates } = setup();
    files.readEnabled.mockResolvedValue(["codex"]);
    await manager.start();
    await manager.start();
    expect(files.initialize).toHaveBeenCalledTimes(1);
    expect(updates.restore).toHaveBeenCalledTimes(1);
    expect(factsOf(manager, "codex").enabled).toBe(true);
    expect(factsOf(manager, "codex_acp").enabled).toBe(false);
  });

  it("starts without storage initialization", async () => {
    const { manager, files } = setup({ files: { initialize: undefined } });
    await manager.start();
    expect(files.readEnabled).toHaveBeenCalled();
  });

  it("blocks installation when the settings cannot be read", async () => {
    const { manager, files } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    files.readEnabled.mockRejectedValue(new Error("unreadable"));
    await manager.start();
    expect(warning).toHaveBeenCalled();
    expect(hooks.startup).not.toHaveBeenCalled();
    expect(factsOf(manager, "codex").health).toEqual({
      status: "failed",
      diagnostic: "settings_unavailable",
      version: null,
    });
    await expect(manager.ensureTool("node")).rejects.toMatchObject({
      diagnostic: "settings_unavailable",
    });
    warning.mockRestore();
  });

  it("probes the enabled tools of the active providers", async () => {
    const { manager } = setup();
    await manager.start(["codex_cli"]);
    await manager.whenInventoryReady();
    const inventory = inventoryAt(0);
    expect(inventory.tools.map((tool) => tool.id)).toEqual([
      "node",
      "bubblewrap",
      "codex",
      "codex_acp",
    ]);
    expect(inventory.enabled.has("node")).toBe(true);
  });

  it("also inspects the other tools for the full scope, each only once", async () => {
    const { manager } = setup();
    await manager.start([], "enabled");
    await manager.start([], "enabled");
    await manager.start([], "all");
    await manager.start([], "all");
    await manager.whenInventoryReady();
    expect(hooks.inventories).toHaveLength(2);
    expect(inventoryAt(0).tools.map((tool) => tool.id)).toEqual([
      "node",
      "bubblewrap",
    ]);
    const inspected = inventoryAt(1).tools.map((tool) => tool.id);
    expect(inspected).not.toContain("node");
    expect(inspected).toContain("codex");
  });

  it("makes a tool ready that was enabled after its inspection", async () => {
    const { manager } = setup();
    await manager.start([], "all");
    await manager.start(["codex_cli"], "all");
    await manager.whenInventoryReady();
    const last = inventoryAt(hooks.inventories.length - 1);
    expect(last.tools.map((tool) => tool.id)).toContain("codex");
    expect(last.enabled.has("codex")).toBe(true);
  });

  it("does not launch an inventory after shutdown", async () => {
    const { manager } = setup();
    await manager.shutdown();
    await manager.start();
    expect(hooks.startup).not.toHaveBeenCalled();
  });

  it("resolves the inventory wait without a start", async () => {
    const { manager } = setup();
    await expect(manager.whenInventoryReady()).resolves.toBeUndefined();
  });
});

describe("AgentToolManagerService startup probes", () => {
  it("makes a tool ready", async () => {
    const { manager } = setup();
    await manager.start();
    await inventoryAt(0).ensure("node");
    expect(factsOf(manager, "node").health.status).toBe("ready");
  });

  it("warns about a tool that cannot be made ready", async () => {
    const { manager } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    await manager.start();
    hooks.inspect.mockRejectedValueOnce(new Error("broken"));
    await inventoryAt(0).ensure("node");
    expect(warning).toHaveBeenCalledWith(
      "[pages] Agent tool node is unavailable (installation_failed).",
    );
    warning.mockRestore();
  });

  it("warns with the default reason when no state exists", async () => {
    const { manager } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    await manager.start();
    await manager.shutdown();
    await inventoryAt(0).ensure("node");
    expect(warning).toHaveBeenCalledWith(
      "[pages] Agent tool node is unavailable (dependency_failed).",
    );
    warning.mockRestore();
  });

  it("inspects a tool without installing it", async () => {
    const { manager } = setup();
    await manager.start();
    await inventoryAt(0).inspect("python");
    expect(factsOf(manager, "python").health.status).toBe("ready");
  });

  it("warns about a tool that cannot be inspected", async () => {
    const { manager } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    await manager.start();
    hooks.inspect.mockRejectedValueOnce(new Error("broken"));
    await inventoryAt(0).inspect("python");
    expect(warning).toHaveBeenCalledWith(
      "[pages] Agent tool python could not be inspected (installation_failed).",
    );
    hooks.inspect.mockRejectedValueOnce(
      new AgentToolReadinessError("python", "failed", "not_installed"),
    );
    await inventoryAt(0).inspect("python");
    expect(warning).toHaveBeenLastCalledWith(
      "[pages] Agent tool python could not be inspected (installation_failed).",
    );
    warning.mockRestore();
  });

  it("warns with the default reason when inspection left no state", async () => {
    const { manager } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    await manager.start();
    hooks.inspect.mockRejectedValueOnce(
      new AgentToolReadinessError("python", "failed", "not_installed"),
    );
    hooks.hidden.add("python");
    await inventoryAt(0).inspect("python");
    expect(warning).toHaveBeenCalledWith(
      "[pages] Agent tool python could not be inspected (execution_failed).",
    );
    warning.mockRestore();
  });
});

describe("AgentToolManagerService.setEnabled", () => {
  it("persists an enabled tool and makes it ready", async () => {
    const { manager, files } = setup();
    await manager.setEnabled(ACTOR, "codex", true);
    expect(requireAgentAdministrator).toHaveBeenCalledWith(ACTOR);
    expect(files.writeEnabled).toHaveBeenCalledWith(["codex"]);
    expect(factsOf(manager, "codex").enabled).toBe(true);
    expect(factsOf(manager, "codex").health.status).toBe("ready");
  });

  it("also prepares Chromium with the Playwright MCP", async () => {
    const { manager, files } = setup();
    await manager.setEnabled(ACTOR, "playwright_mcp", true);
    expect(files.writeEnabled).toHaveBeenCalledWith(["playwright_mcp"]);
    expect(factsOf(manager, "chromium").health.status).toBe("ready");
  });

  it("removes a disabled tool without preparing it", async () => {
    const { manager, files } = setup();
    files.readEnabled.mockResolvedValue(["codex", "python"]);
    await manager.setEnabled(ACTOR, "codex", false);
    expect(files.writeEnabled).toHaveBeenCalledWith(["python"]);
    expect(factsOf(manager, "codex").enabled).toBe(false);
    expect(hooks.inspect).not.toHaveBeenCalled();
  });

  it("refuses a change while the settings are unavailable", async () => {
    const { manager, files } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    files.readEnabled.mockRejectedValue(new Error("unreadable"));
    await expect(
      manager.setEnabled(ACTOR, "codex", true),
    ).rejects.toMatchObject({
      tool: "codex",
      diagnostic: "settings_unavailable",
    });
    warning.mockRestore();
  });

  it("keeps later changes working after a failed write", async () => {
    const { manager, files } = setup();
    files.writeEnabled.mockRejectedValueOnce(new Error("disk"));
    await expect(manager.setEnabled(ACTOR, "codex", true)).rejects.toThrow(
      "disk",
    );
    await manager.setEnabled(ACTOR, "python", true);
    expect(factsOf(manager, "codex").enabled).toBe(false);
    expect(factsOf(manager, "python").enabled).toBe(true);
  });
});

function prunedIds(prune: Mock): string[] {
  return (prune.mock.calls as [AgentToolDefinition][]).map(([tool]) => tool.id);
}

describe("AgentToolManagerService.runMaintenance", () => {
  it("prunes tools without activity", async () => {
    const { manager, files } = setup({
      activities: (id) => (id === "codex" ? [{ instanceId: "x" }] : []),
    });
    await manager.runMaintenance();
    const pruned = prunedIds(files.prune);
    expect(pruned).toContain("node");
    expect(pruned).not.toContain("codex");
  });

  it("keeps tools that a supervisor lease pins", async () => {
    const { manager, files } = setup();
    manager.supervisor.reserve("instance", ["python"]);
    await manager.runMaintenance();
    const pruned = prunedIds(files.prune);
    expect(pruned).not.toContain("python");
    expect(pruned).toContain("node");
  });

  it("works without activities hook or prune support", async () => {
    const { manager } = setup({ files: { prune: undefined } });
    await expect(manager.runMaintenance()).resolves.toBeUndefined();
  });

  it("skips a tool whose operation runs", async () => {
    const { manager, files } = setup();
    let releaseNode: () => void = () => undefined;
    let releasePython: () => void = () => undefined;
    files.prune.mockImplementation(async (tool: AgentToolDefinition) => {
      if (tool.id === "node")
        await new Promise<void>((resolve) => {
          releaseNode = resolve;
        });
    });
    hooks.inspect.mockImplementation(({ id }: { id: string }) =>
      id === "python"
        ? new Promise<AgentToolState>((resolve) => {
            releasePython = () => resolve(readyState("python"));
          })
        : Promise.resolve(readyState(id)),
    );
    const maintenance = manager.runMaintenance();
    await vi.waitFor(() => expect(files.prune).toHaveBeenCalled());
    const ensuring = manager.ensureTool("python");
    await vi.waitFor(() => expect(hooks.inspect).toHaveBeenCalled());
    releaseNode();
    await vi.waitFor(() =>
      expect(files.prune.mock.calls.length).toBeGreaterThan(2),
    );
    releasePython();
    await Promise.all([maintenance, ensuring]);
    const pruned = prunedIds(files.prune);
    expect(pruned).not.toContain("python");
  });
});

describe("AgentToolManagerService.shutdown", () => {
  it("aborts the combination work and waits for running operations", async () => {
    const { manager } = setup();
    await manager.start();
    const ensuring = manager.ensureTool("node");
    await manager.shutdown();
    await expect(ensuring).rejects.toBeInstanceOf(AgentToolReadinessError);
    expect(hooks.host?.signal.aborted).toBe(true);
  });
});
