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

describe("AgentToolManagerService update acceptance", () => {
  it("checks the target and shows the update as running", () => {
    const { manager } = setup();
    manager.acceptUpdate("codex_acp", "codex@1+codex_acp@2");
    const [view, target] = hooks.requireTarget.mock.calls[0] as [
      ToolFacts,
      string,
    ];
    expect(view.tool.id).toBe("codex_acp");
    expect(target).toBe("codex@1+codex_acp@2");
    for (const id of ["codex", "codex_acp"] as const)
      expect(factsOf(manager, id).operation).toMatchObject({
        action: "update",
        state: "running",
        phase: "resolving",
      });
  });

  it("does not start an operation for a refused target", () => {
    const { manager } = setup();
    hooks.requireTarget.mockImplementation(() => {
      throw new AgentToolReadinessError("codex", "failed", "target_changed");
    });
    expect(() => manager.acceptUpdate("codex", null)).toThrow();
    expect(factsOf(manager, "codex").operation).toBeNull();
  });

  it("searches releases after an administrator check", async () => {
    const { manager, updates } = setup();
    await manager.checkUpdates(ACTOR);
    expect(requireAgentAdministrator).toHaveBeenCalledWith(ACTOR);
    expect(updates.search).toHaveBeenCalledWith(hooks.host?.signal);
  });
});

describe("AgentToolManagerService records", () => {
  it("keeps connections for the whole combination", () => {
    const { manager } = setup();
    const views = [{ connectionId: "c1" }] as never;
    manager.recordConnections("codex_acp", views);
    expect(factsOf(manager, "codex").connections).toBe(views);
    expect(factsOf(manager, "codex_acp").connections).toBe(views);
    expect(factsOf(manager, "claude").connections).toEqual([]);
  });

  it("records the phases of a rebinding", () => {
    const { manager } = setup();
    manager.recordRebinding("codex", "running");
    expect(factsOf(manager, "codex_acp").operation).toMatchObject({
      action: "rebind",
      state: "running",
      phase: "rebinding",
    });
    manager.recordRebinding("codex", "succeeded");
    expect(factsOf(manager, "codex").operation).toMatchObject({
      state: "succeeded",
    });
    manager.recordRebinding("claude", "running");
    manager.recordRebinding("claude", "failed");
    expect(factsOf(manager, "claude").operation).toMatchObject({
      state: "failed",
      diagnostic: "execution_failed",
      retryAction: "rebind",
    });
  });

  it("records sign-in results per provider tool", () => {
    const { manager } = setup();
    manager.recordAuthentication("c1", "codex_cli", true);
    manager.recordAuthentication("c2", "claude_code", false);
    expect(factsOf(manager, "codex").authentication).toEqual([
      { connectionId: "c1", isReady: true },
    ]);
    expect(factsOf(manager, "claude").authentication).toEqual([
      { connectionId: "c2", isReady: false },
    ]);
    expect(factsOf(manager, "node").authentication).toEqual([]);
  });

  it("shows activities of leases and processes without duplicates", () => {
    const { manager } = setup({
      activities: (id) =>
        id === "codex"
          ? [
              { instanceId: "p1", processId: 5, sessionId: null },
              { instanceId: "p2", processId: 6, sessionId: null },
            ]
          : [],
    });
    manager.supervisor.reserve("lease", ["codex"]);
    manager.supervisor.identify("lease", { processId: 5 });
    expect(factsOf(manager, "codex").activities).toHaveLength(2);
  });
});

