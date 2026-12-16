import { z } from "zod";

import { planRunCommandReceiptSchema } from "@/definition/PagesRuns";
import { requirePlanRevision } from "@/backend/database/repositories/agent/AgentPlanRepository";
import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AgentError, isAgentErrorCode } from "@/backend/error/AgentErrors";
import { planStartRejectionIssuesSchema } from "@/backend/agents/AgentPlanStartRejectionInput";
import { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import { findPlanStep } from "@/definition/AgentPlanGroupEdit";
import { isPlanTemplateNode } from "@/definition/AgentPlanNodeTemplate";
import { canRunPlan, isPlanAdministrator } from "@/definition/AgentPlanTeam";

import {
  fingerprintOperation,
  OperationRecorder,
  StoredOperationFound,
} from "./AgentOperationRecorder";
import { readPlanCommand } from "./AgentPlanCommandInput";
import { readPlanControlEntry } from "./AgentPlanControlViews";
import { translatePlanError } from "./AgentPlanOperationErrors";
import { AgentPlanForcedReleaseCommands } from "./AgentPlanForcedReleaseCommands";
import { AgentPlanTemplateCommands } from "./AgentPlanTemplateCommands";
import { AgentPlanWorkspaceLockCommands } from "./AgentPlanWorkspaceLockCommands";

import type { AgentPlanRunJournal } from "./AgentPlanJournal";
import type {
  Database,
  DatabaseTransaction,
} from "@/backend/database/Database";
import type { StoredAgentOperation } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanStartRejection } from "@/definition/AgentPlanStartRejection";
import type { ForcedReleaseSource } from "@/definition/AgentPlanForcedRelease";
import type {
  AgentPlanCommandOperation,
  AgentPlanCommandResult,
  AgentPlanTemplateCommandOperation,
  AgentPlanTemplateCommandResult,
} from "@/definition/AgentPlanOperations";
import type { AgentPlanCommandRequest } from "./AgentPlanCommandInput";
import type { AgentPlanService } from "./AgentPlanService";
import type { AgentPlanTemplateService } from "./AgentPlanTemplateService";

/** The commands that run a plan or control its runs; the right to run decides them. */
const RUN_COMMANDS: ReadonlySet<AgentPlanCommandOperation> = new Set([
  "plans.play",
  "plans.pause",
  "plans.resume",
  "plans.stop",
]);

/**
 * Whether the person may give the command on the plan.
 * @remarks
 * A clone only needs reading. Running and controlling runs needs the right to
 * run; everything else changes the plan. Deleting additionally needs the
 * ownership or the administrator role, which the delete itself checks.
 */
function mayCommand(
  plan: AgentPlanView,
  operation: AgentPlanCommandOperation,
): boolean {
  if (operation === "plans.clone") return true;
  return RUN_COMMANDS.has(operation) ? canRunPlan(plan) : plan.canEdit;
}

/** Explicit saved-plan and private-run commands share the editor services and transaction journal. */
export class AgentPlanCommandOperations {
  private readonly database: Pick<Database, "transaction">;
  private readonly plans: AgentPlanService;
  private readonly templates: AgentPlanTemplateService;
  private readonly templateCommands: AgentPlanTemplateCommands;
  private readonly workspaceLockCommands: AgentPlanWorkspaceLockCommands;
  private readonly forcedReleaseCommands: AgentPlanForcedReleaseCommands;
  private readonly queue = new SerialQueue();

  public constructor(dependencies: {
    readonly database: Pick<Database, "transaction">;
    readonly plans: AgentPlanService;
    readonly templates: AgentPlanTemplateService;
    /** The surface the commands come from; the administration history records it. */
    readonly source?: ForcedReleaseSource;
  }) {
    this.database = dependencies.database;
    this.plans = dependencies.plans;
    this.templates = dependencies.templates;
    this.templateCommands = new AgentPlanTemplateCommands(dependencies);
    this.workspaceLockCommands = new AgentPlanWorkspaceLockCommands(
      dependencies,
    );
    this.forcedReleaseCommands = new AgentPlanForcedReleaseCommands({
      database: dependencies.database,
      plans: dependencies.plans,
      source: dependencies.source ?? "mcp",
    });
  }

