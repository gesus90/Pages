import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { requireAgentAdministrator } from "@/backend/service/agents/AgentServiceAccess";

import { AgentToolManagerService } from "./AgentToolManagerService";
import { AgentToolReadinessError } from "./AgentToolReadinessError";
import { agentToolDefinition } from "./AgentToolRegistry";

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

function installedVersions(): readonly (readonly [string, string])[] {
  return (
    hooks.install.mock.calls as [AgentToolDefinition, string | null][]
  ).map(([tool, version]) => [tool.id, String(version)] as const);
}

describe("AgentToolManagerService.manage dispatch", () => {
  it("requires an administrator and forgets kept probe results", async () => {
    const { manager, health } = setup();
    await manager.manage(ACTOR, "bubblewrap", "check");
    expect(requireAgentAdministrator).toHaveBeenCalledWith(ACTOR);
    expect(health.forget).toHaveBeenCalledWith("bubblewrap");
  });

  it("works with a health check that keeps nothing", async () => {
    const { manager } = setup({ health: { forget: undefined } });
    await expect(
      manager.manage(ACTOR, "bubblewrap", "check"),
    ).resolves.toBeUndefined();
  });

  it("refuses the rebind action", async () => {
    const { manager } = setup();
    await expect(
      manager.manage(ACTOR, "codex", "rebind"),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it.each(["install", "update", "rollback"] as const)(
    "hands %s of a tool with a release source to the combination",
    async (action) => {
      const { manager } = setup();
      await manager.manage(ACTOR, "codex", action);
      expect(hooks.change).toHaveBeenCalledWith("codex", action);
    },
  );

  it.each(["check", "test"] as const)(
    "inspects a tool with a release source for %s",
    async (action) => {
      const { manager } = setup();
      await manager.manage(ACTOR, "codex", action);
      expect(hooks.change).not.toHaveBeenCalled();
      expect(hooks.inspect).toHaveBeenCalledWith(
        expect.objectContaining({ id: "codex" }),
      );
      expect(factsOf(manager, "node").health.status).toBe("ready");
    },
  );
});

describe("AgentToolManagerService.manage remove and rollback", () => {
  it("removes an idle tool", async () => {
    const { manager, files } = setup();
    await manager.manage(ACTOR, "codex", "remove");
    expect(files.remove).toHaveBeenCalledWith(
      expect.objectContaining({ id: "codex" }),
    );
    expect(factsOf(manager, "codex").health).toEqual({
      status: "missing_dependency",
      diagnostic: "removed",
      version: null,
    });
  });

  it("refuses removal while a lease or a process uses the tool", async () => {
    const { manager, files } = setup({
      activities: (id) => (id === "codex_acp" ? [{ processId: 7 }] : []),
    });
    manager.supervisor.reserve("lease", ["codex"]);
    const refusal = { tool: "codex", diagnostic: "active_sessions" };
    await expect(
      manager.manage(ACTOR, "codex", "remove"),
    ).rejects.toMatchObject(refusal);
    manager.supervisor.release("lease");
    await expect(
      manager.manage(ACTOR, "codex_acp", "remove"),
    ).rejects.toMatchObject({ diagnostic: "active_sessions" });
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("rolls back a tool without a release source", async () => {
    const { manager, files } = setup();
    hooks.rollback.mockResolvedValue(readyState("bubblewrap", "0.9.0"));
    await manager.manage(ACTOR, "bubblewrap", "rollback");
    const [input] = hooks.rollback.mock.calls[0] as [{ id: string }];
    expect(input).toMatchObject({ id: "bubblewrap", files });
    expect(factsOf(manager, "bubblewrap").health.version).toBe("0.9.0");
  });
});

describe("AgentToolManagerService.manage install paths", () => {
  it("makes a tool ready on install", async () => {
    const { manager } = setup();
    await manager.manage(ACTOR, "playwright_mcp", "install");
    expect(hooks.install).not.toHaveBeenCalled();
    expect(factsOf(manager, "playwright_mcp").health.status).toBe("ready");
  });

  it("installs a missing tool with the reviewed version", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(
      failedState("playwright_mcp", "not_installed"),
    );
    hooks.inspect.mockResolvedValueOnce(readyState("node"));
    await manager.manage(ACTOR, "playwright_mcp", "install");
    expect(installedVersions()).toEqual([["playwright_mcp", "0.0.83"]]);
    expect(factsOf(manager, "playwright_mcp").health).toMatchObject({
      status: "installing",
    });
  });

  it("repairs a managed generation with its own supported version", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(readyState("playwright_mcp", "0.0.83"));
    await manager.manage(ACTOR, "playwright_mcp", "repair");
    expect(installedVersions()).toEqual([["playwright_mcp", "0.0.83"]]);
    expect(factsOf(manager, "playwright_mcp").health.status).toBe("repairing");
  });

  it("repairs with the reviewed version when the kept one is not supported", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(readyState("playwright_mcp", "0.0.1"));
    await manager.manage(ACTOR, "playwright_mcp", "repair");
    expect(installedVersions()).toEqual([["playwright_mcp", "0.0.83"]]);
  });

  it("repairs an external tool with the reviewed version", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue({
      ...readyState("playwright_mcp", "0.0.83"),
      location: location("playwright_mcp", {
        source: "system",
        version: "0.0.83",
      }),
    });
    await manager.manage(ACTOR, "playwright_mcp", "repair");
    expect(installedVersions()).toEqual([["playwright_mcp", "0.0.83"]]);
  });
});

describe("AgentToolManagerService.manage updates and refusals", () => {
  it("skips an update when the reviewed version already runs", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(readyState("playwright_mcp", "0.0.83"));
    await manager.manage(ACTOR, "playwright_mcp", "update");
    expect(hooks.install).not.toHaveBeenCalled();
  });

  it.each([
    ["an older version", readyState("playwright_mcp", "0.0.1")],
    ["a failing tool", failedState("playwright_mcp", "execution_failed")],
  ])("updates a tool with %s", async (label, state) => {
    const { manager } = setup();
    hooks.inspect.mockImplementation(({ id }: { id: string }) =>
      Promise.resolve(id === "playwright_mcp" ? state : readyState(id)),
    );
    await manager.manage(ACTOR, "playwright_mcp", "update");
    expect(hooks.install).toHaveBeenCalledTimes(1);
  });

  it("cannot repair a tool Pages does not provision", async () => {
    const { manager } = setup();
    await expect(
      manager.manage(ACTOR, "bubblewrap", "repair"),
    ).rejects.toMatchObject({
      tool: "bubblewrap",
      status: "unsupported",
      diagnostic: "not_installed",
    });
  });

  it("refuses an installation after shutdown", async () => {
    const { manager } = setup();
    await manager.manage(ACTOR, "playwright_mcp", "check");
    await manager.shutdown();
    await expect(
      manager.manage(ACTOR, "playwright_mcp", "repair"),
    ).rejects.toBeInstanceOf(AgentToolReadinessError);
    expect(hooks.install).not.toHaveBeenCalled();
  });

  it("refuses an installation that a shutdown overtook", async () => {
    const { manager } = setup();
    let release: () => void = () => undefined;
    hooks.inspect.mockImplementation(
      () =>
        new Promise<AgentToolState>((resolve) => {
          release = () => resolve(failedState("python", "not_installed"));
        }),
    );
    const ensuring = manager.ensureTool("python");
    await vi.waitFor(() => expect(hooks.inspect).toHaveBeenCalled());
    const shutdown = manager.shutdown();
    release();
    await expect(ensuring).rejects.toBeInstanceOf(AgentToolReadinessError);
    await shutdown;
    expect(hooks.install).not.toHaveBeenCalled();
  });

  it("refuses an installation while the settings are unavailable", async () => {
    const { manager, files } = setup();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    files.readEnabled.mockRejectedValue(new Error("unreadable"));
    await expect(
      manager.manage(ACTOR, "playwright_mcp", "repair"),
    ).rejects.toMatchObject({ diagnostic: "settings_unavailable" });
    warning.mockRestore();
  });
});

