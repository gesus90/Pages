import { createRuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import { ChatError } from "@/backend/error/ChatErrors";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { ChatJobEvent } from "@/definition/ChatJob";
import type {
  PicaAcpJobDependencies,
  PicaAcpJobSpecification,
  PicaAcpRun,
} from "./PicaAcpJob";
import type { PicaAcpJobPool } from "./PicaAcpPoolOpening";
import type { PicaAcpMessage } from "./PicaAcpSteering";
import type {
  PicaAcpEmployeeRun,
  PicaAcpServiceDependencies,
  PicaAcpStart,
} from "./PicaAcpService";

interface InterruptedTurn {
  readonly messageId: string;
  readonly turn: number;
  readonly partial: string;
}

/** Binds the job to its current account, conversation, assignment and connection. */
export async function createPicaJobContext(
  specification: PicaAcpJobSpecification,
  dependencies: PicaAcpJobDependencies,
  signal: AbortSignal,
): Promise<RuntimeExecutionContext> {
  const { actor, sessionId, agent, id } = specification;
  const base = await createRuntimeExecutionContext(
    { actor, sessionId, runId: id, signal },
    dependencies.sessions,
  );
  const context = Object.freeze({
    ...base,
    authorize: async () => {
      await base.authorize();
      await dependencies.requireCurrent?.(actor.id, agent);
      await dependencies.access.requireUser(actor.id, agent.connection.id);
      signal.throwIfAborted();
    },
  });
  return dependencies.adminTools?.bind(context) ?? context;
}

function readProgress(
  current: InterruptedTurn,
  event: ChatJobEvent,
): InterruptedTurn {
  if (event.kind === "turn")
    return {
      messageId: event.messageId ?? current.messageId,
      turn: event.turn,
      partial: event.turn > current.turn ? "" : current.partial,
    };
  if (event.kind === "answer" && event.turn >= current.turn)
    return { ...current, partial: "" };
  if (event.kind !== "text" || event.turn < current.turn) return current;
  const previous =
    event.isReset || event.turn !== current.turn ? "" : current.partial;
  return {
    ...current,
    turn: event.turn,
    partial: (previous + event.delta).slice(-4_000),
  };
}

/** Restores the interrupted turn under the session gate, without replaying a confirmation. */
export async function continuedMessage(
  dependencies: PicaAcpServiceDependencies,
  userId: string,
  sessionId: string,
  jobId: string,
): Promise<PicaAcpMessage> {
  const { jobs, messages, attachments } = dependencies;
  const job = await jobs.latest(userId, sessionId);
  if (job?.id !== jobId || job.state !== "interrupted" || !job.messageId)
    throw new ChatError("invalidInput");
  let progress: InterruptedTurn = {
    messageId: job.messageId,
    turn: 0,
    partial: "",
  };
  let after = 0;
  for (;;) {
    const page = await jobs.events(userId, jobId, { after, limit: 200 });
    for (const { event, sequence } of page) {
      after = sequence;
      progress = readProgress(progress, event);
    }
    if (page.length < 200) break;
  }
  const { messageId, partial } = progress;
  const history = await messages.messages(sessionId);
  const original = history.find((message) => message.id === messageId);
  if (original?.role !== "user" || !attachments.sent)
    throw new ChatError("invalidInput");
  return {
    id: messageId,
    text: [
      "Setze den unterbrochenen Auftrag fort. Prüfe zuerst den aktuellen Stand und wiederhole keine bereits ausgeführten Aktionen. Gib die vollständige Antwort.",
      `Auftrag im Verlauf: ${JSON.stringify(original.content)}`,
      `Ende des unvollständigen Entwurfs (nur Kontext): ${JSON.stringify(partial)}`,
    ].join("\n"),
    confirmationText: "",
    attachments: await attachments.sent(sessionId, messageId),
  };
}

/** Optional host-backed tools bound to the job's working directory. */
export function employeeToolDependencies(
  employee: PicaAcpEmployeeRun | undefined,
  directory: string,
): Partial<PicaAcpJobDependencies> {
  if (!employee) return {};
  const { attachFile, generateImages, generateMedia, readAttachments } =
    employee;
  return {
    ...(attachFile
      ? {
          attachHostFile: (target, file) => attachFile(directory, target, file),
        }
      : {}),
    ...(generateImages
      ? {
          generateImages: (parameters, signal) =>
            generateImages(directory, parameters, signal),
        }
      : {}),
    ...(generateMedia
      ? {
          generateMedia: (kind, parameters, signal) =>
            generateMedia(kind, directory, parameters, signal),
        }
      : {}),
    ...(readAttachments
      ? {
          readAttachments: (action, parameters, signal) =>
            readAttachments(action, directory, parameters, signal),
        }
      : {}),
  };
}

/**
 * The kept chat session of an agent employee's job.
 * @remarks
 * Every value that shapes the native session is part of its fingerprint, so
 * a changed connection, model, effort, access, folder or agent starts a new
 * one instead of continuing the resting one. Administrator assignment also
 * changes the Pages tool catalog the native session discovered at startup.
 */
export function keptPicaSession(
  input: PicaAcpStart,
  pool: PicaAcpServiceDependencies["pool"],
  job: {
    readonly sessionId: string;
    readonly run: PicaAcpRun;
    readonly directory: string;
  },
): PicaAcpJobPool | undefined {
  const kept = input.employee?.keptSession;
  if (!kept || !pool) return undefined;
  const { agent, actor } = input;
  return {
    sessions: pool,
    session: {
      conversationId: job.sessionId,
      agentId: actor.id,
      agentName: actor.displayName,
      conversation: kept.conversation,
      fingerprint: JSON.stringify([
        agent.connection.id,
        agent.model,
        agent.reasoningEffort,
        job.run.runner.profile,
        job.run.options,
        job.directory,
        agent.connection.provider,
        agent.connection.cliLoggedInAt,
        job.run.runner.hostMcpServers,
        input.employee?.hasAdministratorRights === true,
      ]),
    },
  };
}

/** The dependencies of a job: Pica's, or those bound to the configuration of an agent employee. */
export function employeeJobDependencies(
  base: PicaAcpServiceDependencies,
  employee: PicaAcpEmployeeRun | undefined,
  agentDeletions: PicaAcpJobDependencies["agentDeletions"],
): PicaAcpServiceDependencies {
  if (!employee)
    return {
      ...base,
      agentBrowsers: undefined,
      agentDeletions,
    };
  return {
    ...base,
    agentDeletions: undefined,
    agentBrowsers: employee.hasBrowser ? base.agentBrowsers : undefined,
    requireCurrent: () => employee.requireCurrent(),
    searchMemory: (query) => employee.searchMemory(query),
    ...(employee.readConversationContext
      ? { readConversationContext: employee.readConversationContext }
      : {}),
    ...(employee.readOwnChat ? { readOwnChat: employee.readOwnChat } : {}),
    ...(employee.logbook ? { logbook: employee.logbook } : {}),
    ...(employee.recipes ? { recipes: employee.recipes } : {}),
    ...(employee.agentChat ? { agentChat: employee.agentChat } : {}),
    ...(employee.liveAnswer ? { liveAnswer: employee.liveAnswer } : {}),
    ...(employee.answerFiles === undefined
      ? {}
      : { answerFiles: employee.answerFiles ?? undefined }),
    access: {
      requireUser: (_, connectionId) =>
        employee.requireConnection(connectionId),
    },
  };
}
