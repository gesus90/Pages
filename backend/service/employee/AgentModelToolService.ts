import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import {
  matchAgentChatModels,
  readAgentChatEffort,
} from "@/definition/AgentChatControl";
import { consumerModels } from "@/definition/AgentModelConsumers";
import { AGENT_MODEL_TOOL_CURRENT_CHAT } from "@/definition/AgentModelTools";
import { LANGUAGE } from "@/language/Language";
import germanTranslation from "@/language/locales/de/translation.json";
import englishTranslation from "@/language/locales/en/translation.json";

import { readAgentChatIdentifier } from "./AgentChatAccess";
import { chatModelChoiceOf } from "./AgentChatModelChoices";

import type { UserRepository } from "@/backend/database/repositories/UserRepository";
import type { UserSettingsRepository } from "@/backend/database/repositories/UserSettingsRepository";
import type { PicaSettingsService } from "@/backend/service/chat/PicaSettingsService";
import type {
  AgentChatControlTarget,
  AgentChatModelChoice,
  AgentChatModelOverview,
  AgentChatModelSetting,
} from "@/definition/AgentChatControl";
import type {
  AgentChatModelToolTarget,
  AgentModelToolChoice,
  AgentModelToolOutcome,
  AgentModelToolRefusal,
  AgentModelTools,
} from "@/definition/AgentModelTools";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { PicaAdministration } from "@/definition/PicaSettings";
import type { User } from "@/definition/User";
import type { Language } from "@/language/Language";
import type { AgentChatAccess } from "./AgentChatAccess";
import type { AgentChatControlService } from "./AgentChatControlService";

/** The most models an answer lists; the rest is counted, since a short name finds them too. */
const MODEL_LIST_LIMIT = 60;

/** The most models the sentence of a reason names; the details hold the longer list. */
const REASON_LIST_LIMIT = 12;

/** The reasons of the refusals, in the languages of the interface. */
const TEXTS: Readonly<
  Record<Language, typeof germanTranslation.agentModelTools>
> = {
  [LANGUAGE.GERMAN]: germanTranslation.agentModelTools,
  [LANGUAGE.ENGLISH]: englishTranslation.agentModelTools,
};

type RefusalText = keyof typeof germanTranslation.agentModelTools.refusal;

type RefusedOutcome = Extract<AgentModelToolOutcome, { readonly ok: false }>;

type ToolResult = Readonly<Record<string, unknown>>;

/** The chat of a round, or the chat a call names. */
type ToolChat =
  | { readonly kind: "direct" }
  | { readonly kind: "group"; readonly conversationId: string };

/** The round the model tools of a job act in. */
export interface AgentModelToolJob {
  /** The agent whose job calls the tools. */
  readonly agentId: string;
  /** The chat of the round: the direct chat of its person or a group; `null` for a run without a chat. */
  readonly chat: ToolChat | null;
  /**
   * The person whose message started the round; `null` for a scheduled
   * round, the message of an agent or a run of the agent's own.
   */
  readonly personId: string | null;
}

/** What the model tools run on. */
export interface AgentModelToolDependencies {
  readonly users: Pick<UserRepository, "findById">;
  readonly languages: Pick<UserSettingsRepository, "findByUserId">;
  readonly access: Pick<AgentChatAccess, "groupMembers">;
  readonly control: Pick<AgentChatControlService, "overview" | "setModel">;
  readonly pica: Pick<PicaSettingsService, "administration" | "save">;
}

/** The person a call acts for, with the language of the reasons. */
interface Round {
  readonly job: AgentModelToolJob;
  readonly person: User;
  readonly language: Language;
}

/** What a refusal says: its code, its text with the values and what helps to correct the call. */
interface RefusalInput {
  readonly error: AgentModelToolRefusal;
  readonly text: RefusalText;
  readonly values?: Readonly<Record<string, string>>;
  readonly details?: ToolResult;
}

/** A refusal a step of a call raises; the call answers with it. */
class ModelToolRefusal extends Error {
  public readonly outcome: RefusedOutcome;

