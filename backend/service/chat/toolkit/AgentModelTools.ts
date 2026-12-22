import { z } from "zod";

import { PICA_TOOL_OUTCOME } from "../PicaToolSchemas";

import { toolkitRefusal, toolkitResult } from "./AgentToolkitOutcome";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type {
  AgentModelToolOutcome,
  AgentModelTools,
} from "@/definition/AgentModelTools";
import type { AgentToolGroupMode } from "@/definition/AgentToolGroups";
import type { PicaToolOutcome } from "../PicaToolSchemas";

/** The tool that reads the model of an agent in one chat. */
export const AGENT_CHAT_MODEL_READ_TOOL = "chat_modell_lesen";
/** The tool that chooses a model for an agent in one chat. */
export const AGENT_CHAT_MODEL_SET_TOOL = "chat_modell_setzen";
/** The tool that returns a chat to the agent's own model. */
export const AGENT_CHAT_MODEL_RESET_TOOL = "chat_modell_zuruecksetzen";
/** The tool that reads the system-wide model of Pica. */
export const AGENT_PICA_MODEL_READ_TOOL = "pica_modell_lesen";
/** The tool that chooses the system-wide model of Pica. */
export const AGENT_PICA_MODEL_SET_TOOL = "pica_modell_setzen";

/** The model tools that change something. */
export const AGENT_MODEL_WRITE_TOOLS: readonly string[] = [
  AGENT_CHAT_MODEL_SET_TOOL,
  AGENT_CHAT_MODEL_RESET_TOOL,
  AGENT_PICA_MODEL_SET_TOOL,
];

const AGENT = z.string().trim().min(1).max(200);

/** A conversation ID, which `aktuell` matches too. */
const CHAT = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,128}$/u, "conversation ID or aktuell");

const MODEL = z.string().trim().min(1).max(300);

const REASONING = z.string().trim().min(1).max(40);

const CONNECTION = z.string().trim().min(1).max(200);

const TARGET_SCHEMA = z.object({ agent: AGENT, chat: CHAT }).strict();

const CHAT_SET_SCHEMA = z
  .object({
    agent: AGENT,
    chat: CHAT,
    model: MODEL,
    reasoning: REASONING.optional(),
    connection: CONNECTION.optional(),
  })
  .strict();

const PICA_READ_SCHEMA = z.object({}).strict();

const PICA_SET_SCHEMA = z
  .object({
    model: MODEL,
    reasoning: REASONING.optional(),
    connection: CONNECTION.optional(),
  })
  .strict();

type TargetParameters = z.infer<typeof TARGET_SCHEMA>;
type ChatSetParameters = z.infer<typeof CHAT_SET_SCHEMA>;
type PicaSetParameters = z.infer<typeof PICA_SET_SCHEMA>;

const RIGHTS_HELP =
  "Pages checks the rights of the person whose message started this round, never yours: a round nobody started, such as a scheduled task, answers `person_required`. A refusal changed nothing; pass its `reason` on in plain words and never claim success without `ok: true`.";

const TARGET_HELP =
  "`agent` is the ID, the username or the exact name of an agent of the chat. `chat` is a conversation ID or `aktuell` for the chat of this round.";

const MODEL_HELP =
  "`model` is the model ID or a name; a short name such as `opus` is enough when exactly one model matches, several matches are listed and nothing is guessed. `reasoning` is a level the model offers (such as low, medium, high; German words work too); leave it out for the default of the model. `connection` (ID or name) is only needed when several connections offer the same model.";

const CHAT_READ_DESCRIPTION = `Read the model an agent answers with in one chat: its own model (\`standard\`), the choice of this chat (\`override\`, \`null\` without one), whether the person may change it and the models to choose from with their reasoning levels. ${TARGET_HELP} ${RIGHTS_HELP}`;

const CHAT_SET_DESCRIPTION = `Choose a model and a reasoning level for an agent in one chat only when a person asks for it ("Stell Mei hier auf Sonnet 5.5 Low"). The agent's own model and its other chats stay as they are; the choice lasts until it is reset. The agent's session of that chat restarts with the new model after a running answer. ${TARGET_HELP} ${MODEL_HELP} ${RIGHTS_HELP}`;

const CHAT_RESET_DESCRIPTION = `Return an agent in one chat to its own model, which undoes a choice made for that chat. ${TARGET_HELP} ${RIGHTS_HELP}`;

const PICA_READ_DESCRIPTION = `Read the system-wide model of Pica: whether Pica is switched on, the selected model with its reasoning level, the revision and the models Pica can run. Only an agent administrator may read it. ${RIGHTS_HELP}`;

const PICA_SET_DESCRIPTION = `Choose the system-wide model and reasoning level of Pica when an agent administrator asks for it. It applies to every person and ends the running Pica sessions. ${MODEL_HELP} ${RIGHTS_HELP}`;

