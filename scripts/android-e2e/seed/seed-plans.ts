import { mkdir, realpath, stat } from "node:fs/promises";

import { readPlanInput } from "../../../backend/agents/AgentPlanInput";
import { AgentPlanRepository } from "../../../backend/database/repositories/agent/AgentPlanRepository";
import { AgentPlanTeamRepository } from "../../../backend/database/repositories/agent/AgentPlanTeamRepository";
import { agentModelKey } from "../../../definition/AgentPlanConfiguration";
import {
  acpRunOptions,
  DEFAULT_AGENT_RUN_OPTIONS,
} from "../../../definition/AgentConfiguration";

import {
  E2E_ACCOUNTS,
  E2E_DEPARTMENTS,
  E2E_GROUPS,
  E2E_PLANS,
  E2E_PROJECTS,
  E2E_SIMULATION,
  E2E_TICKETS,
} from "./e2e-fixtures";

import type { AgentPlan } from "../../../definition/AgentPlan";
import type { AgentRunOptions } from "../../../definition/AgentConfiguration";
import type { AgentPlanTeam } from "../../../definition/AgentPlanTeam";
import type { E2ePlanKey } from "./e2e-fixtures";
import type { SeedContext, SeedCounts } from "./seed-support";

const INSERT_PROFILE = `
  INSERT INTO agent_execution_profiles (
      id,
      name,
      connection_id,
      model,
      reasoning_effort,
      is_active,
      configuration_json,
      revision
  )
  VALUES (
      $id,
      $name,
      $connection_id,
      $model,
      NULL,
      TRUE,
      $configuration_json,
      1
  );
`;

const INSERT_PROFILE_PURPOSE = `
  INSERT INTO agent_profile_purposes (
      profile_id,
      purpose
  )
  VALUES (
      $profile_id,
      'agent'
  );
`;

const INSERT_WORKSPACE = `
  INSERT INTO agent_workspaces (
      id,
      name,
      path,
      directory_identity,
      project_id,
      registered_by,
      revision
  )
  VALUES (
      $id,
      $name,
      $path,
      $directory_identity,
      $project_id,
      $registered_by,
      1
  );
`;

/** The reusable content of the agent definition: an instruction frame without parameters. */
const AGENT_CONFIGURATION = {
  scope: "person",
  tag: "",
  markdown: "Antworte kurz und sachlich.",
  projectId: null,
  accessMode: "personal",
  parameters: [],
  directoryParameter: null,
  sharing: { isGlobal: true, targets: [] },
  run: DEFAULT_AGENT_RUN_OPTIONS,
} as const;

/**
 * An agent step that writes in the workspace. Its run needs the write
 * reservation of the workspace before any step starts, so it waits, and
 * keeps running, while another run holds it.
 */
const WRITING_RUN = acpRunOptions("yolo", 0);

/** How the agent step of a plan works. */
type StepKind = "writing" | "reading";

const INSTRUCTION =
  "Fasse den Stand des Projekts E2E Projekt Sichtbar in einem Satz zusammen.";

function stepNode(
  kind: StepKind,
  position: { readonly x: number; readonly y: number },
): Record<string, unknown> {
  const run: AgentRunOptions =
    kind === "writing" ? WRITING_RUN : DEFAULT_AGENT_RUN_OPTIONS;
  return {
    id: "analyse",
    type: "agent",
    x: position.x,
    y: position.y,
    agentId: E2E_PLANS.profile.id,
    personalAgentId: null,
    instruction: INSTRUCTION,
    bindings: {},
    configuration: {
      name: E2E_SIMULATION.model,
      revision: 1,
      modelProfileId: agentModelKey(
        E2E_SIMULATION.connectionId,
        E2E_SIMULATION.model,
      ),
      connectionId: E2E_SIMULATION.connectionId,
      model: E2E_SIMULATION.model,
      provider: "openrouter",
      reasoningEffort: null,
      template: {
        markdown: AGENT_CONFIGURATION.markdown,
        parameters: [],
        directoryParameter: null,
        run,
      },
    },
  };
}

function stackNode(): Record<string, unknown> {
  const entries = E2E_TICKETS.filter(
    (ticket) => ticket.number === 210 || ticket.number === 212,
  ).map((ticket) => ({
    id: `e2e-stack-entry-${String(ticket.number)}`,
    type: "task",
    taskId: ticket.id,
  }));
  return {
    id: E2E_PLANS.fresh.stackId,
    type: "stack",
    x: 300,
    y: 80,
    name: E2E_PLANS.fresh.stackName,
    entries,
  };
}

function flowEdge(from: string, to: string): Record<string, string> {
  return { from, to, fromPort: "flow-out", toPort: "flow-in" };
}

/**
 * Start, the middle node and End.
 * @param name - Name of the plan.
 * @param workspaceId - The workspace of the project.
 * @param middle - The agent step or the stack between Start and End.
 */