  /** Creates the refusal with the answer of the call. */
  public constructor(outcome: RefusedOutcome) {
    super(outcome.error);
    this.name = "ModelToolRefusal";
    this.outcome = outcome;
  }
}

function refusalOutcome(
  language: Language,
  refusal: RefusalInput,
): RefusedOutcome {
  const values = refusal.values ?? {};
  const reason = TEXTS[language].refusal[refusal.text].replace(
    /\{\{(\w+)\}\}/gu,
    (placeholder: string, name: string) => values[name] ?? placeholder,
  );
  return {
    ok: false,
    error: refusal.error,
    reason,
    ...(refusal.details ? { details: refusal.details } : {}),
  };
}

function refuse(language: Language, refusal: RefusalInput): ModelToolRefusal {
  return new ModelToolRefusal(refusalOutcome(language, refusal));
}

function sameName(first: string, second: string): boolean {
  return first.toLocaleLowerCase() === second.toLocaleLowerCase();
}

/** A list as a sentence names it; an empty one says so. */
function listed(language: Language, items: readonly string[]): string {
  return items.length > 0 ? items.join(", ") : TEXTS[language].noneOffered;
}

function agentLabel(agent: User): string {
  return `${agent.displayName} (@${agent.username})`;
}

function agentEntry(agent: User): ToolResult {
  return { id: agent.id, name: agent.displayName, username: agent.username };
}

/** The agents a call means: the ID first, then the username, then the exact name. */
function matchAgents(agents: readonly User[], named: string): User[] {
  const needle = named.trim().replace(/^@/u, "");
  const byId = agents.filter((agent) => agent.id === needle);
  if (byId.length > 0) return byId;
  const byUsername = agents.filter((agent) => sameName(agent.username, needle));
  if (byUsername.length > 0) return byUsername;
  return agents.filter((agent) => sameName(agent.displayName, needle));
}

function modelLabel(choice: AgentChatModelChoice): string {
  return `${choice.name} (${choice.model}, ${choice.connectionName})`;
}

function modelEntries(choices: readonly AgentChatModelChoice[]): ToolResult[] {
  return choices.slice(0, MODEL_LIST_LIMIT).map((choice) => ({
    model: choice.model,
    name: choice.name,
    connection: choice.connectionName,
    connectionId: choice.connectionId,
    reasoning: choice.reasoningEfforts,
    defaultReasoning: choice.defaultReasoningEffort,
  }));
}

/** The models of a choice, with the number of those the list leaves out. */
function modelList(choices: readonly AgentChatModelChoice[]): ToolResult {
  return {
    models: modelEntries(choices),
    ...(choices.length > MODEL_LIST_LIMIT
      ? { moreModels: choices.length - MODEL_LIST_LIMIT }
      : {}),
  };
}

function settingView(
  setting: AgentChatModelSetting & { readonly name: string },
): ToolResult {
  return {
    model: setting.model,
    name: setting.name,
    connectionId: setting.connectionId,
    reasoning: setting.reasoningEffort,
  };
}

/** The overview of the chat menu as a tool answers it. */
function chatModelView(
  overview: AgentChatModelOverview,
  target: AgentChatControlTarget,
): ToolResult {
  return {
    agent: { id: overview.agentId, name: overview.agentName },
    chat: target.conversationId ?? "direct",
    standard: settingView(overview.standard),
    override: overview.override ? settingView(overview.override) : null,
    canControl: overview.canControl,
    ...modelList(overview.choices),
  };
}

/** The models Pica can run by its central rule, as a choice lists them. */
function picaChoices(
  models: readonly PageAgentModel[],
): AgentChatModelChoice[] {
  return consumerModels("pica", models)
    .filter((model) => model.connectionId !== undefined)
    .map(chatModelChoiceOf);
}

function picaModelView(
  settings: PicaAdministration,
  choices: readonly AgentChatModelChoice[],
): ToolResult {
  const { selection } = settings;
  const selected = selection
    ? choices.find(
        (choice) =>
          choice.connectionId === selection.connectionId &&
          choice.model === selection.model,
      )
    : undefined;
  return {
    isEnabled: settings.isEnabled,
    selection: selection
      ? settingView({ ...selection, name: selected?.name ?? selection.model })
      : null,
    revision: settings.revision,
    // Why the saved selection cannot run now; `null` when it can.
    error: settings.error,
    ...modelList(choices),
  };
}

