import { randomUUID } from "node:crypto";

import { readAgentObject } from "@/backend/agents/AgentPayload";
import { ChatError } from "@/backend/error/ChatErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { isChatJobId } from "@/definition/ChatJob";
import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";

import { readChatSessionId } from "../ChatSessionService";
import { PicaAcpJob } from "./PicaAcpJob";
import {
  continuedMessage,
  employeeJobDependencies,
  employeeToolDependencies,
  keptPicaSession,
} from "./PicaAcpJobSetup";
import { PicaAcpSessionGates } from "./PicaAcpSessionGates";
import { picaAcpRunner } from "./PicaAcpRunners";
import { closeAgentToolkitJob } from "../toolkit/AgentToolkit";

import type { LiveAnswerSink } from "@/backend/service/conversation/ConversationLiveAnswer";
import type { ChatAcpSessionRepository } from "@/backend/database/repositories/chat/ChatAcpSessionRepository";
import type { ChatJobRepository } from "@/backend/database/repositories/chat/ChatJobRepository";
import type { ChatSteerRepository } from "@/backend/database/repositories/chat/ChatSteerRepository";
import type {
  ChatRequestAdmission,
  ChatRequestRegistry,
} from "@/backend/service/chat/ChatRequestRegistry";
import type { ResolvedAgentAssignment } from "@/backend/service/agents/AgentAssignmentResolution";
import type { ChatSendResult } from "@/definition/Chat";
import type {
  ChatJobStart,
  ChatJobUpdate,
  ChatSessionActivity,
  ChatSteer,
} from "@/definition/ChatJob";
import type { User } from "@/definition/User";
import type { ChatAttachmentService } from "../ChatAttachmentService";
import type { PicaAcpJobDependencies, PicaAcpRun } from "./PicaAcpJob";
import type { PicaTurnBrief } from "./PicaAcpContent";
import type {
  PicaAcpConversationTurn,
  PicaAcpMessage,
} from "./PicaAcpSteering";
import type { PicaAcpRunner } from "./PicaAcpRunners";
import type { PicaAnswerFiles } from "./PicaAcpAnswerOutput";
import type { AgentHostFileTarget } from "@/backend/service/employee/AgentHostFiles";
import type { AgentImageToolInput } from "@/backend/service/employee/AgentImageTool";
import type { AgentMediaToolInput } from "@/backend/service/employee/AgentMediaTool";
import type { AgentAttachmentToolRun } from "@/backend/service/employee/AgentAttachmentTool";
import type { AgentMediaKind } from "@/definition/AgentMediaGeneration";
import type { PicaToolOutcome } from "../PicaToolSchemas";
import type { PicaAcpWorkspace } from "./PicaAcpWorkspace";
import type { PicaAcpSessionPool } from "./PicaAcpSessionPool";
import type { AgentToolkitJob } from "../toolkit/AgentToolkitContracts";

import type { ChatJobJournal } from "./PicaAcpServiceContracts";
import type { AgentLogbookTools } from "@/definition/AgentLogbook";
import type { AgentRecipeTools } from "@/definition/AgentDreaming";
import type { AgentChatTools } from "@/definition/AgentChat";

export type { ChatJobJournal };

/** Journal entries one read returns at most. */
const PAGE_ENTRIES = 200;

/** What the ACP path of Pica is built from. */
export interface PicaAcpServiceDependencies extends PicaAcpJobDependencies {
  readonly admit?: <Result>(work: () => Promise<Result>) => Promise<Result>;
  readonly jobs: ChatJobRepository;
  readonly steers: ChatSteerRepository;
  readonly acpSessions: ChatAcpSessionRepository;
  readonly attachments: Pick<
    ChatAttachmentService,
    "pending" | "link" | "readText" | "readBytes"
  > &
    Partial<Pick<ChatAttachmentService, "sent">>;
  /** Coordinates admission, explicit stops and shutdown for chat jobs. */
  readonly requests: ChatRequestRegistry;
  readonly workspace: PicaAcpWorkspace;
  readonly requireCurrent?: (
    userId: string,
    assignment: ResolvedAgentAssignment,
  ) => Promise<void>;
  /** The chat sessions agent employees keep between rounds; absent opens one per job. */
  readonly pool?: Pick<
    PicaAcpSessionPool,
    "open" | "close" | "closeForWorkspace" | "keepWorkspace"
  >;
}

