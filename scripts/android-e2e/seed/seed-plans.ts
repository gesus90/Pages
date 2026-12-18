import { mkdir, realpath, stat } from "node:fs/promises";

import { readPlanInput } from "../../../backend/agents/AgentPlanInput";
import { AgentPlanRepository } from "../../../backend/database/repositories/agent/AgentPlanRepository";
import { AgentPlanTeamRepository } from "../../../backend/database/repositories/agent/AgentPlanTeamRepository";
import { agentModelKey } from "../../../definition/AgentPlanConfiguration";
import { DEFAULT_AGENT_RUN_OPTIONS } from "../../../definition/AgentConfiguration";

import {
  E2E_ACCOUNTS,
  E2E_DEPARTMENTS,
  E2E_GROUPS,
  E2E_PLANS,
  E2E_PROJECTS,
  E2E_SIMULATION,
} from "./e2e-fixtures";

import type { AgentPlan } from "../../../definition/AgentPlan";
import type { AgentPlanTeam } from "../../../definition/AgentPlanTeam";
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

function stepNode(
  id: string,
  instruction: string,
  position: { readonly x: number; readonly y: number },
): Record<string, unknown> {
  return {
    id,
    type: "agent",
    x: position.x,
    y: position.y,
    agentId: E2E_PLANS.profile.id,
    personalAgentId: null,
    instruction,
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
        run: DEFAULT_AGENT_RUN_OPTIONS,
      },
    },
  };
}

function flowEdge(from: string, to: string): Record<string, string> {
  return { from, to, fromPort: "flow-out", toPort: "flow-in" };
}

/**
 * Start, an optional simulated agent step and End.
 * @param name - Name of the plan.
 * @param workspaceId - The workspace of the project.
 * @param instruction - Instruction of the agent step, or `null` for a plan without one.
 */
function planDefinition(
  name: string,
  workspaceId: string,
  instruction: string | null,
): unknown {
  const stepIds = instruction === null ? [] : ["analyse"];
  const chain = ["start", ...stepIds, "end"];
  return {
    name,
    workspaceId,
    usage: "workspace",
    projectId: E2E_PROJECTS.platform.id,
    sharing: { isGlobal: false, targets: [] },
    globals: {},
    nodes: [
      { id: "start", type: "start", x: 40, y: 80 },
      ...(instruction === null
        ? []
        : [stepNode("analyse", instruction, { x: 300, y: 80 })]),
      { id: "end", type: "end", x: 560, y: 80 },
    ],
    edges: chain.slice(1).map((to, index) => flowEdge(chain[index] ?? "", to)),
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
    project_id: E2E_PROJECTS.platform.id,
    registered_by: E2E_ACCOUNTS.admin.id,
  });
  return E2E_PLANS.workspace.id;
}

async function savePlan(
  context: SeedContext,
  plan: {
    readonly id: string;
    readonly definition: unknown;
    readonly departmentId: string | null;
    readonly teams: readonly AgentPlanTeam[];
  },
): Promise<void> {
  const input = readPlanInput(plan.definition);
  const stored: AgentPlan = {
    ...input,
    id: plan.id,
    ownerId: E2E_ACCOUNTS.admin.id,
    projectId: E2E_PROJECTS.platform.id,
    revision: 1,
    departmentId: plan.departmentId,
  };
  await new AgentPlanRepository(context.database).save(
    stored,
    true,
    (transaction) =>
      new AgentPlanTeamRepository(transaction).replace(plan.id, plan.teams),
    E2E_ACCOUNTS.admin.id,
  );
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
    targetId: E2E_GROUPS.platformTeam.id,
    canRead: true,
    canEdit: false,
    canRun: true,
  },
];

/**
 * Writes the agent definition and workspace the plans need, and three plans.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * The shared plan and the administrator's plan have no agent step, so a run
 * finishes on its own without a provider and sends the notification of a
 * successful run. The plan with an agent step names the simulated model: the
 * simulation refuses every agent session, so that run ends as failed, which
 * gives the notification of a failed run. The shared plans are open to the
 * plan group and to the department E2E Entwicklung (the user may read, change
 * and run them); the administrator's plan has no team. Plan definitions go
 * through the parser the application uses, so an invalid graph fails the seed.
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
  await savePlan(context, {
    id: E2E_PLANS.shared.id,
    definition: planDefinition(E2E_PLANS.shared.name, workspaceId, null),
    departmentId: E2E_DEPARTMENTS.development.id,
    teams: SHARED_TEAMS,
  });
  await savePlan(context, {
    id: E2E_PLANS.adminOnly.id,
    definition: planDefinition(E2E_PLANS.adminOnly.name, workspaceId, null),
    departmentId: null,
    teams: [],
  });
  await savePlan(context, {
    id: E2E_PLANS.agentStep.id,
    definition: planDefinition(
      E2E_PLANS.agentStep.name,
      workspaceId,
      E2E_PLANS.agentStep.instruction,
    ),
    departmentId: E2E_DEPARTMENTS.development.id,
    teams: SHARED_TEAMS,
  });
  return { agentDefinitions: 1, workspaces: 1, plans: 3 };
}
