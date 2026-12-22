import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { readAgentChatTarget } from "@/backend/service/employee/AgentChatAccess";

import type { AgentEmployeeErrorCode } from "@/backend/error/AgentEmployeeError";
import type { AgentChatControlService } from "@/backend/service/employee/AgentChatControlService";
import type {
  AgentChatControlTarget,
  AgentChatModelOverview,
} from "@/definition/AgentChatControl";
import type { User } from "@/definition/User";

/** Error codes of the model of an agent in a group chat, as the interface names them. */
export type McpAgentChatModelErrorCode =
  "forbidden" | "not_found" | "invalid_request" | "model_not_allowed";

const STATUS_OF_CODE: Readonly<Record<McpAgentChatModelErrorCode, number>> = {
  forbidden: 403,
  invalid_request: 400,
  model_not_allowed: 422,
  not_found: 404,
};

/** The refusals of the chat control a client caused; any other failure stays internal. */
const CODE_OF_REFUSAL: Readonly<
  Partial<Record<AgentEmployeeErrorCode, McpAgentChatModelErrorCode>>
> = {
  forbidden: "forbidden",
  invalidInput: "invalid_request",
  modelNotAllowed: "model_not_allowed",
  notFound: "not_found",
};

/** The group and the agent a request names, as the path carries them. */
export interface McpAgentChatModelTarget {
  readonly conversationId: string | undefined;
  readonly agentId: string | undefined;
}

/**
 * Fixed public failure of the model of an agent in a group chat.
 * @remarks
 * It carries a code, a status and, for a refused reasoning level, the levels
 * the named model offers; never a message of a service or a part of the
 * request.
 */
export class McpAgentChatModelError extends Error {
  public readonly code: McpAgentChatModelErrorCode;
  public readonly status: number;
  /** The levels of the named model, when the choice of the chat lists it. */
  public readonly reasoningEfforts: readonly string[] | null;

  /**
   * Creates the error.
   * @param code - The error code of the interface; it decides the HTTP status.
   * @param reasoningEfforts - The levels the named model offers, for `model_not_allowed`.
   */
  public constructor(
    code: McpAgentChatModelErrorCode,
    reasoningEfforts: readonly string[] | null = null,
  ) {
    super("The model request of the chat was rejected.");
    this.name = "McpAgentChatModelError";
    this.code = code;
    this.status = STATUS_OF_CODE[code];
    this.reasoningEfforts = reasoningEfforts;
  }
}

function toFailure(error: unknown): unknown {
  if (!(error instanceof AgentEmployeeError)) return error;
  const code = CODE_OF_REFUSAL[error.code];
  return code === undefined ? error : new McpAgentChatModelError(code);
}

/** The group chat of a request; a malformed ID is refused before any read. */
function targetOf(chat: McpAgentChatModelTarget): AgentChatControlTarget {
  try {
    return readAgentChatTarget({
      kind: "group",
      agentId: chat.agentId,
      conversationId: chat.conversationId,
    });
  } catch (error: unknown) {
    throw toFailure(error);
  }
}

/**
 * The model of an agent in one group chat for the stand-alone Pages MCP
 * program.
 * @remarks
 * A paired machine acts with the rights of the account that confirmed the
 * pairing: it reads the choice of a group it belongs to and changes it only
 * where the account may steer the agents of the group, exactly as the menu
 * of the agent on the chat page does, because both call the same service.
 * The choice lasts until it is reset. A direct chat is not reachable here; it
 * keeps its chat command.
 */
export class McpAgentChatModelApi {
  private readonly control: Pick<
    AgentChatControlService,
    "overview" | "setModel"
  >;

  /**
   * Creates the API.
   * @param control - The control of agents of the chat page.
   */
  public constructor(
    control: Pick<AgentChatControlService, "overview" | "setModel">,
  ) {
    this.control = control;
  }

  /**
   * Reads the agent's own model, the choice of the group and the models it offers.
   * @throws {McpAgentChatModelError} `not_found` for a group the account or the agent is no member of.
   */
  public async read(
    account: User,
    chat: McpAgentChatModelTarget,
  ): Promise<AgentChatModelOverview> {
    const target = targetOf(chat);
    try {
      return await this.control.overview(account, target);
    } catch (error: unknown) {
      throw toFailure(error);
    }
  }

  /**
   * Chooses a model and a reasoning level for the agent in the group.
   * @param account - The paired account.
   * @param chat - The group and the agent.
   * @param body - `connectionId`, `model` and `reasoningEffort`; a missing or
   * `null` level follows the default of the model.
   * @returns The overview with the new choice.
   * @throws {McpAgentChatModelError} `forbidden` without the right to steer,
   * `model_not_allowed` for a model outside the choice or a level the model
   * does not offer, `invalid_request` for a malformed choice.
   */
  public async set(
    account: User,
    chat: McpAgentChatModelTarget,
    body: Readonly<Record<string, unknown>>,
  ): Promise<AgentChatModelOverview> {
    const target = targetOf(chat);
    try {
      return await this.control.setModel(account, target, {
        connectionId: body.connectionId,
        model: body.model,
        reasoningEffort: body.reasoningEffort ?? null,
      });
    } catch (error: unknown) {
      if (
        !(error instanceof AgentEmployeeError) ||
        error.code !== "modelNotAllowed"
      )
        throw toFailure(error);
      throw new McpAgentChatModelError(
        "model_not_allowed",
        await this.offeredEfforts(account, target, body),
      );
    }
  }

  /**
   * Resets the group to the agent's own model.
   * @throws {McpAgentChatModelError} `forbidden` without the right to steer.
   */
  public async reset(
    account: User,
    chat: McpAgentChatModelTarget,
  ): Promise<AgentChatModelOverview> {
    const target = targetOf(chat);
    try {
      return await this.control.setModel(account, target, null);
    } catch (error: unknown) {
      throw toFailure(error);
    }
  }

  /** The levels of the model a refused request named; `null` when the choice does not list it. */
  private async offeredEfforts(
    account: User,
    target: AgentChatControlTarget,
    body: Readonly<Record<string, unknown>>,
  ): Promise<readonly string[] | null> {
    const overview = await this.control.overview(account, target);
    const choice = overview.choices.find(
      (entry) =>
        entry.connectionId === body.connectionId && entry.model === body.model,
    );
    return choice?.reasoningEfforts ?? null;
  }
}
