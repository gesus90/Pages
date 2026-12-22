import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { consumerModels } from "@/definition/AgentModelConsumers";
import { findSavedModel } from "@/definition/AgentModelVersion";
import { PICA_MOBILE_ERROR_CODE } from "@/definition/PicaMobileProtocol";

import { readCurrentSessionUser } from "../PicaMobileSessionUser";

import type { AuthService } from "@/backend/auth/AuthService";
import type { AgentExecutionErrorCode } from "@/backend/error/AgentExecutionErrors";
import type { PicaSettingsService } from "@/backend/service/chat/PicaSettingsService";
import type { AgentModelSelection } from "@/definition/AgentModelSelection";
import type { PageAgentModel } from "@/definition/PageAgent";
import type {
  PicaMobilePicaSettingsConnection,
  PicaMobilePicaSettingsPayload,
  PicaMobilePicaSettingsRequest,
  PicaMobilePicaSettingsSelection,
} from "@/definition/PicaMobilePicaSettings";
import type { PicaMobileErrorCode } from "@/definition/PicaMobileProtocol";
import type { PicaAdministration } from "@/definition/PicaSettings";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";

/** The Pages services the Pica settings go through; the web settings use the same ones. */
export interface PicaMobilePicaSettingsServices {
  readonly authService: Pick<AuthService, "getAuthenticatedUser">;
  readonly picaSettingsService: Pick<
    PicaSettingsService,
    "canAdminister" | "administration" | "save" | "read"
  >;
}

/** The checked payload of `pica_settings_save`. */
export type PicaMobilePicaSettingsSaveRequest = Extract<
  PicaMobilePicaSettingsRequest,
  { readonly type: "pica_settings_save" }
>["payload"];

/**
 * The answer to a request of `pica.settings.v1`.
 * @remarks
 * `refused` carries `forbidden`, `conflict` or `invalid_request` and a
 * message without foreign data; `reason` names why an `invalid_request` was
 * refused and `currentRevision` the revision after a `conflict`.
 * `sessionEnded` means the session or the account no longer holds; the
 * connection ends as it does when its regular session check fails.
 */
export type PicaMobilePicaSettingsOutcome =
  | { readonly kind: "ready"; readonly payload: PicaMobilePicaSettingsPayload }
  | {
      readonly kind: "refused";
      readonly code: PicaMobileErrorCode;
      readonly message: string;
      readonly reason?: string;
      readonly currentRevision?: number;
    }
  | { readonly kind: "sessionEnded" };

/**
 * Reads and saves the system-wide Pica settings for `pica.settings.v1`.
 * @remarks
 * A connection without a provider does not announce `pica.settings.v1` and
 * answers its requests as unknown. Every call decides from the current
 * rights of the account behind the session, never from earlier answers.
 */
export interface PicaMobilePicaSettingsProvider {
  /** Whether the connection of the account announces `pica.settings.v1` now. */
  isAvailable(session: PicaMobileSessionIdentity): Promise<boolean>;
  /** Reads the settings with the selectable connections and models. */
  read(
    session: PicaMobileSessionIdentity,
  ): Promise<PicaMobilePicaSettingsOutcome>;
  /** Saves the settings and answers with them as they are afterwards. */
  save(
    session: PicaMobileSessionIdentity,
    request: PicaMobilePicaSettingsSaveRequest,
  ): Promise<PicaMobilePicaSettingsOutcome>;
}

type Refusal = Extract<PicaMobilePicaSettingsOutcome, { kind: "refused" }>;

type SettingsService = PicaMobilePicaSettingsServices["picaSettingsService"];

/** The account a request is answered for, with the service it goes through. */
interface SettingsContext {
  readonly service: SettingsService;
  readonly userId: string;
}

type ConnectionFields = Omit<PicaMobilePicaSettingsConnection, "models">;

type ModelEntry = PicaMobilePicaSettingsConnection["models"][number];

/** The models of one connection while the list is built. */
interface ConnectionGroup {
  readonly connection: ConnectionFields;
  readonly models: ModelEntry[];
}

const SESSION_ENDED: PicaMobilePicaSettingsOutcome = { kind: "sessionEnded" };

const FORBIDDEN: Refusal = {
  kind: "refused",
  code: PICA_MOBILE_ERROR_CODE.FORBIDDEN,
  message: "Only an agent administrator may read and change the Pica settings.",
};

// Resolving a selection fails with these when the account cannot choose the
// model on that connection, as in the model choice of the plan editor.
const UNOFFERED_MODEL_CODES: ReadonlySet<AgentExecutionErrorCode> = new Set([
  "modelUnavailable",
  "connectionUnavailable",
  "accessUnverified",
  "accessDenied",
]);

