import { randomUUID } from "node:crypto";

import type { Database } from "../../backend/database/Database";

const POLL_MS = 250;
const SETTLE_TIMEOUT_MS = 60_000;
const ACTIVE_STATUSES: readonly string[] = [
  "running",
  "pausing",
  "paused",
  "stopping",
];

const SELECT_PLAN_RUNS = `
  SELECT
      id,
      status,
      user_id
  FROM agent_plan_runs
  WHERE plan_id = $plan_id
  ORDER BY
      started_at,
      creation_order;
`;

const SELECT_RUN = `
  SELECT
      status,
      view_json,
      recovery_revision
  FROM agent_plan_runs
  WHERE id = $id;
`;

const INSERT_STOP_COMMAND = `
  INSERT INTO plan_run_commands (
      id,
      run_id,
      action,
      accepted_at
  )
  VALUES (
      $id,
      $run_id,
      'stop',
      $accepted_at
  );
`;

const UPDATE_RUN = `
  UPDATE agent_plan_runs
  SET status = $status,
      view_json = $view_json,
      recovery_revision = recovery_revision + 1
  WHERE id = $id
      AND recovery_revision = $revision;
`;

/** A stored run of a plan, as the control endpoint reports it. */
export interface StoredPlanRun {
  readonly id: string;
  readonly status: string;
  /** The account that started the run. */
  readonly userId: string;
}

/** What a wait looks at: the stored status and view of a run. */
interface RunState {
  readonly status: string;
  readonly view: Record<string, unknown>;
}

/** The stored state of one run with its revision. */
interface RunRecord extends RunState {
  readonly revision: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function readRun(
  database: Pick<Database, "query">,
  runId: string,
): Promise<RunRecord> {
  const [row] = await database.query(SELECT_RUN, { id: runId });
  const [status, viewJson, revision] = row ?? [];
  const view: unknown =
    typeof viewJson === "string" ? JSON.parse(viewJson) : null;
  if (typeof status !== "string" || !isRecord(view))
    throw new Error(`The run ${runId} does not exist.`);
  return { status, view, revision: Number(revision) };
}

/**
 * Whether a run counts as active: it runs, waits, pauses or stops.
 * @param status - The stored status.
 * @returns `true` for an active status.
 */
export function isActiveRunStatus(status: string): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/**
 * Lists the runs of a plan, oldest first.
 * @param database - The database of the instance.
 * @param planId - The plan.
 * @returns Every stored run of the plan with its status and starter.
 */
export async function planRuns(
  database: Pick<Database, "query">,
  planId: string,
): Promise<readonly StoredPlanRun[]> {
  const rows = await database.query(SELECT_PLAN_RUNS, { plan_id: planId });
  return rows.map(([id, status, userId]) => ({
    id: String(id),
    status: String(status),
    userId: String(userId),
  }));
}

/**
 * Waits until a run reaches a state.
 * @param database - The database of the instance.
 * @param runId - The run.
 * @param isReached - Decides on the stored status and view.
 * @returns The stored status once the state is reached.
 * @throws When the time is up; the message names the last status.
 */
export async function waitForRunState(
  database: Pick<Database, "query">,
  runId: string,
  isReached: (state: RunState) => boolean,
): Promise<string> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let status = "unknown";
  while (Date.now() < deadline) {
    const record = await readRun(database, runId);
    status = record.status;
    if (isReached(record)) return status;
    await sleep(POLL_MS);
  }
  throw new Error(`The run ${runId} stayed "${status}".`);
}

/**
 * Stops an active run through the command queue of the plan engine.
 * @param database - The database of the instance.
 * @param runId - The run.
 * @returns The status the run ended with, normally `cancelled`.
 * @remarks
 * The engine applies the command as it applies a stop from the page, so the
 * run releases what it held and every observer hears of it.
 */
export async function stopPlanRun(
  database: Pick<Database, "query" | "execute">,
  runId: string,
): Promise<string> {
  await database.execute(INSERT_STOP_COMMAND, {
    id: randomUUID(),
    run_id: runId,
    accepted_at: new Date().toISOString(),
  });
  return waitForRunState(
    database,
    runId,
    (record) => !isActiveRunStatus(record.status),
  );
}

/**
 * Marks an ended run as failed, as if it had ended with an error.
 * @param database - The database of the instance.
 * @param runId - The run; it must have ended.
 * @remarks
 * The run counts as failed for the owner, not as stopped: the stop request
 * is cleared. The revision of the run grows, so every client that synchronizes
 * plans reads the new status.
 * @throws When the run is still active or changed meanwhile.
 */
export async function markPlanRunFailed(
  database: Pick<Database, "query" | "execute">,
  runId: string,
): Promise<void> {
  const record = await readRun(database, runId);
  if (isActiveRunStatus(record.status))
    throw new Error(`The run ${runId} is still ${record.status}.`);
  const view = { ...record.view, status: "failed", stopRequested: false };
  await database.execute(UPDATE_RUN, {
    id: runId,
    status: "failed",
    view_json: JSON.stringify(view),
    revision: record.revision,
  });
  const changed = await readRun(database, runId);
  if (changed.status !== "failed")
    throw new Error(`The run ${runId} changed while it was marked.`);
}
