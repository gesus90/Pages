/**
 * Contracts of the tools with which an agent with administrator rights reads
 * and changes the model of an agent in one chat and the model of Pica.
 * @remarks
 * A tool acts for the person whose message started the round: Pages checks
 * the rights of that person with the checks of the chat menu and of the Pica
 * settings, never the rights of the agent that calls the tool. A round nobody
 * started, such as a scheduled task, changes nothing.
 */

/** The word that names the chat of the round instead of a conversation ID. */
export const AGENT_MODEL_TOOL_CURRENT_CHAT = "aktuell";

/** Why a model tool refused a call; a refused call changed nothing. */
export type AgentModelToolRefusal =
  | "person_required"
  | "forbidden"
  | "not_found"
  | "invalid_request"
  | "unknown_agent"
  | "ambiguous_agent"
  | "unknown_model"
  | "ambiguous_model"
  | "unknown_reasoning"
  | "model_not_allowed"
  | "pica_disabled"
  | "profile_conflict";

/** The agent and the chat a tool names. */
export interface AgentChatModelToolTarget {
  /** The ID, the username or the exact name of the agent. */
  readonly agent: string;
  /** A conversation ID, or `aktuell` for the chat of the round. */
  readonly chat: string;
}

/** The model and the reasoning level a tool names. */
export interface AgentModelToolChoice {
  /** The model ID or a name; a short name such as `opus` is enough when only one model matches. */
  readonly model: string;
  /** The reasoning level; `null` follows the default of the model. */
  readonly reasoning: string | null;
  /** The ID or the name of the connection, for a model several connections offer. */
  readonly connection: string | null;
}

/** What a model tool answers. */
export type AgentModelToolOutcome =
  | { readonly ok: true; readonly result: Readonly<Record<string, unknown>> }
  | {
      readonly ok: false;
      readonly error: AgentModelToolRefusal;
      /** The reason in the language of the person, for the agent to pass on. */
      readonly reason: string;
      /** What helps to correct the call, such as the matching models or the levels of a model. */
      readonly details?: Readonly<Record<string, unknown>>;
    };

/**
 * The model tools of one job, bound to its agent, its chat and the person
 * whose message started the round.
 */
export interface AgentModelTools {
  /** The agent's own model, the choice of the chat and the models it offers. */
  readChatModel(
    target: AgentChatModelToolTarget,
  ): Promise<AgentModelToolOutcome>;
  /** Chooses a model and a reasoning level for the agent in the chat alone. */
  setChatModel(
    target: AgentChatModelToolTarget,
    choice: AgentModelToolChoice,
  ): Promise<AgentModelToolOutcome>;
  /** Returns the chat to the agent's own model. */
  resetChatModel(
    target: AgentChatModelToolTarget,
  ): Promise<AgentModelToolOutcome>;
  /** The system-wide model of Pica and the models it can run. */
  readPicaModel(): Promise<AgentModelToolOutcome>;
  /** Chooses the system-wide model and reasoning level of Pica. */
  setPicaModel(choice: AgentModelToolChoice): Promise<AgentModelToolOutcome>;
}
