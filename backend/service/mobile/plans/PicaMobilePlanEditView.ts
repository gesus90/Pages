import { savedPlanStructure } from "@/backend/service/agents/AgentPlanPreparation";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";
import { planStacks } from "@/definition/AgentPlanStack";
import { canRunPlan } from "@/definition/AgentPlanTeam";

import { toPicaMobileRunStatus } from "../PicaMobileRunMapping";
import { toSavedPlanFlow } from "./PicaMobilePlanFlow";
import { PicaMobilePlanModels } from "./PicaMobilePlanModels";
import { truncatePlanText } from "./PicaMobilePlanRows";

import type { AgentDefinitionChoice } from "@/definition/AgentAvailability";
import type {
  AgentPlanSources,
  AgentPlanStep,
  AgentPlanTask,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";
import type { AgentPlanStackEntry } from "@/definition/AgentPlanStack";
import type {
  PicaMobilePlanEditPayload,
  PicaMobilePlanStackEntry,
  PicaMobilePlanTicket,
} from "@/definition/PicaMobilePlanEdit";

/** The account's workspace choices used in the mobile editor. */
export type PlanChoices = Pick<
  AgentPlanSources,
  "agents" | "tasks" | "phases" | "models"
>;

/** A ticket as shown both in a stack and in search results. */
export function toTicket(task: AgentPlanTask): PicaMobilePlanTicket {
  return {
    id: task.id,
    key: task.key,
    title: truncatePlanText(task.title),
    statusKey: task.statusKey,
    statusName: task.statusName,
    isDone: task.isDone,
  };
}

function toStackEntry(
  entry: AgentPlanStackEntry,
  tasks: ReadonlyMap<string, AgentPlanTask>,
): PicaMobilePlanStackEntry {
  if (entry.type === "task") {
    const task = tasks.get(entry.taskId);

    return {
      id: entry.id,
      type: "task",
      taskId: entry.taskId,
      ticket: task === undefined ? null : toTicket(task),
    };
  }

  if (entry.type === "parameter") {
    return {
      id: entry.id,
      type: "parameter",
      name: truncatePlanText(entry.name),
    };
  }

  return {
    id: entry.id,
    type: "asset",
    name: truncatePlanText(entry.file.fileName),
  };
}

/** The name an agent node shows on the plan page: its pinned name, else its agent's. */
function agentName(
  step: AgentPlanStep,
  agents: readonly AgentDefinitionChoice[],
): string | null {
  return (
    step.configuration?.name ??
    agents.find((agent) => agent.id === step.agentId)?.name ??
    null
  );
}

/** State, newest run and the continuation of the plan page's control. */
function controlFields(
  control: AgentPlanControl,
): Omit<
  PicaMobilePlanEditPayload,
  "planId" | "name" | "revision" | "canEdit" | "canRun" | "flow" | "stacks"
> {
  const { status, resumeBlock } = control;

  return {
    state: isActivePlanRun(status) ? status : "idle",
    latestRun:
      status === "idle"
        ? null
        : {
            ...(control.runId === null ? {} : { runId: control.runId }),
            status: toPicaMobileRunStatus(status),
          },
    canPlay: control.canPlay,
    canRestart: control.canRestart === true,
    canResume: control.canResume,
    ...(control.resumeKind === undefined
      ? {}
      : { resumeKind: control.resumeKind }),
    ...(resumeBlock === undefined
      ? {}
      : {
          resumeBlock: {
            code: resumeBlock.code,
            action: resumeBlock.action,
            ...(resumeBlock.holderRunId === undefined
              ? {}
              : { holderRunId: resumeBlock.holderRunId }),
          },
        }),
  };
}

/** Projects only the saved fields a client requested, using its current plan sources. */
export function toPlanEdit(
  plan: AgentPlanView,
  control: AgentPlanControl,
  choices: PlanChoices,
  withModels: boolean,
): PicaMobilePlanEditPayload {
  const tasks = new Map(choices.tasks.map((task) => [task.id, task]));
  const structure = savedPlanStructure(plan, (step) =>
    agentName(step, choices.agents),
  );
  const models = withModels ? new PicaMobilePlanModels(plan, choices) : null;

  return {
    planId: plan.id,
    name: truncatePlanText(plan.name),
    revision: plan.revision,
    canEdit: plan.canEdit,
    canRun: canRunPlan(plan),
    ...controlFields(control),
    flow: toSavedPlanFlow(
      structure,
      models ? (id) => models.fields(id) : undefined,
    ),
    stacks: planStacks(plan).map((stack) => ({
      id: stack.id,
      name: truncatePlanText(stack.name),
      entries: stack.entries.map((entry) => toStackEntry(entry, tasks)),
    })),
  };
}
