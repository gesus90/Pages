import { z } from "zod";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";
import { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AgentPlanForcedReleaseError } from "@/backend/error/AgentPlanForcedReleaseError";
import {
  canForceReleasePlanWorkspaceLocks,
  FORCED_RELEASE_REASON_MAX_LENGTH,
} from "@/definition/AgentPlanForcedRelease";

import {
  fingerprintOperation,
  OperationRecorder,
  StoredOperationFound,
} from "./AgentOperationRecorder";
import {
  readIdentifier,
  readParameterRecord,
  requireParameterKeys,
} from "./AgentParameterReader";
import { readPlanControlEntry } from "./AgentPlanControlViews";

import type { Database } from "@/backend/database/Database";
import type { StoredAgentOperation } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
import type {
  AgentPlanForcedReleaseConfirmation,
  AgentPlanForcedReleaseRequest,
  ForcedReleaseSource,
} from "@/definition/AgentPlanForcedRelease";
import type { AgentPlanCommandResult } from "@/definition/AgentPlanOperations";
import type { AgentPlanService } from "./AgentPlanService";
import type { PlanControlReadService } from "./AgentPlanControlViews";

type ForcedReleasePlans = PlanControlReadService &
  Pick<
    AgentPlanService,
    "previewForcedWorkspaceRelease" | "forceReleaseWorkspaceLocks"
  >;

/** The digest of a preview is a SHA-256 in hexadecimal. */
const PREVIEW_DIGEST = /^[a-f0-9]{64}$/u;

const releaseResultSchema = z.object({
  planId: z.string(),
  revision: z.number().int().nonnegative(),
  releasedRunId: z.string(),
  releasedResources: z.array(z.string()),
});

function readReason(input: unknown): string {
  if (typeof input !== "string" || input.trim() === "")
    throw new AgentPlanForcedReleaseError({ code: "reason_required" });
  if (input.length > FORCED_RELEASE_REASON_MAX_LENGTH)
    throw new AgentOperationError("INVALID_REQUEST");
  return input.trim();
}

function readConfirmedFlag(input: unknown): boolean {
  if (input === undefined || typeof input === "boolean") return input === true;
  throw new AgentOperationError("INVALID_REQUEST");
}

function readPreviewDigest(input: unknown): string {
  if (typeof input !== "string" || !PREVIEW_DIGEST.test(input))
    throw new AgentPlanForcedReleaseError({ code: "preview_required" });
  return input;
}

/**
 * Validates the parameters and names the target.
 * @param input - The raw parameters of the call.
 * @returns The target and the parameters, which stay unread until the rights are checked.
 * @throws {AgentOperationError} `INVALID_REQUEST` for an unknown or missing parameter.
 */
export function readForcedReleaseRequest(input: unknown): {
  readonly request: AgentPlanForcedReleaseRequest;
  readonly fields: Readonly<Record<string, unknown>>;
} {
  const fields = readParameterRecord(input);
  requireParameterKeys(
    fields,
    ["planId", "runId"],
    [
      "operationId",
      "confirmed",
      "reason",
      "previewDigest",
      "confirmUnverifiedEnd",
    ],
  );
  return {
    request: {
      operation: "plans.workspace_locks.force_release",
      planId: readIdentifier(fields.planId),
      runId: readIdentifier(fields.runId),
    },
    fields,
  };
}

/**
 * Reads the confirmed second step; the preview needs none of it.
 * @param request - The target the call names.
 * @param fields - The parameters of the call.
 * @returns The confirmation, or `null` when the caller asked only for the preview.
 * @throws {AgentPlanForcedReleaseError} `reason_required` or `preview_required`
 * when the confirmed step lacks them.
 */
export function readForcedReleaseConfirmation(
  request: AgentPlanForcedReleaseRequest,
  fields: Readonly<Record<string, unknown>>,
): AgentPlanForcedReleaseConfirmation | null {
  if (!readConfirmedFlag(fields.confirmed)) return null;
  return {
    ...request,
    operationId: readIdentifier(fields.operationId),
    reason: readReason(fields.reason),
    previewDigest: readPreviewDigest(fields.previewDigest),
    isUnverifiedEndConfirmed: readConfirmedFlag(fields.confirmUnverifiedEnd),
  };
}