/** A sent message after validation. */
export interface PicaAcpRequest {
  /** Continue this interrupted job without sending the original message twice. */
  readonly resumeJobId?: string;
  /** The ID the browser gave the message; a message is stored once per ID. */
  readonly clientMessageId: string | null;
  readonly sessionId: string;
  readonly text: string;
  /** The original human text for an employee turn that uses a composed prompt. */
  readonly confirmationText?: string | undefined;
  readonly attachmentIds: unknown;
  /**
   * A message sent during an answer that waits for a turn of its own after
   * the running one instead of joining it ("Danach senden").
   */
  readonly isDeferred?: boolean;
}

/**
 * How a job of an agent employee differs from one of Pica.
 * @remarks
 * The job runs as the agent's own account, with the runner of its stored
 * access. Each round pins its configuration and checks account availability
 * again before every turn and tool call. Pica's switch does not admit it.
 */
export interface PicaAcpEmployeeRun {
  /** The saved assignment determines whether a kept session's catalog can be reused. */
  readonly hasAdministratorRights?: boolean;
  /** Stages conversation file attachments while the workspace still exists. */
  readonly consumeAnswer?: (answer: string) => Promise<void>;
  readonly runner: PicaAcpRunner;
  readonly prepareTurn?: (
    afterSequence: number | null,
    isResumed?: boolean,
  ) => Promise<PicaAcpConversationTurn>;
  /** Browser access derived from the stored employee level, never model input. */
  readonly hasBrowser?: boolean;
  /** Rechecks account availability while keeping this round's configuration pinned. */
  readonly requireCurrent: () => Promise<void>;
  /** Requires the connection pinned for this round, even if the next round's settings changed. */
  readonly requireConnection: (connectionId: string) => Promise<void>;
  /** Searches the agent's own memory archive. */
  readonly searchMemory: (query: string) => Promise<unknown>;
  /** Reads a group of the agent's own account. */
  readonly readConversationContext?: (input: unknown) => Promise<unknown>;
  /** Reads the messages of the chat of the job's session after a position, for `chat_lesen`. */
  readonly readOwnChat?: (input: unknown) => Promise<unknown>;
  /** The Lagebuch tools of the job's chat session; absent for a run of the agent's own. */
  readonly logbook?: AgentLogbookTools;
  /** The recipe tool and the record of tool calls of the job's chat session; absent for a run of the agent's own. */
  readonly recipes?: AgentRecipeTools;
  /**
   * A short run of the agent's own, such as the upkeep of its memory
   * It starts a new agent session and never continues an
   * earlier one, so it carries no context of a chat.
   */
  readonly isFreshSession?: boolean;
  /**
   * Attaches a file of the job's working folder to a ticket or a wiki page
   * with the agent's rights; present only with host tools.
   */
  readonly attachFile?: (
    directory: string,
    target: AgentHostFileTarget,
    file: string,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  /**
   * Generates images with the model of the round into the job's working
   * folder and notes them for the answer, in a conversation.
   */
  readonly generateImages?: (
    directory: string,
    input: AgentImageToolInput,
    signal: AbortSignal,
  ) => Promise<PicaToolOutcome>;
  /**
   * Generates a video or a sound with the model of the round into the job's
   * working folder and notes it for the answer, in a conversation.
   */
  readonly generateMedia?: (
    kind: AgentMediaKind,
    directory: string,
    input: AgentMediaToolInput,
    signal: AbortSignal,
  ) => Promise<PicaToolOutcome>;
  /**
   * Searches and reads the attachments of the chat of the round; images are
   * written into the job's working folder for the model to open.
   */
  readonly readAttachments?: AgentAttachmentToolRun;
  /**
   * The answer files of a round in a conversation: they become attachments
   * of the answer stored in the conversation, not of the hidden chat
   * session of the job. `null` offers no answer files at all; absent keeps
   * those of the chat session, which its chat page shows.
   */
  readonly answerFiles?: PicaAnswerFiles | null;
  /**
   * Called once when the job ended, however it ended, so the caller frees
   * the place of the session among the limits of the agent.
   */
  readonly onSettled?: () => void;
  /** Shows the answer on the chat page while it is written. */
  readonly liveAnswer?: LiveAnswerSink;
  /** Creates the restricted tools of this employee job. */
  readonly toolkit?: (directory: string) => AgentToolkitJob;
  /** The Pages tools to read chats and send messages; absent where none run. */
  readonly agentChat?: AgentChatTools;
  /**
   * Keeps the session of the chat for the next round: the label of
   * the conversation for the resource view and the revision of the agent,
   * retained as metadata. Only session configuration changes restart it.
   * Absent opens a session per job.
   */
  readonly keptSession?: {
    readonly conversation: string;
    readonly revision: number;
  };
}

/** What a new job is started from; the agent is resolved by the caller for this message. */
export interface PicaAcpStart {
  readonly actor: User;
  readonly request: PicaAcpRequest;
  readonly agent: ResolvedAgentAssignment;
  /** Instructions and context with the transcript; a continued session leaves the transcript out. */
  readonly brief: PicaTurnBrief;
  /** Present for a job of an agent employee instead of Pica. */
  readonly employee?: PicaAcpEmployeeRun;
}

interface RunningJob {
  readonly job: PicaAcpJob;
  readonly isEmployee: boolean;
  /** Settles after the request registry released the job. */
  readonly completion: Promise<void>;
}

type SteerDecision =
  | { readonly kind: "none" }
  | { readonly kind: "wait"; readonly completion: Promise<void> }
  | { readonly kind: "steered"; readonly steer: ChatSteer };

function readCursor(input: unknown): number {
  if (input === undefined || input === null) return 0;
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 0)
    throw new ChatError("invalidInput");
  return input;
}