function invalid(reason: string): Refusal {
  return {
    kind: "refused",
    code: PICA_MOBILE_ERROR_CODE.INVALID_REQUEST,
    message: `Pica cannot use this selection (${reason}).`,
    reason,
  };
}

function conflict(currentRevision: number): Refusal {
  return {
    kind: "refused",
    code: PICA_MOBILE_ERROR_CODE.CONFLICT,
    message: "The Pica settings changed since the named revision; read again.",
    currentRevision,
  };
}

/** The models Pica can run by its central rule, as the web choice lists them. */
function picaModels(models: readonly PageAgentModel[]): PageAgentModel[] {
  return consumerModels("pica", models).filter(
    (model) => (model.connectionId ?? "") !== "",
  );
}

function labelOf(model: PageAgentModel): string {
  return model.modelName ?? model.name;
}

function connectionOf(model: PageAgentModel): ConnectionFields {
  const connectionId = model.connectionId ?? "";
  return {
    connectionId,
    connectionName: model.connectionName ?? connectionId,
    location: model.location ?? "local",
    provider: model.provider,
  };
}

function offersEffort(model: PageAgentModel, effort: string | null): boolean {
  return effort === null || model.reasoningEfforts.includes(effort);
}

// A connection the account no longer sees is named by its identifier only.
function unknownConnection(connectionId: string): ConnectionFields {
  return { connectionId, connectionName: connectionId, location: "local" };
}

function toConnections(
  offered: readonly PageAgentModel[],
): PicaMobilePicaSettingsConnection[] {
  const groups = new Map<string, ConnectionGroup>();
  for (const model of offered) {
    const connection = connectionOf(model);
    const group: ConnectionGroup = groups.get(connection.connectionId) ?? {
      connection,
      models: [],
    };
    group.models.push({
      model: model.model,
      label: labelOf(model),
      reasoningEfforts: [...model.reasoningEfforts],
    });
    groups.set(connection.connectionId, group);
  }
  return [...groups.values()].map(({ connection, models }) => ({
    ...connection,
    models,
  }));
}

/**
 * Describes the stored selection, also when Pica can no longer use it.
 * @remarks
 * A listed selection carries the model as the list names it, so a stored
 * alias appears as the model it resolves to, as in the web settings. An
 * unlisted one keeps its stored value; its connection is named from another
 * model of the account when there is one, otherwise by its identifier.
 */
function toSelection(
  selection: AgentModelSelection | null,
  models: readonly PageAgentModel[],
  offered: readonly PageAgentModel[],
): PicaMobilePicaSettingsSelection | null {
  if (selection === null) return null;
  const listed = findSavedModel(offered, selection)?.model;
  const source =
    listed ??
    models.find((entry) => entry.connectionId === selection.connectionId);
  const { reasoningEffort } = selection;
  return {
    ...(source === undefined
      ? unknownConnection(selection.connectionId)
      : connectionOf(source)),
    model: listed?.model ?? selection.model,
    label: listed === undefined ? selection.model : labelOf(listed),
    reasoningEffort,
    reasoningOffered:
      listed !== undefined && offersEffort(listed, reasoningEffort),
    isListed: listed !== undefined,
  };
}

/** Only these fields leave Pages; the run options and adoption stay on the server. */
function toPayload(
  settings: PicaAdministration,
  models: readonly PageAgentModel[],
): PicaMobilePicaSettingsPayload {
  const offered = picaModels(models);
  return {
    isEnabled: settings.isEnabled,
    revision: settings.revision,
    selection: toSelection(settings.selection, models, offered),
    error: settings.error,
    connections: toConnections(offered),
  };
}

/** Why the requested selection is not among the offered ones; `null` when it is. */
function selectionProblem(
  offered: readonly PageAgentModel[],
  request: PicaMobilePicaSettingsSaveRequest,
): "model_not_offered" | "reasoning_not_offered" | null {
  // Switching off keeps the stored selection, and enabling without a model
  // is refused by the service with its own code.
  if (!request.isEnabled || request.model === null) return null;
  const choice = findSavedModel(offered, request.model)?.model;
  if (choice === undefined) return "model_not_offered";
  return offersEffort(choice, request.reasoningEffort)
    ? null
    : "reasoning_not_offered";
}

async function readSettings(
  context: SettingsContext,
): Promise<PicaMobilePicaSettingsOutcome> {
  const { settings, models } = await context.service.administration(
    context.userId,
  );
  return { kind: "ready", payload: toPayload(settings, models) };
}

/**
 * Checks revision and selection against the offer the account sees, then
 * saves through the service, which checks both again and stops running Pica
 * sessions when Pica is switched off or its selection changes.
 */