function notAllowed(
  language: Language,
  choice: AgentChatModelChoice,
): ModelToolRefusal {
  return refuse(language, {
    error: "model_not_allowed",
    text: "model_not_allowed",
    values: {
      model: choice.name,
      efforts: listed(language, choice.reasoningEfforts),
    },
    details: { model: choice.model, reasoningEfforts: choice.reasoningEfforts },
  });
}

/** The level a call names among the levels of its model; `null` follows the default of the model. */
function pickEffort(
  language: Language,
  choice: AgentChatModelChoice,
  reasoning: string | null,
): string | null {
  if (reasoning === null) return null;
  const effort = readAgentChatEffort(reasoning, choice.reasoningEfforts);
  if (effort !== null) return effort;
  throw refuse(language, {
    error: "unknown_reasoning",
    text:
      choice.reasoningEfforts.length === 0
        ? "no_reasoning"
        : "unknown_reasoning",
    values: {
      reasoning,
      model: choice.name,
      efforts: choice.reasoningEfforts.join(", "),
    },
    details: { model: choice.model, reasoningEfforts: choice.reasoningEfforts },
  });
}

/**
 * The model and the level a call names among the choices, resolved as the
 * chat command `/model` resolves them: an exact ID, name or alias wins, a
 * short name is enough when one model matches, and several matches are
 * listed instead of guessing.
 */
function pickModel(
  language: Language,
  choices: readonly AgentChatModelChoice[],
  named: AgentModelToolChoice,
): {
  readonly choice: AgentChatModelChoice;
  readonly setting: AgentChatModelSetting;
} {
  const { connection } = named;
  const offered =
    connection === null
      ? choices
      : choices.filter(
          (entry) =>
            entry.connectionId === connection ||
            sameName(entry.connectionName, connection),
        );
  const matches = matchAgentChatModels(named.model, offered);
  const [choice] = matches;
  if (choice === undefined)
    throw refuse(language, {
      error: "unknown_model",
      text: "unknown_model",
      values: { model: named.model },
    });
  if (matches.length > 1) {
    const names = matches.slice(0, REASON_LIST_LIMIT).map(modelLabel);
    if (matches.length > REASON_LIST_LIMIT) names.push("…");
    throw refuse(language, {
      error: "ambiguous_model",
      text: "ambiguous_model",
      values: { model: named.model, models: names.join("; ") },
      details: modelList(matches),
    });
  }
  return {
    choice,
    setting: {
      connectionId: choice.connectionId,
      model: choice.model,
      reasoningEffort: pickEffort(language, choice, named.reasoning),
    },
  };
}

function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof AgentAccessDeniedError ||
    (error instanceof AgentExecutionError && error.code === "accessDenied")
  );
}

/** The answer to a refusal of the chat control; any other failure stays one. */
function chatRefusal(round: Round, error: unknown): RefusedOutcome {
  if (error instanceof ModelToolRefusal) return error.outcome;
  if (!(error instanceof AgentEmployeeError)) throw error;
  const values = { person: round.person.displayName };
  if (error.code === "forbidden")
    return refusalOutcome(round.language, {
      error: "forbidden",
      text: "forbidden_chat",
      values,
    });
  if (error.code === "notFound")
    return refusalOutcome(round.language, {
      error: "not_found",
      text: "not_found",
      values,
    });
  if (error.code === "invalidInput")
    return refusalOutcome(round.language, {
      error: "invalid_request",
      text: "invalid_request",
    });
  throw error;
}

/** The answer to a refusal of the Pica settings; any other failure stays one. */
function picaRefusal(round: Round, error: unknown): RefusedOutcome {
  if (error instanceof ModelToolRefusal) return error.outcome;
  if (isAccessDenied(error))
    return refusalOutcome(round.language, {
      error: "forbidden",
      text: "forbidden_pica",
      values: { person: round.person.displayName },
    });
  if (error instanceof AgentError && error.code === "profile_conflict")
    return refusalOutcome(round.language, {
      error: "profile_conflict",
      text: "profile_conflict",
    });
  throw error;
}