describe("AgentToolManagerService install failures", () => {
  async function failRepair(error: unknown): Promise<ToolFacts> {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(readyState("playwright_mcp", "0.0.83"));
    hooks.install.mockRejectedValue(error);
    await expect(
      manager.manage(ACTOR, "playwright_mcp", "repair"),
    ).rejects.toBeInstanceOf(AgentToolReadinessError);
    return factsOf(manager, "playwright_mcp");
  }

  it("keeps the diagnostic of a readiness error", async () => {
    const facts = await failRepair(
      new AgentToolReadinessError(
        "playwright_mcp",
        "failed",
        "integrity_failed",
      ),
    );
    expect(facts.health).toEqual({
      status: "failed",
      diagnostic: "integrity_failed",
      version: "0.0.83",
    });
    expect(facts.location?.file).toBe("/tools/playwright_mcp");
  });

  it("maps an unexpected error to a fixed diagnostic", async () => {
    expect((await failRepair(new Error("boom"))).health.diagnostic).toBe(
      "installation_failed",
    );
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    expect((await failRepair(denied)).health.diagnostic).toBe(
      "permission_denied",
    );
  });
});

describe("AgentToolManagerService readiness", () => {
  it("installs a missing managed tool as a repair and others as installation", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(
      failedState("node", "execution_failed", {
        location: location("node", { version: "24.1.0" }),
      }),
    );
    await manager.ensureTool("node").catch(() => undefined);
    hooks.inspect.mockResolvedValue(failedState("node", "not_installed"));
    await manager.ensureTool("node").catch(() => undefined);
    hooks.hidden.add("node");
    await manager.ensureTool("node").catch(() => undefined);
    expect(installedVersions()).toEqual([
      ["node", "24.1.0"],
      ["node", "null"],
      ["node", "null"],
    ]);
  });

  it.each(["permission_denied", "active_sessions"] as const)(
    "does not install after %s",
    async (diagnostic) => {
      const { manager } = setup();
      hooks.inspect.mockResolvedValue(failedState("node", diagnostic));
      await expect(manager.ensureTool("node")).rejects.toMatchObject({
        diagnostic,
      });
      expect(hooks.install).not.toHaveBeenCalled();
    },
  );

  it("does not install a tool Pages does not provision", async () => {
    const { manager } = setup();
    hooks.inspect.mockResolvedValue(failedState("bubblewrap", "not_installed"));
    await expect(manager.ensureTool("bubblewrap")).rejects.toMatchObject({
      status: "failed",
      diagnostic: "not_installed",
    });
    expect(hooks.install).not.toHaveBeenCalled();
  });

  it("marks a tool whose dependency fails", async () => {
    const { manager } = setup();
    await manager.ensureTool("playwright_mcp");
    hooks.inspect.mockImplementation(({ id }: { id: string }) =>
      id === "node"
        ? Promise.reject(new Error("node broke"))
        : Promise.resolve(readyState(id)),
    );
    await expect(manager.ensureTool("playwright_mcp")).rejects.toBeInstanceOf(
      AgentToolReadinessError,
    );
    const facts = factsOf(manager, "playwright_mcp");
    expect(facts.health.diagnostic).toBe("dependency_failed");
    expect(facts.dependency).toBe("node");
    expect(facts.location?.file).toBe("/tools/playwright_mcp");
  });

  it("marks a never checked tool whose dependency fails", async () => {
    const { manager } = setup();
    hooks.inspect.mockRejectedValue(new Error("node broke"));
    await expect(manager.ensureTool("chromium")).rejects.toBeInstanceOf(
      AgentToolReadinessError,
    );
    expect(factsOf(manager, "chromium").location).toBeNull();
  });
});

describe("AgentToolManagerService combination host", () => {
  it("lends the manager's own steps to the combination", async () => {
    const { manager, files } = setup();
    await manager.start();
    const host = hooks.host;
    if (!host) throw new Error("host missing");
    await host.inspect("node");
    expect(factsOf(manager, "node").health.status).toBe("ready");
    await host.ready("python");
    expect(factsOf(manager, "python").health.status).toBe("ready");
    await host.dependenciesReady(agentToolDefinition("playwright_mcp"));
    const ran: string[] = [];
    await host.exclusive(
      "node",
      () => Promise.resolve(void ran.push("a")),
      true,
    );
    await host.exclusive(
      "node",
      () => Promise.resolve(void ran.push("b")),
      false,
    );
    expect(ran).toEqual(["a", "b"]);
    const tool = factsOf(manager, "node").tool;
    const found = location("node");
    await host.published(tool, found);
    expect(hooks.published).toHaveBeenCalledWith(files, tool, found);
  });

  it("keeps the persistence hook of the storage", async () => {
    const { manager, files } = setup();
    manager.acceptUpdate("codex", "target");
    expect(files.saveOperation).toHaveBeenCalledWith(
      "codex",
      expect.objectContaining({ action: "update", state: "running" }),
    );
  });
});
