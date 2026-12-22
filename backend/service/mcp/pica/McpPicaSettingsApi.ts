import { z } from "zod";

import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { consumerModels } from "@/definition/AgentModelConsumers";

import type { ActorChannel } from "@/backend/auth/McpActorContext";
import type { PicaSettingsService } from "@/backend/service/chat/PicaSettingsService";
import type { McpDeviceService } from "@/backend/service/mcp/McpDeviceService";
import type { UserService } from "@/backend/service/UserService";
import type { AgentProviderId } from "@/definition/AgentConnection";
import type { AgentModelSelection } from "@/definition/AgentModelSelection";
import type { PageAgentModel } from "@/definition/PageAgent";

/** The administrator right of a paired machine reads as on the other MCP administration. */
const CHANNEL: ActorChannel = "mcp";

/** Error codes of the Pica settings, as the interface names them. */
export type McpPicaSettingsErrorCode =
  | "invalid_token"
  | "forbidden"
  | "invalid_request"
  | "profile_conflict"
  | "model_not_allowed";

const STATUS_OF_CODE: Readonly<Record<McpPicaSettingsErrorCode, number>> = {
  forbidden: 403,
  invalid_request: 400,
  invalid_token: 401,
  model_not_allowed: 422,
  profile_conflict: 409,
};

const SAVE_SCHEMA = z.object({
  isEnabled: z.boolean(),
  selection: z
    .object({
      connectionId: z.string().min(1).max(100),
      model: z.string().min(1).max(500),
      reasoningEffort: z.string().min(1).max(100).nullish(),
    })
    .nullable(),
  revision: z.number().int(),
});

/** What the Pica settings API needs beyond the service: the token check and the accounts. */
export interface McpPicaSettingsAccess {
  readonly devices: Pick<McpDeviceService, "authenticate">;
  readonly accounts: Pick<UserService, "findCredentialsByUsername">;
}

/** The account a device token acts for. */
export interface McpPicaSettingsActor {
  readonly userId: string;
}

/** One model Pica can run, as the settings offer it. */
export interface McpPicaModel {
  readonly connectionId: string;
  /** The administrators' name of the connection, such as "Anthropic". */
  readonly connectionName: string;
  readonly provider: AgentProviderId;
  readonly model: string;
  /** The catalog name, such as "Claude Sonnet 5.5". */
  readonly name: string;
  /** The reasoning levels the model offers, from the least effort. */
  readonly reasoningEfforts: readonly string[];
  readonly defaultReasoningEffort: string | null;
}

/** The system-wide Pica settings as the interface answers them. */
export interface McpPicaSettingsView {
  readonly isEnabled: boolean;
  readonly selection: AgentModelSelection | null;
  /** The revision a change names; a stale one is refused. */
  readonly revision: number;
  /** The models Pica's central rule accepts on the connections of the account. */
  readonly models: readonly McpPicaModel[];
}

/**
 * Fixed public failure of the Pica settings API.
 * @remarks
 * It carries a code, a status and a few stable details: the current
 * `revision` for `profile_conflict`, and for `model_not_allowed` the `reason`
 * the settings gave and the `reasoningEfforts` of the named model. Neither a
 * message of a service nor a part of the request leaves the server.
 */
export class McpPicaSettingsError extends Error {
  public readonly code: McpPicaSettingsErrorCode;
  public readonly status: number;
  public readonly details: Readonly<Record<string, unknown>>;

  /**
   * Creates the error.
   * @param code - The error code of the interface; it decides the HTTP status.
   * @param details - The stable details the answer names beside the code.
   */
  public constructor(
    code: McpPicaSettingsErrorCode,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super("The Pica settings request was rejected.");
    this.name = "McpPicaSettingsError";
    this.code = code;
    this.status = STATUS_OF_CODE[code];
    this.details = details;
  }
}

function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof AgentAccessDeniedError ||
    (error instanceof AgentExecutionError && error.code === "accessDenied")
  );
}

/** The model as the interface lists it; a projection without a connection cannot be chosen. */
function toModels(model: PageAgentModel): McpPicaModel[] {
  if (model.connectionId === undefined) return [];
  return [
    {
      connectionId: model.connectionId,
      connectionName: model.connectionName ?? model.provider,
      provider: model.provider,
      model: model.model,
      name: model.modelName ?? model.name,
      reasoningEfforts: model.reasoningEfforts,
      defaultReasoningEffort: model.catalogDefaultReasoningEffort,
    },
  ];
}

/**
 * The system-wide model and reasoning level of Pica for the stand-alone
 * Pages MCP program.
 * @remarks
 * A paired machine acts with the rights of the account that confirmed the
 * pairing, checked again on every request: only an agent administrator reads
 * and saves the settings, through the service of the settings page. Saving a
 * changed selection ends the running Pica sessions, as it does there.
 */