/**
 * Pica over ACP: jobs that run without the browser, steering and their
 * journal, with Codex CLI, Claude Code or native OpenCode.
 * @remarks
 * Every conversation has one queue; a sent message passes it and either joins
 * the running job or starts the next one, never both. A job keeps the agent
 * that was resolved for its first message; the next job resolves anew, so a
 * changed assignment applies from the next message on. Jobs run in the
 * existing chat registry with shared shutdown handling, one per person for
 * Pica, one per conversation for an agent employee, whose conversations run
 * side by side. A conversation that rests gives its queue up
 * after an idle time. Every read and stop is bound to the owner of the
 * conversation.
 */
export class PicaAcpService {
  private readonly dependencies: PicaAcpServiceDependencies;
  private readonly running = new Map<string, RunningJob>();
  private readonly gates = new PicaAcpSessionGates();
  /** Conversations being deleted; no job starts or takes a message for them. */
  private readonly deleting = new Set<string>();
  private recovery: Promise<void> | null = null;
  private agentDeletions: PicaAcpServiceDependencies["agentDeletions"];

  public constructor(dependencies: PicaAcpServiceDependencies) {
    this.dependencies = dependencies;
    this.agentDeletions = dependencies.agentDeletions;
  }

  /** Offers the shared deletion service to new Pica turns after service wiring. */
  public setAgentDeletions(
    service: NonNullable<PicaAcpServiceDependencies["agentDeletions"]>,
  ): void {
    this.agentDeletions = service;
  }

  /**
   * Sends a message into the running job of the conversation.
   * @returns The stored steer, or `null` when no job runs; a closing job is awaited first.
   */
  public async steer(
    actor: User,
    request: PicaAcpRequest,
  ): Promise<ChatSteer | null> {
    await this.ready();
    const session = await this.dependencies.sessions.require(
      actor,
      request.sessionId,
    );
    for (;;) {
      const decision = await this.gate(session.id, () =>
        this.decide(actor, session.id, request),
      );
      if (decision.kind === "steered") return decision.steer;
      if (decision.kind === "none") return null;
      // The job no longer takes messages; the next one starts once it released its lease.
      await decision.completion;
    }
  }

