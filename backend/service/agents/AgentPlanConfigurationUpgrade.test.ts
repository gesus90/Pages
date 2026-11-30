import { beforeEach, describe, expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";
import { AgentError } from "@/backend/error/AgentErrors";

import { upgradePlanConfigurations } from "./AgentPlanConfigurationUpgrade";

import type { Mock } from "vitest";
import type {
  AgentPlan,
  AgentPlanNode,
  AgentPlanStep,
} from "@/definition/AgentPlan";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanScript } from "@/definition/AgentPlanScript";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentProfile } from "@/definition/AgentProfile";
import type { AgentProviderId } from "@/definition/AgentConnection";

const logEvent = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logEvent }));

beforeEach(() => {
  logEvent.mockClear();
});

const profile: AgentProfile = {
  id: "profile",
  name: "Profile",
  connectionId: "connection",
  model: "model",
  reasoningEffort: null,
  isActive: true,
  purposes: ["agent"],
  targets: [{ kind: "system", targetId: "function" }],
};

function agent(
  id: string,
  overrides: Partial<AgentPlanStep> = {},
): AgentPlanStep {
  return {
    id,
    type: "agent",
    agentId: "profile",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    x: 0,
    y: 0,
    ...overrides,
  };
}

function script(id: string): AgentPlanScript {
  return {
    id,
    type: "script",
    name: id,
    interpreterProfileId: "interpreter",
    content: "",
    inputs: [],
    outputs: [],
    timeoutSeconds: 1,
    bindings: {},
    x: 0,
    y: 0,
  };
}

function group(
  steps: readonly AgentPlanStep[],
  loops?: readonly AgentPlanLoop[],
): AgentPlanGroup {
  return {
    id: "group",
    type: "group",
    name: "Group",
    steps,
    ...(loops ? { loops } : {}),
    parameters: [],
    bindings: {},
    x: 0,
    y: 0,
  };
}

function loop(steps: AgentPlanLoop["steps"]): AgentPlanLoop {
  return {
    id: "loop",
    type: "loop",
    name: "Loop",
    steps,
    edges: [],
    runs: 1,
    runsSource: "value",
    bindings: {},
    countMode: "max",
    sessionPolicy: "fresh",
    condition: null,
    x: 0,
    y: 0,
  };
}

function pinned(
  overrides: Partial<AgentPlanConfiguration> = {},
): AgentPlanConfiguration {
  const { markdown, parameters, directoryParameter, run } =
    emptyAgentConfiguration();
  return {
    name: "Profile",
    revision: 1,
    modelProfileId: "profile",
    model: "model",
    provider: "codex_cli",
    reasoningEffort: null,
    template: { markdown, parameters, directoryParameter, run },
    ...overrides,
  };
}

function plan(nodes: readonly AgentPlanNode[]): AgentPlan {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "owner",
    projectId: "project",
    revision: 1,
    nodes,
  };
}

