import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { requireAgentAdministrator } from "@/backend/service/agents/AgentServiceAccess";

import { AgentToolReadinessError } from "./AgentToolReadinessError";
import { agentToolDefinition } from "./AgentToolRegistry";
import {
  AgentToolUpdateJobs,
  agentToolUpdateView,
  requireUpdateTarget,
} from "./AgentToolUpdateJobs";

import type { AccountAccess } from "@/definition/Authorization";
import type {
  AgentToolId,
  AgentToolOperationView,
  AgentToolUpdateState,
  AgentToolView,
} from "@/definition/AgentTools";
import type { AgentToolLocation } from "./AgentToolContracts";
import type { AgentToolState } from "./AgentToolStates";
import type { AgentToolUpdateSearch } from "./AgentToolUpdateSearch";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/agents/AgentServiceAccess", () => ({
  requireAgentAdministrator: vi.fn(),
}));

const ACTOR = { userId: "admin" } as unknown as AccountAccess;

function location(
  version: string | null,
  source: AgentToolLocation["source"] = "managed",
): AgentToolLocation {
  return { file: "/tool", source, release: null, version };
}

function state(overrides: Partial<AgentToolState> = {}): AgentToolState {
  return {
    location: location("0.169.0"),
    health: { status: "ready", diagnostic: "ready", version: null },
    dependency: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

interface SearchOptions {
  readonly targets?: Partial<Record<AgentToolId, string>>;
  readonly searched?: boolean;
  readonly releaseState?: AgentToolUpdateState;
}

function search(options: SearchOptions = {}): {
  readonly updates: AgentToolUpdateSearch;
  readonly view: ReturnType<typeof vi.fn>;
} {
  const view = vi.fn().mockReturnValue({
    state: options.releaseState ?? "update_available",
  });
  const updates = {
    target: (id: AgentToolId) => {
      const version = options.targets?.[id];
      return version ? { version } : null;
    },
    hasSearched: () => options.searched ?? true,
    view,
  } as unknown as AgentToolUpdateSearch;
  return { updates, view };
}

const NO_OPERATIONS = { get: () => null };
const CODEX = agentToolDefinition("codex");
const BOTH = { codex: "0.170.0", codex_acp: "2.3.0" } as const;

describe("agentToolUpdateView", () => {
  it("reports an unsupported tool without a release source", () => {
    const view = agentToolUpdateView(
      agentToolDefinition("bubblewrap"),
      state({ location: location(null, "system") }),
      search().updates,
      NO_OPERATIONS,
    );
    expect(view).toEqual({
      isSupported: false,
      isExternal: true,
      target: null,
      isNewer: false,
      targetVersions: [],
      blocker: null,
    });
  });

  it("names the target of every tool of the combination", () => {
    const view = agentToolUpdateView(
      CODEX,
      state(),
      search({ targets: BOTH }).updates,
      NO_OPERATIONS,
    );
    expect(view).toMatchObject({
      isSupported: true,
      isExternal: false,
      target: "codex@0.170.0+codex_acp@2.3.0",
      isNewer: true,
      blocker: null,
    });
  });

  it("writes a dash for a missing partner version while a blocker keeps the target empty", () => {
    const view = agentToolUpdateView(
      CODEX,
      state(),
      search({ targets: { codex: "0.170.0" } }).updates,
      NO_OPERATIONS,
    );
    expect(view.targetVersions).toEqual([
      { id: "codex", version: "0.170.0" },
      { id: "codex_acp", version: null },
    ]);
    expect(view.target).toBe("codex@0.170.0+codex_acp@-");
    const blocked = agentToolUpdateView(
      CODEX,
      state(),
      search({ targets: BOTH, searched: false }).updates,
      NO_OPERATIONS,
    );
    expect(blocked.target).toBeNull();
  });
});

describe("agentToolUpdateView blockers", () => {
  it("blocks while an operation of the combination runs", () => {
    const running: AgentToolOperationView = {
      action: "update",
      state: "running",
      phase: "resolving",
      diagnostic: null,
      retryAction: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: null,
    };
    const view = agentToolUpdateView(
      CODEX,
      state(),
      search({ targets: BOTH }).updates,
      { get: (id: AgentToolId) => (id === "codex_acp" ? running : null) },
    );
    expect(view.blocker).toBe("update_running");
  });

  it("blocks until a search ran", () => {
    expect(
      agentToolUpdateView(
        CODEX,
        state(),
        search({ searched: false }).updates,
        NO_OPERATIONS,
      ).blocker,
    ).toBe("update_not_checked");
  });

  it.each([
    ["incompatible", "release_incompatible"],
    ["source_unreachable", "release_unavailable"],
    ["check_failed", "release_unavailable"],
  ] as const)("blocks after a search result of %s", (releaseState, blocker) => {
    expect(
      agentToolUpdateView(
        CODEX,
        state(),
        search({ targets: BOTH, releaseState }).updates,
        NO_OPERATIONS,
      ).blocker,
    ).toBe(blocker);
  });

  it("blocks for an unchecked, missing or unversioned installation", () => {
    const { updates } = search({ targets: BOTH });
    const blockerOf = (current: AgentToolState): unknown =>
      agentToolUpdateView(CODEX, current, updates, NO_OPERATIONS).blocker;
    expect(blockerOf(state({ checkedAt: null }))).toBe("not_checked");
    expect(blockerOf(state({ location: null }))).toBe("not_installed");
    expect(blockerOf(state({ location: location(null) }))).toBe("not_checked");
    expect(blockerOf(state({ location: location("1.0.0-rc.1") }))).toBe(
      "not_checked",
    );
  });

  it("blocks without a target release", () => {
    expect(
      agentToolUpdateView(CODEX, state(), search().updates, NO_OPERATIONS)
        .blocker,
    ).toBe("release_unavailable");
  });

  it("passes the active installation to the release view", () => {
    const { updates, view } = search({ targets: BOTH });
    agentToolUpdateView(
      CODEX,
      state({ location: null, checkedAt: null }),
      updates,
      NO_OPERATIONS,
    );
    agentToolUpdateView(
      CODEX,
      state({
        location: null,
        health: { status: "ready", diagnostic: "ready", version: "3.0.0" },
      }),
      updates,
      NO_OPERATIONS,
    );
    expect(view.mock.calls[0]?.[1]).toEqual({
      installed: null,
      version: null,
      source: null,
    });
    expect(view.mock.calls[1]?.[1]).toEqual({
      installed: false,
      version: "3.0.0",
      source: null,
    });
  });
});

function newer(
  current: AgentToolState,
  targets: SearchOptions["targets"] = BOTH,
): boolean {
  return agentToolUpdateView(
    CODEX,
    current,
    search({ targets }).updates,
    NO_OPERATIONS,
  ).isNewer;
}

describe("agentToolUpdateView isNewer", () => {
  it("compares the target with the version the installation reports", () => {
    expect(newer(state())).toBe(true);
    expect(newer(state({ location: location("0.170.0") }))).toBe(false);
    expect(
      newer(
        state({
          location: location(null),
          health: { status: "ready", diagnostic: "ready", version: "0.1.0" },
        }),
      ),
    ).toBe(true);
  });

  it("is false without a check, location, target or readable versions", () => {
    expect(newer(state({ checkedAt: null }))).toBe(false);
    expect(newer(state({ location: null }))).toBe(false);
    expect(newer(state(), { codex_acp: "2.3.0" })).toBe(false);
    expect(newer(state({ location: location(null) }))).toBe(false);
    expect(newer(state({ location: location("x") }))).toBe(false);
    expect(newer(state(), { codex: "beta" })).toBe(false);
  });
});

function viewOf(
  overrides: {
    isSupported?: boolean;
    blocker?: AgentToolView["update"]["blocker"];
    target?: string | null;
  } = {},
): AgentToolView {
  return {
    id: "codex",
    update: {
      isSupported: overrides.isSupported ?? true,
      isExternal: false,
      target: overrides.target === undefined ? "t" : overrides.target,
      isNewer: false,
      targetVersions: [],
      blocker: overrides.blocker ?? null,
    },
  } as unknown as AgentToolView;
}

describe("requireUpdateTarget", () => {
  it("refuses an unsupported tool, a blocker and a changed target", () => {
    expect(() => {
      requireUpdateTarget(viewOf({ isSupported: false }), "t");
    }).toThrow(AgentToolReadinessError);
    expect(() => {
      requireUpdateTarget(viewOf({ blocker: "not_installed" }), "t");
    }).toThrow(
      expect.objectContaining({
        status: "failed",
        diagnostic: "not_installed",
      }),
    );
    expect(() => {
      requireUpdateTarget(viewOf(), "other");
    }).toThrow(expect.objectContaining({ diagnostic: "target_changed" }));
  });

  it("accepts the target the page showed", () => {
    expect(() => {
      requireUpdateTarget(viewOf(), "t");
    }).not.toThrow();
  });
});

describe("AgentToolUpdateJobs", () => {
  function build(manage = vi.fn().mockResolvedValue(undefined)): {
    readonly jobs: AgentToolUpdateJobs;
    readonly start: ReturnType<typeof vi.fn>;
    readonly acceptUpdate: ReturnType<typeof vi.fn>;
    readonly manage: ReturnType<typeof vi.fn>;
  } {
    const start = vi.fn().mockResolvedValue(undefined);
    const acceptUpdate = vi.fn();
    const jobs = new AgentToolUpdateJobs({
      manager: { start, acceptUpdate },
      rebind: { manage },
    });
    return { jobs, start, acceptUpdate, manage };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("checks the administrator, accepts the target and updates in the background", async () => {
    const { jobs, start, acceptUpdate, manage } = build();
    await jobs.start(ACTOR, "codex", "target");
    expect(requireAgentAdministrator).toHaveBeenCalledWith(ACTOR);
    expect(start).toHaveBeenCalledOnce();
    expect(acceptUpdate).toHaveBeenCalledWith("codex", "target");
    await jobs.shutdown();
    expect(manage).toHaveBeenCalledWith(ACTOR, "codex", "update");
  });

  it("refuses a second update of the same combination while one runs", async () => {
    let finish: () => void = () => undefined;
    const manage = vi.fn().mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const { jobs } = build(manage);
    await jobs.start(ACTOR, "codex", null);
    await expect(jobs.start(ACTOR, "codex_acp", null)).rejects.toMatchObject({
      status: "updating",
      diagnostic: "update_running",
    });
    finish();
    await jobs.shutdown();
    await jobs.start(ACTOR, "codex", null);
    await jobs.shutdown();
    expect(manage).toHaveBeenCalledTimes(2);
  });

  it("keeps a readiness failure silent and logs any other", async () => {
    const refusal = new AgentToolReadinessError(
      "codex",
      "failed",
      "not_installed",
    );
    const quiet = build(vi.fn().mockRejectedValue(refusal));
    await quiet.jobs.start(ACTOR, "codex", null);
    await quiet.jobs.shutdown();
    expect(logCaughtError).not.toHaveBeenCalled();
    const error = new Error("boom");
    const loud = build(vi.fn().mockRejectedValue(error));
    await loud.jobs.start(ACTOR, "codex", null);
    await loud.jobs.shutdown();
    expect(logCaughtError).toHaveBeenCalledWith("AgentToolUpdateJobs", error);
  });
});