  /**
   * Stores the message and starts its job, which runs on without the browser.
   * @throws {AgentExecutionError} `requestBusy` while another answer of the person runs.
   * @throws {ChatError} `acpProviderUnsupported` for an unsupported ACP
   * connection, `acpPermissionModeUnsupported` for
   * a mode the runner does not run Pica in; both before anything is stored.
   */
  public async start(input: PicaAcpStart): Promise<ChatJobStart> {
    await this.ready();
    const runner = input.employee?.runner ?? picaAcpRunner(input.agent);
    const run: PicaAcpRun = { runner, options: runner.runOptions(input.agent) };
    const session = await this.dependencies.sessions.require(
      input.actor,
      input.request.sessionId,
    );
    const release = this.dependencies.workspace.reserve(session.id);
    let hasLaunched = false;
    const launch = (): Promise<ChatJobStart> =>
      this.gate(session.id, () => this.launch(input, session.id, run, release));
    try {
      const started = await (this.dependencies.admit && !input.employee
        ? this.dependencies.admit(launch)
        : launch());
      hasLaunched = true;
      return started;
    } finally {
      if (!hasLaunched) await release();
    }
  }

  /**
   * Reads a job of an own conversation with its journal after a cursor.
   * @param actor - The signed-in person.
   * @param input - `sessionId`, optionally `jobId`, and `after`, the last sequence read.
   * @returns The update, or `null` when the conversation has no such job.
   */
  public async update(
    actor: User,
    input: unknown,
  ): Promise<ChatJobUpdate | null> {
    await this.ready();
    const fields = readAgentObject(input);
    const sessionId = readChatSessionId(fields.sessionId);
    await this.dependencies.sessions.require(actor, sessionId);
    const after = readCursor(fields.after);
    if (fields.jobId !== undefined && !isChatJobId(fields.jobId))
      throw new ChatError("invalidInput");
    const { jobs } = this.dependencies;
    const job = isChatJobId(fields.jobId)
      ? await jobs.find(actor.id, fields.jobId)
      : await jobs.latest(actor.id, sessionId);
    if (job === null || job.sessionId !== sessionId) return null;
    const page = await jobs.events(actor.id, job.id, {
      after,
      limit: PAGE_ENTRIES + 1,
    });
    const events = page.slice(0, PAGE_ENTRIES);
    const current = this.running.get(sessionId)?.job;
    return {
      job:
        current?.id === job.id
          ? { ...job, lastActivityAt: current.lastActivityAt }
          : job,
      events,
      cursor: events.at(-1)?.sequence ?? after,
      hasMore: page.length > PAGE_ENTRIES,
    };
  }

  /**
   * Reads the journals of the newest jobs of an own conversation, for the
   * tool calls the chat page shows under each answer.
   * @param actor - The account the conversation belongs to.
   * @param sessionId - The conversation.
   * @param limits - How many jobs, and journal entries per job, at most.
   * @returns The jobs, oldest first, each with its journal.
   */
  public async journals(
    actor: User,
    sessionId: unknown,
    limits: { readonly jobs: number; readonly entries: number },
  ): Promise<readonly ChatJobJournal[]> {
    await this.ready();
    const id = readChatSessionId(sessionId);
    await this.dependencies.sessions.require(actor, id);
    const { jobs } = this.dependencies;
    const recent = await jobs.recent(actor.id, id, limits.jobs);
    const journals: ChatJobJournal[] = [];
    for (const job of [...recent].reverse())
      journals.push({
        job,
        events: await jobs.events(actor.id, job.id, {
          after: 0,
          limit: limits.entries,
        }),
      });
    return journals;
  }

  /**
   * Waits until the job of an own conversation released its place, for a
   * start that found the conversation still busy.
   */
  public async settled(actor: User, sessionId: unknown): Promise<void> {
    const id = readChatSessionId(sessionId);
    const entry = this.running.get(id);
    if (entry?.job.userId === actor.id) await entry.completion;
  }

