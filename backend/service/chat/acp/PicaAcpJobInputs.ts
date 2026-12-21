import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";

import { PicaAcpJobError } from "@/backend/error/PicaAcpJobError";
import { acpRunOptions } from "@/definition/AgentConfiguration";

import { PicaAdminError } from "../admin/PicaAdminContracts";
import { continuedPicaBrief } from "./PicaAcpContent";
import { openPicaSession } from "./PicaAcpPoolOpening";
import { chatMcpServers } from "./PicaAcpRunners";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type {
  AgentPlanSessionInput,
  PlanSession,
  PlanSessionObserver,
} from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanExecutionInput } from "@/backend/service/agents/AgentPlanStepStart";
import type { PicaTurnBrief } from "./PicaAcpContent";
import type { PicaAcpCredential } from "./PicaAcpCredential";
import type { PicaAcpJobDependencies } from "./PicaAcpJobDependencies";
import type { PicaAcpJobSpecification } from "./PicaAcpJobSpecification";
import type { PicaAcpPooledInput } from "./PicaAcpPoolOpening";
import type { PicaAcpPrompt } from "./PicaAcpPrompt";
import type { PicaAcpMessage } from "./PicaAcpSteering";
import type { PicaAcpUpdates } from "./PicaAcpUpdates";

/** What a turn prompt and a session start read from the job. */
export interface PicaAcpInputSources {
  readonly specification: PicaAcpJobSpecification;
  readonly userId: string;
  readonly browsers: PicaAcpJobDependencies["agentBrowsers"];
  readonly credential: PicaAcpCredential;
  readonly prompt: PicaAcpPrompt;
  readonly updates: PicaAcpUpdates;
  readonly context: () => RuntimeExecutionContext;
  readonly authorize: () => Promise<void>;
}

async function hasFullAccess(
  adminTools: PicaAcpJobDependencies["adminTools"],
  userId: string,
): Promise<boolean> {
  if (!adminTools) return false;
  try {
    await adminTools.requireAdministrator(userId);
    return true;
  } catch (error: unknown) {
    if (error instanceof PicaAdminError) return false;
    throw error;
  }
}

/** Resolves the human account afresh, including for a queued message of the same job. */
async function managedCodexInput(
  sources: PicaAcpInputSources,
  adminTools: PicaAcpJobDependencies["adminTools"],
  message: PicaAcpMessage,
  brief: PicaTurnBrief,
): Promise<AgentPlanSessionInput> {
  const { specification, userId } = sources;
  const isFull = await hasFullAccess(adminTools, userId);
  const directory = await mkdtemp(path.join(specification.directory, "turn-"));
  const options = {
    ...acpRunOptions(isFull ? "yolo" : "read_only", 0),
    shell: true,
  };
  const instructions = brief.codexInstructions?.(isFull) ?? brief.instructions;
  return sessionPromptInput(
    {
      message,
      brief: { ...brief, instructions },
      resumeSessionId: null,
      pooled: undefined,
    },
    {
      ...sources,
      specification: {
        ...specification,
        directory,
        run: { runner: specification.run.runner, options },
      },
      authorize: async () => {
        await sources.authorize();
        // The resource queue can outlast an administrator's mode.
        if (isFull && !(await hasFullAccess(adminTools, userId)))
          throw new PicaAcpJobError("adminRevoked");
      },
    },
  );
}

/** Opens a private Codex turn or continues a runner that can keep a native session. */
export async function openPicaJobTurn(
  sources: PicaAcpInputSources,
  dependencies: Pick<PicaAcpJobDependencies, "plans" | "adminTools">,
  request: {
    readonly message: PicaAcpMessage;
    readonly brief: PicaTurnBrief;
    readonly resumeSessionId: string | null;
    readonly observer: PlanSessionObserver;
    readonly signal: AbortSignal;
  },
): Promise<PlanSession> {
  const { specification, credential, updates } = sources;
  const { prepareTurn, pool, run } = specification;
  const { resumeSessionId, brief, observer, signal } = request;
  let message = request.message;
  if (run.runner.isManagedPicaCodex) {
    const input = await managedCodexInput(
      sources,
      dependencies.adminTools,
      message,
      brief,
    );
    return dependencies.plans.open(input, signal, observer);
  }
  const turnBrief =
    resumeSessionId === null ? brief : continuedPicaBrief(brief);
  return openPicaSession({
    pool,
    prepare: prepareTurn
      ? async (afterSequence) => {
          const prepared =
            resumeSessionId === null
              ? await prepareTurn(afterSequence)
              : await prepareTurn(afterSequence, true);
          message = { ...message, ...prepared };
          return prepared.throughSequence;
        }
      : undefined,
    plans: dependencies.plans,
    signal,
    observer,
    listener: updates,
    credential,
    hasBridgeMcp: run.runner.hasBridgeMcp === true,
    input: (pooled) =>
      sessionPromptInput(
        { message, brief: turnBrief, resumeSessionId, pooled },
        sources,
      ),
    turn: () => followUpPromptInput(message, sources),
  });
}

/** The input of a follow-up turn; it keeps only the brief of a context that the agent session already knows. */
export function followUpPromptInput(
  message: PicaAcpMessage,
  sources: PicaAcpInputSources,
): AgentPlanExecutionInput {
  return {
    ...sources.prompt.create(
      message,
      continuedPicaBrief(sources.specification.brief),
    ),
    agent: sources.specification.agent,
    userId: sources.userId,
    directory: sources.specification.directory,
    beforeStart: () => sources.authorize(),
  };
}

/** The input that opens a new agent session for a job. */
export function sessionPromptInput(
  request: {
    readonly message: PicaAcpMessage;
    readonly brief: PicaTurnBrief;
    readonly resumeSessionId: string | null;
    readonly pooled: PicaAcpPooledInput | undefined;
  },
  sources: PicaAcpInputSources,
): AgentPlanSessionInput {
  const { agent, directory, run } = sources.specification;
  const { pooled, resumeSessionId } = request;
  return {
    ...sources.prompt.create(request.message, request.brief),
    agent,
    userId: sources.userId,
    directory,
    options: run.options,
    instanceId: randomUUID(),
    chat: {
      ...(run.runner.isManagedPicaCodex ? { isManagedPicaCodex: true } : {}),
      ...(sources.browsers
        ? {
            browserStateDirectory: sources.browsers.mount(sources.context()),
          }
        : {}),
      ...chatMcpServers(
        run.runner,
        () => pooled?.servers ?? sources.credential.mcpServers(),
      ),
      resumeSessionId,
      listener: pooled?.listener ?? sources.updates,
    },
    beforeStart: () => sources.authorize(),
  };
}
