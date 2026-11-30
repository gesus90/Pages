import { describe, expect, it } from "vitest";

import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import { remoteWorkspaceKeys } from "./AgentPlanRemoteWorkspaceKey";

import type { AgentPlanRemoteTarget } from "@/definition/AgentPlanExecution";

function target(
  overrides: Partial<AgentPlanRemoteTarget>,
): AgentPlanRemoteTarget {
  return {
    kind: "remote",
    connectionId: "connection-1",
    connectionRevision: 1,
    connectionName: "Connection",
    workspaceId: "workspace-1",
    workspaceRevision: 1,
    workspaceName: "Workspace",
    path: "/work",
    ...overrides,
  };
}

describe("remoteWorkspaceKeys", () => {
  it("uses the workspace id for the local runner", () => {
    expect(
      remoteWorkspaceKeys(target({ connectionId: LOCAL_RUNNER_CONNECTION_ID })),
    ).toEqual(["workspace-1"]);
  });

  it("derives one key from the connection without a host identity", () => {
    const keys = remoteWorkspaceKeys(target({}));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^remote-workspace:[0-9a-f]{64}$/u);
  });

  it("adds a distinct key for the host identity", () => {
    const keys = remoteWorkspaceKeys(target({ hostIdentity: "a".repeat(64) }));
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });
});
