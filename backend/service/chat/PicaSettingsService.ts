import { accountForChannel } from "@/backend/auth/McpActorContext";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ChatError } from "@/backend/error/ChatErrors";
import { defaultAgentRunOptions } from "@/definition/AgentConfiguration";
import { isApiProvider } from "@/definition/AgentConnection";
import {
  hasChatAdapter,
  modelConsumerRefusal,
} from "@/definition/AgentModelConsumers";
import { catalogModelChoice } from "@/definition/AgentModelChoice";

import {
  resolveAgentAssignment,
  resolveAgentAssignmentFor,
} from "../agents/AgentAssignmentResolution";
import { connectionModels } from "../agents/AgentConnectionModels";
import { requireAgentAdministrator } from "../agents/AgentServiceAccess";
import { picaAcpRunner } from "./acp/PicaAcpRunners";
import { picaSelectionAdoption } from "./PicaSelectionAdoption";

import type { AgentProfile } from "@/definition/AgentProfile";

import type { PicaSettingsRepository } from "@/backend/database/repositories/chat/PicaSettingsRepository";
import type { ProfileDependencies } from "../agents/AgentProfileService";
import type { PicaConnectionCheck } from "./PicaManagedConnection";
import type { ResolvedAgentAssignment } from "../agents/AgentAssignmentResolution";
import type {
  PicaAdministration,
  PicaSettings,
} from "@/definition/PicaSettings";
import type { AgentModelSelection } from "@/definition/AgentModelSelection";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { ActorChannel } from "@/backend/auth/McpActorContext";
import type { AgentExecutionErrorCode } from "@/backend/error/AgentExecutionErrors";
import type { ModelConsumerRefusal } from "@/definition/AgentModelConsumers";

/** How saving or starting reports a refusal of Pica's central model rule. */
const REFUSAL_ERRORS: Readonly<
  Record<ModelConsumerRefusal, AgentExecutionErrorCode>
> = {
  openCodeNotFree: "modelUnavailable",
  noChatAdapter: "picaModelSelectionRequired",
  noChat: "picaModelUnsupported",
  zenToolsMissing: "picaZenUnsupported",
  employeeToolsMissing: "picaModelUnsupported",
  noToolCalls: "picaModelUnsupported",
  noSpeech: "picaModelUnsupported",
  noSpeechOutput: "picaModelUnsupported",
  speechOutputOnly: "picaModelUnsupported",
  transcriptionOnly: "picaModelUnsupported",
  noDecision: "picaModelUnsupported",
  decisionOnly: "picaModelUnsupported",
};

interface PicaDependencies extends Pick<
  ProfileDependencies,
  "connections" | "profiles" | "authorization" | "groups"
> {
  readonly settings: PicaSettingsRepository;
  /** Refuses a connection Pica cannot start with; absent where no runner folders exist. */
  readonly requireManagedConnection?: PicaConnectionCheck;
}

/** One fixed Pica identity; selection uses the shared catalog, scopes and runner contracts. */
export class PicaSettingsService {
  private readonly dependencies: PicaDependencies;
  private readonly writes = new SerialQueue();
  private changing = false;
  private stop: (() => Promise<void>) | null = null;

  public constructor(dependencies: PicaDependencies) {
    this.dependencies = dependencies;
  }

  /** Connects the controlled chat cancellation path, never the plan engine. */
  public setStopHandler(stop: () => Promise<void>): void {
    this.stop = stop;
  }

  /** Reads activation without querying a provider; it never changes on temporary unavailability. */
  public async read(): Promise<PicaSettings> {
    const current = await this.dependencies.settings.read();
    if (current.legacyChecked) return current;
    return this.writes.run(async () => {
      const stored = await this.dependencies.settings.read();
      if (stored.legacyChecked) return stored;
      return this.adoptLegacy(stored);
    });
  }

  /** Rejects new sessions and turns while Pica is disabled or its configuration is changing. */
  public async requireEnabled(): Promise<void> {
    if (this.changing || !(await this.read()).isEnabled || this.changing)
      throw new ChatError("disabled");
  }

  /** Serializes short session/job admission with settings changes, never the model execution. */
  public async admit<Result>(work: () => Promise<Result>): Promise<Result> {
    await this.read();
    return this.writes.run(async () => {
      await this.requireEnabled();
      return work();
    });
  }

  /**
   * Rechecks the acting person's connection scope on every turn; there is no fallback.
   * @throws {AgentExecutionError} `picaCodexConfigurationUnmanaged` when the
   * Codex connection holds a configuration file Pages does not manage; this
   * happens before a message is stored.
   */
  public async resolve(userId: string): Promise<ResolvedAgentAssignment> {
    const resolved = await this.resolveAssigned(userId);
    await this.dependencies.requireManagedConnection?.(resolved);
    return resolved;
  }