export class McpPicaSettingsApi {
  private readonly pica: Pick<
    PicaSettingsService,
    "administration" | "save" | "read"
  >;
  private readonly access: McpPicaSettingsAccess;

  /**
   * Creates the API.
   * @param pica - The settings service of the settings page.
   * @param access - The device token check and the account lookup.
   */
  public constructor(
    pica: Pick<PicaSettingsService, "administration" | "save" | "read">,
    access: McpPicaSettingsAccess,
  ) {
    this.pica = pica;
    this.access = access;
  }

  /**
   * Checks the token of a request and names the account it acts for.
   * @param authorization - The `Authorization` header of the request.
   * @throws {McpDeviceError} `invalid_token` for a missing, unknown or revoked token.
   * @throws {McpPicaSettingsError} `invalid_token` when the account is gone or deactivated.
   */
  public async authenticate(
    authorization: string | null,
  ): Promise<McpPicaSettingsActor> {
    const identity = await this.access.devices.authenticate(authorization);
    const credentials = await this.access.accounts.findCredentialsByUsername(
      identity.account.username,
    );
    // Only the account leaves this lookup; the password hash is not kept.
    const account = credentials?.user ?? null;
    if (account === null || !account.isActive)
      throw new McpPicaSettingsError("invalid_token");
    return { userId: account.id };
  }

  /**
   * Reads the switch, the selection, the revision and the models Pica can run.
   * @throws {McpPicaSettingsError} `forbidden` for an account without agent administration.
   */
  public async read(userId: string): Promise<McpPicaSettingsView> {
    try {
      const { settings, models } = await this.pica.administration(
        userId,
        CHANNEL,
      );
      return {
        isEnabled: settings.isEnabled,
        selection: settings.selection,
        revision: settings.revision,
        models: consumerModels("pica", models).flatMap(toModels),
      };
    } catch (error: unknown) {
      if (isAccessDenied(error)) throw new McpPicaSettingsError("forbidden");
      throw error;
    }
  }

  /**
   * Saves the switch and the selection when nobody changed them since the named revision.
   * @param userId - The paired account.
   * @param body - `isEnabled`, `selection` (`connectionId`, `model`,
   * `reasoningEffort`; `null` for none) and the `revision` that was read.
   * @returns The settings as they are afterwards, with the new revision.
   * @throws {McpPicaSettingsError} `forbidden` without agent administration,
   * `profile_conflict` for a stale revision, `model_not_allowed` for a model
   * or level Pica cannot run, `invalid_request` for a malformed body.
   */
  public async save(
    userId: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<McpPicaSettingsView> {
    const parsed = SAVE_SCHEMA.safeParse(body);
    if (!parsed.success) throw new McpPicaSettingsError("invalid_request");
    const { isEnabled, revision } = parsed.data;
    const selection: AgentModelSelection | null = parsed.data.selection
      ? {
          connectionId: parsed.data.selection.connectionId,
          model: parsed.data.selection.model,
          reasoningEffort: parsed.data.selection.reasoningEffort ?? null,
        }
      : null;
    try {
      await this.pica.save(userId, { isEnabled, selection, revision }, CHANNEL);
    } catch (error: unknown) {
      throw await this.saveFailure(userId, error, selection);
    }
    return this.read(userId);
  }

  /** The answer to a refused save; a failure the client did not cause stays as it is. */
  private async saveFailure(
    userId: string,
    error: unknown,
    selection: AgentModelSelection | null,
  ): Promise<unknown> {
    if (isAccessDenied(error)) return new McpPicaSettingsError("forbidden");
    if (error instanceof AgentError && error.code === "profile_conflict")
      return new McpPicaSettingsError("profile_conflict", {
        revision: (await this.pica.read()).revision,
      });
    if (!(error instanceof AgentExecutionError)) return error;
    const efforts = selection
      ? await this.offeredEfforts(userId, selection)
      : null;
    return new McpPicaSettingsError("model_not_allowed", {
      reason: error.code,
      ...(efforts === null ? {} : { reasoningEfforts: efforts }),
    });
  }

  /** The levels of the model a refused save named; `null` when the settings do not list it. */
  private async offeredEfforts(
    userId: string,
    selection: AgentModelSelection,
  ): Promise<readonly string[] | null> {
    const { models } = await this.pica.administration(userId, CHANNEL);
    const model = models.find(
      (entry) =>
        entry.connectionId === selection.connectionId &&
        entry.model === selection.model,
    );
    return model?.reasoningEfforts ?? null;
  }
}
