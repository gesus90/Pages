import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PERSONAL,
  SHARED,
  profileOf,
  serviceOf as buildService,
} from "./AgentAvailabilityTestFixture";

import type { AgentDefinitionSelection } from "@/definition/AgentAvailability";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type { AgentProfile } from "@/definition/AgentProfile";
import type { AgentAvailabilityService } from "./AgentAvailabilityService";
import type { Setup } from "./AgentAvailabilityTestFixture";

const mocks = vi.hoisted(() => ({
  hasUsage: vi.fn(),
  priority: vi.fn(),
  isAdmin: vi.fn(),
  resolveFor: vi.fn(),
  canUse: vi.fn(),
  requireConsumer: vi.fn(),
  resolvePlan: vi.fn(),
  resolvePage: vi.fn(),
  connectionModels: vi.fn(),
  simulationModels: vi.fn(),
  resolveSimulation: vi.fn(),
  currentSimulation: vi.fn(),
  placeholders: vi.fn(),
  parameterIssues: vi.fn(),
  forTargets: vi.fn(),
  canReadProject: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/agents/AgentConfigurationInput", () => ({
  configurationForTargets: mocks.forTargets,
}));
vi.mock("@/backend/agents/simulation/AgentSimulationModels", () => ({
  agentSimulationModels: mocks.simulationModels,
  resolveAgentSimulationModel: mocks.resolveSimulation,
}));
vi.mock("@/backend/agents/simulation/AgentSimulationMode", () => ({
  currentAgentSimulationMode: mocks.currentSimulation,
}));
vi.mock("@/backend/auth/AgentProfilePolicy", () => ({
  agentProfilePriority: mocks.priority,
  hasAgentUsage: mocks.hasUsage,
}));
vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public readonly isAdministrator = mocks.isAdmin;
  },
}));
vi.mock("@/definition/AgentParameters", () => ({
  agentParameterIssues: mocks.parameterIssues,
  scanAgentPlaceholders: mocks.placeholders,
}));
vi.mock("./AgentAssignmentResolution", () => ({
  resolveAgentAssignmentFor: mocks.resolveFor,
}));
vi.mock("./AgentConnectionAccess", () => ({
  canUseAgentConnection: mocks.canUse,
}));
vi.mock("./AgentPlanModel", () => ({
  requirePlanConsumerModel: mocks.requireConsumer,
  resolvePlanModel: mocks.resolvePlan,
}));
vi.mock("./PageAgentModels", () => ({
  resolvePageAgentModel: mocks.resolvePage,
}));
vi.mock("./AgentConnectionModels", () => ({
  connectionModels: mocks.connectionModels,
}));