/** What the model tools are registered with. */
export interface AgentModelToolParts {
  readonly models: AgentModelTools;
  /** The mode of the Pages group of the agent; off offers none. */
  readonly mode: AgentToolGroupMode;
  readonly admit: (context: RuntimeExecutionContext) => Promise<void>;
}

/** The answer of a call as the bridge passes it on, with the reason of a refusal. */
function outcomeOf(outcome: AgentModelToolOutcome): PicaToolOutcome {
  if (outcome.ok) return toolkitResult(outcome.result);
  return toolkitRefusal(outcome.error, {
    reason: outcome.reason,
    ...outcome.details,
  });
}

/** Rechecks the authorization of the turn before the call runs. */
async function admitted(
  parts: AgentModelToolParts,
  context: RuntimeExecutionContext,
  run: () => Promise<AgentModelToolOutcome>,
): Promise<PicaToolOutcome> {
  await parts.admit(context);
  context.signal.throwIfAborted();
  return outcomeOf(await run());
}

function registerChatModelTools(
  registry: RuntimeToolRegistry,
  parts: AgentModelToolParts,
): void {
  const { models } = parts;
  registry.register<TargetParameters, PicaToolOutcome>({
    id: AGENT_CHAT_MODEL_READ_TOOL,
    description: CHAT_READ_DESCRIPTION,
    access: "administrator",
    inputSchema: TARGET_SCHEMA,
    outputSchema: PICA_TOOL_OUTCOME,
    execute: (parameters, context) =>
      admitted(parts, context, () => models.readChatModel(parameters)),
  });
  registry.register<ChatSetParameters, PicaToolOutcome>({
    id: AGENT_CHAT_MODEL_SET_TOOL,
    description: CHAT_SET_DESCRIPTION,
    access: "administrator",
    inputSchema: CHAT_SET_SCHEMA,
    outputSchema: PICA_TOOL_OUTCOME,
    execute: (parameters, context) =>
      admitted(parts, context, () =>
        models.setChatModel(
          { agent: parameters.agent, chat: parameters.chat },
          {
            model: parameters.model,
            reasoning: parameters.reasoning ?? null,
            connection: parameters.connection ?? null,
          },
        ),
      ),
  });
  registry.register<TargetParameters, PicaToolOutcome>({
    id: AGENT_CHAT_MODEL_RESET_TOOL,
    description: CHAT_RESET_DESCRIPTION,
    access: "administrator",
    inputSchema: TARGET_SCHEMA,
    outputSchema: PICA_TOOL_OUTCOME,
    execute: (parameters, context) =>
      admitted(parts, context, () => models.resetChatModel(parameters)),
  });
}

function registerPicaModelTools(
  registry: RuntimeToolRegistry,
  parts: AgentModelToolParts,
): void {
  const { models } = parts;
  registry.register<z.infer<typeof PICA_READ_SCHEMA>, PicaToolOutcome>({
    id: AGENT_PICA_MODEL_READ_TOOL,
    description: PICA_READ_DESCRIPTION,
    access: "administrator",
    inputSchema: PICA_READ_SCHEMA,
    outputSchema: PICA_TOOL_OUTCOME,
    execute: (_, context) =>
      admitted(parts, context, () => models.readPicaModel()),
  });
  registry.register<PicaSetParameters, PicaToolOutcome>({
    id: AGENT_PICA_MODEL_SET_TOOL,
    description: PICA_SET_DESCRIPTION,
    access: "administrator",
    inputSchema: PICA_SET_SCHEMA,
    outputSchema: PICA_TOOL_OUTCOME,
    execute: (parameters, context) =>
      admitted(parts, context, () =>
        models.setPicaModel({
          model: parameters.model,
          reasoning: parameters.reasoning ?? null,
          connection: parameters.connection ?? null,
        }),
      ),
  });
}

/**
 * Registers the model tools of an agent employee's job in its chat:
 * `chat_modell_lesen`, `chat_modell_setzen`, `chat_modell_zuruecksetzen`,
 * `pica_modell_lesen` and `pica_modell_setzen`.
 * @remarks
 * They are administrator tools: the registry lists and runs them only for an
 * agent whose account holds administrator rights at the moment of the call.
 * What a call may read or change follows the rights of the person whose
 * message started the round, which the service behind the tools checks. The
 * tools follow the Pages group of the agent's access level: off offers none.
 */
export function registerAgentModelTools(
  registry: RuntimeToolRegistry,
  parts: AgentModelToolParts,
): void {
  if (parts.mode === "off") return;
  registerChatModelTools(registry, parts);
  registerPicaModelTools(registry, parts);
}
