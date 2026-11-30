import { describe, expect, it, vi } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanConfigurationPins } from "./AgentPlanConfigurationPins";
import { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import { AgentProfileService } from "./AgentProfileService";

import type {
  AgentPlanInput,
  AgentPlanNode,
  AgentPlanStep,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { AgentDefinitionChoice } from "@/definition/AgentAvailability";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type { AgentRunOptions } from "@/definition/AgentConfiguration";
import type { AgentProviderId } from "@/definition/AgentConnection";

const choice: AgentDefinitionChoice = {
  id: "profile",
  name: "Profile",
  model: "model",
  reasoningEffort: null,
  provider: "codex_cli",
  purposes: ["agent"],
  revision: 3,
  configuration: emptyAgentConfiguration("system"),
  availability: { isUsable: true, reason: null, personalChoices: [] },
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

function configuration(
  overrides: Partial<AgentPlanConfiguration> = {},
): AgentPlanConfiguration {
  const { markdown, parameters, directoryParameter } =
    emptyAgentConfiguration();
  return {
    name: "Pinned",
    revision: 1,
    modelProfileId: "profile",
    model: "model",
    provider: "codex_cli",
    reasoningEffort: null,
    template: { markdown, parameters, directoryParameter },
    ...overrides,
  };
}

function group(id: string, steps: readonly AgentPlanStep[]): AgentPlanGroup {
  return {
    id,
    type: "group",
    name: id,
    steps,
    parameters: [],
    bindings: {},
    x: 0,
    y: 0,
  };
}

function input(
  nodes: readonly AgentPlanNode[],
  overrides: Partial<AgentPlanInput> = {},
): AgentPlanInput {
  return { ...emptyAgentPlan(), projectId: "project", nodes, ...overrides };
}

function connection(
  id: string,
  provider: AgentProviderId,
): {
  readonly id: string;
  readonly provider: AgentProviderId;
} {
  return { id, provider };
}

function fixture(
  providers: Readonly<Record<string, ReturnType<typeof connection>>> = {},
  catalog: readonly AgentDefinitionChoice[] = [choice],
): {
  pins: AgentPlanConfigurationPins;
  resolve: ReturnType<typeof vi.fn>;
  requireProfiles: ReturnType<typeof vi.fn>;
  validateModel: ReturnType<typeof vi.fn>;
} {
  const profiles = vi.mockObject(AgentProfileService.prototype);
  vi.spyOn(profiles, "catalog").mockResolvedValue(catalog);
  const resolve = vi.spyOn(profiles, "resolveDefinition");
  resolve.mockImplementation(async (userId, selection) => ({
    profile: { ...choice, connectionId: "", targets: [], isActive: true },
    accessAgentId: selection.agentId,
    assignment: {
      connection: {
        ...connection("c", "codex_cli"),
        ...providers[selection.configuration?.name ?? ""],
        isActive: true,
        name: "c",
        hasApiKey: false,
        testModel: null,
        reasoningEffort: null,
        cliLoggedInAt: null,
        cliAccountLabel: null,
        updatedAt: "2026-01-01T00:00:00Z",
      },
      model: "model",
      reasoningEffort: null,
    },
  }));
  const remote = vi.mockObject(AgentPlanRemoteExecution.prototype);
  const validateModel = vi.spyOn(remote, "validateModel").mockResolvedValue();
  const requireProfiles = vi.fn(async () => {});
  return {
    pins: new AgentPlanConfigurationPins(
      { profiles, remoteExecution: remote },
      { requireProfiles },
    ),
    resolve,
    requireProfiles,
    validateModel,
  };
}

function previousPlan(nodes: readonly AgentPlanNode[]): AgentPlanView {
  return {
    ...input(nodes),
    id: "plan",
    ownerId: "owner",
    projectId: "previous-project",
    revision: 1,
    canEdit: true,
    projectName: "Project",
    github: null,
  };
}

function run(access: AgentRunOptions["access"]): AgentRunOptions {
  return { access, shell: false, web: false, timeoutMinutes: 0 };
}

describe("AgentPlanConfigurationPins.pin", () => {
  it("copies the profile configuration into nodes without one", async () => {
    const { pins, requireProfiles, resolve } = fixture();
    const result = await pins.pin(
      "user",
      input([agent("a"), agent("missing", { agentId: "gone" })]),
      null,
    );
    expect(requireProfiles).toHaveBeenCalledWith(expect.any(Array), []);
    expect(result.nodes[0]).toMatchObject({
      configuration: {
        name: "Profile",
        revision: 3,
        modelProfileId: "profile",
      },
    });
    expect(result.nodes[1]).not.toHaveProperty("configuration");
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0]?.[1]).toMatchObject({ projectId: "project" });
  });

  it("keeps present configurations and reuses the saved one of an unchanged agent", async () => {
    const { pins, resolve } = fixture();
    const own = configuration({ name: "Own" });
    const saved = configuration({ name: "Saved" });
    const result = await pins.pin(
      "user",
      input(
        [
          agent("own", { configuration: own }),
          agent("same"),
          agent("moved"),
          agent("fresh"),
        ],
        { projectId: undefined },
      ),
      previousPlan([
        agent("same", { configuration: saved }),
        agent("moved", { agentId: "other", configuration: saved }),
        agent("bare"),
        group("g", [agent("grouped", { configuration: saved })]),
      ]),
    );
    expect(result.nodes[0]).toMatchObject({ configuration: { name: "Own" } });
    expect(result.nodes[1]).toMatchObject({ configuration: { name: "Saved" } });
    expect(result.nodes[2]).toMatchObject({
      configuration: { name: "Profile" },
    });
    expect(result.nodes[3]).toMatchObject({
      configuration: { name: "Profile" },
    });
    expect(resolve.mock.calls[0]?.[1]).toMatchObject({
      projectId: "previous-project",
    });
  });

  it("falls back to no project without a plan or saved project", async () => {
    const { pins, resolve } = fixture();
    await pins.pin("user", input([agent("a")], { projectId: undefined }), null);
    expect(resolve.mock.calls[0]?.[1]).toMatchObject({ projectId: null });
  });
});

describe("AgentPlanConfigurationPins.pin, part 2", () => {
  it("skips unselected configurations and nodes whose profile has a problem", async () => {
    const { pins, resolve, validateModel } = fixture();
    const route = {
      connectionId: "7b7e1b3e-5c0b-4b7e-9b0e-0a8f4a6b7c10",
      workspaceId: "7b7e1b3e-5c0b-4b7e-9b0e-0a8f4a6b7c11",
      catalogRevision: "1",
    };
    const unselected = configuration({
      model: "",
      modelProfileId: "",
      provider: null,
    });
    const selected = [
      configuration({ ...unselected, model: "m" }),
      configuration({ ...unselected, modelProfileId: "p" }),
      configuration({ ...unselected, connectionId: "c" }),
      configuration({ ...unselected, provider: "codex_cli" }),
    ];
    await pins.pin(
      "user",
      input([
        agent("unselected", { configuration: unselected }),
        agent("missing", { agentId: "gone", configuration: configuration() }),
        agent("remote", {
          configuration: configuration({ runnerRoute: route }),
        }),
      ]),
      null,
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(validateModel).toHaveBeenCalledTimes(1);
    await pins.pin(
      "user",
      input(
        selected.map((entry, index) =>
          agent(`s${index}`, { configuration: entry }),
        ),
      ),
      null,
    );
    expect(resolve.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it("accepts group members that share provider and connection", async () => {
    const { pins } = fixture();
    const result = await pins.pin(
      "user",
      input([group("g", [agent("a"), agent("b")])]),
      null,
    );
    expect(result.nodes).toHaveLength(1);
  });

  it("refuses group members on different connections or on a non-session provider", async () => {
    const members = [
      agent("a", { configuration: configuration({ name: "first" }) }),
      agent("b", { configuration: configuration({ name: "second" }) }),
    ];
    const { pins } = fixture({
      first: connection("one", "codex_cli"),
      second: connection("two", "codex_cli"),
    });
    await expect(
      pins.pin("user", input([group("g", members)]), null),
    ).rejects.toMatchObject({
      issues: [
        { nodeId: "b", port: "connectionId", reason: "groupConfiguration" },
      ],
    });
    const api = fixture({ Profile: connection("c", "anthropic") });
    await expect(
      api.pins.pin("user", input([group("g", [agent("a")])]), null),
    ).rejects.toBeInstanceOf(AgentPlanValidationError);
  });

  it("refuses run options the provider does not allow, unless the saved node had them", async () => {
    const { pins } = fixture();
    const template = (
      access: AgentRunOptions["access"],
    ): AgentPlanConfiguration => {
      const base = configuration();
      return { ...base, template: { ...base.template, run: run(access) } };
    };
    const node = agent("a", { configuration: template("workspace_write") });
    await expect(pins.pin("user", input([node]), null)).rejects.toBeInstanceOf(
      AgentError,
    );
    await expect(
      pins.pin("user", input([node]), previousPlan([node])),
    ).resolves.toBeDefined();
    await expect(
      pins.pin(
        "user",
        input([agent("a", { configuration: template("yolo") })]),
        null,
      ),
    ).resolves.toBeDefined();
  });
});
