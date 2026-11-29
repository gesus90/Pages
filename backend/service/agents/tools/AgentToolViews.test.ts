import { describe, expect, it } from "vitest";

import { AgentAccessDeniedError } from "@/backend/error/AgentErrors";

import { agentToolDefinition } from "./AgentToolRegistry";
import {
  agentToolFailureDiagnostic,
  agentToolView,
  mergeAgentToolActivities,
} from "./AgentToolViews";

import type {
  AgentToolActivity,
  AgentToolId,
  AgentToolReleaseView,
  AgentToolUpdateView,
} from "@/definition/AgentTools";
import type { AgentToolViewFacts } from "./AgentToolViews";

const RELEASE: AgentToolReleaseView = {
  state: "current",
  latestVersion: null,
  targetVersion: null,
  source: null,
  checkedAt: null,
};

const UPDATE: AgentToolUpdateView = {
  isSupported: false,
  isExternal: false,
  target: null,
  isNewer: false,
  targetVersions: [],
  blocker: null,
};

function facts(
  id: AgentToolId,
  overrides: Partial<AgentToolViewFacts> = {},
): AgentToolViewFacts {
  return {
    tool: agentToolDefinition(id),
    enabled: true,
    location: null,
    health: { status: "ready", diagnostic: "ready", version: "1.2.3" },
    dependency: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
    lastSuccessfulCheck: null,
    release: RELEASE,
    update: UPDATE,
    operation: null,
    connections: [],
    activities: [],
    authentication: [],
    ...overrides,
  };
}

describe("agentToolView", () => {
  it("shows a ready CLI with its adapter and location facts", () => {
    const view = agentToolView(
      facts("codex", {
        location: {
          file: "/codex",
          source: "managed",
          release: "r",
          version: "0.169.0",
          previousRelease: "p",
          terminalEntry: { path: "/bin/codex", isCurrent: true },
        },
        authentication: [{ connectionId: "c", isReady: true }],
        release: {
          ...RELEASE,
          state: "update_available",
          targetVersion: "9.9.9",
        },
      }),
    );
    expect(view).toMatchObject({
      id: "codex",
      status: "ready",
      diagnostic: "ready",
      installed: true,
      installedVersion: "1.2.3",
      activeVersion: "0.169.0",
      supportedVersions: ["≥ 0.160.0"],
      approvedVersion: "9.9.9",
      updateAvailable: true,
      pairedTool: "codex_acp",
      hasIntegratedAdapter: false,
      source: "managed",
      executable: "/codex",
      rollbackRelease: "p",
    });
  });

  it("requires a login when every connection lost its sign-in", () => {
    const view = agentToolView(
      facts("codex", {
        authentication: [{ connectionId: "c", isReady: false }],
      }),
    );
    expect(view.status).toBe("authentication_required");
    expect(view.diagnostic).toBe("authentication_required");
  });

  it("keeps the health of a tool that is not ready or has no connections", () => {
    const failed = agentToolView(
      facts("codex", {
        health: {
          status: "failed",
          diagnostic: "installation_failed",
          version: null,
        },
        authentication: [{ connectionId: "c", isReady: false }],
      }),
    );
    expect(failed.status).toBe("failed");
    const some = agentToolView(
      facts("codex", {
        authentication: [
          { connectionId: "a", isReady: false },
          { connectionId: "b", isReady: true },
        ],
      }),
    );
    expect(some.status).toBe("ready");
  });
});

describe("agentToolView facts", () => {
  it("shows an unchecked tool without a location", () => {
    const view = agentToolView(facts("node", { checkedAt: null }));
    expect(view).toMatchObject({
      installed: null,
      source: null,
      executable: null,
      rollbackRelease: null,
      terminalEntry: null,
      pairedTool: null,
      supportedVersions: ["≥ 24.0.0"],
      activeVersion: "1.2.3",
      approvedVersion: null,
    });
  });

  it("marks a tool that was checked but not found as not installed", () => {
    expect(agentToolView(facts("node")).installed).toBe(false);
  });

  it("lists the approved version of a tool without a minimum", () => {
    const view = agentToolView(
      facts("playwright_mcp", {
        release: { ...RELEASE, state: "update_available" },
      }),
    );
    expect(view.supportedVersions).toEqual(["0.0.83"]);
    expect(view.approvedVersion).toBe("0.0.83");
    expect(view.updateAvailable).toBe(true);
  });

  it("lists no supported version for a tool without any", () => {
    const view = agentToolView(facts("bubblewrap"));
    expect(view.supportedVersions).toEqual([]);
    expect(view.updateAvailable).toBe(false);
  });
});

describe("agentToolView versions", () => {
  it("reports the browser runtime version and the approved revision", () => {
    const browser = agentToolView(
      facts("chromium", {
        health: {
          status: "ready",
          diagnostic: "ready",
          version: "x",
          runtimeVersion: "130.0",
        },
      }),
    );
    expect(browser.installedVersion).toBe("130.0");
    expect(browser.activeVersion).toBe(agentToolDefinition("chromium").version);
    const bare = agentToolView(facts("chromium"));
    expect(bare.installedVersion).toBeNull();
  });

  it("links an adapter to its CLI and flags an integrated adapter", () => {
    expect(agentToolView(facts("claude_acp")).pairedTool).toBe("claude");
    expect(agentToolView(facts("opencode")).hasIntegratedAdapter).toBe(true);
  });

  it("falls back to the health version without a location", () => {
    expect(agentToolView(facts("claude")).activeVersion).toBe("1.2.3");
    const unversioned = agentToolView(
      facts("claude", {
        location: {
          file: "/c",
          source: "system",
          release: null,
          version: null,
        },
      }),
    );
    expect(unversioned.activeVersion).toBe("1.2.3");
  });
});

describe("mergeAgentToolActivities", () => {
  it("drops live processes that a lease already pins", () => {
    const pinned = [{ processId: 1 }] as unknown as AgentToolActivity[];
    const live = [
      { processId: 1 },
      { processId: 2 },
    ] as unknown as AgentToolActivity[];
    expect(mergeAgentToolActivities(pinned, live)).toEqual([
      { processId: 1 },
      { processId: 2 },
    ]);
  });
});

describe("agentToolFailureDiagnostic", () => {
  it("maps access and permission errors to a permission diagnostic", () => {
    expect(agentToolFailureDiagnostic(new AgentAccessDeniedError())).toBe(
      "permission_denied",
    );
    for (const code of ["EACCES", "EPERM"])
      expect(
        agentToolFailureDiagnostic(Object.assign(new Error("x"), { code })),
      ).toBe("permission_denied");
  });

  it("maps everything else to an installation failure", () => {
    expect(
      agentToolFailureDiagnostic(Object.assign(new Error("x"), { code: "E1" })),
    ).toBe("installation_failed");
    expect(agentToolFailureDiagnostic(new Error("x"))).toBe(
      "installation_failed",
    );
    expect(agentToolFailureDiagnostic("text")).toBe("installation_failed");
  });
});