  /** Stops the running job of an own conversation on the person's explicit request. */
  public async stop(actor: User, sessionId: unknown): Promise<void> {
    const id = readChatSessionId(sessionId);
    await this.dependencies.sessions.require(actor, id);
    this.cancel(actor.id, id);
  }

  /**
   * Cancels the running tool call of the running job of an own conversation
   * on the person's request; the job goes on.
   * @returns Whether a running call was cancelled.
   */
  public async cancelTool(actor: User, sessionId: unknown): Promise<boolean> {
    const id = readChatSessionId(sessionId);
    await this.dependencies.sessions.require(actor, id);
    const entry = this.running.get(id);
    if (entry?.job.userId !== actor.id) return false;
    return entry.job.cancelTool();
  }

  /**
   * What a stored message of an own conversation became on this path, for a
   * message the browser sends again because it lost the first answer.
   * @returns The job the message started or the steer it joined, or `null` for
   * a message that took neither path, such as one an API agent answered.
   */
  public async outcome(
    userId: string,
    sessionId: string,
    messageId: string,
  ): Promise<ChatSendResult | null> {
    await this.ready();
    const job = await this.dependencies.jobs.findByMessage(userId, messageId);
    if (job !== null) return { kind: "job", job: { job, messageId } };
    const steers = await this.dependencies.steers.list(sessionId);
    const steer = steers.find((entry) => entry.messageId === messageId);
    return steer ? { kind: "steer", steer } : null;
  }

  /** The newest job, the steers and the selection snapshots of an own conversation. */
  public async activity(
    userId: string,
    sessionId: string,
  ): Promise<ChatSessionActivity> {
    await this.ready();
    const [job, steers, selections] = await Promise.all([
      this.dependencies.jobs.latest(userId, sessionId),
      this.dependencies.steers.list(sessionId),
      this.dependencies.steers.selections(sessionId),
    ]);
    return { job, steers, selections };
  }

  /**
   * Before a conversation is deleted: takes no further message for it, stops
   * its job and waits until its process is gone.
   */
  public async forget(userId: string, sessionId: string): Promise<void> {
    await this.gate(sessionId, () => {
      this.deleting.add(sessionId);
      return Promise.resolve();
    });
    const entry = this.running.get(sessionId);
    if (entry?.job.userId === userId) {
      this.cancel(userId, sessionId);
      await entry.completion;
    }
    // The kept session of an agent works in the folder the deletion removes.
    await this.dependencies.pool?.close(sessionId);
  }

  /** Stops only Pica jobs at the existing cancellation boundary, retaining all chats. */
  public async stopAll(): Promise<void> {
    const pending = [...this.running.entries()].filter(
      ([, entry]) => !entry.isEmployee,
    );
    for (const [sessionId, entry] of pending)
      this.cancel(entry.job.userId, sessionId);
    await Promise.allSettled(pending.map(([, entry]) => entry.completion));
  }

  /**
   * After the deletion of a conversation, successful or not: removes its empty
   * working directory and takes messages again; a failure is only logged.
   */
  public async cleanup(sessionId: string): Promise<void> {
    try {
      await this.dependencies.workspace.remove(sessionId);
    } catch (error: unknown) {
      logCaughtError("PicaAcpService", error);

      logDiagnostic(
        "PicaAcpService",
        "error",
        "[pages] A Pica working directory could not be removed.",
        error,
      );
    } finally {
      this.deleting.delete(sessionId);
      if (!this.running.has(sessionId)) this.gates.release(sessionId);
    }
  }

  /** Periodic recovery of workspaces left by a crash, independent of chat deletion. */
  public async runMaintenance(): Promise<void> {
    await this.dependencies.workspace.sweep();
  }

  private cancel(userId: string, sessionId: string): void {
    const entry = this.running.get(sessionId);
    if (entry?.job.userId !== userId) return;
    entry.job.stop();
    this.dependencies.requests.cancel(userId, entry.job.id);
  }

