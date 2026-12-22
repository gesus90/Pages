import { sanitizeCheckDetail } from "@/backend/agents/AgentCheckDetail";
import { AgentError } from "@/backend/error/AgentErrors";
import {
  isApiProvider,
  isOpenCodeConnectionModel,
  ZAI_CODING_PLAN_PROVIDER,
} from "@/definition/AgentConnection";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  requireAgentAdministrator,
  requireAgentConnection,
} from "./AgentServiceAccess";

import type {
  ApiProviderAdapter,
  ProviderCheckOutcome,
} from "@/backend/agents/providers/ProviderContracts";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";
import type {
  AgentCheckKind,
  AgentCheckSummary,
  ApiProviderId,
} from "@/definition/AgentConnection";
import type { AccountAccess } from "@/definition/Authorization";
import type {
  AgentOperationRegistry,
  AgentReadKind,
} from "./AgentOperationRegistry";

/** How long a check of a Z.AI Coding Plan connection waits for Z.AI to answer. */
const ZAI_CODING_PLAN_CHECK_TIMEOUT_MS = 20_000;

/** The read lock of each check; requests of one kind for a connection share one check. */
const READ_KINDS: Readonly<Record<AgentCheckKind, AgentReadKind>> = {
  auth: "check:auth",
  model: "check:model",
};

/** CLI checks also use a shared deadline across version, status and optional generation. */
export interface AgentCliChecker {
  check(
    connection: AgentConnectionRecord,
    kind: AgentCheckKind,
    signal: AbortSignal,
  ): Promise<ProviderCheckOutcome>;
}

/** Loads the model list after a confirmed access, inside the caller's lock. */
export interface AgentAccessCatalog {
  loadAfterAccess(id: string): Promise<void>;
}

interface CheckDependencies {
  readonly repository: AgentConnectionRepository;
  readonly catalog: AgentAccessCatalog;
  readonly cipher: InstanceSecretCipher;
  readonly providers: Readonly<Record<ApiProviderId, ApiProviderAdapter>>;
  readonly cli: AgentCliChecker;
  readonly operations: AgentOperationRegistry;
  readonly timeout?: (milliseconds: number) => AbortSignal;
}

function cliCheckTimeout(
  connection: AgentConnectionRecord,
  kind: AgentCheckKind,
): number {
  if (connection.cliAccountLabel === ZAI_CODING_PLAN_PROVIDER)
    return ZAI_CODING_PLAN_CHECK_TIMEOUT_MS;
  return kind === "model" ? 45_000 : 25_000;
}

/** Whether a failed CLI check says that the stored sign-in no longer works. */
function isSignInRejected(
  connection: AgentConnectionRecord,
  outcome: ProviderCheckOutcome,
): boolean {
  if (outcome.ok) return false;
  return (
    outcome.errorCode === "cli_not_logged_in" ||
    outcome.errorCode === "cli_auth_failed" ||
    (connection.provider === "opencode" &&
      outcome.errorCode === "provider_auth_failed")
  );
}

/** Executes only explicit checks and persists their bounded, secret-free results. */
export class AgentCheckService {
  private readonly dependencies: CheckDependencies;
  private readonly timeout: (milliseconds: number) => AbortSignal;

  public constructor(dependencies: CheckDependencies) {
    this.dependencies = dependencies;
    this.timeout = dependencies.timeout ?? AbortSignal.timeout;
  }

  /**
   * Runs one explicit check, also while agent runs use the connection.
   * @param actor - The administrator who asked for the check.
   * @param id - The connection.
   * @param kind - The access check or the model test.
   * @returns The stored result of the check.
   * @throws {AgentBusyError} While a login or a mutation of the connection runs.
   * @remarks
   * The check only reads, so it holds the read lock of the connection: it
   * keeps a login or key replacement away until it settled. A second request
   * of the same kind during a running check receives the result of that
   * check. An API check requires a saved test model before any network call.
   */
  public async run(
    actor: AccountAccess,
    id: string,
    kind: AgentCheckKind,
  ): Promise<AgentCheckSummary> {
    requireAgentAdministrator(actor);
    const { operations } = this.dependencies;
    return operations.read(id, READ_KINDS[kind], async () => {
      const connection = await requireAgentConnection(
        this.dependencies.repository,
        id,
      );
      const startedAt = Date.now();
      const outcome = await this.execute(connection, kind);
      const checkedAt = new Date().toISOString();
      await this.updateCliState(actor, connection, outcome, checkedAt);
      const effort = kind === "model" ? connection.reasoningEffort : null;
      const check: AgentCheckSummary = {
        status: outcome.ok ? "passed" : "failed",
        errorCode: outcome.ok ? null : outcome.errorCode,
        detail: sanitizeCheckDetail(
          effort === null
            ? outcome.detail
            : { ...outcome.detail, reasoningEffort: effort },
        ),
        durationMs: Date.now() - startedAt,
        checkedAt,
      };
      await this.dependencies.repository
        .checks()
        .save(id, kind, check, actor.userId);
      if (kind === "auth" && outcome.ok)
        await this.dependencies.catalog.loadAfterAccess(id);
      return check;
    });
  }