  /** Applies one command or returns its committed acknowledgement after fresh access checks. */
  public async write(
    userId: string,
    operation: AgentPlanCommandOperation,
    input: unknown,
  ): Promise<AgentPlanCommandResult | AgentPlanTemplateCommandResult> {
    if (operation === "plans.workspace_locks.release")
      return this.workspaceLockCommands.write(userId, input);
    if (operation === "plans.workspace_locks.force_release")
      return this.forcedReleaseCommands.write(userId, input);
    if (isTemplateCommand(operation))
      return this.queue.run(() =>
        this.templateCommands.write(userId, operation, input),
      );
    const request = readPlanCommand(operation, input);
    return this.queue.run(async () => {
      const stored = await this.lookup(userId, request.operationId);
      if (stored) return this.replay(userId, request, stored);
      const recorder = new OperationRecorder<AgentPlanCommandResult>(
        userId,
        request,
      );
      try {
        await this.apply(userId, request, recorder);
      } catch (error: unknown) {
        const completed =
          error instanceof StoredOperationFound
            ? error.stored
            : await this.lookup(userId, request.operationId);
        if (completed) return this.replay(userId, request, completed);
        throw error;
      }
      return this.outcome(userId, request, recorder.result);
    });
  }

  /**
   * Tells whether the account already ran a command under this identifier,
   * so that `write` answers a repetition of it instead of acting again.
   * @param userId - The account that sent the command.
   * @param operationId - The identifier of the command.
   */
  public async isRecorded(
    userId: string,
    operationId: string,
  ): Promise<boolean> {
    return Boolean(await this.lookup(userId, operationId));
  }

  private async lookup(
    userId: string,
    operationId: string,
  ): Promise<StoredAgentOperation | null> {
    return this.database.transaction((transaction) =>
      new AgentOperationKeyRepository(transaction).find(userId, operationId),
    );
  }

  private async replay(
    userId: string,
    request: AgentPlanCommandRequest,
    stored: StoredAgentOperation,
  ): Promise<AgentPlanCommandResult> {
    if (
      stored.operation !== request.operation ||
      stored.fingerprint !== fingerprintOperation(request)
    )
      throw new AgentOperationError("CONFLICT");
    const result = readCommandResult(stored.resultJson);
    if (request.operation === "plans.delete")
      return {
        planId: request.planId,
        revision: request.expectedRevision,
        deleted: true,
        action: request.operation,
        status: "deleted",
      };
    const plan = await this.plans.view(userId, request.planId);
    if (!mayCommand(plan, request.operation))
      throw new AgentOperationError("FORBIDDEN");
    const rejection = readCommandRejection(stored.resultJson);
    if (rejection) {
      if (
        request.operation !== "plans.play" ||
        result.planId !== request.planId
      )
        throw new AgentOperationError("CONFLICT");
      if (rejection.issues)
        throw new AgentOperationError("INVALID_REQUEST", {
          reason: "graph_invalid",
          issues: rejection.issues,
          issueDetailsFiltered: rejection.issueDetailsFiltered,
        });
      throw translatePlanError(new AgentError(rejection.code));
    }
    if (request.operation === "plans.clone") {
      const target = await this.plans.view(userId, result.planId);
      if (!target.canEdit) throw new AgentOperationError("NOT_FOUND");
    }
    if (result.runId) await this.commandRun(userId, request, result.runId);
    if (
      result.templateId &&
      !(await this.templates.list(userId, plan.workspaceId)).some(
        (entry) => entry.id === result.templateId,
      )
    )
      throw new AgentOperationError("NOT_FOUND");
    return this.outcome(userId, request, result);
  }

  private async outcome(
    userId: string,
    request: AgentPlanCommandRequest,
    result: AgentPlanCommandResult,
  ): Promise<AgentPlanCommandResult> {
    if (request.operation === "plans.delete")
      return { ...result, action: request.operation, status: "deleted" };
    if (result.command) return { ...result, action: request.operation };
    const control = await readPlanControlEntry(
      this.plans,
      userId,
      result.planId,
    );
    if (!result.runId)
      return {
        ...result,
        action: request.operation,
        status: control.status,
        control,
      };
    const run = await this.commandRun(userId, request, result.runId);
    return {
      ...result,
      action: request.operation,
      status: run.status,
      planRevision: run.continuation?.planRevision ?? run.planRevision,
      control,
    };
  }

