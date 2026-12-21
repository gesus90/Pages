import type { AgentPlanForcedLockRelease } from "./AgentPlanForcedLockRelease";
import type { AgentPlanWorkspaceLocks } from "./AgentPlanWorkspaceLocks";
import type { AgentSessionStore } from "./sessions/AgentSessionStore";
import type { AgentWorkspaceCleanupRepository } from "@/backend/database/repositories/agent/AgentWorkspaceCleanupRepository";
import type { AgentPlanWorkGate } from "./AgentPlanWorkGate";
import type { AgentPlanStartResources } from "./AgentPlanStartResources";
import type { AgentPlanAgentTodoService } from "./AgentPlanAgentTodoService";
import type { AgentPlanStepProgressService } from "./AgentPlanStepProgressService";
import type { AgentPlanWorkspaces } from "./AgentPlanWorkspaces";
import type { AgentPlanRemoteExecution } from "./AgentPlanRemoteExecution";
import type { AgentPlanRemoteTargets } from "./AgentPlanRemoteTargets";
import type { AgentPlanRepository } from "@/backend/database/repositories/agent/AgentPlanRepository";
import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { AgentPlanInvocationRepository } from "@/backend/database/repositories/agent/AgentPlanInvocationRepository";
import type { AgentWorkspaceService } from "./AgentWorkspaceService";
import type { AgentProfileService } from "./AgentProfileService";
import type { AgentParameterService } from "./AgentParameterService";
import type { AgentPlanTasks } from "./AgentPlanTasks";
import type { AgentPlanPhases } from "./AgentPlanPhases";
import type { AgentPlanAccess } from "./AgentPlanAccess";
import type { AgentPlanPreparation } from "./AgentPlanPreparation";
import type { PlanRunEnginePort } from "./runs/PlanRunEnginePort";
import type { AgentPlanSessionGrants } from "./AgentPlanSessionAccess";
import type { AgentRunArchive } from "./AgentRunArchive";
import type { AgentPlanScripts } from "./AgentPlanScripts";
import type { AgentPlanStartRejectionRepository } from "@/backend/database/repositories/agent/AgentPlanStartRejectionRepository";
import type { AgentPlanResumeAdvisorSlot } from "./AgentPlanResumeAdvisor";
import type { PlanAssetService } from "./assets/PlanAssetService";
import type { RunStarterDirectory } from "./diagnosis/AgentPlanRunTeamReader";
import type { AgentRunDiagnosisStores } from "./diagnosis/AgentRunDiagnosisStores";
import type { AgentPlanAccessRepository } from "@/backend/database/repositories/agent/AgentPlanAccessRepository";
import type { AgentPlanAuditRepository } from "@/backend/database/repositories/agent/AgentPlanAuditRepository";
import type { AgentPlanScriptApprovalRepository } from "@/backend/database/repositories/agent/AgentPlanScriptApprovalRepository";
import type { PlanDecisionModels } from "./branching/PlanDecisionModels";

/** What the plan service and its parts work with. */
export interface PlanDependencies {
  /** The decision models model decisions may choose, and the default of the instance. */
  readonly decisionModels?: Pick<
    PlanDecisionModels,
    "list" | "defaultName" | "hasDefault"
  >;
  readonly workspaceLocks?: AgentPlanWorkspaceLocks;
  /** The administrator's emergency exit for the reservations of an ended run. */
  readonly forcedLockRelease?: Pick<
    AgentPlanForcedLockRelease,
    "preview" | "release"
  >;
  /** Durable accounting read projection, separate from run controls. */
  readonly usage?: Pick<AgentSessionStore, "listRunUsage">;
  readonly startResources?: Pick<AgentPlanStartResources, "owners">;
  /** The calls plans made to each other; absent, runs show no links between plans. */
  readonly invocations?: Pick<
    AgentPlanInvocationRepository,
    "find" | "findByTargetRun" | "pendingStarts"
  >;
  /** Changes teams and owner and records the history of plans. */
  readonly accessChanges?: AgentPlanAccessRepository;
  /** Reads the history of plans. */
  readonly planAudit?: Pick<AgentPlanAuditRepository, "list" | "lastChange">;
  /** Reads the approved script hashes of plans. */
  readonly scriptApprovals?: Pick<AgentPlanScriptApprovalRepository, "list">;
  readonly workspaceCleanup?: AgentWorkspaceCleanupRepository;
  readonly workGate?: AgentPlanWorkGate;
  /** The live progress `update_step_progress` reported. */
  readonly stepProgress?: Pick<AgentPlanStepProgressService, "listForRun">;
  /** The TODO lists CLIs reported as structured plans. */
  readonly agentTodos?: Pick<AgentPlanAgentTodoService, "listForRun">;
  readonly workspaceCatalog?: AgentPlanWorkspaces;
  readonly remoteExecution?: AgentPlanRemoteExecution;
  readonly remoteTargets?: AgentPlanRemoteTargets;
  readonly plans: AgentPlanRepository;
  readonly runs: AgentPlanRunRepository;
  readonly workspaces: AgentWorkspaceService;
  readonly profiles: AgentProfileService;
  readonly parameters: AgentParameterService;
  readonly tasks: AgentPlanTasks;
  readonly phases: AgentPlanPhases;
  readonly access: AgentPlanAccess;
  readonly preparation: AgentPlanPreparation;
  readonly engine: PlanRunEnginePort;
  /** Ends the MCP access of interrupted sessions; absent without plan sessions. */
  readonly sessions?: AgentPlanSessionGrants;
  /** Serves the prompts nodes were sent. */
  readonly archive?: AgentRunArchive;
  /** The interpreter profiles of script nodes; absent, no profile exists. */
  readonly scripts?: AgentPlanScripts;
  readonly startRejections?: AgentPlanStartRejectionRepository;
  /** The files of asset nodes and asset stack entries. */
  readonly planAssets?: PlanAssetService;
  /** Names the people who started runs, for the team-wide reading of runs. */
  readonly starters?: RunStarterDirectory;
  /** The tables of the run diagnosis; absent, there is no list, overview, timeline or log of runs. */
  readonly diagnosisStores?: AgentRunDiagnosisStores;
  /** Waits; replaced in a stand-in run so ending an open run needs no real time. */
  readonly sleep?: (milliseconds: number) => Promise<void>;
  /** How a run that ended unfinished is continued and stopped; see {@link AgentPlanResumeAdvisorSlot}. */
  readonly resumeAdvisor?: AgentPlanResumeAdvisorSlot;
}