  private async decide(
    actor: User,
    sessionId: string,
    request: PicaAcpRequest,
  ): Promise<SteerDecision> {
    const entry = this.running.get(sessionId);
    if (this.deleting.has(sessionId) || entry?.job.userId !== actor.id)
      return { kind: "none" };
    if (!entry.job.isAccepting())
      return { kind: "wait", completion: entry.completion };
    const message = await this.store(actor, sessionId, request);
    await this.dependencies.steers.create(
      { messageId: message.id, jobId: entry.job.id },
      sessionId,
    );
    const status = await entry.job.steer(message, request.isDeferred === true);
    if (status === null)
      await this.dependencies.steers.update(message.id, "failed");
    return {
      kind: "steered",
      steer: {
        messageId: message.id,
        jobId: entry.job.id,
        status: status ?? "failed",
      },
    };
  }

  private async launch(
    input: PicaAcpStart,
    sessionId: string,
    run: PicaAcpRun,
    releaseWorkspace: () => Promise<void>,
  ): Promise<ChatJobStart> {
    const { actor, agent } = input;
    let toolkit: AgentToolkitJob | null = null;
    const dependencies = {
      ...employeeJobDependencies(
        this.dependencies,
        input.employee,
        this.agentDeletions,
      ),
      consumeAnswer: input.employee?.consumeAnswer,
      workspaceClosed: async () => {
        if (toolkit) await closeAgentToolkitJob(toolkit);
        await this.releaseJobWorkspace(sessionId, releaseWorkspace);
      },
    };
    await dependencies.requireCurrent?.(actor.id, agent);
    if (this.deleting.has(sessionId)) throw new ChatError("sessionMissing");
    if (this.running.has(sessionId))
      throw new AgentExecutionError("requestBusy");
    const id = randomUUID();
    // Refused before anything is stored, as the API path refuses a second answer.
    const admission: ChatRequestAdmission = input.employee
      ? "session"
      : "person";
    this.dependencies.requests.requireAdmission(actor.id, id, admission);
    const directory = await this.dependencies.workspace.prepare(sessionId);
    const resumeSessionId = await this.resumeSession(input, sessionId, run);
    const message = input.request.resumeJobId
      ? await continuedMessage(
          this.dependencies,
          actor.id,
          sessionId,
          input.request.resumeJobId,
        )
      : await this.store(actor, sessionId, input.request);
    await this.dependencies.jobs.create({
      id,
      sessionId,
      userId: actor.id,
      messageId: message.id,
    });
    toolkit = input.employee?.toolkit?.(directory) ?? null;
    const job = new PicaAcpJob(
      {
        ...dependencies,
        ...employeeToolDependencies(input.employee, directory),
        ...(toolkit ? { toolkit: { job: toolkit } } : {}),
      },
      {
        id,
        actor,
        sessionId,
        agent,
        run,
        directory,
        message,
        brief: input.brief,
        resumeSessionId,
        prepareTurn: input.employee?.prepareTurn,
        gate: (task) => this.gate(sessionId, task),
        pool: keptPicaSession(input, this.dependencies.pool, {
          sessionId,
          run,
          directory,
        }),
      },
    );
    const started = await this.dependencies.jobs.find(actor.id, id);
    if (started === null) throw new ChatError("sessionMissing");
    this.register(sessionId, job, {
      admission,
      onSettled: input.employee?.onSettled,
      isEmployee: input.employee !== undefined,
    });
    return { job: started, messageId: message.id };
  }

  /** The native session a job resumes; none for a fresh employee session or a runner that cannot resume. */
  private async resumeSession(
    input: PicaAcpStart,
    sessionId: string,
    run: PicaAcpRun,
  ): Promise<string | null> {
    if (input.employee?.isFreshSession || run.runner.canResumeSession === false)
      return null;
    return await this.compatibleSession(input.actor.id, sessionId, {
      agent: input.agent,
      profile: run.runner.profile,
    });
  }