  private async apply(
    userId: string,
    request: AgentPlanCommandRequest,
    recorder: OperationRecorder<AgentPlanCommandResult>,
  ): Promise<void> {
    if (request.operation === "plans.clone") {
      await this.clone(userId, { request, recorder });
      return;
    }
    const plan = await this.plans.view(userId, request.planId);
    if (!mayCommand(plan, request.operation))
      throw new AgentOperationError("FORBIDDEN");
    if (
      !RUN_COMMANDS.has(request.operation) &&
      plan.revision !== request.expectedRevision
    )
      throw new AgentOperationError("CONFLICT", {
        currentRevision: plan.revision,
      });
    const base = { planId: plan.id, revision: plan.revision };
    if (request.operation === "plans.delete") {
      if (plan.ownerId !== userId && !isPlanAdministrator(plan))
        throw new AgentOperationError("FORBIDDEN");
      await this.plans.remove(userId, plan.id, {
        revision: plan.revision,
        journal: async (transaction) => {
          await recorder.store(transaction, { ...base, deleted: true });
        },
      });
      return;
    }
    if (request.operation === "plans.keep") {
      await this.keep(userId, plan, recorder);
      return;
    }
    if (request.operation === "plans.templates.save") {
      await this.saveTemplate(userId, { request, plan, recorder });
      return;
    }
    const journal = this.journal(request, recorder);
    if (request.operation === "plans.play") {
      const rejected = new OperationRecorder<{
        readonly planId: string;
        readonly revision: number;
        readonly rejection: string;
        readonly issues?: AgentPlanStartRejection["issues"];
        readonly issueDetailsFiltered?: boolean;
      }>(userId, request);
      const playJournal = Object.assign(journal, {
        recordStartRejection: async (
          transaction: DatabaseTransaction,
          entry: AgentPlanStartRejection,
        ) =>
          rejected.store(transaction, {
            ...base,
            rejection: entry.error,
            ...(entry.issues ? { issues: entry.issues } : {}),
            ...(entry.issueDetailsFiltered !== undefined
              ? { issueDetailsFiltered: entry.issueDetailsFiltered }
              : {}),
          }),
      });
      await this.plans.play(userId, plan.id, plan.revision, playJournal);
      return;
    }
    if (request.runId === null)
      throw new AgentOperationError("INVALID_REQUEST");
    const run = await this.commandRun(userId, request, request.runId);
    if (run.planId !== plan.id) throw new AgentOperationError("NOT_FOUND");
    if (request.operation === "plans.resume")
      await this.plans.resume(userId, run.id, plan.revision, journal);
    else if (request.operation === "plans.pause")
      await this.plans.pause(userId, run.id, journal);
    else await this.plans.stop(userId, run.id, journal);
  }

  private async clone(
    userId: string,
    context: {
      readonly request: AgentPlanCommandRequest;
      readonly recorder: OperationRecorder<AgentPlanCommandResult>;
    },
  ): Promise<void> {
    const { request, recorder } = context;
    if (request.name === null) throw new AgentOperationError("INVALID_REQUEST");
    await this.plans.clone(
      userId,
      request.planId,
      {
        name: request.name,
        expectedRevision: request.expectedRevision,
        ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
        ...(request.oneShot ? { oneShot: true } : {}),
        ...(request.ownerId === undefined ? {} : { ownerId: request.ownerId }),
        ...(request.teams === undefined ? {} : { teams: request.teams }),
        ...(request.executionTarget === undefined
          ? {}
          : { executionTarget: request.executionTarget }),
      },
      (transaction, _, receipt) => recorder.store(transaction, receipt),
    );
  }

  private async keep(
    userId: string,
    plan: AgentPlanView,
    recorder: OperationRecorder<AgentPlanCommandResult>,
  ): Promise<void> {
    await this.plans.keep(userId, plan.id, {
      revision: plan.revision,
      journal: (transaction) =>
        recorder.store(transaction, {
          planId: plan.id,
          // Removing the mark is a saved revision; a plan without it stays as it is.
          revision: plan.oneShot === true ? plan.revision + 1 : plan.revision,
        }),
    });
  }

  private journal(
    request: AgentPlanCommandRequest,
    recorder: OperationRecorder<AgentPlanCommandResult>,
  ): AgentPlanRunJournal {
    return async (transaction, run) => {
      await recorder.store(transaction, {
        planId: request.planId,
        revision: run.continuation?.planRevision ?? run.planRevision,
        runId: run.id,
        ...(run.command ? { command: run.command } : {}),
      });
    };
  }

