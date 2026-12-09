import { isDeepStrictEqual } from "node:util";

import { readPlanRun } from "@/backend/agents/AgentPlanRunInput";
import {
  readNullableTextColumn,
  readTextColumn,
} from "@/backend/database/RowValue";
import { AgentPlanForcedReleaseError } from "@/backend/error/AgentPlanForcedReleaseError";
import { logEvent } from "@/backend/logging/Logger";
import { isActivePlanRun } from "@/definition/AgentPlanRunState";

import { AdministrationActivityRepository } from "../AdministrationActivityRepository";
import { returnHandedOverPlanLocks } from "./AgentPlanHandoverLocks";
import { lockTimestamp } from "./AgentPlanWorkspaceLockRepository";

import type {
  Database,
  DatabaseTransaction,
} from "@/backend/database/Database";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type {
  ForcedReleaseAuditEntry,
  ForcedReleaseSource,
} from "@/definition/AgentPlanForcedRelease";

/** One reservation a run holds. */
export interface HeldPlanResource {
  readonly resource: string;
  readonly acquiredAt: string;
}

/** The open obligations of a run that no administrator can override. */
export interface ForcedReleaseObstacles {
  readonly leases: readonly {
    readonly stepId: string | null;
    readonly instanceId: string;
  }[];
  readonly owners: readonly {
    readonly stepId: string;
    readonly attemptId: string;
    readonly instanceId: string;
  }[];
  readonly cleanups: readonly {
    readonly runId: string;
    readonly blocker: string;
  }[];
  readonly apiCleanups: readonly {
    readonly stepId: string;
    readonly attemptId: string;
  }[];
  readonly commands: readonly { readonly action: string }[];
}

/** What a forced release writes beside the deletion of the reservations. */
export interface ForcedReleaseRecord {
  readonly actorId: string;
  readonly source: ForcedReleaseSource;
  readonly entry: ForcedReleaseAuditEntry;
  /** The line the history of the run gets; it holds no credentials. */
  readonly logMessage: string;
}

/** The checked deletion of the reservations of exactly one ended run. */
export interface ForcedReleaseWrite {
  /** The run exactly as the facts of the preview were read from it. */
  readonly run: AgentPlanRun;
  /** The reservations the preview named; only these are deleted. */
  readonly resources: readonly string[];
  readonly workspaceId: string;
  readonly record: ForcedReleaseRecord;
  /** Rechecks rights and the open obligations inside the transaction; throws to refuse. */
  readonly verify: (obstacles: ForcedReleaseObstacles) => Promise<void>;
  /** Stores the operation identifier and its outcome in the same commit. */
  readonly journal?: (
    transaction: DatabaseTransaction,
    released: readonly string[],
  ) => Promise<void>;
}

const FORCED_RELEASE_OPERATION = "plans.workspace_locks.force_release";

function sameResources(
  first: readonly string[],
  second: readonly string[],
): boolean {
  return isDeepStrictEqual([...first].sort(), [...second].sort());
}

/** Persistence of the forced release of workspace reservations. */
export class AgentPlanForcedLockReleaseRepository {
  private readonly database: Pick<Database, "query" | "transaction">;

  public constructor(database: Pick<Database, "query" | "transaction">) {
    this.database = database;
  }

  /** Reads the reservations the run holds now, oldest first. */
  public async holdings(runId: string): Promise<readonly HeldPlanResource[]> {
    const rows = await this.database.query(
      `
      SELECT
          workspace_id,
          acquired_at
      FROM agent_plan_workspace_locks
      WHERE run_id = $run_id
      ORDER BY creation_order;
    `,
      { run_id: runId },
    );
    return rows.map((row) => ({
      resource: readTextColumn(row, 0, "workspace_id"),
      acquiredAt: lockTimestamp(readTextColumn(row, 1, "acquired_at")),
    }));
  }

  /**
   * Reads the open obligations of a run and of the workspace it works in.
   * @param run - The run and the registration of the workspace of its plan.
   * @param executor - The transaction that decides; the database for a preview.
   */
  public async obstacles(
    run: { readonly runId: string; readonly workspaceId: string },
    executor: Pick<DatabaseTransaction, "query"> = this.database,
  ): Promise<ForcedReleaseObstacles> {
    const parameters = { run_id: run.runId };
    const [leases, owners, cleanups, apiCleanups, commands] = await Promise.all(
      [
        executor.query(
          "SELECT step_id, instance_id FROM acp_resource_leases WHERE run_id = $run_id;",
          parameters,
        ),
        executor.query(
          `
          SELECT
              step_id,
              attempt_id,
              instance_id
          FROM agent_local_session_owners
          WHERE run_id = $run_id
              AND released_at IS NULL;
        `,
          parameters,
        ),
        executor.query(
          `
          SELECT
              run_id,
              blocker
          FROM agent_workspace_cleanup
          WHERE (run_id = $run_id OR workspace_id = $workspace_id)
              AND state <> 'completed';
        `,
          { run_id: run.runId, workspace_id: run.workspaceId },
        ),
        executor.query(
          "SELECT step_id, attempt_id FROM plan_run_api_cleanup WHERE run_id = $run_id;",
          parameters,
        ),
        executor.query(
          "SELECT action FROM plan_run_commands WHERE run_id = $run_id AND status = 'accepted';",
          parameters,
        ),
      ],
    );
    return {
      leases: leases.map((row) => ({
        stepId: readNullableTextColumn(row, 0, "step_id"),
        instanceId: readTextColumn(row, 1, "instance_id"),
      })),
      owners: owners.map((row) => ({
        stepId: readTextColumn(row, 0, "step_id"),
        attemptId: readTextColumn(row, 1, "attempt_id"),
        instanceId: readTextColumn(row, 2, "instance_id"),
      })),
      cleanups: cleanups.map((row) => ({
        runId: readTextColumn(row, 0, "run_id"),
        blocker: readTextColumn(row, 1, "blocker"),
      })),
      apiCleanups: apiCleanups.map((row) => ({
        stepId: readTextColumn(row, 0, "step_id"),
        attemptId: readTextColumn(row, 1, "attempt_id"),
      })),
      commands: commands.map((row) => ({
        action: readTextColumn(row, 0, "action"),
      })),
    };
  }

