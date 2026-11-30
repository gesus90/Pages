import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";

import {
  ACCOUNT,
  PERSONAL,
  SHARED,
  profileOf,
  serviceOf as buildService,
} from "./AgentAvailabilityTestFixture";

import type { AccountAccess } from "@/definition/Authorization";
import type { AgentSimulationMode } from "@/backend/agents/simulation/AgentSimulationMode";
import type { AgentProviderId } from "@/definition/AgentConnection";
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
async function reasonOf(
  profile: AgentProfile,
  others: readonly AgentProfile[] = [],
): Promise<string | null> {
  const all = await serviceOf({ profiles: [profile, ...others] }).inspect("u1");
  return all[profile.id].reason;
}
describe("catalog", () => {
  it("lists a usable agent with its visible configuration", async () => {
    const service = serviceOf({
      profiles: [profileOf({ revision: 4, modelProfileId: "mp" })],
      providers: { c1: "openrouter" },
    });
    const [choice] = await service.catalog("u1");
    expect(choice).toMatchObject({
      id: "p1",
      modelProfileId: "mp",
      revision: 4,
      provider: "openrouter",
      availability: { isUsable: true, reason: null },
    });
    expect(choice.configuration).not.toHaveProperty("sharing");
    expect(choice.configuration).toHaveProperty("run");
  });

  it("derives defaults for a profile without configuration or connection", async () => {
    mocks.forTargets.mockReturnValue({ ...SHARED, run: undefined });
    const service = serviceOf({
      profiles: [profileOf({ configuration: undefined })],
    });
    const [choice] = await service.catalog("u1");
    expect(choice).toMatchObject({
      modelProfileId: "p1",
      revision: 1,
      provider: null,
    });
    expect(choice.configuration).not.toHaveProperty("run");
  });

  it("leaves out an agent that is not for agent runs", async () => {
    const service = serviceOf({
      profiles: [profileOf({ purposes: ["chat"] })],
    });
    await expect(service.catalog("u1")).resolves.toEqual([]);
  });

  it("leaves out an agent the person has no usage grant for", async () => {
    mocks.hasUsage.mockReturnValue(false);
    const service = serviceOf({ profiles: [profileOf()] });
    await expect(service.catalog("u1")).resolves.toEqual([]);
  });

  it("leaves out a shared agent outside the connection scope", async () => {
    mocks.canUse.mockResolvedValue(false);
    const service = serviceOf({ profiles: [profileOf()] });
    await expect(service.catalog("u1")).resolves.toEqual([]);
  });

  it("lists personal and owned agents without a connection scope check", async () => {
    mocks.canUse.mockResolvedValue(false);
    const service = serviceOf({
      profiles: [
        profileOf({ id: "owned", ownerId: "u1" }),
        profileOf({ id: "personal", configuration: PERSONAL }),
      ],
    });
    const choices = await service.catalog("u1");
    expect(choices.map((choice) => choice.id)).toEqual(["owned", "personal"]);
  });
});

describe("project context", () => {
  const inProject = profileOf({
    configuration: { ...SHARED, projectId: "project-1" },
  });

  it("lists an agent of a readable project", async () => {
    const choices = await serviceOf({ profiles: [inProject] }).catalog("u1");
    expect(choices).toHaveLength(1);
  });

  it("hides an agent of a project nobody can read here", async () => {
    const service = serviceOf({ profiles: [inProject], withContent: false });
    await expect(service.catalog("u1")).resolves.toEqual([]);
  });

  it("hides an agent of another project than the requested one", async () => {
    const service = serviceOf({ profiles: [inProject] });
    await expect(service.catalog("u1", "project-2")).resolves.toEqual([]);
  });

  it("denies a requested project the person cannot read", async () => {
    mocks.canReadProject.mockResolvedValue(false);
    await expect(serviceOf().catalog("u1", "project-1")).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });
});

describe("account checks", () => {
  it.each<AccountAccess | null>([null, { ...ACCOUNT, isActive: false }])(
    "denies an unknown or inactive account",
    async (account) => {
      await expect(serviceOf({ account }).catalog("u1")).rejects.toMatchObject({
        code: "accessDenied",
      });
    },
  );
});

describe("models", () => {
  it("adds the simulated models of the given mode", async () => {
    mocks.connectionModels.mockResolvedValue(["real"]);
    mocks.simulationModels.mockReturnValue(["simulated"]);
    const mode: AgentSimulationMode = { isActive: true, scenario: "ok" };
    await expect(serviceOf({ simulation: mode }).models("u1")).resolves.toEqual(
      ["real", "simulated"],
    );
    expect(mocks.simulationModels).toHaveBeenCalledWith(mode);
  });

  it("falls back to the simulation switch of the process", async () => {
    mocks.connectionModels.mockResolvedValue([]);
    mocks.simulationModels.mockReturnValue([]);
    mocks.currentSimulation.mockReturnValue("process-mode");
    await serviceOf().models("u1");
    expect(mocks.simulationModels).toHaveBeenCalledWith("process-mode");
  });
});

describe("inspect and visibility", () => {
  it("shows an administrator the availability of shared agents only", async () => {
    const service = serviceOf({
      profiles: [profileOf(), profileOf({ id: "owned", ownerId: "u2" })],
    });
    await expect(service.inspect("u1")).resolves.toEqual({
      p1: { isUsable: true, reason: null, personalChoices: [] },
    });
  });

  it("refuses everyone else", async () => {
    mocks.isAdmin.mockReturnValue(false);
    await expect(serviceOf().inspect("u1")).rejects.toMatchObject({
      code: "accessDenied",
    });
  });

  it("tells whether an agent is in the person's lists", async () => {
    const service = serviceOf({ profiles: [profileOf()] });
    await expect(service.isVisible("u1", "p1")).resolves.toBe(true);
    await expect(service.isVisible("u1", "missing")).resolves.toBe(false);
  });
});