describe("AgentToolManagerService locations", () => {
  it("ignores an unknown binary", async () => {
    const { manager } = setup();
    expect(await manager.locate("missing")).toBeNull();
  });

  it("prefers the cached generation of a binary", async () => {
    const { manager, files } = setup();
    await manager.ensureTool("node");
    expect(await manager.locate("node")).toEqual({
      found: true,
      path: "/tools/node",
    });
    expect(files.current).not.toHaveBeenCalled();
  });

  it("falls back to the storage and reports a missing tool", async () => {
    const { manager, files } = setup();
    files.current.mockResolvedValueOnce(location("python"));
    expect(await manager.locate("python3")).toEqual({
      found: true,
      path: "/tools/python",
    });
    expect(await manager.locate("python3")).toBeNull();
  });

  it("resolves a tool from its cached state or the storage", async () => {
    const { manager, files } = setup();
    files.current.mockResolvedValueOnce(location("python"));
    expect((await manager.resolved("python"))?.file).toBe("/tools/python");
    await manager.ensureTool("node");
    expect((await manager.resolved("node"))?.file).toBe("/tools/node");
  });

  it("reads the retained generation", async () => {
    const { manager, files } = setup();
    files.previous.mockResolvedValue(location("codex"));
    expect((await manager.retained("codex"))?.file).toBe("/tools/codex");
    expect(files.previous).toHaveBeenCalledWith(
      expect.objectContaining({ id: "codex" }),
    );
  });
});

describe("AgentToolManagerService.ensureTool and ensureProvider", () => {
  it("returns the verified location", async () => {
    const { manager } = setup();
    expect((await manager.ensureTool("codex")).file).toBe("/tools/codex");
    expect((await manager.ensureProvider("claude_code")).file).toBe(
      "/tools/claude",
    );
  });

  it("refuses a tool that is still not ready after its installation", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(failedState("python", "not_installed"));
    await expect(manager.ensureTool("python")).rejects.toMatchObject({
      status: "installing",
    });
  });

  it("accepts a tool the installation made ready", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(failedState("python", "not_installed"));
    hooks.install.mockImplementation((tool: AgentToolDefinition) => {
      hooks.host?.states.set(tool.id, readyState(tool.id));
      return Promise.resolve();
    });
    expect((await manager.ensureTool("python")).file).toBe("/tools/python");
  });

  it("refuses a ready state without a location", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue({ ...readyState("node"), location: null });
    await expect(manager.ensureTool("node")).rejects.toBeInstanceOf(
      AgentToolReadinessError,
    );
  });
});

describe("AgentToolManagerService.ensureReady", () => {
  const input = {
    provider: "codex_cli",
    browser: false,
    instanceId: "i1",
  } as const;

  it("resolves the provider tools and pins them to the instance", async () => {
    const { manager } = setup();
    const locations = await manager.ensureReady(input);
    expect([...locations.keys()].sort()).toEqual(
      ["bubblewrap", "codex", "codex_acp", "node"].sort(),
    );
    expect(factsOf(manager, "codex").activities).toHaveLength(1);
  });

  it("leaves out bubblewrap for a native session", async () => {
    const { manager } = setup();
    const locations = await manager.ensureReady({ ...input, isNative: true });
    expect(locations.has("bubblewrap")).toBe(false);
    expect(locations.has("node")).toBe(true);
  });

  it("requires the enabled Playwright MCP for a browser", async () => {
    const { manager } = setup();
    await expect(
      manager.ensureReady({ ...input, browser: true }),
    ).rejects.toMatchObject({
      tool: "playwright_mcp",
      status: "missing_dependency",
      diagnostic: "disabled",
    });
  });

  it("adds Chromium and its dependencies for a browser", async () => {
    const { manager, files } = setup();
    files.readEnabled.mockResolvedValue(["playwright_mcp"]);
    const locations = await manager.ensureReady({ ...input, browser: true });
    expect(locations.has("chromium")).toBe(true);
    expect(locations.has("playwright_mcp")).toBe(true);
  });

  it("releases the lease when a tool cannot be made ready", async () => {
    const { manager } = setup();
    hooks.inspect.mockRejectedValue(new Error("broken"));
    await expect(manager.ensureReady(input)).rejects.toBeInstanceOf(
      AgentToolReadinessError,
    );
    expect(factsOf(manager, "codex").activities).toEqual([]);
  });
});