function connectionRecord(provider: AgentProviderId): AgentConnectionRecord {
  return {
    isActive: true,
    id: "connection",
    name: "Connection",
    provider,
    hasApiKey: false,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

type SaveMock = Mock<(plan: AgentPlan, isNew: boolean) => Promise<void>>;

async function upgrade(
  plans: readonly AgentPlan[],
  profiles: readonly AgentProfile[],
  provider: AgentProviderId | null = "codex_cli",
  save: (plan: AgentPlan, isNew: boolean) => Promise<void> = async () => {},
): Promise<SaveMock> {
  const saveMock = vi.fn(save);
  await upgradePlanConfigurations({
    plans: { list: async () => plans, save: saveMock },
    profiles: { list: async () => profiles },
    connections: {
      find: async () => (provider ? connectionRecord(provider) : null),
    },
  });
  return saveMock;
}

function savedNodes(save: SaveMock): readonly AgentPlanNode[] {
  const [saved] = save.mock.calls[0] ?? [];
  return saved?.nodes ?? [];
}

describe("upgradePlanConfigurations", () => {
  it("pins a profile node and adds its connection", async () => {
    const save = await upgrade([plan([agent("a")])], [profile]);
    const [node] = savedNodes(save);
    expect(save.mock.calls[0]?.[1]).toBe(false);
    expect(node).toMatchObject({
      configuration: {
        modelProfileId: "profile",
        provider: "codex_cli",
        connectionId: "connection",
        revision: 1,
      },
    });
  });

  it("keeps a missing connection out of the pin", async () => {
    const save = await upgrade([plan([agent("a")])], [profile], null);
    const [node] = savedNodes(save);
    expect(node).toMatchObject({ configuration: { provider: null } });
    expect(node).not.toHaveProperty("configuration.connectionId");
  });

  it("uses profile model id, revision, stored configuration and personal agent", async () => {
    const personal = {
      ...profile,
      modelProfileId: "grant",
      revision: 4,
      configuration: emptyAgentConfiguration("person"),
    };
    const shared = { ...personal, id: "shared", configuration: undefined };
    const save = await upgrade(
      [
        plan([
          agent("a"),
          agent("b", { personalAgentId: "mine" }),
          agent("c", { agentId: "shared" }),
        ]),
      ],
      [personal, shared].map((entry) => ({ ...entry, id: entry.id })),
    );
    const nodes = savedNodes(save);
    expect(nodes[0]).toMatchObject({
      configuration: { modelProfileId: "", revision: 4 },
    });
    expect(nodes[1]).toMatchObject({
      configuration: { modelProfileId: "mine" },
    });
    expect(nodes[2]).toMatchObject({
      configuration: { modelProfileId: "grant" },
    });
  });

  it("leaves nodes without a source profile and other node types alone", async () => {
    const save = await upgrade(
      [plan([agent("a", { agentId: "gone" }), script("s")])],
      [profile],
    );
    expect(save).not.toHaveBeenCalled();
  });
});

describe("upgradePlanConfigurations, part 2", () => {
  it("adds the connection to a direct reference only when everything matches", async () => {
    const cases: readonly [AgentPlanConfiguration, AgentProviderId | null][] = [
      [pinned({ connectionId: "connection" }), "codex_cli"],
      [pinned({ modelProfileId: "other" }), "codex_cli"],
      [pinned({ model: "changed" }), "codex_cli"],
      [pinned(), null],
      [pinned(), "claude_code"],
    ];
    for (const [configuration, provider] of cases) {
      const save = await upgrade(
        [plan([agent("a", { configuration })])],
        [profile],
        provider,
      );
      expect(save).not.toHaveBeenCalled();
    }
    const save = await upgrade(
      [plan([agent("a", { configuration: pinned() })])],
      [profile],
    );
    expect(savedNodes(save)[0]).toMatchObject({
      configuration: { connectionId: "connection" },
    });
  });

  it("upgrades members of groups and loops", async () => {
    const inner = loop([agent("l"), script("s"), group([])]);
    const save = await upgrade(
      [
        plan([
          group([agent("a")], [inner]),
          group([agent("b")]),
          group([], [loop([])]),
          group([], []),
          loop([agent("c")]),
          loop([script("s")]),
        ]),
      ],
      [profile],
    );
    const nodes = savedNodes(save);
    expect(nodes[0]).toMatchObject({
      steps: [{ configuration: { connectionId: "connection" } }],
      loops: [{ steps: [{ configuration: {} }, {}, {}] }],
    });
    expect(nodes[1]).not.toHaveProperty("loops");
    expect(nodes[2]).toBe(plan([]).nodes[0] ?? nodes[2]);
    expect(nodes[4]).toMatchObject({ steps: [{ configuration: {} }] });
  });

  it("retains the plan when a concurrent change defers the upgrade", async () => {
    for (const code of [
      "plan_context_changed",
      "plan_conflict",
      "plan_pause_required",
    ] as const) {
      logEvent.mockClear();
      await upgrade([plan([agent("a")])], [profile], "codex_cli", async () => {
        throw new AgentError(code);
      });
      expect(logEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "agent.plan.configuration_upgrade.deferred",
          metadata: { source: "plan", reason: code },
        }),
      );
    }
  });

  it("rethrows other failures", async () => {
    const failures = [new Error("database"), new AgentError("profile_invalid")];
    for (const failure of failures)
      await expect(
        upgrade([plan([agent("a")])], [profile], "codex_cli", async () => {
          throw failure;
        }),
      ).rejects.toBe(failure);
    expect(logEvent).not.toHaveBeenCalled();
  });
});