function serviceOf(setup: Setup = {}): AgentAvailabilityService {
  return buildService(setup, mocks.canReadProject);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.hasUsage.mockReturnValue(true);
  mocks.priority.mockReturnValue(1);
  mocks.isAdmin.mockReturnValue(true);
  mocks.canUse.mockResolvedValue(true);
  mocks.canReadProject.mockResolvedValue(true);
  mocks.placeholders.mockReturnValue({ hasUnsupportedRunNotes: false });
  mocks.parameterIssues.mockReturnValue([]);
  mocks.forTargets.mockReturnValue(SHARED);
  mocks.resolveFor.mockResolvedValue({ model: "m1" });
});
const PLAN: AgentPlanConfiguration = {
  name: "Node",
  revision: 2,
  modelProfileId: "mp",
  connectionId: "c1",
  model: "m1",
  provider: "openrouter",
  reasoningEffort: null,
  template: {
    markdown: "text",
    parameters: [],
    directoryParameter: null,
  },
};
const SELECTION = { agentId: "p1", personalAgentId: null, projectId: null };
const ASSIGNMENT = { connection: { provider: "openrouter" }, model: "m1" };
describe("resolving a direct plan model", () => {
  it("builds the profile from a simulated model", async () => {
    mocks.resolveSimulation.mockReturnValue(ASSIGNMENT);
    const resolved = await serviceOf({
      simulation: { isActive: true, scenario: "ok" },
    }).resolve("u1", { ...SELECTION, configuration: PLAN });
    expect(mocks.requireConsumer).not.toHaveBeenCalled();
    expect(resolved).toMatchObject({
      accessAgentId: "c1",
      assignment: ASSIGNMENT,
      profile: { id: "p1", name: "Node", revision: 2, purposes: ["agent"] },
    });
  });

  it("resolves a real model for a plan consumer", async () => {
    mocks.resolveSimulation.mockReturnValue(null);
    mocks.resolveFor.mockResolvedValue(ASSIGNMENT);
    const resolved = await serviceOf().resolve("u1", {
      ...SELECTION,
      configuration: PLAN,
    });
    expect(mocks.requireConsumer).toHaveBeenCalledTimes(1);
    expect(resolved.assignment).toBe(ASSIGNMENT);
  });

  it("refuses a model of another provider than the node names", async () => {
    mocks.resolveSimulation.mockReturnValue(null);
    mocks.resolveFor.mockResolvedValue(ASSIGNMENT);
    await expect(
      serviceOf().resolve("u1", {
        ...SELECTION,
        configuration: { ...PLAN, provider: "anthropic" },
      }),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });

  it("refuses a configuration that loses its connection while resolving", async () => {
    let reads = 0;
    const unstable: AgentPlanConfiguration = {
      ...PLAN,
      get connectionId() {
        reads += 1;
        return reads === 1 ? "c1" : undefined;
      },
    };
    await expect(
      serviceOf().resolve("u1", { ...SELECTION, configuration: unstable }),
    ).rejects.toMatchObject({ code: "model_assignment_missing" });
  });
});

describe("resolving a saved agent", () => {
  const legacyPlan: AgentPlanConfiguration = {
    ...PLAN,
    connectionId: undefined,
  };

  function resolveWith(
    profiles: readonly AgentProfile[],
    selection: Partial<AgentDefinitionSelection> = {},
  ): ReturnType<AgentAvailabilityService["resolve"]> {
    return serviceOf({ profiles }).resolve("u1", {
      ...SELECTION,
      ...selection,
    });
  }

  it.each([[[]], [[profileOf({ purposes: ["chat"] })]]])(
    "denies an agent that is unknown or not for agent runs",
    async (profiles) => {
      await expect(resolveWith(profiles)).rejects.toMatchObject({
        code: "agent_usage_denied",
      });
    },
  );

  it("denies an agent without a usage grant", async () => {
    mocks.hasUsage.mockReturnValue(false);
    await expect(resolveWith([profileOf()])).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });

  it("refuses an inactive agent", async () => {
    await expect(
      resolveWith([profileOf({ isActive: false })]),
    ).rejects.toMatchObject({ code: "agent_inactive" });
  });

  it("denies an agent bound to another project", async () => {
    const bound = profileOf({
      configuration: { ...SHARED, projectId: "project-1" },
    });
    await expect(resolveWith([bound])).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
    mocks.canReadProject
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(
      resolveWith([bound], { projectId: "project-1" }),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
  });

  it("takes the model of a plan copy over the saved agent", async () => {
    mocks.resolvePlan.mockResolvedValue({
      accessAgentId: "x",
      assignment: ASSIGNMENT,
    });
    const resolved = await resolveWith([profileOf()], {
      configuration: legacyPlan,
    });
    expect(resolved.accessAgentId).toBe("x");
  });
});

describe("resolving the content of a saved agent", () => {
  function resolveWith(
    profiles: readonly AgentProfile[],
    selection: Partial<AgentDefinitionSelection> = {},
  ): ReturnType<AgentAvailabilityService["resolve"]> {
    return serviceOf({ profiles }).resolve("u1", {
      ...SELECTION,
      ...selection,
    });
  }

  it("refuses unsupported run notes and invalid parameters", async () => {
    mocks.placeholders.mockReturnValue({ hasUnsupportedRunNotes: true });
    await expect(resolveWith([profileOf()])).rejects.toMatchObject({
      code: "run_notes_unsupported",
    });
    mocks.placeholders.mockReturnValue({ hasUnsupportedRunNotes: false });
    mocks.parameterIssues.mockReturnValue(["issue"]);
    await expect(resolveWith([profileOf()])).rejects.toMatchObject({
      code: "parameter_invalid",
    });
  });

  it("resolves the model of an owned agent through its source", async () => {
    mocks.resolvePage.mockResolvedValue({
      assignment: ASSIGNMENT,
      sourceId: "source",
    });
    const resolved = await resolveWith([profileOf({ ownerId: "u1" })]);
    expect(resolved.accessAgentId).toBe("source");
    await expect(
      resolveWith([profileOf({ ownerId: "u1" })], { personalAgentId: "x" }),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
  });

  it("derives the configuration of an agent that stores none", async () => {
    const resolved = await resolveWith([
      profileOf({ configuration: undefined }),
    ]);
    expect(resolved.accessAgentId).toBe("p1");
  });

  it("resolves a shared agent with its own assignment", async () => {
    const resolved = await resolveWith([profileOf()]);
    expect(resolved).toMatchObject({
      accessAgentId: "p1",
      assignment: { model: "m1" },
    });
  });

  it("denies a shared agent with a personal choice or without priority", async () => {
    await expect(
      resolveWith([profileOf()], { personalAgentId: "x" }),
    ).rejects.toMatchObject({ code: "agent_usage_denied" });
    mocks.priority.mockReturnValue(0);
    await expect(resolveWith([profileOf()])).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });
});

describe("resolving a personal choice", () => {
  const mine = profileOf({ id: "mine", configuration: PERSONAL, targets: [] });

  function candidate(id: string): AgentProfile {
    return profileOf({ id, connectionId: "c1", configuration: undefined });
  }

  function resolveWith(
    sources: readonly AgentProfile[],
    personalAgentId: string | null,
  ): ReturnType<AgentAvailabilityService["resolve"]> {
    return serviceOf({
      profiles: [mine, ...sources],
      providers: { c1: "openai" },
    }).resolve("u1", { ...SELECTION, agentId: "mine", personalAgentId });
  }

  it("takes the only candidate", async () => {
    const resolved = await resolveWith([candidate("a")], null);
    expect(resolved.accessAgentId).toBe("a");
  });

  it("takes the chosen candidate", async () => {
    const resolved = await resolveWith([candidate("a"), candidate("b")], "b");
    expect(resolved.accessAgentId).toBe("b");
  });

  it("requires a choice between several candidates", async () => {
    await expect(
      resolveWith([candidate("a"), candidate("b")], null),
    ).rejects.toMatchObject({ code: "personal_access_selection_required" });
  });

  it.each([[[]], [[candidate("a")]]])(
    "reports missing access without a matching candidate",
    async (sources) => {
      await expect(resolveWith(sources, "unknown")).rejects.toMatchObject({
        code: "personal_access_missing",
      });
    },
  );
});