function planDefinition(
  name: string,
  workspaceId: string,
  middle: Record<string, unknown>,
): unknown {
  const middleId = typeof middle.id === "string" ? middle.id : "middle";
  return {
    name,
    workspaceId,
    usage: "workspace",
    projectId: E2E_PROJECTS.visible.id,
    sharing: { isGlobal: false, targets: [] },
    globals: {},
    nodes: [
      { id: "start", type: "start", x: 40, y: 80 },
      middle,
      { id: "end", type: "end", x: 560, y: 80 },
    ],
    edges: [flowEdge("start", middleId), flowEdge(middleId, "end")],
  };
}

async function seedWorkspace(context: SeedContext): Promise<string> {
  await mkdir(context.workspaceDirectory, { recursive: true });
  // A run refuses a workspace whose stored path or identity differs from what
  // it inspects, so both are written the way the inspection reads them.
  const directory = await realpath(context.workspaceDirectory);
  const { dev, ino } = await stat(directory, { bigint: true });
  await context.database.execute(INSERT_WORKSPACE, {
    id: E2E_PLANS.workspace.id,
    name: E2E_PLANS.workspace.name,
    path: directory,
    directory_identity: `${String(dev)}:${String(ino)}`,
    project_id: E2E_PROJECTS.visible.id,
    registered_by: E2E_ACCOUNTS.admin.id,
  });
  return E2E_PLANS.workspace.id;
}

/** The teams the shared plans are open to: the department may change and run, the group may run. */
const SHARED_TEAMS: readonly AgentPlanTeam[] = [
  {
    kind: "department",
    targetId: E2E_DEPARTMENTS.development.id,
    canRead: true,
    canEdit: true,
    canRun: true,
  },
  {
    kind: "group",
    targetId: E2E_GROUPS.planTeam.id,
    canRead: true,
    canEdit: false,
    canRun: true,
  },
];

/** The middle node of each plan and whether the plan is shared with the employees. */
const PLAN_LAYOUT: Readonly<
  Record<
    E2ePlanKey,
    { readonly middle: StepKind | "stack"; readonly isShared: boolean }
  >
> = {
  holder: { middle: "writing", isShared: false },
  running: { middle: "writing", isShared: true },
  blocked: { middle: "reading", isShared: true },
  failed: { middle: "writing", isShared: true },
  team: { middle: "writing", isShared: true },
  fresh: { middle: "stack", isShared: true },
  control: { middle: "writing", isShared: true },
};

const PLAN_KEYS: readonly E2ePlanKey[] = [
  "holder",
  "running",
  "blocked",
  "failed",
  "team",
  "fresh",
  "control",
];

async function savePlan(
  context: SeedContext,
  key: E2ePlanKey,
  workspaceId: string,
): Promise<void> {
  const plan = E2E_PLANS[key];
  const layout = PLAN_LAYOUT[key];
  const middle =
    layout.middle === "stack"
      ? stackNode()
      : stepNode(layout.middle, { x: 300, y: 80 });
  const input = readPlanInput(planDefinition(plan.name, workspaceId, middle));
  const stored: AgentPlan = {
    ...input,
    id: plan.id,
    ownerId: E2E_ACCOUNTS.admin.id,
    projectId: E2E_PROJECTS.visible.id,
    revision: 1,
    departmentId: layout.isShared ? E2E_DEPARTMENTS.development.id : null,
  };
  await new AgentPlanRepository(context.database).save(
    stored,
    true,
    (transaction) =>
      new AgentPlanTeamRepository(transaction).replace(
        plan.id,
        layout.isShared ? SHARED_TEAMS : [],
      ),
    E2E_ACCOUNTS.admin.id,
  );
}

/**
 * Writes the agent definition and workspace the plans need, and the plans.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * Every agent step names the simulated model, which refuses its session, so
 * no plan ever reaches a provider. A step that writes needs the write
 * reservation of the workspace first: the seed runs let the administrator's
 * plan fail while it holds the reservation, so every later writing run
 * waits and keeps running. The reading step of E2E Plan Blockiert starts at
 * once and is refused. E2E Plan Frisch holds a stack of two tickets and never
 * ran. The shared plans are open to E2E Entwicklung and the plan group; the
 * plan holding the workspace has no team. Plan definitions go through the
 * parser the application uses, so an invalid graph fails the seed.
 */
export async function seedPlans(context: SeedContext): Promise<SeedCounts> {
  const { database } = context;
  await database.execute(INSERT_PROFILE, {
    id: E2E_PLANS.profile.id,
    name: E2E_PLANS.profile.name,
    connection_id: E2E_SIMULATION.connectionId,
    model: E2E_SIMULATION.model,
    configuration_json: JSON.stringify(AGENT_CONFIGURATION),
  });
  await database.execute(INSERT_PROFILE_PURPOSE, {
    profile_id: E2E_PLANS.profile.id,
  });
  const workspaceId = await seedWorkspace(context);
  for (const key of PLAN_KEYS) await savePlan(context, key, workspaceId);
  return { agentDefinitions: 1, workspaces: 1, plans: PLAN_KEYS.length };
}
