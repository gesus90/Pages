import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { emptyAgentPlan } from "@/definition/AgentPlan";
import { agentModelKey } from "@/definition/AgentPlanConfiguration";

import { AgentPlanCloneReferences } from "./AgentPlanCloneReferences";

import type { AgentDefinitionChoice } from "@/definition/AgentAvailability";
import type { AgentParameter } from "@/definition/AgentParameters";
import type { AgentPlanCloneAdjustment } from "@/definition/AgentPlanClone";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type {
  AgentPlanInput,
  AgentPlanNode,
  AgentPlanStep,
} from "@/definition/AgentPlan";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { CloneReferenceDependencies } from "./AgentPlanCloneReferences";

const ROUTE = {
  connectionId: "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
  workspaceId: "7f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
  catalogRevision: "1",
};

/** The reference repair reads a few methods of each collaborator; a fake provides those. */
function fake<T>(parts: object): T {
  return parts as T;
}

function model(overrides: Partial<PageAgentModel>): PageAgentModel {
  return {
    id: "model-id",
    name: "model",
    model: "m1",
    reasoning: "none",
    reasoningEfforts: [],
    catalogDefaultReasoningEffort: null,
    reasoningEffort: null,
    provider: "openrouter",
    ...overrides,
  };
}

const DIRECT = model({ id: agentModelKey("c1", "m1"), connectionId: "c1" });
const LEGACY = model({ id: "definition" });
const REMOTE = model({ id: "remote-profile", runnerRoute: ROUTE });

function definition(): AgentDefinitionChoice {
  return {
    id: "definition",
    name: "Definition",
    model: "m1",
    reasoningEffort: null,
    provider: "openrouter",
    purposes: [],
    revision: 1,
    configuration: {
      scope: "system",
      tag: "",
      markdown: "from definition",
      projectId: null,
      accessMode: "shared",
      parameters: [],
      directoryParameter: null,
    },
    availability: { isUsable: true, reason: null, personalChoices: [] },
  };
}

function configuration(
  overrides: Partial<AgentPlanConfiguration> = {},
): AgentPlanConfiguration {
  return {
    name: "Agent",
    revision: 1,
    modelProfileId: "profile",
    connectionId: "c1",
    model: "m1",
    provider: "openrouter",
    reasoningEffort: null,
    template: { markdown: "text", parameters: [], directoryParameter: null },
    ...overrides,
  };
}

function step(overrides: Partial<AgentPlanStep> = {}): AgentPlanStep {
  return {
    id: "step",
    type: "agent",
    x: 0,
    y: 0,
    agentId: "definition",
    personalAgentId: null,
    instruction: "do",
    bindings: {},
    ...overrides,
  };
}

function parameter(
  defaultValue: AgentParameter["defaultValue"],
): AgentParameter {
  return {
    name: "p",
    type: "text",
    description: "",
    isRequired: false,
    defaultValue,
  };
}

function plan(
  nodes: readonly AgentPlanNode[],
  target?: AgentPlanInput["executionTarget"],
): AgentPlanInput {
  return {
    ...emptyAgentPlan(),
    projectId: "project",
    ...(target ? { executionTarget: target } : {}),
    nodes,
  };
}

interface Setup {
  readonly references: AgentPlanCloneReferences;
  readonly adjustments: AgentPlanCloneAdjustment[];
  readonly deps: {
    readonly profiles: Record<string, ReturnType<typeof vi.fn>>;
    readonly parameters: Record<string, ReturnType<typeof vi.fn>>;
  };
}