  private async releaseJobWorkspace(
    sessionId: string,
    releaseWorkspace: () => Promise<void>,
  ): Promise<void> {
    // A resting pooled process still owns its cwd and continues in it next round; the folder goes with the process.
    if (this.dependencies.pool?.keepWorkspace(sessionId, releaseWorkspace))
      return;
    // A pooled process still owns its cwd inode. End it before unlinking;
    // the saved native session ID resumes it in the recreated directory.
    await this.dependencies.pool?.closeForWorkspace(sessionId);
    await releaseWorkspace();
  }

  private register(
    sessionId: string,
    job: PicaAcpJob,
    options: {
      readonly admission: ChatRequestAdmission;
      readonly isEmployee: boolean;
      readonly onSettled: (() => void) | undefined;
    },
  ): void {
    let completed: Promise<void>;
    try {
      completed = this.dependencies.requests.start(
        job.userId,
        job.id,
        (signal) => job.run(signal),
        options.admission,
      );
    } catch (error: unknown) {
      logCaughtError("PicaAcpService", error);

      // Another answer of the person started meanwhile; the job ends visibly, with its journal.
      void this.refuse(job.id).catch((caughtError: unknown) => {
        logCaughtError("PicaAcpService", caughtError);
        return undefined;
      });
      throw error;
    }
    const completion = completed
      .catch((caughtError: unknown) => {
        logCaughtError("PicaAcpService", caughtError);

        // The job recorded its own end; the registry reports only the cancellation.
      })
      .finally(() => {
        if (this.running.get(sessionId)?.job === job)
          this.running.delete(sessionId);
        options.onSettled?.();
      });
    this.running.set(sessionId, {
      job,
      completion,
      isEmployee: options.isEmployee,
    });
  }

  private async refuse(id: string): Promise<void> {
    await this.dependencies.jobs.append(id, 1, {
      kind: "end",
      state: "failed",
      errorCode: "requestBusy",
    });
    await this.dependencies.jobs.finish(id, "failed", "requestBusy");
  }

  /** Stores a message with exactly its selected, unsent attachments. */
  private async store(
    actor: User,
    sessionId: string,
    request: PicaAcpRequest,
  ): Promise<PicaAcpMessage> {
    const { attachments, messages } = this.dependencies;
    const sent = await attachments.pending(sessionId, request.attachmentIds);
    const message = await messages.append(actor.id, sessionId, {
      role: "user",
      content: request.text,
      clientMessageId: request.clientMessageId,
    });
    await attachments.link(sessionId, message.id, sent);
    return {
      id: message.id,
      text: request.text,
      attachments: sent,
      confirmationText:
        actor.isAgent === true ? (request.confirmationText ?? "") : undefined,
    };
  }

  /**
   * The agent session to continue: same connection, model, effort and profile,
   * and no message reached the conversation on another path since.
   */
  private async compatibleSession(
    userId: string,
    sessionId: string,
    expected: {
      readonly agent: ResolvedAgentAssignment;
      readonly profile: string;
    },
  ): Promise<string | null> {
    const { agent, profile } = expected;
    const stored = await this.dependencies.acpSessions.find(userId, sessionId);
    if (
      stored === null ||
      stored.connectionId !== agent.connection.id ||
      stored.model !== agent.model ||
      stored.reasoningEffort !== agent.reasoningEffort ||
      stored.profile !== profile
    )
      return null;
    const messages = await this.dependencies.messages.messages(sessionId);
    return messages.at(-1)?.id === stored.throughMessageId
      ? stored.acpSessionId
      : null;
  }

  private gate<Result>(
    sessionId: string,
    task: () => Promise<Result>,
  ): Promise<Result> {
    return this.gates.run(sessionId, task, (id) => this.running.has(id));
  }

  /** Ends the jobs a previous server process left running, once, before the first use. */
  private ready(): Promise<void> {
    this.recovery ??= this.dependencies.jobs.interruptRunning().then(
      () => undefined,
      (error: unknown) => {
        this.recovery = null;
        throw error;
      },
    );
    return this.recovery;
  }
}