  /**
   * Reauthorizes a pinned turn at the provider boundary after configuration changes.
   * @remarks
   * A running session read its configuration when it started, so a file that
   * appears later does not end it; only a new start checks the folder.
   */
  public async requireCurrent(
    userId: string,
    expected: ResolvedAgentAssignment,
  ): Promise<void> {
    const current = await this.resolveAssigned(userId);
    if (
      current.connection.id !== expected.connection.id ||
      current.model !== expected.model ||
      current.reasoningEffort !== expected.reasoningEffort
    )
      throw new ChatError("contextChanged");
  }

  /**
   * Tells whether the account may read and save the settings now.
   * @param userId - The account that asks.
   * @returns The result of the same administrator check that
   * {@link administration} and {@link save} make, without reading a catalog;
   * `false` for an unknown or inactive account.
   */
  public async canAdminister(userId: string): Promise<boolean> {
    try {
      requireAgentAdministrator((await this.viewer(userId)).actor);
      return true;
    } catch (error: unknown) {
      if (error instanceof AgentAccessDeniedError) return false;
      if (error instanceof AgentExecutionError && error.code === "accessDenied")
        return false;
      throw error;
    }
  }

  /**
   * Supplies the protected form with the saved choice and all accessible models.
   * @remarks
   * The form receives all models of the administrator's connections; its
   * choice lists only those Pica's central rule accepts. A saved invalid
   * choice keeps its value and is reported through `error`; saving and
   * starting check the choice here again, whatever a client sends. On the
   * `mcp` channel an administrator need not switch the browser to the
   * administrator mode, as for the other administration of the MCP API.
   */
  public async administration(
    userId: string,
    channel: ActorChannel = "ui",
  ): Promise<{
    readonly settings: PicaAdministration;
    readonly models: readonly PageAgentModel[];
  }> {
    const viewer = await this.viewer(userId, channel);
    requireAgentAdministrator(viewer.actor);
    const settings = await this.read();
    const models = await connectionModels(
      this.dependencies.connections,
      viewer,
    );
    const adoption = await picaSelectionAdoption(
      this.dependencies.connections,
      settings.selection,
      models,
    );
    let error: PicaAdministration["error"] = null;
    try {
      if (!settings.selection)
        throw new AgentExecutionError(
          (await this.legacyCandidates()).length > 1
            ? "profileSelectionRequired"
            : "roleMissing",
        );
      const assignment = await this.resolveSelection(
        viewer,
        settings.selection,
      );
      const selected = settings.run
        ? { ...assignment, run: settings.run }
        : assignment;
      await this.requireRunner(selected);
      await this.dependencies.requireManagedConnection?.(selected);
    } catch (caughtError: unknown) {
      if (!(caughtError instanceof AgentExecutionError)) throw caughtError;
      error = caughtError.code;
    }
    return {
      settings: { ...settings, error, ...(adoption ? { adoption } : {}) },
      models,
    };
  }

  /**
   * Saves activation and routing together; switching identity stops the old work before returning.
   * @remarks
   * The channel decides how the administrator right of a person reads, as in
   * {@link administration}; the server wiring alone chooses it.
   */
  public async save(
    userId: string,
    input: {
      readonly isEnabled: boolean;
      readonly selection: AgentModelSelection | null;
      readonly revision: number;
    },
    channel: ActorChannel = "ui",
  ): Promise<void> {
    const viewer = await this.viewer(userId, channel);
    requireAgentAdministrator(viewer.actor);
    await this.read();
    await this.writes.run(async () => {
      const previous = await this.dependencies.settings.read();
      if (previous.revision !== input.revision)
        throw new AgentError("profile_conflict");
      const selection = input.isEnabled ? input.selection : previous.selection;
      const hasChanged =
        JSON.stringify(previous.selection) !== JSON.stringify(selection);
      let run = previous.run;
      if (input.isEnabled) {
        if (!selection) throw new AgentExecutionError("roleMissing");
        const assignment = await this.resolveSelection(viewer, selection);
        if (
          hasChanged &&
          previous.selection?.connectionId !== selection.connectionId
        )
          run = defaultAgentRunOptions(assignment.connection.provider);
        const selected = run ? { ...assignment, run } : assignment;
        await this.requireRunner(selected);
        await this.dependencies.requireManagedConnection?.(selected);
      }
      this.changing = true;
      try {
        await this.dependencies.settings.save({
          isEnabled: input.isEnabled,
          selection,
          run,
          revision: input.revision,
        });
        if (!input.isEnabled || hasChanged) await this.stop?.();
      } finally {
        this.changing = false;
      }
    });
  }