describe("availability reasons", () => {
  it("reports an inactive agent", async () => {
    await expect(reasonOf(profileOf({ isActive: false }))).resolves.toBe(
      "agent_inactive",
    );
  });

  it("checks a chat-only profile by its priority and assignment", async () => {
    const chat = profileOf({ purposes: ["chat"] });
    await expect(reasonOf(chat)).resolves.toBeNull();
    expect(mocks.resolveFor).toHaveBeenCalledTimes(1);
    mocks.priority.mockReturnValue(0);
    await expect(reasonOf(chat)).resolves.toBe("agent_usage_denied");
  });

  it("reports the code of a failed assignment", async () => {
    mocks.resolveFor.mockRejectedValue(
      new AgentExecutionError("modelUnavailable"),
    );
    await expect(reasonOf(profileOf())).resolves.toBe("modelUnavailable");
  });

  it("rethrows an unexpected failure", async () => {
    const failure = new Error("database");
    mocks.resolveFor.mockRejectedValue(failure);
    await expect(
      serviceOf({ profiles: [profileOf()] }).inspect("u1"),
    ).rejects.toBe(failure);
  });

  it("reports a missing usage grant", async () => {
    mocks.hasUsage.mockReturnValue(false);
    await expect(reasonOf(profileOf())).resolves.toBe("agent_usage_denied");
  });

  it("reports a project of another context", async () => {
    const inProject = profileOf({
      configuration: { ...SHARED, projectId: "project-1" },
    });
    await expect(reasonOf(inProject)).resolves.toBe("agent_usage_denied");
  });

  it("reports unsupported run notes and invalid parameters", async () => {
    mocks.placeholders.mockReturnValue({ hasUnsupportedRunNotes: true });
    await expect(reasonOf(profileOf())).resolves.toBe("run_notes_unsupported");
    mocks.placeholders.mockReturnValue({ hasUnsupportedRunNotes: false });
    mocks.parameterIssues.mockReturnValue(["issue"]);
    await expect(reasonOf(profileOf())).resolves.toBe("parameter_invalid");
  });

  it("resolves the model of an owned agent", async () => {
    const owned = profileOf({ ownerId: "u2" });
    const [choice] = await serviceOf({ profiles: [owned] }).catalog("u1");
    expect(choice.availability.isUsable).toBe(true);
    expect(mocks.resolvePage).toHaveBeenCalledTimes(1);
  });

  it("denies a project that becomes unreadable after listing", async () => {
    const inProject = profileOf({
      configuration: { ...SHARED, projectId: "project-1" },
    });
    mocks.canReadProject
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const [choice] = await serviceOf({ profiles: [inProject] }).catalog(
      "u1",
      "project-1",
    );
    expect(choice.availability.reason).toBe("agent_usage_denied");
  });

  it("denies a shared agent without priority", async () => {
    mocks.priority.mockReturnValue(0);
    await expect(reasonOf(profileOf())).resolves.toBe("agent_usage_denied");
  });
});

describe("personal access choices", () => {
  const mine = profileOf({ id: "mine", configuration: PERSONAL, targets: [] });
  const base = { configuration: undefined, model: "m1" };

  function source(id: string, overrides: Partial<AgentProfile>): AgentProfile {
    return profileOf({ id, connectionId: id, ...base, ...overrides });
  }

  const sources = [
    source("s-inactive", { isActive: false }),
    source("s-chat", { purposes: ["chat"] }),
    source("s-model", { model: "other" }),
    source("s-effort", { reasoningEffort: "high" }),
    source("s-group", { targets: [{ kind: "group", targetId: "u1" }] }),
    source("s-person", { targets: [{ kind: "person", targetId: "u2" }] }),
    source("s-project", {
      configuration: { ...SHARED, projectId: "project-9" },
    }),
    source("s-provider", {}),
    source("s-denied", {}),
    source("s-good", {}),
  ];
  const providers: Record<string, AgentProviderId> = {
    c1: "openai",
    "s-project": "openai",
    "s-provider": "anthropic",
    "s-denied": "openai",
    "s-good": "openai",
  };

  async function choicesOf(
    all: readonly AgentProfile[],
    extra: Record<string, AgentProviderId> = providers,
  ): Promise<readonly string[]> {
    const choices = await serviceOf({
      profiles: all,
      providers: extra,
    }).catalog("u1");
    const own = choices.find((choice) => choice.id === "mine");
    return own?.availability.personalChoices.map((entry) => entry.id) ?? [];
  }

  it("offers only the sources that fit the person and the model", async () => {
    mocks.resolveFor.mockImplementation(
      async (...[, , entry]: [unknown, unknown, AgentProfile]) => {
        if (entry.id === "s-denied")
          throw new AgentExecutionError("modelUnavailable");
        return { model: "m1" };
      },
    );
    await expect(choicesOf([mine, ...sources])).resolves.toEqual(["s-good"]);
  });

  it("rethrows an unexpected failure of a source", async () => {
    const failure = new Error("database");
    mocks.resolveFor.mockRejectedValue(failure);
    await expect(choicesOf([mine, source("s-good", {})])).rejects.toBe(failure);
  });

  it("reports missing access when the requested connection is gone", async () => {
    const orphan = profileOf({
      id: "mine",
      connectionId: "gone",
      configuration: PERSONAL,
    });
    const reason = await serviceOf({ profiles: [orphan] }).catalog("u1");
    expect(reason[0].availability.reason).toBe("personal_access_missing");
  });
});
