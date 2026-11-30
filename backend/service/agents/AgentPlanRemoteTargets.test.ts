import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import {
  AgentPlanRemoteTargets,
  requireRemoteRunResources,
} from "./AgentPlanRemoteTargets";
import { planExecutionNodes } from "./AgentPlanExecutionTargets";

vi.mock("./AgentPlanExecutionTargets", () => ({
  planExecutionNodes: vi.fn(),
}));

function loose(value: unknown): never {
  return value as never;
}

function workspace(id: string, extra: object = {}): object {
  return {
    id,
    projectId: "p1",
    canOpenConsole: true,
    connectionId: "c1",
    connectionName: "Host",
    revision: 4,
    name: `Name ${id}`,
    path: `/${id}`,
    isUsable: true,
    reason: null,
    ...extra,
  };
}

type Stub = ReturnType<typeof vi.fn>;

interface Built {
  readonly targets: AgentPlanRemoteTargets;
  readonly workspaces: { readonly list: Stub };
  readonly connections: { readonly scope: Stub };
}

function build(options: { local?: object } = {}): Built {
  const workspaces = { list: vi.fn() };
  const connections = { scope: vi.fn() };
  const targets = new AgentPlanRemoteTargets(
    workspaces as never,
    connections as never,
    options.local as never,
  );
  return { targets, workspaces, connections };
}

describe("AgentPlanRemoteTargets", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lists openable workspaces of the project with their connection", async () => {
    const { targets, workspaces, connections } = build();
    workspaces.list.mockResolvedValue([
      workspace("w1"),
      workspace("w2", { projectId: "p2" }),
      workspace("w3", { canOpenConsole: false }),
      workspace("w4", { connectionId: "gone" }),
      workspace("w5", { connectionId: "c2" }),
    ]);
    connections.scope.mockResolvedValue({
      connections: [
        { id: "c1", revision: 2, name: "Host", hostKey: { fingerprint: "fp" } },
        { id: "c2", revision: 3, name: "Plain", hostKey: null },
      ],
    });

    const listed = await targets.list("u", "p1");
    expect(listed.map((target) => target.workspaceId)).toEqual(["w1", "w5"]);
    expect(listed[0]).toMatchObject({ connectionRevision: 2 });
    expect(listed[0]?.hostIdentity).toMatch(/^[0-9a-f]{64}$/);
    expect(listed[1]).not.toHaveProperty("hostIdentity");
  });

  it("adds usable local workspaces of the project when the local runner is configured", async () => {
    const local = {
      choices: vi.fn().mockResolvedValue([
        { id: "l1", name: "Local", projectId: "p1", isUsable: true },
        { id: "l2", name: "Other", projectId: "p2", isUsable: true },
        { id: "l3", name: "Broken", projectId: "p1", isUsable: false },
      ]),
      resolve: vi.fn().mockResolvedValue({ id: "l1", revision: 9, path: "/l" }),
    };
    const { targets, workspaces, connections } = build({ local });
    workspaces.list.mockResolvedValue([]);
    connections.scope.mockResolvedValue({ connections: [] });

    expect(await targets.list("u", "p1")).toEqual([]);
    vi.stubEnv("PAGES_LOCAL_RUNNER_CONFIG", "/config");
    expect(await targets.list("u", "p1")).toEqual([
      {
        kind: "remote",
        connectionId: LOCAL_RUNNER_CONNECTION_ID,
        connectionRevision: 1,
        connectionName: "127.0.0.1",
        workspaceId: "l1",
        workspaceRevision: 9,
        workspaceName: "Local",
        path: "/l",
      },
    ]);
    expect(local.resolve).toHaveBeenCalledTimes(1);
  });

  it("explains workspaces that cannot be used as choices", async () => {
    const { targets, workspaces, connections } = build();
    workspaces.list.mockResolvedValue([
      workspace("ok"),
      workspace("broken", { isUsable: false, reason: "offline" }),
      workspace("denied", { canOpenConsole: false }),
      workspace("unconnected", { connectionId: "gone" }),
    ]);
    connections.scope.mockResolvedValue({ connections: [{ id: "c1" }] });

    const choices = await targets.choices("u");
    expect(choices.map((choice) => [choice.isUsable, choice.reason])).toEqual([
      [true, null],
      [false, "offline"],
      [false, "console_denied"],
      [false, "console_denied"],
    ]);
  });
});

describe("AgentPlanRemoteTargets validate", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function primed(): Built {
    const built = build();
    built.workspaces.list.mockResolvedValue([workspace("w1")]);
    built.connections.scope.mockResolvedValue({
      connections: [{ id: "c1", revision: 1, name: "Host" }],
    });
    return built;
  }

  it("accepts a plan without remote targets", async () => {
    vi.mocked(planExecutionNodes).mockReturnValue([
      { executionTarget: { kind: "local" } },
      {},
    ] as never);
    const { targets, workspaces } = primed();
    await targets.validate(
      "u",
      loose({
        executionTarget: undefined,
        projectId: "p1",
      }),
    );
    expect(workspaces.list).not.toHaveBeenCalled();
  });

  it("accepts visible remote targets and refuses hidden ones", async () => {
    const remote = (
      workspaceId: string,
    ): { executionTarget: { kind: string; workspaceId: string } } => ({
      executionTarget: { kind: "remote", workspaceId },
    });
    vi.mocked(planExecutionNodes).mockReturnValue([remote("w1")] as never);
    const { targets } = primed();
    await expect(
      targets.validate("u", loose({ ...remote("w1"), projectId: "p1" })),
    ).resolves.toBeUndefined();
    await expect(
      targets.validate(
        "u",
        loose({
          ...remote("hidden"),
          projectId: "p1",
        }),
      ),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
    await expect(
      targets.validate("u", remote("w1") as never),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });
});

describe("requireRemoteRunResources", () => {
  const list = vi.fn();

  beforeEach(() => {
    list.mockReset().mockResolvedValue([{ workspaceId: "w1" }]);
  });

  const resources = (ids?: string[]): never =>
    loose({ projectId: "p1", remoteWorkspaceIds: ids });

  it("skips runs without remote grants", async () => {
    await requireRemoteRunResources({ list }, "u", resources());
    await requireRemoteRunResources({ list }, "u", resources([]));
    expect(list).not.toHaveBeenCalled();
  });

  it("requires every granted workspace to remain available", async () => {
    await expect(
      requireRemoteRunResources({ list }, "u", resources(["w1"])),
    ).resolves.toBeUndefined();
    await expect(
      requireRemoteRunResources({ list }, "u", resources(["w1", "w2"])),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });
});