  private async resolveAssigned(
    userId: string,
  ): Promise<ResolvedAgentAssignment> {
    await this.requireEnabled();
    const settings = await this.read();
    if (!settings.isEnabled || this.changing) throw new ChatError("disabled");
    if (!settings.selection) throw new AgentExecutionError("roleMissing");
    const assignment = await this.resolveSelection(
      await this.viewer(userId),
      settings.selection,
    );
    const resolved = settings.run
      ? { ...assignment, run: settings.run }
      : assignment;
    await this.requireRunner(resolved);
    return resolved;
  }

  private async resolveSelection(
    viewer: AgentViewer,
    selection: AgentModelSelection,
  ): Promise<ResolvedAgentAssignment> {
    try {
      return await resolveAgentAssignmentFor(
        this.dependencies.connections,
        viewer,
        selection,
      );
    } catch (error: unknown) {
      if (
        !(error instanceof AgentExecutionError) ||
        error.code === "accessDenied"
      )
        throw error;
      const connection = await this.dependencies.connections.find(
        selection.connectionId,
      );
      // An API connection without a chat adapter never answers in Pica; any
      // other connection reports the real reason it cannot be resolved.
      if (
        connection &&
        isApiProvider(connection.provider) &&
        !hasChatAdapter(connection.provider)
      )
        throw new AgentExecutionError("picaModelSelectionRequired");
      throw error;
    }
  }

  private async viewer(
    userId: string,
    channel: ActorChannel = "ui",
  ): Promise<AgentViewer> {
    const [snapshot, groupIds] = await Promise.all([
      this.dependencies.authorization.snapshot(),
      this.dependencies.groups.findIdsByMember(userId),
    ]);
    const actor = snapshot.accounts.find(
      (account) => account.userId === userId,
    );
    if (!actor?.isActive) throw new AgentExecutionError("accessDenied");
    return { actor: accountForChannel(actor, channel), groupIds };
  }

  private async adoptLegacy(stored: PicaSettings): Promise<PicaSettings> {
    const candidates = await this.legacyCandidates();
    const source = candidates.length === 1 ? candidates[0] : undefined;
    const selection = source
      ? {
          connectionId: source.connectionId,
          model: source.model,
          reasoningEffort: source.reasoningEffort,
        }
      : null;
    let isEnabled = false;
    if (source?.isActive && selection) {
      try {
        const assignment = await resolveAgentAssignment(
          this.dependencies.connections,
          selection,
        );
        await this.requireRunner(
          source.configuration?.run
            ? { ...assignment, run: source.configuration.run }
            : assignment,
        );
        isEnabled = true;
      } catch (error: unknown) {
        if (!(error instanceof AgentExecutionError)) throw error;
      }
    }
    await this.dependencies.settings.save({
      ...stored,
      isEnabled,
      selection,
      run: source?.configuration?.run ?? null,
    });
    return this.dependencies.settings.read();
  }

  private async legacyCandidates(): Promise<readonly AgentProfile[]> {
    return (await this.dependencies.profiles.list()).filter(
      (profile) =>
        !profile.ownerId &&
        !profile.configuration?.projectId &&
        profile.purposes.includes("chat") &&
        profile.targets.some(
          (target) => target.kind === "system" && target.targetId === "chat",
        ),
    );
  }

  /**
   * Applies Pica's central model rule and the run options of its runner.
   * @remarks
   * The rule reads the stored catalog only, so no provider is called. A
   * model the catalog does not name is not refused here; resolving the
   * assignment already decides whether it is available.
   */
  private async requireRunner(
    assignment: ResolvedAgentAssignment,
  ): Promise<void> {
    const catalog = await this.dependencies.connections
      .catalogs()
      .find(assignment.connection.id);
    const model = catalog.models.find((entry) => entry.id === assignment.model);
    const refusal = modelConsumerRefusal(
      "pica",
      model
        ? {
            ...catalogModelChoice(assignment.connection, model),
            isFree: model.isFree,
          }
        : { provider: assignment.connection.provider, model: assignment.model },
    );
    if (refusal !== null)
      throw new AgentExecutionError(REFUSAL_ERRORS[refusal]);
    try {
      picaAcpRunner(assignment).runOptions(assignment);
    } catch (error: unknown) {
      if (!(error instanceof ChatError)) throw error;
      throw new AgentExecutionError("connectionUnavailable");
    }
  }
}
