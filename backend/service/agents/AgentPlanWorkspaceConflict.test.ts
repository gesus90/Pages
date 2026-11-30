import { describe, expect, it, vi } from "vitest";

import {
  localWorkspaceEntry,
  remoteWorkspaceEntry,
  reservedWorkspaceConflict,
  workspaceConflict,
} from "./AgentPlanWorkspaceConflict";

vi.mock("./AgentPlanRemoteWorkspaceKey", () => ({
  remoteWorkspaceKeys: (target: { keys?: string[] }) => target.keys ?? [],
}));
vi.mock("./AgentPlanSnapshot", () => ({
  planStepDirectory: (step: { directory?: object }) => step.directory ?? null,
}));

function loose(value: unknown): never {
  return value as never;
}

const remoteTarget = {
  workspaceId: "remote-ws",
  path: "/remote",
  connectionId: "connection-1",
  connectionName: "Host",
  workspaceName: "Remote",
};

function remoteOf(node: object, target: object = remoteTarget): never {
  return loose({ step: node, target });
}

describe("localWorkspaceEntry", () => {
  it("describes a local target", () => {
    expect(
      localWorkspaceEntry(loose({ id: "w", path: "/p" }), "s", "Step"),
    ).toEqual({
      id: "s",
      name: "Step",
      target: {
        kind: "local",
        workspaceId: "w",
        path: "/p",
        connectionName: null,
        workspaceName: null,
      },
    });
  });
});

describe("remoteWorkspaceEntry", () => {
  it("names a script by its name", () => {
    expect(
      remoteWorkspaceEntry(remoteOf({ id: "s", type: "script", name: "Run" })),
    ).toMatchObject({ id: "s", name: "Run" });
  });

  it("names an agent by its configuration or its agent", () => {
    const configured = { id: "a", type: "agent", configuration: { name: "C" } };
    expect(remoteWorkspaceEntry(remoteOf(configured)).name).toBe("C");
    const bare = { id: "a", type: "agent", agentId: "agent-9" };
    const entry = remoteWorkspaceEntry(remoteOf(bare));
    expect(entry.name).toBe("agent-9");
    expect(entry.target).toMatchObject({
      kind: "remote",
      workspaceId: "remote-ws",
      connectionName: "Host",
    });
  });
});

describe("workspaceConflict", () => {
  it("deduplicates nodes and targets", () => {
    const target = {
      kind: "local" as const,
      workspaceId: "w",
      path: "/p",
      connectionName: null,
      workspaceName: null,
    };
    const conflict = workspaceConflict("reserved", [
      { id: "a", name: "A", target },
      { id: "a", name: "A again", target },
      {
        id: "b",
        name: "B",
        target: { ...target, connectionName: "Host", workspaceName: "W" },
      },
    ]);
    expect(conflict.kind).toBe("reserved");
    expect(conflict.nodes).toEqual([
      { id: "a", name: "A again" },
      { id: "b", name: "B" },
    ]);
    expect(conflict.targets).toHaveLength(2);
    expect(conflict.targets[1]).toMatchObject({
      connectionName: "Host",
      workspaceName: "W",
    });
  });
});

describe("reservedWorkspaceConflict", () => {
  const workspace = { id: "ws", path: "/ws" };

  it("collects local scripts, ACP steps and remote steps of the workspace", () => {
    const snapshot = loose({
      scripts: [
        { workspace, step: { id: "s1", name: "Script" } },
        {
          workspace: { id: "other", path: "/o" },
          step: { id: "s2", name: "X" },
        },
      ],
      steps: [
        {
          provider: "claude_code",
          directory: workspace,
          step: { id: "a1" },
          name: "Agent",
        },
        {
          provider: "claude_code",
          directory: { id: "other", path: "/o" },
          step: { id: "a2" },
          name: "Other",
        },
        { provider: "api_only", directory: workspace, step: { id: "a3" } },
        { provider: "claude_code", step: { id: "a4" } },
      ],
      remoteSteps: [
        remoteOf(
          { id: "r1", type: "script", name: "Direct" },
          {
            ...remoteTarget,
            workspaceId: "ws",
          },
        ),
        remoteOf({ id: "r2", type: "script", name: "Skipped" }),
      ],
    });
    const conflict = reservedWorkspaceConflict(snapshot, "ws");
    expect(conflict.nodes.map((node) => node.id)).toEqual(["s1", "a1", "r1"]);
  });

  it("matches a remote step through its reservation keys", () => {
    const conflict = reservedWorkspaceConflict(
      loose({
        steps: [],
        remoteSteps: [
          remoteOf(
            { id: "r", type: "script", name: "R" },
            { ...remoteTarget, keys: ["reserved"] },
          ),
        ],
      }),
      "reserved",
    );
    expect(conflict.nodes.map((node) => node.id)).toEqual(["r"]);
  });

  it("reports no conflict for a snapshot without scripts and remote steps", () => {
    expect(reservedWorkspaceConflict(loose({ steps: [] }), "ws").nodes).toEqual(
      [],
    );
  });
});
