import path from "node:path";

import { ClaudeMonthlyBudget } from "@/backend/service/agents/sessions/ClaudeMonthlyBudget";
import { ClaudeMonthlyBudgetRepository } from "@/backend/database/repositories/agent/ClaudeMonthlyBudgetRepository";
import { canProcessRuns } from "@/backend/runtime/RunsMode";
import { AgentToolAutomaticUpdates } from "@/backend/service/agents/tools/AgentToolAutomaticUpdates";
import { AgentToolFiles } from "@/backend/service/agents/tools/AgentToolFiles";
import { AgentToolStartupService } from "@/backend/service/agents/tools/AgentToolStartupService";
import { AgentToolRebindService } from "@/backend/service/agents/tools/AgentToolRebindService";
import { AgentToolUpdateJobs } from "@/backend/service/agents/tools/AgentToolUpdateJobs";
import { AgentToolUpdateScheduler } from "@/backend/service/agents/tools/AgentToolUpdateScheduler";
import { CatalogProviderClient } from "@/backend/agents/catalog/CatalogProviderClient";
import { AgentCatalogRefresh } from "@/backend/service/agents/AgentCatalogRefresh";
import { AgentCatalogService } from "@/backend/service/agents/AgentCatalogService";
import { AgentCatalogScheduler } from "@/backend/service/agents/AgentCatalogScheduler";
import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";
import { AgentCliLoginService } from "@/backend/service/agents/AgentCliLoginService";
import { AgentConnectionService } from "@/backend/service/agents/AgentConnectionService";
import { AgentOperationRegistry } from "@/backend/service/agents/AgentOperationRegistry";
import { currentAgentSimulationMode } from "@/backend/agents/simulation/AgentSimulationMode";
import { currentQuotaSimulation } from "@/backend/agents/simulation/QuotaSimulation";
import { simulationGuardedFetch } from "@/backend/agents/simulation/SimulatedPlanExecution";
import { CatalogHttpClient } from "@/backend/agents/catalog/CatalogHttpClient";
import { OpenRouterProvider } from "@/backend/agents/providers/OpenRouterProvider";
import { ProviderHttpClient } from "@/backend/agents/providers/ProviderHttpClient";
import { ZaiCodingPlanUsageClient } from "@/backend/agents/providers/ZaiCodingPlanUsageClient";
import { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import { UserGroupRepository } from "@/backend/database/repositories/UserGroupRepository";
import { AgentConnectionAccess } from "@/backend/service/agents/AgentConnectionAccess";
import { AgentQuotaCardOrderRepository } from "@/backend/database/repositories/agent/AgentQuotaCardOrderRepository";
import { QuotaMeasurementRepository } from "@/backend/database/repositories/agent/QuotaMeasurementRepository";
import { AgentQuotaCardOrderService } from "@/backend/service/agents/AgentQuotaCardOrderService";
import { AgentQuotaService } from "@/backend/service/agents/AgentQuotaService";
import { AntigravityQuotaProbe } from "@/backend/service/agents/AntigravityQuotaProbe";
import { AntigravityQuotaService } from "@/backend/service/agents/AntigravityQuotaService";
import { ClaudeQuotaProbe } from "@/backend/service/agents/ClaudeQuotaProbe";
import { ClaudeQuotaService } from "@/backend/service/agents/ClaudeQuotaService";
import { CodexQuotaProbe } from "@/backend/service/agents/CodexQuotaProbe";
import { CodexQuotaService } from "@/backend/service/agents/CodexQuotaService";
import { CodexResetCreditService } from "@/backend/service/agents/CodexResetCreditService";
import { OpenRouterQuotaProbe } from "@/backend/service/agents/OpenRouterQuotaProbe";
import { OpenRouterQuotaService } from "@/backend/service/agents/OpenRouterQuotaService";
import { QuotaConnectionAccess } from "@/backend/service/agents/QuotaConnectionAccess";
import { QuotaMeasurementService } from "@/backend/service/agents/QuotaMeasurementService";
import { ZaiCodingPlanQuotaProbe } from "@/backend/service/agents/ZaiCodingPlanQuotaProbe";
import { ZaiCodingPlanQuotaService } from "@/backend/service/agents/ZaiCodingPlanQuotaService";
import { LocalSessions } from "@/backend/agents/local/LocalSessions";
import { ChatRequestRegistry } from "@/backend/service/chat/ChatRequestRegistry";
import { AgentAssignmentRepository } from "@/backend/database/repositories/agent/AgentAssignmentRepository";
import { AgentAssignmentService } from "@/backend/service/agents/AgentAssignmentService";

import { startOpenRouterPrices } from "./agent-price-services.server";
import { createAgentConfigurationServices } from "./agent-workspace-services.server";
import { createRemoteServices } from "./remote-services.server";
import { createRunnerServices } from "./runner-services.server";
import { createChatDecisionServices } from "./chat-decision-services.server";
import { createSpeechServices } from "./speech-services.server";
import {
  createExecutions,
  createGitHubCredentials,
  createCliRuntime,
  createAcpResources,
  createSimulation,
} from "./agent-execution-runtime.server";
import { startEnvironmentMaintenance } from "./plan-agent-services.server";

import type { PagesEventPublisher } from "@/backend/service/events/PagesEventPublisher";
import type { AcpResourceScheduler } from "@/backend/service/agents/AcpResourceScheduler";
import type { AgentCliRuntime } from "@/backend/agents/cli/AgentCliRuntime";
import type { AgentCheckService } from "@/backend/service/agents/AgentCheckService";
import type { OpenCodeProviderLinks } from "@/backend/service/agents/OpenCodeProviderLinks";
import type { PlanAssetReferences } from "@/backend/service/agents/assets/PlanAssetReferences";
import type { AgentPlanGitHubCredentials } from "@/backend/service/agents/AgentPlanGitHubCredentials";
import type { CliGitHubCredentials } from "@/backend/agents/cli/CliGitHubCredentials";
import type { AcpRecoveryScope } from "@/backend/service/agents/resources/AcpLeaseAdmission";
import type { AgentGitBridgeSetting } from "@/backend/config/AgentGitBridgeConfig";
import type { AgentToolManagerService } from "@/backend/service/agents/tools/AgentToolManagerService";
import type { AcpResourceOptions } from "@/definition/AcpResource";
import type { AgentTicketAssetDependencies } from "@/backend/service/agents/AgentTicketAssetService";
import type { Database } from "@/backend/database/Database";
import type { PlanExecution } from "@/backend/agents/AgentPlanExecution";
import type { AgentSimulationMode } from "@/backend/agents/simulation/AgentSimulationMode";
import type { AgentConfigurationApplicationServices } from "./agent-workspace-services.server";
import type { RemoteApplicationServices } from "./remote-services.server";
import type { RunnerApplicationServices } from "./runner-services.server";
import type { ChatDecisionApplicationServices } from "./chat-decision-services.server";
import type { SpeechApplicationServices } from "./speech-services.server";

export interface AgentApplicationServices
  extends
    AgentConfigurationApplicationServices,
    RemoteApplicationServices,
    RunnerApplicationServices,
    ChatDecisionApplicationServices,
    SpeechApplicationServices {
  readonly agentToolManagerService: AgentToolManagerService;
  readonly agentToolStartupService: AgentToolStartupService;
  readonly agentToolRebindService: AgentToolRebindService;
  /** Starts single tool updates bound to the target the Tools page showed. */
  readonly agentToolUpdateJobs: AgentToolUpdateJobs;
  /** The setting of the daily automatic updates and the run it leads to. */
  readonly agentToolAutomaticUpdates: AgentToolAutomaticUpdates;
  /** Searches compatible tool releases once per day and starts the automatic updates at their time. */
  readonly agentToolUpdateScheduler: AgentToolUpdateScheduler;
  readonly acpResourceScheduler: AcpResourceScheduler;
  readonly agentAssignmentService: AgentAssignmentService;
  readonly agentCatalogService: AgentCatalogService;
  readonly agentCatalogScheduler: AgentCatalogScheduler;
  readonly agentConnectionService: AgentConnectionService;
  readonly agentCheckService: AgentCheckService;
  readonly agentCliLoginService: AgentCliLoginService;
  /** Text runs of the chat; parallel chats share a verified connection. */
  /** The scope of every connection, checked again before each Pica bridge call. */
  readonly agentConnectionAccess: AgentConnectionAccess;
  /** Quota cards of the provider connections a person may use. */
  readonly quotaService: AgentQuotaService;
  /** Redeems the reset credit of a Codex account for an administrator. */
  readonly codexResetCreditService: CodexResetCreditService;
  /** Current scope of the connections whose quota cards an account may see. */
  readonly quotaConnectionAccess: QuotaConnectionAccess;
  /** The order in which a person arranged the quota cards, kept per account. */
  readonly quotaCardOrderService: AgentQuotaCardOrderService;
  /**
   * Running chat answers may use several model calls.
   * Shutdown cancels them before the database closes.
   */
  readonly chatRequests: ChatRequestRegistry;
  readonly agentPlanExecution: PlanExecution;
  /** The agent simulation; inactive outside development. */
  readonly agentSimulation: AgentSimulationMode;
  /** Signed references through which a runner reaches a plan asset; `null` without a plan asset store. */
  readonly agentPlanAssetReferences: PlanAssetReferences | null;
  readonly localSessions?: LocalSessions | null;
  /** Server-only project credentials, resolved live for YOLO plan nodes. */
  readonly agentPlanGitHubCredentials: AgentPlanGitHubCredentials;
  /** Checks changed API credentials and activates the independent OpenCode free catalog. */
  readonly openCodeProviderLinks: OpenCodeProviderLinks;
  /** Temporary native gh credentials, also cleaned during interrupted-run recovery. */
  readonly agentCliGitHubCredentials: CliGitHubCredentials;
}

function createQuotaAccessServices(input: {
  readonly repository: AgentConnectionRepository;
  readonly authorization: AuthorizationRepository;
  readonly groups: UserGroupRepository;
  readonly runtime: AgentCliRuntime;
  readonly codexProbe: CodexQuotaProbe;
}): Pick<
  AgentApplicationServices,
  "codexResetCreditService" | "quotaConnectionAccess"
> {
  const { repository, authorization, groups, runtime, codexProbe } = input;
  return {
    codexResetCreditService: new CodexResetCreditService({
      connections: repository,
      authorization,
      groups,
      reader: runtime,
      probe: codexProbe,
    }),
    quotaConnectionAccess: new QuotaConnectionAccess({
      connections: repository,
      authorization,
      groups,
    }),
  };
}

function createConnectionAccess(input: {
  readonly database: Database;
  readonly repository: AgentConnectionRepository;
  readonly authorization: AuthorizationRepository;
  readonly groups: UserGroupRepository;
}): AgentConnectionAccess {
  return new AgentConnectionAccess({
    connections: input.repository,
    claudeBudget: new ClaudeMonthlyBudget(
      new ClaudeMonthlyBudgetRepository(input.database),
    ),
    authorization: input.authorization,
    groups: input.groups,
  });
}

/**
 * The connection scope check, the quota page and the decision model, which
 * share one reading of the groups; the quota page asks Claude, Codex and
 * Antigravity through the CLI runtime, and OpenRouter and the Z.AI Coding
 * Plan over HTTP.
 */
function createAccessServices(
  database: Database,
  repository: AgentConnectionRepository,
  cipher: InstanceSecretCipher,
  runtime: AgentCliRuntime,
): {
  readonly access: AgentConnectionAccess;
  readonly quotaService: AgentQuotaService;
  readonly codexResetCreditService: CodexResetCreditService;
  readonly quotaConnectionAccess: QuotaConnectionAccess;
} & ChatDecisionApplicationServices {
  const groups = new UserGroupRepository(database);
  const authorization = new AuthorizationRepository(database);
  const measurements = new QuotaMeasurementService(
    new QuotaMeasurementRepository(database),
  );
  // The cards and the redemption share this probe, so a redemption can make
  // the next query of a card ask Codex anew.
  const codexProbe = new CodexQuotaProbe({
    measurements,
    reader: runtime,
    repository: repository.codexQuotas(),
  });
  return {
    ...createQuotaAccessServices({
      repository,
      authorization,
      groups,
      runtime,
      codexProbe,
    }),
    access: createConnectionAccess({
      database,
      repository,
      authorization,
      groups,
    }),
    quotaService: new AgentQuotaService({
      measurements,
      claude: new ClaudeQuotaService({
        connections: repository,
        authorization,
        groups,
        probe: new ClaudeQuotaProbe({
          measurements,
          reader: currentQuotaSimulation() ?? runtime,
          repository: repository.quotas(),
        }),
      }),
      codex: new CodexQuotaService({
        connections: repository,
        authorization,
        groups,
        probe: codexProbe,
      }),
      antigravity: new AntigravityQuotaService({
        connections: repository,
        authorization,
        groups,
        probe: new AntigravityQuotaProbe({
          measurements,
          reader: runtime,
          repository: repository.antigravityQuotas(),
        }),
      }),
      openRouter: new OpenRouterQuotaService({
        connections: repository,
        authorization,
        groups,
        probe: new OpenRouterQuotaProbe({
          connections: repository,
          cipher,
          provider:
            currentQuotaSimulation() ??
            new OpenRouterProvider(
              new ProviderHttpClient(
                simulationGuardedFetch(currentAgentSimulationMode()),
              ),
            ),
        }),
      }),
      zaiCodingPlan: new ZaiCodingPlanQuotaService({
        connections: repository,
        authorization,
        groups,
        probe: new ZaiCodingPlanQuotaProbe({
          measurements,
          reader: runtime,
          client: new ZaiCodingPlanUsageClient(
            simulationGuardedFetch(currentAgentSimulationMode()),
          ),
        }),
      }),
    }),
    ...createChatDecisionServices({
      database,
      connections: repository,
      cipher,
      groups,
    }),
  };
}

/** Instance paths, recovery scope and authorized content readers shared by execution roles. */
export interface AgentServiceResources {
  readonly events?: PagesEventPublisher;
  readonly recoveryScope?: AcpRecoveryScope;
  readonly configPath?: string;
  readonly acpOptions?: Partial<AcpResourceOptions>;
  /** Host Git routes an operator configured for single plan steps. */
  readonly gitBridges?: readonly AgentGitBridgeSetting[];
  readonly agentsDirectory: string;
  readonly ticketAssets: AgentTicketAssetDependencies;
}

/** Shares one refresh worker and operation registry between catalog reads and its scheduler. */
function createAgentCatalogServices(
  repository: AgentConnectionRepository,
  refresh: AgentCatalogRefresh,
  operations: AgentOperationRegistry,
): Pick<
  AgentApplicationServices,
  "agentCatalogService" | "agentCatalogScheduler"
> {
  return {
    agentCatalogService: new AgentCatalogService(
      repository,
      refresh,
      operations,
    ),
    agentCatalogScheduler: new AgentCatalogScheduler(
      repository.catalogs(),
      refresh,
    ),
  };
}

function createAssignments(
  database: Database,
  repository: AgentConnectionRepository,
): Pick<AgentApplicationServices, "agentAssignmentService"> {
  return {
    agentAssignmentService: new AgentAssignmentService({
      assignments: new AgentAssignmentRepository(database),
      connections: repository,
    }),
  };
}

function createQuotaCardOrder(
  database: Database,
): Pick<AgentApplicationServices, "quotaCardOrderService"> {
  return {
    quotaCardOrderService: new AgentQuotaCardOrderService(
      new AgentQuotaCardOrderRepository(database),
    ),
  };
}

/** Creates lazy adapters and one shared login/process registry without running any checks. */
export function createAgentServices(
  database: Database,
  dataDirectory: string,
  tokenKey: Buffer,
  resources: AgentServiceResources,
): AgentApplicationServices {
  const { agentsDirectory, ticketAssets } = resources;
  const simulated = createSimulation(tokenKey, ticketAssets);
  const repository = new AgentConnectionRepository(database);
  const cipher = new InstanceSecretCipher(tokenKey);
  const operations = new AgentOperationRegistry();
  const acpResourceScheduler = createAcpResources(database, resources);
  const cli = createCliRuntime({ dataDirectory, agentsDirectory, cipher });
  const { runtime, agentToolManagerService } = cli;
  startEnvironmentMaintenance(
    database,
    dataDirectory,
    agentToolManagerService,
    resources,
  );
  const localSessions = createLocalSessions(database, dataDirectory, tokenKey, {
    resources,
    acpResourceScheduler,
    agentToolManagerService,
  });
  const configuration = createAgentConfigurationServices({
    database,
    dataDirectory,
    agentsDirectory,
    connections: repository,
    credentials: cli.store,
    operations,
    ticketAssets,
  });
  const refresh = createCatalogRefresh(repository, cipher, operations, runtime);
  startOpenRouterPrices(database);
  const { access, ...decision } = createAccessServices(
    database,
    repository,
    cipher,
    runtime,
  );
  const github = createGitHubCredentials({
    database,
    dataDirectory,
    tokenKey,
    workspaces: configuration.agentWorkspaceService,
  });
  const remote = createRemoteServices({ database, cipher });
  const executions = createExecutions({
    localSessions,
    tools: agentToolManagerService,
    resources: acpResourceScheduler,
    ...executionIsolation(dataDirectory, agentsDirectory),
    repository,
    cipher,
    operations,
    ...cli,
    access,
    github: github.agentCliGitHubCredentials,
    catalog: refresh,
    ...simulated,
  });
  return {
    ...configuration,
    ...github,
    ...remote,
    ...createRunnerServices({ database, remote, tokenKey, configuration }),
    ...createSpeechServices({ database, connections: repository, cipher }),
    ...decision,
    acpResourceScheduler,
    localSessions,
    agentToolManagerService,
    ...createToolServices({
      manager: agentToolManagerService,
      connections: repository,
      runtime,
      resources: acpResourceScheduler,
      checks: executions.agentCheckService,
      authorization: new AuthorizationRepository(database),
    }),
    agentConnectionAccess: access,
    ...createAssignments(database, repository),
    ...createQuotaCardOrder(database),
    ...executions,
    chatRequests: new ChatRequestRegistry({ capacity: 16 }),
    ...createAgentCatalogServices(repository, refresh, operations),
    ...createConnectionLoginServices({
      repository,
      cipher,
      operations,
      cliRuntime: cli,
      refresh,
    }),
  };
}

// The instance folders a session never sees, and where its worker units are kept.
function executionIsolation(
  dataDirectory: string,
  agentsDirectory: string,
): Pick<
  Parameters<typeof createExecutions>[0],
  "protectedDirectories" | "isIsolationRequired" | "workerUnitDirectory"
> {
  return {
    protectedDirectories: [dataDirectory, agentsDirectory],
    isIsolationRequired: process.env.PAGES_CLI_ISOLATION === "required",
    workerUnitDirectory: path.join(dataDirectory, "worker-units"),
  };
}

// Startup checks and re-binding share the manager with every session start.
function createToolServices(input: {
  readonly manager: AgentToolManagerService;
  readonly connections: AgentConnectionRepository;
  readonly runtime: AgentCliRuntime;
  readonly resources: AcpResourceScheduler;
  readonly checks: AgentCheckService;
  readonly authorization: Pick<AuthorizationRepository, "snapshot">;
}): Pick<
  AgentApplicationServices,
  | "agentToolAutomaticUpdates"
  | "agentToolStartupService"
  | "agentToolRebindService"
  | "agentToolUpdateJobs"
  | "agentToolUpdateScheduler"
> {
  const { manager, connections, runtime, resources, checks } = input;
  const rebind = new AgentToolRebindService({ manager, connections, checks });
  const jobs = new AgentToolUpdateJobs({ manager, rebind });
  const automatic = new AgentToolAutomaticUpdates({
    files: new AgentToolFiles(manager.directory),
    manager,
    jobs,
    resources,
    account: async (userId) => {
      const { accounts } = await input.authorization.snapshot();
      return accounts.find((account) => account.userId === userId) ?? null;
    },
  });
  return {
    agentToolAutomaticUpdates: automatic,
    agentToolStartupService: new AgentToolStartupService({
      manager,
      connections,
      runtime,
      resources,
    }),
    agentToolRebindService: rebind,
    agentToolUpdateJobs: jobs,
    agentToolUpdateScheduler: new AgentToolUpdateScheduler(
      manager.updateSearch,
      { automatic },
    ),
  };
}

function createConnectionLoginServices(input: {
  readonly repository: AgentConnectionRepository;
  readonly cipher: InstanceSecretCipher;
  readonly operations: AgentOperationRegistry;
  readonly cliRuntime: ReturnType<typeof createCliRuntime>;
  readonly refresh: AgentCatalogRefresh;
}): Pick<
  AgentApplicationServices,
  "agentCliLoginService" | "agentConnectionService"
> {
  const agentCliLoginService = new AgentCliLoginService({
    repository: input.repository,
    ...input.cliRuntime,
    operations: input.operations,
    catalog: input.refresh,
  });
  return {
    agentCliLoginService,
    agentConnectionService: new AgentConnectionService({
      repository: input.repository,
      cipher: input.cipher,
      operations: input.operations,
      cli: agentCliLoginService,
    }),
  };
}

function createLocalSessions(
  database: Database,
  dataDirectory: string,
  tokenKey: Buffer,
  input: {
    readonly resources: AgentServiceResources;
    readonly acpResourceScheduler: AcpResourceScheduler;
    readonly agentToolManagerService: AgentToolManagerService;
  },
): LocalSessions | null {
  if (!input.resources.configPath || !canProcessRuns()) return null;
  return new LocalSessions({
    database,
    configPath: input.resources.configPath,
    dataDirectory,
    tokenKey,
    resources: input.acpResourceScheduler,
    tools: input.agentToolManagerService,
  });
}

function createCatalogRefresh(
  repository: AgentConnectionRepository,
  cipher: InstanceSecretCipher,
  operations: AgentOperationRegistry,
  runtime: AgentCliRuntime,
): AgentCatalogRefresh {
  return new AgentCatalogRefresh({
    repository,
    cipher,
    operations,
    client: new CatalogProviderClient(
      new CatalogHttpClient(
        simulationGuardedFetch(currentAgentSimulationMode()),
      ),
    ),
    cli: runtime,
  });
}