/**
 * Reads and carries out the administrator's forced release of an ended run's reservations.
 * @remarks
 * The preview changes nothing. The confirmed step journals its operation
 * identifier in the transaction that deletes the reservations and writes the
 * audit, so a repetition returns the first outcome and changes nothing again.
 */
export class AgentPlanForcedReleaseCommands {
  private readonly database: Pick<Database, "transaction">;
  private readonly plans: ForcedReleasePlans;
  private readonly source: ForcedReleaseSource;
  private readonly queue = new SerialQueue();

  public constructor(dependencies: {
    readonly database: Pick<Database, "transaction">;
    readonly plans: ForcedReleasePlans;
    readonly source: ForcedReleaseSource;
  }) {
    this.database = dependencies.database;
    this.plans = dependencies.plans;
    this.source = dependencies.source;
  }

  /** Rechecks the current administrator rights on first use and on replay; never stops a process. */
  public async write(
    userId: string,
    input: unknown,
  ): Promise<AgentPlanCommandResult> {
    const { request, fields } = readForcedReleaseRequest(input);
    return this.queue.run(async () => {
      const plan = await this.plans.view(userId, request.planId);
      if (!canForceReleasePlanWorkspaceLocks(plan))
        throw new AgentOperationError("FORBIDDEN");
      const confirmation = readForcedReleaseConfirmation(request, fields);
      if (!confirmation)
        return {
          planId: request.planId,
          revision: plan.revision,
          runId: request.runId,
          action: request.operation,
          forcedReleasePreview: await this.plans.previewForcedWorkspaceRelease(
            userId,
            request.runId,
            request.planId,
          ),
        };
      const previous = await this.lookup(userId, confirmation.operationId);
      if (previous) return this.replay(userId, confirmation, previous);
      return this.execute(userId, confirmation, plan.revision);
    });
  }

  private async execute(
    userId: string,
    confirmation: AgentPlanForcedReleaseConfirmation,
    revision: number,
  ): Promise<AgentPlanCommandResult> {
    const recorder = new OperationRecorder<AgentPlanCommandResult>(
      userId,
      confirmation,
    );
    try {
      await this.plans.forceReleaseWorkspaceLocks(userId, confirmation.runId, {
        planId: confirmation.planId,
        source: this.source,
        reason: confirmation.reason,
        previewDigest: confirmation.previewDigest,
        isUnverifiedEndConfirmed: confirmation.isUnverifiedEndConfirmed,
        journal: (transaction, released) =>
          recorder.store(transaction, {
            planId: confirmation.planId,
            revision,
            releasedRunId: confirmation.runId,
            releasedResources: released,
          }),
      });
    } catch (error: unknown) {
      if (error instanceof StoredOperationFound)
        return this.replay(userId, confirmation, error.stored);
      throw error;
    }
    return this.outcome(userId, recorder.result);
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
    confirmation: AgentPlanForcedReleaseConfirmation,
    previous: StoredAgentOperation,
  ): Promise<AgentPlanCommandResult> {
    if (
      previous.operation !== confirmation.operation ||
      previous.fingerprint !== fingerprintOperation(confirmation)
    )
      throw new AgentOperationError("CONFLICT");
    const result = releaseResultSchema.parse(JSON.parse(previous.resultJson));
    return this.outcome(userId, result);
  }

  private async outcome(
    userId: string,
    result: AgentPlanCommandResult,
  ): Promise<AgentPlanCommandResult> {
    const plan = await this.plans.view(userId, result.planId);
    if (!canForceReleasePlanWorkspaceLocks(plan))
      throw new AgentOperationError("FORBIDDEN");
    const control = await readPlanControlEntry(
      this.plans,
      userId,
      result.planId,
    );
    return {
      ...result,
      action: "plans.workspace_locks.force_release",
      status: control.status,
      control,
    };
  }
}
