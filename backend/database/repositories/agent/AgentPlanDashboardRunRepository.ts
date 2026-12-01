import { readTextColumn } from "@/backend/database/RowValue";

import { readRunStatus } from "./AgentPlanRunVisibilityRepository";

import type { Database, DatabaseValue } from "@/backend/database/Database";
import type { AgentPlanRun } from "@/definition/AgentPlan";

/** A run of the dashboard by plan, starter, start and status, without its view or snapshot. */
export interface AgentPlanDashboardRunRow {
  readonly id: string;
  readonly planId: string;
  /** The person who started the run. */
  readonly userId: string;
  readonly startedAt: string;
  readonly status: AgentPlanRun["status"];
}

/** Which ended runs of a person a read returns. */
export interface AgentPlanOpenEndWindow {
  /** The earliest start a run may have, as an ISO time. */
  readonly since: string;
  readonly limit: number;
}

interface PlanPlaceholders {
  readonly list: string;
  readonly parameters: Record<string, string>;
}

function planPlaceholders(planIds: readonly string[]): PlanPlaceholders {
  const parameters: Record<string, string> = {};
  planIds.forEach((planId, index) => {
    parameters[`plan_${String(index)}`] = planId;
  });
  return {
    list: planIds.map((_, index) => `$plan_${String(index)}`).join(", "),
    parameters,
  };
}

function readRow(row: readonly DatabaseValue[]): AgentPlanDashboardRunRow {
  return {
    id: readTextColumn(row, 0, "id"),
    planId: readTextColumn(row, 1, "plan_id"),
    userId: readTextColumn(row, 2, "user_id"),
    startedAt: readTextColumn(row, 3, "started_at"),
    status: readRunStatus(readTextColumn(row, 4, "status")),
  };
}

/**
 * Reads the few runs the dashboard names, across the plans a person may see.
 * @remarks
 * Every read is limited and returns identifiers, start and status only. Which
 * plans a person may see and what they may read of a run is decided by the
 * service before and after the read.
 */
export class AgentPlanDashboardRunRepository {
  private readonly database: Pick<Database, "query">;

  /**
   * Creates the repository.
   * @param database - Central database access.
   */
  public constructor(database: Pick<Database, "query">) {
    this.database = database;
  }

  /**
   * Lists the unfinished runs of the given plans, whoever started them, newest first.
   * @param planIds - The plans the reader may see; nothing outside them is returned.
   * @param limit - The most runs to return.
   */
  public async activeOfPlans(
    planIds: readonly string[],
    limit: number,
  ): Promise<readonly AgentPlanDashboardRunRow[]> {
    if (planIds.length === 0) return [];
    const { list, parameters } = planPlaceholders(planIds);
    const rows = await this.database.query(
      `
      SELECT
          id,
          plan_id,
          user_id,
          started_at,
          status
      FROM agent_plan_runs
      WHERE plan_id IN (${list})
          AND status IN ('running', 'pausing', 'paused', 'stopping')
      ORDER BY started_at DESC, id DESC
      LIMIT $row_limit;
    `,
      { ...parameters, row_limit: limit },
    );
    return rows.map(readRow);
  }

  /**
   * Lists the plans whose newest run a person started and that ended failed
   * or with an open closeout, newest first.
   * @remarks
   * Only the newest run of a plan counts, whoever started it: a later run of
   * the plan settles what an earlier one left open.
   * @param userId - The person who started the runs.
   * @param planIds - The plans the person may see; nothing outside them is returned.
   * @param window - The earliest start and the most runs to return.
   */
  public async openEndsOf(
    userId: string,
    planIds: readonly string[],
    window: AgentPlanOpenEndWindow,
  ): Promise<readonly AgentPlanDashboardRunRow[]> {
    if (planIds.length === 0) return [];
    const { list, parameters } = planPlaceholders(planIds);
    const rows = await this.database.query(
      `
      SELECT
          id,
          plan_id,
          user_id,
          started_at,
          status
      FROM (
          SELECT
              id,
              plan_id,
              user_id,
              started_at,
              status,
              ROW_NUMBER() OVER (
                  PARTITION BY plan_id
                  ORDER BY started_at DESC, id DESC
              ) AS run_position
          FROM agent_plan_runs
          WHERE plan_id IN (${list})
      ) AS runs
      WHERE run_position = 1
          AND user_id = $user_id
          AND status IN ('failed', 'work_done_closeout_open')
          AND started_at >= $since_at
      ORDER BY started_at DESC, id DESC
      LIMIT $row_limit;
    `,
      {
        ...parameters,
        user_id: userId,
        since_at: window.since,
        row_limit: window.limit,
      },
    );
    return rows.map(readRow);
  }
}