function setup(
  overrides: {
    readonly extra?: object;
    readonly models?: readonly PageAgentModel[];
    readonly agents?: readonly AgentDefinitionChoice[];
  } = {},
): Setup {
  const profiles = {
    catalog: vi.fn(async () => overrides.agents ?? [definition()]),
    planModels: vi.fn(async () => overrides.models ?? [DIRECT, LEGACY]),
    isVisible: vi.fn(async () => true),
    resolveDefinition: vi.fn(async () => ({})),
  };
  const parameters = {
    requireTicket: vi.fn(async () => ({})),
    requireWiki: vi.fn(async () => ({})),
  };
  const workspaces = {
    choices: vi.fn(async () => [
      { id: "ws", projectId: "project", isUsable: true },
      { id: "broken", projectId: "project", isUsable: false },
      { id: "foreign", projectId: "other", isUsable: true },
    ]),
  };
  const adjustments: AgentPlanCloneAdjustment[] = [];
  const dependencies = fake<CloneReferenceDependencies>({
    profiles,
    parameters,
    workspaces,
    tasks: { snapshot: vi.fn(async () => ({})) },
    ...overrides.extra,
  });
  return {
    references: new AgentPlanCloneReferences(dependencies, "user", adjustments),
    adjustments,
    deps: { profiles, parameters },
  };
}

async function prepare(
  subject: Setup,
  nodes: readonly AgentPlanNode[],
  target?: AgentPlanInput["executionTarget"],
): Promise<readonly AgentPlanNode[]> {
  return (await subject.references.prepare(plan(nodes, target))).nodes;
}

function agentOf(nodes: readonly AgentPlanNode[]): AgentPlanStep {
  const [first] = nodes;
  if (first?.type !== "agent") throw new Error("Expected an agent");
  return first;
}

describe("agent selection", () => {
  it("keeps an authorized agent with its own configuration", async () => {
    const subject = setup();
    const result = agentOf(
      await prepare(subject, [step({ configuration: configuration() })]),
    );
    expect(result).toMatchObject({
      agentId: "definition",
      configuration: { model: "m1" },
    });
    expect(subject.adjustments).toEqual([]);
    expect(subject.deps.profiles.resolveDefinition).toHaveBeenCalledTimes(1);
  });

  it("copies the configuration of the offered definition", async () => {
    const subject = setup();
    const result = agentOf(await prepare(subject, [step()]));
    expect(result.configuration).toMatchObject({
      modelProfileId: "definition",
      template: { markdown: "from definition" },
    });
    expect(subject.adjustments).toEqual([]);
  });

  it("clears an agent that is not offered and requires a new agent", async () => {
    const subject = setup({ agents: [] });
    const result = agentOf(await prepare(subject, [step()]));
    expect(result).toMatchObject({
      agentId: "",
      personalAgentId: null,
      selectionRequired: "agent",
      configuration: { modelProfileId: "", provider: null, model: "" },
    });
    expect(subject.adjustments).toEqual([
      { code: "reference_cleared", nodeId: "step" },
    ]);
  });

  it("clears only the model of a configuration that is no longer offered", async () => {
    const subject = setup({ models: [] });
    const result = agentOf(
      await prepare(subject, [
        step({ configuration: configuration(), personalAgentId: "mine" }),
      ]),
    );
    expect(result).toMatchObject({
      agentId: "",
      personalAgentId: null,
      selectionRequired: "model",
      configuration: {
        name: "Agent",
        modelProfileId: "",
        model: "",
        template: { markdown: "text" },
      },
    });
  });

  it("refuses a configuration without a connection, route or definition", async () => {
    const subject = setup({ agents: [], models: [LEGACY] });
    const result = agentOf(
      await prepare(subject, [
        step({
          configuration: configuration({
            connectionId: undefined,
            modelProfileId: "definition",
          }),
        }),
      ]),
    );
    expect(result.selectionRequired).toBe("model");
  });

  it("accepts a configuration without a connection when its definition is offered", async () => {
    const subject = setup();
    const result = agentOf(
      await prepare(subject, [
        step({
          configuration: configuration({
            connectionId: undefined,
            modelProfileId: "definition",
          }),
        }),
      ]),
    );
    expect(result.selectionRequired).toBeUndefined();
  });

  it.each([
    ["visible", true, ""],
    ["invisible", false, "model"],
  ])("checks a personal agent that is %s", async (name, visible, required) => {
    const subject = setup();
    subject.deps.profiles.isVisible.mockResolvedValue(visible);
    const result = agentOf(
      await prepare(subject, [
        step({ configuration: configuration(), personalAgentId: "mine" }),
      ]),
    );
    expect(result.selectionRequired ?? "").toBe(required);
  });
});

