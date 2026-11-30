import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { planTargetIssues } from "@/definition/AgentPlanTarget";

import {
  localPlanModelSteps,
  requireRemoteModelRoute,
  validateRemoteModel,
} from "./AgentPlanRemoteModelAccess";

import type { AgentPlanInput, AgentPlanStep } from "@/definition/AgentPlan";
import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";

vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: (value: unknown) => JSON.stringify(value),
}));
vi.mock("@/definition/AgentPlanTarget", () => ({
  planTargetIssues: vi.fn(() => []),
  withInheritedPlanTarget: (plan: unknown) => plan,
}));
vi.mock("@/definition/AgentPlanGroup", () => ({
  allPlanSteps: (plan: { nodes: unknown[] }) => plan.nodes,
}));
vi.mock("@/definition/RunnerExecution", () => ({
  RUNNER_TOOL_PROVIDERS: { codex: "codex_cli" },
}));

interface StepOptions {
  readonly route?: object | null;
  readonly provider?: string;
  readonly connectionId?: string;
  readonly reasoningEffort?: string | null;
  readonly target?: object;
}

function stepOf(options: StepOptions = {}): AgentPlanStep {
  const route =
    options.route === null
      ? undefined
      : (options.route ?? { workspaceId: "w", tool: "codex" });
  return {
    id: "n",
    executionTarget: options.target ?? { kind: "remote", workspaceId: "w" },
    configuration: {
      modelProfileId: "profile",
      model: "model",
      provider: options.provider ?? "codex_cli",
      connectionId: options.connectionId,
      reasoningEffort:
        options.reasoningEffort === undefined
          ? "high"
          : options.reasoningEffort,
      runnerRoute: route,
    },
  } as unknown as AgentPlanStep;
}

function serviceOf(models: readonly object[]): AgentPlanRemoteExecution {
  return {
    sources: vi.fn().mockResolvedValue({ models, statuses: [] }),
    validateModel: vi.fn(),
  } as unknown as AgentPlanRemoteExecution;
}

const matching = {
  id: "profile",
  model: "model",
  reasoningEfforts: ["high"],
  runnerRoute: { workspaceId: "w", tool: "codex" },
};

beforeEach(() => vi.mocked(planTargetIssues).mockReturnValue([]));

describe("requireRemoteModelRoute", () => {
  it("returns a consistent route", () => {
    expect(requireRemoteModelRoute(stepOf())).toEqual({
      workspaceId: "w",
      tool: "codex",
    });
  });

  it("accepts an OpenRouter route without a tool and effort", () => {
    const step = stepOf({
      route: { workspaceId: "w" },
      provider: "openrouter",
      reasoningEffort: null,
    });
    expect(requireRemoteModelRoute(step)).toEqual({ workspaceId: "w" });
  });

  it.each([
    ["missing route", stepOf({ route: null })],
    ["connection id", stepOf({ connectionId: "c" })],
    ["provider mismatch", stepOf({ provider: "claude_code" })],
    [
      "tool-less effort",
      stepOf({ route: { workspaceId: "w" }, provider: "openrouter" }),
    ],
    ["local target", stepOf({ target: { kind: "local" } })],
    [
      "other workspace",
      stepOf({ target: { kind: "remote", workspaceId: "x" } }),
    ],
  ])("refuses %s", (label, step) => {
    expect(() => requireRemoteModelRoute(step)).toThrow(AgentError);
  });
});

describe("validateRemoteModel", () => {
  const plan = { projectId: "project" };

  it("accepts a catalogued model", async () => {
    await expect(
      validateRemoteModel(serviceOf([matching]), "user", plan, stepOf()),
    ).resolves.toBeUndefined();
  });

  it("accepts a model without a reasoning effort", async () => {
    const model = { ...matching, reasoningEfforts: [] };
    const step = stepOf({ reasoningEffort: null });
    await expect(
      validateRemoteModel(serviceOf([model]), "user", plan, step),
    ).resolves.toBeUndefined();
  });

  it("reports target issues", async () => {
    vi.mocked(planTargetIssues).mockReturnValue([
      { nodeId: "n", port: "p", problem: "bad" },
      { nodeId: "m", problem: "worse" },
    ] as never);
    const failure = await validateRemoteModel(
      serviceOf([matching]),
      "user",
      plan,
      stepOf(),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentPlanValidationError);
  });

  it.each([
    ["profile", { ...matching, id: "other" }],
    ["model", { ...matching, model: "other" }],
    ["effort", { ...matching, reasoningEfforts: ["low"] }],
    ["route", { ...matching, runnerRoute: { workspaceId: "w", tool: "x" } }],
  ])("refuses a catalog entry with another %s", async (label, model) => {
    await expect(
      validateRemoteModel(serviceOf([model]), "user", plan, stepOf()),
    ).rejects.toThrow(AgentError);
  });
});

describe("localPlanModelSteps", () => {
  it("keeps local steps and validates remote routes", async () => {
    const local = { id: "local", configuration: {} };
    const remote = stepOf();
    const service = serviceOf([]);
    const plan = {
      projectId: "project",
      nodes: [local, remote],
    } as unknown as AgentPlanInput;
    await expect(localPlanModelSteps(service, "user", plan)).resolves.toEqual([
      local,
    ]);
    expect(service.validateModel).toHaveBeenCalledWith(
      "user",
      { projectId: "project" },
      remote,
    );
  });

  it("uses an empty project id and refuses remote routes without a service", async () => {
    const remote = stepOf();
    const plan = { nodes: [remote] } as unknown as AgentPlanInput;
    const service = serviceOf([]);
    await localPlanModelSteps(service, "user", plan);
    expect(service.validateModel).toHaveBeenCalledWith(
      "user",
      { projectId: "" },
      remote,
    );
    await expect(localPlanModelSteps(undefined, "user", plan)).rejects.toThrow(
      AgentError,
    );
  });

  it("keeps a step without configuration locally", async () => {
    const bare = { id: "bare" };
    const plan = { nodes: [bare] } as unknown as AgentPlanInput;
    await expect(localPlanModelSteps(undefined, "user", plan)).resolves.toEqual(
      [bare],
    );
  });
});
