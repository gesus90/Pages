import { createHash } from "node:crypto";

import { requireIdlePlan } from "@/backend/database/repositories/agent/AgentPlanDeletionGuard";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { editablePlanInput } from "@/backend/service/agents/AgentPlanWriteOperations";
import { consumerModels } from "@/definition/AgentModelConsumers";
import { isReasoningBadgeLevel } from "@/definition/AgentModelIdentity";
import {
  copyPlanConfiguration,
  planSavedModel,
  planStepWithModel,
  planTargetModels,
} from "@/definition/AgentPlanConfiguration";
import {
  allPlanSteps,
  mapPlanSteps,
  planMemberProviderRefusal,
} from "@/definition/AgentPlanGroup";
import { findPlanStep } from "@/definition/AgentPlanGroupEdit";
import { effectivePlanTarget } from "@/definition/AgentPlanTarget";

import type { AgentPlanService } from "@/backend/service/agents/AgentPlanService";
import type { AgentProviderId } from "@/definition/AgentConnection";
import type { ReasoningBadgeLevel } from "@/definition/AgentModelIdentity";
import type {
  AgentPlanInput,
  AgentPlanSources,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type { PlanStepLocation } from "@/definition/AgentPlanGroupEdit";
import type { PageAgentModel } from "@/definition/PageAgent";
import type {
  PicaMobilePlanAgentFields,
  PicaMobilePlanConnection,
  PicaMobilePlanEditRequest,
  PicaMobilePlanModel,
  PicaMobilePlanModelGroup,
} from "@/definition/PicaMobilePlanEdit";
import type { RunnerModelRoute } from "@/definition/RunnerExecution";

type ModelSources = Pick<AgentPlanSources, "agents" | "models">;
type SaveRequest = Extract<
  PicaMobilePlanEditRequest,
  { type: "plan_node_save" }
>["payload"];
type SelectionProblem =
  | "not_agent_node"
  | "agent_unavailable"
  | "model_not_offered"
  | "reasoning_not_offered";

// A runner can offer the same model through several tools and accounts.
// The picker needs a stable key without exposing the runner's account details.
function runnerConnectionId(route: RunnerModelRoute): string {
  const key = JSON.stringify([
    route.connectionId,
    route.workspaceId,
    route.tool,
    route.accountId,
  ]);
  return `runner-${createHash("sha256").update(key).digest("hex")}`;
}

function connectionId(
  selection: Pick<PageAgentModel, "runnerRoute" | "connectionId">,
): string | undefined {
  return selection.runnerRoute
    ? runnerConnectionId(selection.runnerRoute)
    : selection.connectionId;
}

// Without a known provider the field stays absent; a model name never decides it.
function connection(
  id: string,
  model: PageAgentModel,
  provider: AgentProviderId | null,
): PicaMobilePlanConnection {
  return {
    connectionId: id,
    connectionName: model.connectionName ?? id,
    location: model.runnerRoute ? "remote" : (model.location ?? "local"),
    ...(provider ? { provider } : {}),
  };
}

// The account no longer sees this connection, so a runner keeps its name hidden.
function withdrawnConnection(
  id: string,
  configuration: AgentPlanConfiguration,
  provider: AgentProviderId | null,
): PicaMobilePlanConnection {
  return {
    connectionId: id,
    connectionName: configuration.runnerRoute ? "" : id,
    location: configuration.runnerRoute ? "remote" : "local",
    ...(provider ? { provider } : {}),
  };
}

function efforts(model: PageAgentModel): readonly ReasoningBadgeLevel[] {
  return model.reasoning === "levels"
    ? model.reasoningEfforts.filter(isReasoningBadgeLevel)
    : [];
}

function offersEffort(model: PageAgentModel, effort: string | null): boolean {
  return (
    effort === null ||
    (isReasoningBadgeLevel(effort) && efforts(model).includes(effort))
  );
}

function savedModel(
  configuration: AgentPlanConfiguration,
  choices: readonly PageAgentModel[],
  listed?: PageAgentModel,
): PicaMobilePlanModel | null {
  const id = connectionId(listed ?? configuration);
  if (!id || !configuration.model) return null;
  // A withdrawn model keeps the provider saved with its step, not another model's.
  const provider = listed?.provider ?? configuration.provider;
  // A withdrawn model may still have a visible connection in this account.
  const visible = listed ?? choices.find((entry) => connectionId(entry) === id);
  const source = visible
    ? connection(id, visible, provider)
    : withdrawnConnection(id, configuration, provider);
  return {
    ...source,
    model: listed?.model ?? configuration.model,
    label: listed?.modelName ?? listed?.name ?? configuration.model,
  };
}

// A grant or the catalog can change between reading sources and saving.
function writeProblem(error: unknown): SelectionProblem {
  if (error instanceof AgentError) {
    if (error.code === "plan_access_denied") throw new AgentError("forbidden");
    if (
      error.code === "plan_model_unavailable" ||
      error.code === "plan_remote_unavailable"
    )
      return "model_not_offered";
    if (error.code === "plan_reasoning_unsupported")
      return "reasoning_not_offered";
  }
  if (error instanceof AgentExecutionError) {
    if (error.code === "reasoningUnsupported") return "reasoning_not_offered";
    if (
      error.code === "modelUnavailable" ||
      error.code === "connectionUnavailable" ||
      error.code === "accessUnverified" ||
      error.code === "accessDenied"
    )
      return "model_not_offered";
  }
  throw error;
}

/** The plan editor's account, target and group filters for one mobile request. */
export class PicaMobilePlanModels {
  private readonly plan: AgentPlanView;
  private readonly sources: ModelSources;
  private readonly models: readonly PageAgentModel[];

  /** Uses only the catalog the signed-in account received for this plan's workspace. */
  public constructor(plan: AgentPlanView, sources: ModelSources) {
    this.plan = plan;
    this.sources = sources;
    this.models = consumerModels("plan", sources.models ?? []).filter(
      (model) =>
        (model.connectionId ?? "") !== "" || model.runnerRoute !== undefined,
    );
  }

  /** Lists a connection only where at least one node can choose its models. */
  public connections(): readonly PicaMobilePlanModelGroup[] {
    const groups = new Map<string, PageAgentModel[]>();
    for (const model of this.models) {
      const id = connectionId(model);
      if (!id) continue;
      const group = groups.get(id) ?? [];
      group.push(model);
      groups.set(id, group);
    }
    const steps = allPlanSteps(this.plan);
    const nodes = steps
      .map((step) => findPlanStep(this.plan, step.id))
      .filter((node) => node !== null)
      .filter((node) => this.configuration(node) !== null);
    const connections: PicaMobilePlanModelGroup[] = [];
    for (const [id, models] of groups) {
      const first = models[0];
      const nodeIds = nodes
        .filter((node) => this.offered(node, [first]).length > 0)
        .map((node) => node.step.id);
      if (nodeIds.length === 0) continue;
      connections.push({
        ...connection(id, first, first.provider),
        ...(nodeIds.length === steps.length ? {} : { nodeIds }),
        models: models.map((model) => ({
          model: model.model,
          label: model.modelName ?? model.name,
          reasoningEfforts: efforts(model),
        })),
      });
    }
    return connections;
  }

  /** Preserves the node's saved level even when the account can no longer choose it. */
  public fields(nodeId: string): PicaMobilePlanAgentFields {
    const node = findPlanStep(this.plan, nodeId);
    const configuration = node && this.configuration(node);
    if (!node || !configuration) {
      return { model: null, reasoningEffort: null, reasoningOffered: false };
    }
    const choices = this.offered(node, this.models);
    const listed = planSavedModel(choices, configuration)?.model;
    const { reasoningEffort } = configuration;
    return {
      model: savedModel(configuration, choices, listed),
      reasoningEffort,
      reasoningOffered:
        listed !== undefined && offersEffort(listed, reasoningEffort),
    };
  }

  /** Checks the pair again against this account's sources and saves only an explicit change. */
  public async save(
    request: SaveRequest,
    userId: string,
    service: Pick<AgentPlanService, "save">,
  ): Promise<SelectionProblem | "saved" | "unchanged"> {
    const proposed = this.propose(request);
    if (typeof proposed === "string") return proposed;
    if (proposed === null) return "unchanged";
    try {
      // The web editor permits paused runs. The mobile contract also
      // excludes a run that reached pause between control and commit.
      await service.save(userId, this.plan.id, proposed, requireIdlePlan);
      return "saved";
    } catch (error: unknown) {
      return writeProblem(error);
    }
  }

  private propose(
    request: SaveRequest,
  ): AgentPlanInput | SelectionProblem | null {
    const node = findPlanStep(this.plan, request.nodeId);
    if (!node) return "not_agent_node";
    const configuration = this.configuration(node);
    if (!configuration) return "agent_unavailable";
    const { model, reasoningEffort } = request;
    const choice = this.offered(node, this.models).find(
      (entry) =>
        entry.model === model.model &&
        connectionId(entry) === model.connectionId,
    );
    if (!choice) return "model_not_offered";
    if (!offersEffort(choice, reasoningEffort)) return "reasoning_not_offered";
    const changed = planStepWithModel(
      node.step,
      configuration,
      choice,
      reasoningEffort,
    );
    if (JSON.stringify(node.step) === JSON.stringify(changed)) return null;
    return mapPlanSteps(editablePlanInput(this.plan), (step) =>
      step.id === request.nodeId ? changed : step,
    );
  }

  private configuration(node: PlanStepLocation): AgentPlanConfiguration | null {
    if (node.step.configuration) return node.step.configuration;
    const source = this.sources.agents.find(
      (agent) => agent.id === node.step.agentId,
    );
    return source ? copyPlanConfiguration(source) : null;
  }

  private offered(
    node: PlanStepLocation,
    models: readonly PageAgentModel[],
  ): readonly PageAgentModel[] {
    const { step, group } = node;
    const choices = planTargetModels(
      models,
      effectivePlanTarget(step, this.plan),
    );
    if (!group) return choices;
    return choices.filter(
      (model) =>
        planMemberProviderRefusal(
          group,
          step.id,
          model.provider,
          this.sources.agents,
        ) === null,
    );
  }
}