describe("agent selection by route and target", () => {
  it("trusts a runner route without resolving the definition", async () => {
    const subject = setup({ models: [REMOTE] });
    const result = agentOf(
      await prepare(
        subject,
        [
          step({
            configuration: configuration({
              runnerRoute: ROUTE,
              connectionId: undefined,
              modelProfileId: "remote-profile",
            }),
          }),
        ],
        { kind: "remote", workspaceId: ROUTE.workspaceId },
      ),
    );
    expect(result.selectionRequired).toBeUndefined();
    expect(subject.deps.profiles.resolveDefinition).not.toHaveBeenCalled();
  });

  it("offers the models of the node's own target", async () => {
    const subject = setup({
      models: [DIRECT, REMOTE],
      extra: {
        remoteTargets: {
          list: async () => [{ workspaceId: ROUTE.workspaceId }],
        },
      },
    });
    const result = agentOf(
      await prepare(subject, [
        step({
          executionTarget: { kind: "remote", workspaceId: ROUTE.workspaceId },
          configuration: configuration(),
        }),
      ]),
    );
    expect(result.selectionRequired).toBe("model");
  });

  it("adds the models of a remote source", async () => {
    const subject = setup({
      models: [],
      extra: {
        remoteExecution: {
          sources: async () => ({ models: [REMOTE] }),
        },
      },
    });
    const result = agentOf(
      await prepare(
        subject,
        [
          step({
            configuration: configuration({
              runnerRoute: ROUTE,
              connectionId: undefined,
              modelProfileId: "remote-profile",
            }),
          }),
        ],
        { kind: "remote", workspaceId: ROUTE.workspaceId },
      ),
    );
    expect(result.selectionRequired).toBeUndefined();
  });

  it("keeps a catalog that has no remote models", async () => {
    const subject = setup({
      extra: { remoteExecution: { sources: async () => ({}) } },
    });
    const result = agentOf(
      await prepare(subject, [step({ configuration: configuration() })]),
    );
    expect(result.selectionRequired).toBeUndefined();
  });
});

describe("authorization failures", () => {
  const withConfiguration = [step({ configuration: configuration() })];

  it.each([
    ["a refused definition", new AgentError("agent_usage_denied")],
    ["an unavailable model", new AgentExecutionError("modelUnavailable")],
  ])("clears the selection for %s", async (name, error) => {
    const subject = setup();
    subject.deps.profiles.resolveDefinition.mockRejectedValue(error);
    const result = agentOf(await prepare(subject, withConfiguration));
    expect(result.selectionRequired).toBe("model");
  });

  it.each([
    ["credentials in text", new AgentExecutionError("credentialsInText")],
    ["a storage failure", new Error("storage")],
  ])("passes on %s", async (name, error) => {
    const subject = setup();
    subject.deps.profiles.resolveDefinition.mockRejectedValue(error);
    await expect(prepare(subject, withConfiguration)).rejects.toBe(error);
  });
});