/**
 * The tools with which an agent with administrator rights reads and changes
 * the model of an agent in one chat and the model of Pica.
 * @remarks
 * A call acts for the person whose message started the round, never for the
 * agent that calls: the chat tools ask the control of the chat menu as that
 * person, so only who may steer the agents of the chat changes a model, and
 * the Pica tools ask the settings as that person, so only an agent
 * administrator reads and saves them. A round nobody started answers
 * `person_required`. A refused call changed nothing and names its reason in
 * the language of the person. The choice of a chat lasts until it is reset;
 * the agent's own model stays as it is.
 */
export class AgentModelToolService {
  private readonly dependencies: AgentModelToolDependencies;

  public constructor(dependencies: AgentModelToolDependencies) {
    this.dependencies = dependencies;
  }

  /**
   * The model tools of one job.
   * @param job - The agent of the job, the chat of its round and the person who started it.
   */
  public bind(job: AgentModelToolJob): AgentModelTools {
    return {
      readChatModel: (target) =>
        this.answer(job, chatRefusal, (round) =>
          this.readChatModel(round, target),
        ),
      setChatModel: (target, choice) =>
        this.answer(job, chatRefusal, (round) =>
          this.setChatModel(round, target, choice),
        ),
      resetChatModel: (target) =>
        this.answer(job, chatRefusal, (round) =>
          this.resetChatModel(round, target),
        ),
      readPicaModel: () =>
        this.answer(job, picaRefusal, (round) => this.readPicaModel(round)),
      setPicaModel: (choice) =>
        this.answer(job, picaRefusal, (round) =>
          this.setPicaModel(round, choice),
        ),
    };
  }

  /**
   * Runs a call for the person of the round and answers what it read or
   * changed, or the refusal of the service behind it.
   */
  private async answer(
    job: AgentModelToolJob,
    refusalOf: (round: Round, error: unknown) => RefusedOutcome,
    work: (round: Round) => Promise<ToolResult>,
  ): Promise<AgentModelToolOutcome> {
    const round = await this.round(job);
    // Without a person nobody reads the reason in a language of their own: the default applies.
    if (round === null)
      return refusalOutcome(LANGUAGE.GERMAN, {
        error: "person_required",
        text: "person_required",
      });
    try {
      return { ok: true, result: await work(round) };
    } catch (error: unknown) {
      return refusalOf(round, error);
    }
  }

  /** The person whose message started the round; `null` when no active person did. */
  private async round(job: AgentModelToolJob): Promise<Round | null> {
    if (job.personId === null) return null;
    const person = await this.dependencies.users.findById(job.personId);
    if (!person || person.isAgent === true || !person.isActive) return null;
    const settings = await this.dependencies.languages.findByUserId(person.id);
    return {
      job,
      person,
      language:
        settings?.language === LANGUAGE.ENGLISH
          ? LANGUAGE.ENGLISH
          : LANGUAGE.GERMAN,
    };
  }

  private async readChatModel(
    round: Round,
    named: AgentChatModelToolTarget,
  ): Promise<ToolResult> {
    const target = await this.chatTarget(round, named);
    const overview = await this.dependencies.control.overview(
      round.person,
      target,
    );
    return chatModelView(overview, target);
  }

  private async setChatModel(
    round: Round,
    named: AgentChatModelToolTarget,
    model: AgentModelToolChoice,
  ): Promise<ToolResult> {
    const { control } = this.dependencies;
    const target = await this.chatTarget(round, named);
    const overview = await control.overview(round.person, target);
    // The control checks the right again; asking first names the reason before a model is resolved.
    if (!overview.canControl) throw new AgentEmployeeError("forbidden");
    const { choice, setting } = pickModel(
      round.language,
      overview.choices,
      model,
    );
    try {
      const changed = await control.setModel(round.person, target, setting);
      return chatModelView(changed, target);
    } catch (error: unknown) {
      if (
        error instanceof AgentEmployeeError &&
        error.code === "modelNotAllowed"
      )
        throw notAllowed(round.language, choice);
      throw error;
    }
  }

