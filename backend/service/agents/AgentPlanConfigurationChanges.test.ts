import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { DEFAULT_AGENT_RUN_OPTIONS } from "@/definition/AgentConfiguration";

import {
  patchPlanConfiguration,
  selectedPlanModel,
} from "./AgentPlanConfigurationChanges";

import type { AgentDefinitionChoice } from "@/definition/AgentAvailability";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type { AgentPlan, AgentPlanStep } from "@/definition/AgentPlan";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { AgentPlanChangeContext } from "./AgentPlanStructureChanges";

const ROUTE = {
  connectionId: "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
  workspaceId: "7f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f",
  catalogRevision: "1",
};

function model(
  id: string,
  connectionId: string,
  name: string,
  withRoute = false,
): PageAgentModel {
  return {
    ...(withRoute ? { runnerRoute: ROUTE } : {}),
    id,
    connectionId,
    name,
    model: name,
    reasoning: "none",
    reasoningEfforts: [],
    catalogDefaultReasoningEffort: null,
    reasoningEffort: null,
    provider: "openrouter",
  };
}

const MODELS = [
  model("profile-1", "connection-1", "model-1"),
  model("profile-2", "connection-2", "model-2", true),
];

function configuration(
  overrides: Partial<AgentPlanConfiguration> = {},
): AgentPlanConfiguration {
  return {
    name: "Agent",
    revision: 1,
    modelProfileId: "profile-0",
    connectionId: "connection-0",
    model: "model-0",
    provider: "openrouter",
    reasoningEffort: "high",
    template: { markdown: "text", parameters: [], directoryParameter: null },
    ...overrides,
  };
}

function step(current?: AgentPlanConfiguration): AgentPlanStep {
  return {
    id: "step",
    type: "agent",
    x: 0,
    y: 0,
    agentId: "definition",
    personalAgentId: null,
    instruction: "",
    bindings: {},
    ...(current ? { configuration: current } : {}),
  };
}

function context(
  agents: AgentPlanChangeContext["agents"] = [],
): AgentPlanChangeContext {
  return { agents, models: MODELS };
}

function reasonOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof AgentOperationError)
      return error.details && "reason" in error.details
        ? String(error.details.reason)
        : error.code;
    throw error;
  }
  return undefined;
}

function definition(): AgentDefinitionChoice {
  return {
    id: "definition",
    name: "Definition",
    model: "model-d",
    reasoningEffort: null,
    provider: "openrouter",
    purposes: [],
    revision: 3,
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

type Patched = AgentPlan["nodes"][number] & Record<string, unknown>;

function patch(
  current: AgentPlanStep,
  input: unknown,
  changeContext = context(),
): Patched {
  return patchPlanConfiguration(current, input, changeContext) as Patched;
}

describe("patchPlanConfiguration", () => {
  it("merges named fields into the current configuration", () => {
    const result = patch(step(configuration()), {
      name: "Renamed",
      reasoningEffort: "low",
    });
    expect(result).toMatchObject({
      name: "Renamed",
      reasoningEffort: "low",
      connectionId: "connection-0",
      template: { markdown: "text" },
    });
  });

  it("starts from the agent definition when the step has no copy", () => {
    const result = patch(step(), { name: "X" }, context([definition()]));
    expect(result).toMatchObject({
      name: "X",
      revision: 3,
      template: { markdown: "from definition" },
    });
  });

  it("refuses a step without a copy and without a definition", () => {
    expect(reasonOf(() => patch(step(), {}))).toBe("element_missing");
  });

  it("selects a model by connection and model", () => {
    const result = patch(step(configuration()), {
      connectionId: "connection-2",
      model: "model-2",
    });
    expect(result).toMatchObject({
      modelProfileId: "profile-2",
      connectionId: "connection-2",
      runnerRoute: ROUTE,
      model: "model-2",
      provider: "openrouter",
      reasoningEffort: "high",
    });
  });

  it("selects a model by its profile identifier", () => {
    expect(
      patch(step(configuration()), { modelProfileId: "profile-1" }),
    ).toMatchObject({ connectionId: "connection-1", model: "model-1" });
  });

  it("refuses an unknown model", () => {
    expect(
      reasonOf(() => patch(step(configuration()), { modelProfileId: "none" })),
    ).toBe("parameter_reference_unavailable");
  });

  it("refuses a model selection when the context offers none", () => {
    expect(
      reasonOf(() =>
        patchPlanConfiguration(
          step(configuration()),
          { model: "model-1", connectionId: "connection-1" },
          { agents: [] },
        ),
      ),
    ).toBe("parameter_reference_unavailable");
  });
});

describe("patchPlanConfiguration template and run options", () => {
  it("merges the template and the run options over the existing ones", () => {
    const current = configuration({
      template: {
        markdown: "text",
        parameters: [],
        directoryParameter: null,
        run: { ...DEFAULT_AGENT_RUN_OPTIONS, timeoutMinutes: 5 },
      },
    });
    const result = patch(step(current), {
      template: { markdown: "new", run: { web: true } },
    });
    expect(result).toMatchObject({
      template: {
        markdown: "new",
        run: { access: "read_only", web: true, timeoutMinutes: 5 },
      },
    });
  });

  it("starts the run options from the provider defaults", () => {
    const withProvider = patch(step(configuration()), {
      template: { run: { shell: true } },
    });
    expect(withProvider).toMatchObject({
      template: {
        run: { access: "read_only", shell: true, timeoutMinutes: 0 },
      },
    });
    const withoutProvider = patch(step(configuration({ provider: null })), {
      template: { run: { shell: true } },
    });
    expect(withoutProvider).toMatchObject({
      template: { run: { shell: true } },
    });
  });

  it.each([
    ["unknown field", { unknown: 1 }],
    ["not an object", "x"],
    ["unknown template field", { template: { unknown: 1 } }],
    ["template not an object", { template: [] }],
    ["unknown run field", { template: { run: { unknown: 1 } } }],
    ["run not an object", { template: { run: 1 } }],
  ])("refuses %s", (name, input) => {
    expect(reasonOf(() => patch(step(configuration()), input))).toBe(
      "INVALID_REQUEST",
    );
  });
});

describe("selectedPlanModel", () => {
  it("finds a model by connection and model name", () => {
    expect(
      selectedPlanModel(
        { connectionId: "connection-1", model: "model-1" },
        context(),
      ).id,
    ).toBe("profile-1");
  });

  it("requires both parts of a connection selection", () => {
    expect(
      reasonOf(() =>
        selectedPlanModel({ connectionId: "connection-1" }, context()),
      ),
    ).toBe("parameter_reference_unavailable");
    expect(
      reasonOf(() => selectedPlanModel({ model: "model-1" }, context())),
    ).toBe("parameter_reference_unavailable");
  });

  it("finds a model by the profile alias", () => {
    expect(
      selectedPlanModel({ modelProfileId: "profile-2" }, context()).id,
    ).toBe("profile-2");
  });
});