describe("parameter references", () => {
  const withDefault = (
    value: AgentParameter["defaultValue"],
  ): readonly AgentPlanNode[] => [
    step({
      configuration: configuration({
        template: {
          markdown: "",
          parameters: [parameter(value)],
          directoryParameter: null,
        },
      }),
    }),
  ];

  async function defaultOf(
    subject: Setup,
    value: AgentParameter["defaultValue"],
  ): Promise<AgentParameter["defaultValue"] | undefined> {
    const result = agentOf(await prepare(subject, withDefault(value)));
    return result.configuration?.template.parameters[0]?.defaultValue;
  }

  it("keeps values that need no check", async () => {
    const subject = setup();
    expect(await defaultOf(subject, null)).toBeNull();
    expect(await defaultOf(subject, { type: "text", text: "x" })).toEqual({
      type: "text",
      text: "x",
    });
  });

  it.each([
    ["ticket", { type: "ticket", ticketId: "t" }, "requireTicket"],
    ["wiki page", { type: "wiki", pageId: "p" }, "requireWiki"],
  ] as const)(
    "clears a %s the person cannot read",
    async (name, value, check) => {
      const subject = setup();
      expect(await defaultOf(subject, value)).toEqual(value);
      subject.deps.parameters[check]?.mockRejectedValue(
        new AgentError("parameter_ticket_unavailable"),
      );
      expect(await defaultOf(subject, value)).toBeNull();
      expect(subject.adjustments).toEqual([
        { code: "reference_cleared", nodeId: "step" },
      ]);
    },
  );

  it("clears a workspace outside the usable ones of the project", async () => {
    const subject = setup();
    const usable = { type: "workspace", workspaceId: "ws" } as const;
    expect(await defaultOf(subject, usable)).toEqual(usable);
    for (const workspaceId of ["broken", "foreign", "gone"])
      expect(
        await defaultOf(subject, { type: "workspace", workspaceId }),
      ).toBeNull();
    expect(subject.adjustments).toHaveLength(1);
  });

  it("accepts a workspace of a remote registration", async () => {
    const subject = setup({
      extra: {
        remoteTargets: { list: async () => [{ workspaceId: "remote-ws" }] },
      },
    });
    const value = { type: "workspace", workspaceId: "remote-ws" } as const;
    expect(await defaultOf(subject, value)).toEqual(value);
  });

  it("clears a file of another project, an unknown file and a missing service", async () => {
    const asset = { type: "asset", assetId: "a" } as const;
    const of = (projectId: string): Setup =>
      setup({
        extra: { planAssets: { describe: async () => ({ projectId }) } },
      });
    expect(await defaultOf(of("project"), asset)).toEqual(asset);
    expect(await defaultOf(of("other"), asset)).toBeNull();
    expect(
      await defaultOf(
        setup({ extra: { planAssets: { describe: async () => undefined } } }),
        asset,
      ),
    ).toBeNull();
    expect(await defaultOf(setup(), asset)).toBeNull();
  });
});

describe("execution targets and bindings", () => {
  it("clears a remote target the person cannot use and keeps a usable one", async () => {
    const subject = setup({
      extra: {
        remoteTargets: { list: async () => [{ workspaceId: "known" }] },
      },
    });
    const nodes = await prepare(subject, [
      step({
        id: "gone",
        executionTarget: { kind: "remote", workspaceId: "unknown" },
      }),
      step({
        id: "kept",
        executionTarget: { kind: "remote", workspaceId: "known" },
        configuration: configuration(),
      }),
      step({ id: "local", executionTarget: { kind: "local" } }),
    ]);
    expect(
      nodes.map((node) => node.type === "agent" && node.executionTarget),
    ).toEqual([
      undefined,
      { kind: "remote", workspaceId: "known" },
      { kind: "local" },
    ]);
    expect(subject.adjustments).toContainEqual({
      code: "reference_cleared",
      nodeId: "gone",
    });
  });

  it("repairs literal bindings and keeps the other bindings", async () => {
    const subject = setup();
    subject.deps.parameters.requireTicket.mockRejectedValue(
      new AgentError("parameter_ticket_unavailable"),
    );
    const result = agentOf(
      await prepare(subject, [
        step({
          configuration: configuration(),
          bindings: {
            gone: {
              kind: "literal",
              value: { type: "ticket", ticketId: "t" },
            },
            empty: { kind: "literal", value: null },
            source: { kind: "source", nodeId: "n" },
          },
        }),
      ]),
    );
    expect(result.bindings).toEqual({
      gone: { kind: "literal", value: null },
      empty: { kind: "literal", value: null },
      source: { kind: "source", nodeId: "n" },
    });
  });

  it("records one adjustment per node however many references are cleared", async () => {
    const subject = setup();
    subject.deps.parameters.requireTicket.mockRejectedValue(
      new AgentError("parameter_ticket_unavailable"),
    );
    const cleared = {
      kind: "literal",
      value: { type: "ticket", ticketId: "t" },
    } as const;
    await prepare(subject, [
      step({
        configuration: configuration(),
        bindings: { a: cleared, b: cleared },
      }),
    ]);
    expect(subject.adjustments).toHaveLength(1);
  });

  it("starts without a project", async () => {
    const subject = setup();
    const { projectId, ...bare } = emptyAgentPlan();
    expect(projectId).toBe("");
    expect((await subject.references.prepare(bare)).nodes).toEqual([]);
    expect(subject.deps.profiles.catalog).toHaveBeenCalledWith("user", "");
  });
});