  private async resetChatModel(
    round: Round,
    named: AgentChatModelToolTarget,
  ): Promise<ToolResult> {
    const target = await this.chatTarget(round, named);
    const changed = await this.dependencies.control.setModel(
      round.person,
      target,
      null,
    );
    return chatModelView(changed, target);
  }

  private async readPicaModel(round: Round): Promise<ToolResult> {
    const { settings, models } = await this.dependencies.pica.administration(
      round.person.id,
    );
    return picaModelView(settings, picaChoices(models));
  }

  private async setPicaModel(
    round: Round,
    model: AgentModelToolChoice,
  ): Promise<ToolResult> {
    const { pica } = this.dependencies;
    const personId = round.person.id;
    const { settings, models } = await pica.administration(personId);
    // A switched-off Pica keeps its saved selection, so a choice would be lost silently.
    if (!settings.isEnabled)
      throw refuse(round.language, {
        error: "pica_disabled",
        text: "pica_disabled",
      });
    const { choice, setting } = pickModel(
      round.language,
      picaChoices(models),
      model,
    );
    try {
      await pica.save(personId, {
        isEnabled: true,
        selection: setting,
        revision: settings.revision,
      });
    } catch (error: unknown) {
      if (!(error instanceof AgentExecutionError) || isAccessDenied(error))
        throw error;
      throw refuse(round.language, {
        error: "model_not_allowed",
        text: "pica_model_refused",
        values: {
          model: choice.name,
          cause: error.code,
          efforts: listed(round.language, choice.reasoningEfforts),
        },
        details: {
          cause: error.code,
          model: choice.model,
          reasoningEfforts: choice.reasoningEfforts,
        },
      });
    }
    const saved = await pica.administration(personId);
    return picaModelView(saved.settings, picaChoices(saved.models));
  }

  /** The agent and the chat a call names, among the agents of a chat the person takes part in. */
  private async chatTarget(
    round: Round,
    named: AgentChatModelToolTarget,
  ): Promise<AgentChatControlTarget> {
    const chat = this.chatOf(round, named.chat);
    const agents = await this.chatAgents(round, chat);
    const matches = matchAgents(agents, named.agent);
    const [agent] = matches;
    if (agent === undefined)
      throw refuse(round.language, {
        error: "unknown_agent",
        text: "unknown_agent",
        values: {
          agent: named.agent,
          agents: listed(round.language, agents.map(agentLabel)),
        },
        details: { agents: agents.map(agentEntry) },
      });
    if (matches.length > 1)
      throw refuse(round.language, {
        error: "ambiguous_agent",
        text: "ambiguous_agent",
        values: {
          agent: named.agent,
          agents: matches.map(agentLabel).join(", "),
        },
        details: { agents: matches.map(agentEntry) },
      });
    return chat.kind === "direct"
      ? { kind: "direct", agentId: agent.id }
      : {
          kind: "group",
          agentId: agent.id,
          conversationId: chat.conversationId,
        };
  }

  /** The chat of the round for `aktuell`, otherwise the group a call names by its ID. */
  private chatOf(round: Round, named: string): ToolChat {
    const text = named.trim();
    if (!sameName(text, AGENT_MODEL_TOOL_CURRENT_CHAT))
      return { kind: "group", conversationId: readAgentChatIdentifier(text) };
    if (round.job.chat === null) throw new AgentEmployeeError("notFound");
    return round.job.chat;
  }

  /**
   * The agents of a chat: the members of a group the person belongs to, or
   * the agent of the job in the direct chat of its round.
   */
  private async chatAgents(round: Round, chat: ToolChat): Promise<User[]> {
    const { users, access } = this.dependencies;
    const accountIds =
      chat.kind === "direct"
        ? [round.job.agentId]
        : await access.groupMembers(round.person, chat.conversationId);
    const accounts = await Promise.all(
      accountIds.map((id) => users.findById(id)),
    );
    return accounts.filter(
      (account): account is User => account?.isAgent === true,
    );
  }
}