async function saveSettings(
  context: SettingsContext,
  request: PicaMobilePicaSettingsSaveRequest,
): Promise<PicaMobilePicaSettingsOutcome> {
  const { service, userId } = context;
  if (request.isEnabled) {
    const { settings, models } = await service.administration(userId);
    if (settings.revision !== request.expectedRevision)
      return conflict(settings.revision);
    const problem = selectionProblem(picaModels(models), request);
    if (problem !== null) return invalid(problem);
  }
  await service.save(userId, {
    isEnabled: request.isEnabled,
    selection:
      request.model === null
        ? null
        : {
            connectionId: request.model.connectionId,
            model: request.model.model,
            reasoningEffort: request.reasoningEffort,
          },
    revision: request.expectedRevision,
  });
  return readSettings(context);
}

/** Translates a refusal of reading; every other failure is one of Pages. */
function readRefusal(error: unknown): Refusal {
  if (error instanceof AgentAccessDeniedError) return FORBIDDEN;
  if (error instanceof AgentExecutionError && error.code === "accessDenied")
    return FORBIDDEN;
  throw error;
}

/** Translates a refusal of saving into safe codes; every other failure is one of Pages. */
async function saveRefusal(
  error: unknown,
  service: SettingsService,
): Promise<Refusal> {
  if (error instanceof AgentAccessDeniedError) return FORBIDDEN;
  if (error instanceof AgentError && error.code === "profile_conflict")
    return conflict((await service.read()).revision);
  if (!(error instanceof AgentExecutionError)) throw error;
  if (error.code === "reasoningUnsupported")
    return invalid("reasoning_not_offered");
  return invalid(
    UNOFFERED_MODEL_CODES.has(error.code) ? "model_not_offered" : error.code,
  );
}

/**
 * Answers `pica.settings.v1` through the Pica settings service of the web.
 * @remarks
 * Every request starts from the account the session belongs to right now
 * and checks again that it is an agent administrator, so a right taken away
 * applies to the next request. Saving goes through the same service as the
 * web settings, with its revision check and its stop of running Pica
 * sessions. No path, key, token or configuration content is sent.
 */
export class PagesPicaMobilePicaSettings implements PicaMobilePicaSettingsProvider {
  private readonly resolveServices: () => Promise<PicaMobilePicaSettingsServices>;

  /**
   * Creates the provider.
   * @param resolveServices - Resolves the Pages services when a request needs
   * them, so the listener works before the database does.
   */
  public constructor(
    resolveServices: () => Promise<PicaMobilePicaSettingsServices>,
  ) {
    this.resolveServices = resolveServices;
  }

  /**
   * Announces `pica.settings.v1` only to an agent administrator.
   * @param session - The account and session the connection authenticated with.
   * @returns Whether the account may read and save the settings now.
   */
  public async isAvailable(
    session: PicaMobileSessionIdentity,
  ): Promise<boolean> {
    const context = await this.context(session);
    return (
      context !== null && (await context.service.canAdminister(context.userId))
    );
  }

  /**
   * Reads the settings for the account behind the session.
   * @param session - The account and session the connection authenticated with.
   * @returns The settings, `forbidden` for an account without the right, or
   * `sessionEnded` when the session no longer holds.
   */
  public async read(
    session: PicaMobileSessionIdentity,
  ): Promise<PicaMobilePicaSettingsOutcome> {
    const context = await this.context(session);
    if (context === null) return SESSION_ENDED;
    if (!(await context.service.canAdminister(context.userId)))
      return FORBIDDEN;
    try {
      return await readSettings(context);
    } catch (error: unknown) {
      return readRefusal(error);
    }
  }

  /**
   * Saves the settings for the account behind the session.
   * @param session - The account and session the connection authenticated with.
   * @param request - The checked payload of `pica_settings_save`.
   * @returns The saved settings, a refusal, or `sessionEnded` when the
   * session no longer holds.
   */
  public async save(
    session: PicaMobileSessionIdentity,
    request: PicaMobilePicaSettingsSaveRequest,
  ): Promise<PicaMobilePicaSettingsOutcome> {
    const context = await this.context(session);
    if (context === null) return SESSION_ENDED;
    if (!(await context.service.canAdminister(context.userId)))
      return FORBIDDEN;
    try {
      return await saveSettings(context, request);
    } catch (error: unknown) {
      return saveRefusal(error, context.service);
    }
  }

  private async context(
    session: PicaMobileSessionIdentity,
  ): Promise<SettingsContext | null> {
    const services = await this.resolveServices();
    const user = await readCurrentSessionUser(services.authService, session);
    return user === null
      ? null
      : { service: services.picaSettingsService, userId: user.id };
  }
}
