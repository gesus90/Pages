import { describe, expect, it, vi } from "vitest";

import type { Mock, MockInstance } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import { authorizeLocalRunnerSource } from "./AgentPlanLocalRunnerAuthorization";
import { AgentParameterService } from "./AgentParameterService";
import { AgentPlanScriptPreparation } from "./AgentPlanScriptPreparation";
import { AgentProfileService } from "./AgentProfileService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentPlan } from "@/definition/AgentPlan";
import type { AgentProfile } from "@/definition/AgentProfile";
import type { ResolvedAgentWorkspace } from "@/definition/AgentWorkspace";
import type { AgentPlanAccess } from "./AgentPlanAccess";
import type { PreparedAgentParameters } from "./AgentParameterService";
import type { RemotePlanStep } from "./AgentPlanRemoteExecution";
import type { AgentPlanStepSnapshot } from "./AgentPlanSnapshot";
import type { AgentPlanScriptSnapshot } from "./AgentPlanScriptPreparation";

type LocalSource = NonNullable<RemotePlanStep["localSource"]>;

const connection: AgentConnectionRecord = {
  isActive: true,
  id: "connection",
  name: "Connection",
  provider: "codex_cli",
  hasApiKey: false,
  testModel: null,
  reasoningEffort: null,
  cliLoggedInAt: null,
  cliAccountLabel: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const profile: AgentProfile = {
  id: "agent",
  name: "Agent",
  connectionId: "connection",
  model: "model",
  reasoningEffort: null,
  isActive: true,
  purposes: ["agent"],
  targets: [],
};

const workspace: ResolvedAgentWorkspace = {
  id: "workspace",
  path: "/work/a",
  directoryIdentity: "identity",
  revision: 1,
  projectId: "project",
  github: null,
};

function prepared(path = workspace.path): PreparedAgentParameters {
  return {
    parameters: {
      markdown: "",
      directory: null,
      values: { topic: { type: "text", text: "value" } },
      wikiVersions: {},
      tickets: {},
      assetInputs: [],
    },
    workspace: { ...workspace, path },
    directory: null,
    references: [],
    wiki: {},
  };
}

const plan: AgentPlan = {
  ...emptyAgentPlan(),
  id: "plan",
  ownerId: "owner",
  projectId: "project",
  workspaceId: "workspace",
  revision: 1,
};

function agentSnapshot(): AgentPlanStepSnapshot {
  return {
    step: {
      id: "step",
      type: "agent",
      x: 0,
      y: 0,
      agentId: "agent",
      personalAgentId: null,
      instruction: "",
      bindings: {},
    },
    connectionId: "connection",
    name: "Step",
    revision: 1,
    template: { markdown: "", parameters: [], directoryParameter: null },
    provider: "codex_cli",
    model: "model",
    reasoningEffort: null,
    prepared: prepared(),
    taskIds: [],
    taskVersions: {},
  };
}

const script: AgentPlanScriptSnapshot = {
  step: {
    id: "script",
    type: "script",
    x: 0,
    y: 0,
    name: "Script",
    interpreterProfileId: "interpreter",
    content: "",
    inputs: [],
    outputs: [],
    timeoutSeconds: 60,
    bindings: {},
  },
  interpreter: { id: "interpreter", name: "Shell", path: "/bin/sh" },
  workspace,
  inputs: {},
  taskIds: [],
};

interface Services {
  readonly plans: { readonly require: Mock<AgentPlanAccess["require"]> };
  readonly scripts: AgentPlanScriptPreparation;
  readonly profiles: AgentProfileService;
  readonly parameters: AgentParameterService;
  readonly reauthorize: MockInstance<AgentPlanScriptPreparation["reauthorize"]>;
  readonly resolveDefinition: MockInstance<
    AgentProfileService["resolveDefinition"]
  >;
  readonly prepare: MockInstance<AgentParameterService["prepare"]>;
}

function services(
  resolved: { connectionId?: string; model?: string } = {},
  preparedPath = workspace.path,
): Services {
  const plans = {
    require: vi.fn(async () => ({
      ...plan,
      canEdit: true,
      projectName: "Project",
      github: null,
    })),
  };
  const scriptValue: unknown = Object.create(
    AgentPlanScriptPreparation.prototype,
  );
  const profileValue: unknown = Object.create(AgentProfileService.prototype);
  const parameterValue: unknown = Object.create(
    AgentParameterService.prototype,
  );
  if (
    !(scriptValue instanceof AgentPlanScriptPreparation) ||
    !(profileValue instanceof AgentProfileService) ||
    !(parameterValue instanceof AgentParameterService)
  )
    throw new Error("no services");
  const reauthorize = vi
    .spyOn(scriptValue, "reauthorize")
    .mockResolvedValue(undefined);
  const resolveDefinition = vi
    .spyOn(profileValue, "resolveDefinition")
    .mockResolvedValue({
      profile,
      accessAgentId: "agent",
      assignment: {
        connection: {
          ...connection,
          id: resolved.connectionId ?? "connection",
        },
        model: resolved.model ?? "model",
        reasoningEffort: null,
      },
    });
  const prepare = vi
    .spyOn(parameterValue, "prepare")
    .mockResolvedValue(prepared(preparedPath));
  return {
    plans,
    scripts: scriptValue,
    profiles: profileValue,
    parameters: parameterValue,
    reauthorize,
    resolveDefinition,
    prepare,
  };
}

describe("authorizeLocalRunnerSource", () => {
  it("only rechecks the plan when the source has no script or agent", async () => {
    const fixture = services();
    await authorizeLocalRunnerSource(fixture, "user", { plan });
    expect(fixture.plans.require).toHaveBeenCalledWith("user", "plan");
    expect(fixture.reauthorize).not.toHaveBeenCalled();
    expect(fixture.resolveDefinition).not.toHaveBeenCalled();
  });

  it("reauthorizes the script of the source", async () => {
    const fixture = services();
    await authorizeLocalRunnerSource(fixture, "user", { plan, script });
    expect(fixture.reauthorize).toHaveBeenCalledWith("user", plan, script);
  });

  it("accepts an agent whose account and prepared context are unchanged", async () => {
    const fixture = services();
    const agent = agentSnapshot();
    const source: LocalSource = { plan, agent };
    await authorizeLocalRunnerSource(fixture, "user", source);
    expect(fixture.prepare).toHaveBeenCalledWith(
      "user",
      expect.objectContaining({ workspaceId: "workspace", agentId: "agent" }),
      { topic: { type: "text", text: "value" } },
      agent.template,
    );
  });

  it.each([
    { name: "connection", resolved: { connectionId: "other" } },
    { name: "model", resolved: { model: "other" } },
  ])("refuses an agent whose $name changed", async ({ resolved }) => {
    const fixture = services(resolved);
    await expect(
      authorizeLocalRunnerSource(fixture, "user", {
        plan,
        agent: agentSnapshot(),
      }),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
    expect(fixture.prepare).not.toHaveBeenCalled();
  });

  it("refuses an agent whose provider changed", async () => {
    const fixture = services();
    await expect(
      authorizeLocalRunnerSource(fixture, "user", {
        plan,
        agent: { ...agentSnapshot(), provider: "opencode" },
      }),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });

  it("refuses an agent whose prepared directories changed", async () => {
    const fixture = services({}, "/work/b");
    await expect(
      authorizeLocalRunnerSource(fixture, "user", {
        plan,
        agent: agentSnapshot(),
      }),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });
});