  private async execute(
    connection: AgentConnectionRecord,
    kind: AgentCheckKind,
  ): Promise<ProviderCheckOutcome> {
    const { repository, cipher, providers, cli } = this.dependencies;
    if (!isApiProvider(connection.provider)) {
      if (kind === "model" && !(await this.isOfferedTestModel(connection)))
        return {
          ok: false,
          errorCode: "opencode_model_not_offered",
          detail: {},
        };
      return cli.check(
        connection,
        kind,
        this.timeout(cliCheckTimeout(connection, kind)),
      );
    }
    const testModel =
      kind === "auth" ? null : this.requireTestModel(connection.testModel);
    const signal = this.timeout(kind === "model" ? 30_000 : 15_000);
    const encrypted = await repository.findSecretEncrypted(connection.id);
    let apiKey: string;
    try {
      if (encrypted === null) throw new AgentError("secret_unavailable");
      apiKey = cipher.decrypt(connection.id, encrypted);
    } catch (caughtError: unknown) {
      logCaughtError("AgentCheckService", caughtError);

      return { ok: false, errorCode: "secret_unavailable", detail: {} };
    }
    const provider = providers[connection.provider];
    if (testModel === null) return provider.checkAccess(apiKey, signal);
    return provider.runModelTest(
      {
        apiKey,
        model: testModel,
        reasoningEffort: connection.reasoningEffort,
      },
      signal,
    );
  }

  /**
   * Whether a model test may run the saved model of a CLI connection.
   * @remarks
   * An OpenCode connection runs only a model its stored catalog lists and it
   * offers: an OpenCode Zen model the catalog proves free, or a Coding Plan
   * model for a connection with that key. An earlier saved model with a
   * price or without a stated price is not called. A missing model is
   * reported by the CLI check itself.
   */
  private async isOfferedTestModel(
    connection: AgentConnectionRecord,
  ): Promise<boolean> {
    const model = connection.testModel;
    if (connection.provider !== "opencode" || model === null) return true;
    const catalog = await this.dependencies.repository
      .catalogs()
      .find(connection.id);
    const entry = catalog.models.find((candidate) => candidate.id === model);
    return entry !== undefined && isOpenCodeConnectionModel(connection, entry);
  }

  private requireTestModel(model: string | null): string {
    if (!model) throw new AgentError("test_model_required");
    return model;
  }

  private async updateCliState(
    actor: AccountAccess,
    connection: AgentConnectionRecord,
    outcome: ProviderCheckOutcome,
    checkedAt: string,
  ): Promise<void> {
    if (isApiProvider(connection.provider)) return;
    const modelProvider =
      connection.provider === "opencode"
        ? outcome.detail.modelProvider
        : undefined;
    const hasProviderChanged =
      modelProvider !== undefined &&
      modelProvider !== connection.cliAccountLabel;
    // A check beside agent runs must not end them: their sessions are bound to
    // the sign-in and may be renewing it at this moment. The result of the
    // check still reports the failure; a check without agent runs signs out.
    const hasAgentRuns =
      this.dependencies.operations.activeExecutions(connection.id) > 0;
    if (
      outcome.ok &&
      (connection.cliLoggedInAt === null || hasProviderChanged)
    ) {
      await this.dependencies.repository.setCliAccount(
        connection.id,
        {
          loggedInAt: connection.cliLoggedInAt ?? checkedAt,
          label: modelProvider ?? null,
        },
        actor.userId,
      );
    } else if (isSignInRejected(connection, outcome) && !hasAgentRuns) {
      // The rejected OpenCode key stays stored for its explicit provider, so the label keeps naming it.
      await this.dependencies.repository.setCliAccount(
        connection.id,
        {
          loggedInAt: null,
          label:
            connection.provider === "opencode"
              ? connection.cliAccountLabel
              : null,
        },
        actor.userId,
      );
    }
  }
}