  /**
   * Deletes the named reservations of the run, its audit and its journal in one transaction.
   * @param write - The run, the reservations the preview named and the checks and records.
   * @returns The reservations that were deleted; handed-over ones went back to their caller.
   * @throws {AgentPlanForcedReleaseError} `run_active` while the run runs,
   * `preview_changed` when the run or its reservations differ from the preview.
   * @remarks
   * The run row is locked first, like the regular release, so a start or a
   * continuation cannot take over reservations in between. The deletion
   * names run and resource, so a reservation another run acquired is never
   * touched, and the stored run, its closeout and the processes stay as they are.
   */
  public async release(write: ForcedReleaseWrite): Promise<readonly string[]> {
    return this.database.transaction(async (transaction) => {
      await this.requireUnchangedRun(transaction, write);
      const obstacles = await this.obstacles(
        { runId: write.run.id, workspaceId: write.workspaceId },
        transaction,
      );
      await write.verify(obstacles);
      await returnHandedOverPlanLocks(transaction, write.run.id);
      const released: string[] = [];
      for (const resource of write.resources) {
        const rows = await transaction.query(
          `
          DELETE FROM agent_plan_workspace_locks
          WHERE run_id = $run_id
              AND workspace_id = $workspace_id
          RETURNING workspace_id;
        `,
          { run_id: write.run.id, workspace_id: resource },
        );
        for (const row of rows)
          released.push(readTextColumn(row, 0, "workspace_id"));
      }
      await this.record(transaction, write, released);
      await write.journal?.(transaction, released);
      return released;
    });
  }

  private async requireUnchangedRun(
    transaction: DatabaseTransaction,
    write: ForcedReleaseWrite,
  ): Promise<void> {
    const [current] = await transaction.query(
      "SELECT view_json FROM agent_plan_runs WHERE id = $run_id FOR UPDATE;",
      { run_id: write.run.id },
    );
    if (!current)
      throw new AgentPlanForcedReleaseError({ code: "preview_changed" });
    const stored = readPlanRun(
      JSON.parse(readTextColumn(current, 0, "view_json")),
    );
    if (isActivePlanRun(stored.status))
      throw new AgentPlanForcedReleaseError({ code: "run_active" });
    if (!isDeepStrictEqual(stored, readPlanRun(write.run)))
      throw new AgentPlanForcedReleaseError({ code: "preview_changed" });
    const held = await transaction.query(
      `
      SELECT workspace_id
      FROM agent_plan_workspace_locks
      WHERE run_id = $run_id
      FOR UPDATE;
    `,
      { run_id: write.run.id },
    );
    const resources = held.map((row) => readTextColumn(row, 0, "workspace_id"));
    if (!sameResources(resources, write.resources))
      throw new AgentPlanForcedReleaseError({ code: "preview_changed" });
  }

  private async record(
    transaction: DatabaseTransaction,
    write: ForcedReleaseWrite,
    released: readonly string[],
  ): Promise<void> {
    const { actorId, source, entry, logMessage } = write.record;
    await new AdministrationActivityRepository(transaction).insertRecord({
      actorId,
      operation: FORCED_RELEASE_OPERATION,
      source,
      targetType: "plan_run",
      targetId: entry.runId,
      changes: { id: entry.runId, released, ...entry },
    });
    await transaction.execute(
      `
      INSERT INTO agent_run_logs (
          run_id,
          logged_at,
          level,
          source,
          message
      ) VALUES (
          $run_id,
          $logged_at,
          'warn',
          'server',
          $message
      );
    `,
      {
        run_id: entry.runId,
        logged_at: new Date().toISOString(),
        message: logMessage,
      },
    );
    transaction.onCommit?.(() => {
      logEvent({
        level: "warn",
        event: "agent.plan.workspace_lock.force_released",
        component: "AgentPlanForcedLockRelease",
        message: "Force-released the workspace reservations of an ended run",
        metadata: { runId: entry.runId, source, count: released.length },
      });
      return Promise.resolve();
    });
  }
}