  private async commandRun(
    userId: string,
    request: AgentPlanCommandRequest,
    runId: string,
  ): Promise<AgentPlanRun> {
    const run =
      request.operation === "plans.stop"
        ? await this.plans.controlRun(userId, runId)
        : await this.plans.run(userId, runId);
    if (
      run.planId !== request.planId ||
      (run.userId !== userId && request.operation !== "plans.stop") ||
      run.id !== runId
    )
      throw new AgentOperationError("NOT_FOUND");
    return run;
  }

  private async saveTemplate(
    userId: string,
    context: {
      readonly request: AgentPlanCommandRequest;
      readonly plan: AgentPlanView;
      readonly recorder: OperationRecorder<AgentPlanCommandResult>;
    },
  ): Promise<void> {
    const { request, plan, recorder } = context;
    const node =
      plan.nodes.find((entry) => entry.id === request.nodeId) ??
      findPlanStep(plan, request.nodeId ?? "")?.step;
    if (!node || !isPlanTemplateNode(node) || request.name === null)
      throw new AgentOperationError("INVALID_REQUEST", {
        reason: "element_missing",
      });
    await this.templates.save(
      userId,
      { planId: plan.id, workspaceId: plan.workspaceId },
      { name: request.name, node },
      async (transaction, template) => {
        await requirePlanRevision(
          transaction,
          request.planId,
          request.expectedRevision,
        );
        await recorder.store(transaction, {
          planId: plan.id,
          revision: plan.revision,
          templateId: template.id,
        });
      },
    );
  }
}

function isTemplateCommand(
  operation: AgentPlanCommandOperation,
): operation is AgentPlanTemplateCommandOperation {
  return (
    operation === "plans.templates.update" ||
    operation === "plans.templates.delete"
  );
}

function readCommandRejection(json: string): {
  readonly code: AgentError["code"];
  readonly issues?: AgentPlanStartRejection["issues"];
  readonly issueDetailsFiltered?: boolean;
} | null {
  const input: unknown = JSON.parse(json);
  if (typeof input !== "object" || input === null || !("rejection" in input))
    return null;
  if (!isAgentErrorCode(input.rejection))
    throw new AgentOperationError("CONFLICT");
  if (!("issues" in input)) return { code: input.rejection };
  const issues = planStartRejectionIssuesSchema.safeParse(input.issues);
  if (
    input.rejection !== "plan_invalid" ||
    !issues.success ||
    ("issueDetailsFiltered" in input &&
      typeof input.issueDetailsFiltered !== "boolean")
  )
    throw new AgentOperationError("CONFLICT");
  return {
    code: input.rejection,
    issues: issues.data,
    ...("issueDetailsFiltered" in input
      ? { issueDetailsFiltered: input.issueDetailsFiltered === true }
      : {}),
  };
}

function readCommandResult(json: string): AgentPlanCommandResult {
  const result: unknown = JSON.parse(json);
  if (
    typeof result !== "object" ||
    result === null ||
    !("planId" in result) ||
    typeof result.planId !== "string" ||
    !("revision" in result) ||
    typeof result.revision !== "number"
  )
    throw new AgentOperationError("CONFLICT");
  return {
    planId: result.planId,
    revision: result.revision,
    ...("runId" in result && typeof result.runId === "string"
      ? { runId: result.runId }
      : {}),
    ...("templateId" in result && typeof result.templateId === "string"
      ? { templateId: result.templateId }
      : {}),
    ...readCloneResult(result),
    ...("command" in result
      ? { command: planRunCommandReceiptSchema.parse(result.command) }
      : {}),
  };
}

function readCloneResult(result: object): Partial<AgentPlanCommandResult> {
  const adjustments =
    "adjustments" in result
      ? z
          .array(
            z.object({
              code: z.enum([
                "workspace_replaced",
                "name_suffixed",
                "source_revision_updated",
                "legacy_form_cleaned",
                "reference_cleared",
              ]),
              nodeId: z.string().optional(),
            }),
          )
          .parse(result.adjustments)
      : undefined;
  return {
    ...(adjustments ? { adjustments } : {}),
    ...("sourcePlanId" in result && typeof result.sourcePlanId === "string"
      ? { sourcePlanId: result.sourcePlanId }
      : {}),
    ...("sourceRevision" in result && typeof result.sourceRevision === "number"
      ? { sourceRevision: result.sourceRevision }
      : {}),
    ...("workspaceId" in result && typeof result.workspaceId === "string"
      ? { workspaceId: result.workspaceId }
      : {}),
  };
}
