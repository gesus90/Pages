import { allPlanRunResults } from "@/definition/AgentPlanLoopResults";
import {
  requireAgentFiles,
  readStoredAgentPayload,
} from "@/backend/storage/AgentPayloadFileStore";
import {
  readNullableTextColumn,
  readTextColumn,
} from "@/backend/database/RowValue";
import { RUNNER_TOOL_PROVIDERS } from "@/definition/RunnerExecution";
import { readPlanRun } from "@/backend/agents/AgentPlanRunInput";
import {
  runnerJobSchema,
  runnerMessageSchema,
} from "@/definition/RunnerProtocol";
import {
  reportRunnerSchemaIssues,
  runnerSchemaIssues,
} from "@/backend/service/runner/RunnerSchemaDiagnosis";

import {
  appendRunnerSessionEvents,
  prepareRunnerSessionEvents,
  runnerSessionState,
} from "./RunnerSessionEvents";

import type {
  Database,
  DatabaseTransaction,
  DatabaseValue,
  SqlParameters,
} from "@/backend/database/Database";
import type {
  RunnerJob,
  RunnerMessage,
  RunnerPlanBinding,
} from "@/definition/RunnerProtocol";
import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { RunnerCliTool } from "@/definition/RunnerExecution";

type PlanEvent = Extract<RunnerMessage, { type: "event" }>;
type CliProgram = Extract<
  NonNullable<RunnerJob["execution"]>["program"],
  { kind: "cli" }
>;

interface HistoryTarget {
  readonly run: ReturnType<typeof readPlanRun>;
  readonly step: AgentPlanStepResult | undefined;
  readonly shouldInitialize: boolean;
}

/** Durable custody of history is independent of control and result projection. */
export class RunnerHistoryRecoveryRepository {
  private readonly database: Database;
  private readonly prepared = new WeakMap<PlanEvent, string>();

  public constructor(database: Database) {
    this.database = database;
  }

  /** Restarts retained work even when the runner never reconnects. */
  public async pendingConnections(): Promise<readonly string[]> {
    const rows = await this.database.query(
      `
      SELECT DISTINCT connection_id
      FROM runner_history_recovery
      WHERE restored_at IS NULL
      ORDER BY connection_id;
    `,
    );
    return rows.map((row) => readTextColumn(row, 0, "connection_id"));
  }

  /** Synchronizes the complete custody packet before a checkpoint opens its receipt transaction. */
  public async prepare(event: PlanEvent): Promise<void> {
    if (!event.history?.length) return;
    if (!event.job.plan) throw new Error("History recovery binding missing");
    this.prepared.set(
      event,
      await requireAgentFiles(this.database).write(
        event.job.plan.planId,
        JSON.stringify(event),
      ),
    );
  }

  /** Checks the run and its execution or recorded attempt before accepting history custody. */
  public async hasTarget(
    job: RunnerJob,
    transaction?: DatabaseTransaction,
  ): Promise<boolean> {
    const target = await historyTarget(
      transaction ?? this.database,
      job,
      Boolean(transaction),
    );
    return target !== null;
  }

  /** Retains the complete validated packet before transport progress can be confirmed. */
  public async retain(
    transaction: DatabaseTransaction,
    connectionId: string,
    event: PlanEvent,
  ): Promise<void> {
    if (!event.history?.length) return;
    const reference = this.prepared.get(event);
    if (!reference)
      throw new Error(
        "Runner custody must be synchronized before its transaction.",
      );
    await transaction.execute(
      `
      INSERT INTO runner_history_recovery (
          event_id,
          connection_id,
          job_id,
          sequence,
          packet_json,
          packet_file,
          payload_plan_id,
          payload_run_id
      ) VALUES (
          $event_id,
          $connection_id,
          $job_id,
          $sequence,
          '{}',
          $packet_file,
          $payload_plan_id,
          $payload_run_id
      );
    `,
      {
        event_id: event.eventId,
        connection_id: connectionId,
        job_id: event.job.jobId,
        sequence: event.sequence,
        packet_file: reference,
        payload_plan_id: event.job.plan?.planId ?? null,
        payload_run_id: event.job.plan?.runId ?? null,
      },
    );
  }

  /** Retries bounded, ordered work per job; a broken archive cannot starve another job. */
  public async restore(connectionId: string): Promise<number> {
    const rows = await this.database.query(
      `
      SELECT
          pending.event_id,
          pending.job_id,
          pending.packet_json,
          CASE WHEN runs.id IS NULL THEN pending.payload_run_id END AS missing_run_id
      FROM (
          SELECT
              event_id,
              job_id,
              COALESCE(packet_file, packet_json) AS packet_json,
              sequence,
              last_attempt_at,
              creation_order,
              payload_run_id,
              ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY sequence, creation_order) AS job_position
          FROM runner_history_recovery
          WHERE connection_id = $connection_id
              AND restored_at IS NULL
      ) AS pending
      LEFT JOIN agent_plan_runs AS runs ON runs.id = pending.payload_run_id
      WHERE pending.job_position = 1
          AND (
              pending.last_attempt_at IS NULL
              OR pending.last_attempt_at < utc_after(INTERVAL '-30 seconds')
          )
      ORDER BY pending.sequence, pending.creation_order
      LIMIT 32;
    `,
      { connection_id: connectionId },
    );
    const blocked = new Set<string>();
    let restored = 0;
    for (const row of rows) {
      const jobId = readTextColumn(row, 1, "job_id");
      if (blocked.has(jobId)) continue;
      const eventId = readTextColumn(row, 0, "event_id");
      let binding: RunnerPlanBinding | undefined;
      try {
        await this.restorePacket(connectionId, row, (preparedBinding) => {
          binding = preparedBinding;
        });
        restored += 1;
      } catch (error: unknown) {
        blocked.add(jobId);
        const issues = runnerSchemaIssues(error);
        await this.database.execute(
          `
          UPDATE runner_history_recovery
          SET diagnosis_json = $diagnosis_json, last_attempt_at = utc_now()
          WHERE event_id = $event_id;
        `,
          { event_id: eventId, diagnosis_json: JSON.stringify(issues) },
        );
        reportRunnerSchemaIssues(issues, {
          jobId,
          runId: binding?.runId,
          attemptId: binding?.attemptId,
        });
      }
    }
    return restored;
  }

  /** Keeps background recovery alive until every retained packet has entered its archive. */
  public async hasPending(connectionId: string): Promise<boolean> {
    const rows = await this.database.query(
      `
      SELECT event_id
      FROM runner_history_recovery
      WHERE connection_id = $connection_id
          AND restored_at IS NULL
      LIMIT 1;
    `,
      { connection_id: connectionId },
    );
    return rows.length > 0;
  }

  /** Distinguishes a durable deferred packet from an imported archive on every replay. */
  public async isPending(eventId: string): Promise<boolean> {
    const rows = await this.database.query(
      `
      SELECT event_id
      FROM runner_history_recovery
      WHERE event_id = $event_id
          AND restored_at IS NULL;
    `,
      { event_id: eventId },
    );
    return rows.length > 0;
  }

  /** Public recovery health contains counters only, never the retained packet. */
  public async pendingCount(jobId: string): Promise<number> {
    const [row] = await this.database.query(
      `
      SELECT COUNT(event_id)
      FROM runner_history_recovery
      WHERE job_id = $job_id
          AND restored_at IS NULL;
    `,
      { job_id: jobId },
    );
    return Number(row?.[0] ?? 0);
  }

  private async restorePacket(
    connectionId: string,
    row: readonly DatabaseValue[],
    rememberBinding: (binding: RunnerPlanBinding) => void,
  ): Promise<void> {
    const eventId = readTextColumn(row, 0, "event_id");
    const jobId = readTextColumn(row, 1, "job_id");
    const missingRunId = readNullableTextColumn(row, 3, "missing_run_id");
    if (missingRunId) {
      await this.deleteOrphanedRunHistory(connectionId, missingRunId);
      return;
    }
    const message = runnerMessageSchema.parse(
      JSON.parse(
        await readStoredAgentPayload(
          this.database,
          readTextColumn(row, 2, "packet_json"),
        ),
      ),
    );
    if (message.type !== "event" || !message.job.plan)
      throw new Error("History recovery binding missing");
    const eventBinding = message.job.plan;
    rememberBinding(eventBinding);
    if (!(await this.hasTarget(message.job))) {
      await deleteHistoryPacket(this.database, eventId);
      return;
    }
    const prepared = await prepareRunnerSessionEvents(this.database, {
      binding: eventBinding,
      jobId,
      launchId: message.job.launch?.id,
      events: message.history ?? [],
    });
    await this.database.transaction(async (transaction) => {
      const target = await historyTarget(transaction, message.job, true);
      if (!target) {
        await deleteHistoryPacket(transaction, eventId);
        return;
      }
      if (target.shouldInitialize) {
        const job = await this.currentJob(transaction, connectionId, jobId);
        await this.initializeAttempt(transaction, job, target);
      }
      await appendRunnerSessionEvents(transaction, {
        binding: eventBinding,
        jobId,
        launchId: message.job.launch?.id,
        events: message.history ?? [],
        prepared,
        hasTerminalUsage: target.step ? stepUsageReported(target.step) : false,
      });
      await transaction.execute(
        `
            UPDATE runner_history_recovery
            SET restored_at = utc_now(), diagnosis_json = NULL, packet_file = NULL
            WHERE event_id = $event_id;
          `,
        { event_id: eventId },
      );
    });
  }

  private async deleteOrphanedRunHistory(
    connectionId: string,
    runId: string,
  ): Promise<void> {
    await this.database.execute(
      `
      DELETE FROM runner_history_recovery AS recovery
      WHERE recovery.connection_id = $connection_id
          AND recovery.restored_at IS NULL
          AND recovery.payload_run_id = $run_id
          AND NOT EXISTS (SELECT 1 FROM agent_plan_runs WHERE id = $run_id);
    `,
      { connection_id: connectionId, run_id: runId },
    );
  }

  private async currentJob(
    transaction: DatabaseTransaction,
    connectionId: string,
    jobId: string,
  ): Promise<RunnerJob> {
    const [row] = await transaction.query(
      "SELECT state_json FROM pages_runners WHERE connection_id = $connection_id;",
      { connection_id: connectionId },
    );
    const state: unknown = JSON.parse(
      readTextColumn(row ?? [], 0, "state_json"),
    );
    if (
      typeof state !== "object" ||
      state === null ||
      !("jobs" in state) ||
      !Array.isArray(state.jobs)
    )
      throw new Error("History recovery runner missing");
    const job = state.jobs
      .map((entry: unknown) => runnerJobSchema.parse(entry))
      .find((entry) => entry.jobId === jobId);
    if (job) return job;
    const [archived] = await transaction.query(
      "SELECT job_json::text FROM runner_job_archive WHERE connection_id = $connection_id AND job_id = $job_id;",
      { connection_id: connectionId, job_id: jobId },
    );
    if (!archived) throw new Error("History recovery job missing");
    return runnerJobSchema.parse(
      JSON.parse(readTextColumn(archived, 0, "job_json")),
    );
  }

  private async initializeAttempt(
    transaction: DatabaseTransaction,
    job: RunnerJob,
    target: HistoryTarget,
  ): Promise<void> {
    const plan = job.plan;
    if (!plan) throw new Error("History recovery plan missing");
    const { run, step } = target;
    const cli = cliProgram(job);
    const tool = cli?.route.tool;
    if (!cli || !tool || (!plan.managed && !step))
      throw new Error("History recovery attempt mismatch");
    const state =
      !plan.managed && step
        ? runnerSessionState(step)
        : managedAttemptState(job);
    // A late packet can arrive after Stop settled the step before its first
    // session projection. Its immutable claim still owns this archive.
    await transaction.execute(
      `
      INSERT INTO agent_session_attempts (
          attempt_id,
          plan_id,
          run_id,
          step_id,
          user_id,
          connection_id,
          agent_id,
          provider,
          requested_model,
          instance_id,
          state,
          next_sequence,
          updated_at
      ) VALUES (
          $attempt_id,
          $plan_id,
          $run_id,
          $step_id,
          $user_id,
          $connection_id,
          $agent_id,
          $provider,
          $requested_model,
          $instance_id,
          $state,
          1,
          utc_now()
      )
      ON CONFLICT (attempt_id) DO UPDATE SET
          state = CASE
              WHEN NOT $is_managed
                  OR agent_session_attempts.next_sequence <= $history_end
              THEN EXCLUDED.state
              ELSE agent_session_attempts.state
          END,
          updated_at = EXCLUDED.updated_at;
    `,
      attemptParameters(job, run, { plan, cli, tool }, state),
    );
  }
}

async function deleteHistoryPacket(
  transaction: DatabaseTransaction,
  eventId: string,
): Promise<void> {
  await transaction.execute(
    "DELETE FROM runner_history_recovery WHERE event_id = $event_id;",
    { event_id: eventId },
  );
}

async function historyTarget(
  transaction: DatabaseTransaction,
  job: RunnerJob,
  shouldLock: boolean,
): Promise<HistoryTarget | null> {
  const plan = job.plan;
  if (!plan) return null;
  const [row] = await transaction.query(
    `SELECT view_json FROM agent_plan_runs WHERE id = $run_id${shouldLock ? " FOR KEY SHARE" : ""};`,
    { run_id: plan.runId },
  );
  if (!row) return null;
  const run = readPlanRun(JSON.parse(readTextColumn(row, 0, "view_json")));
  if (run.planId !== plan.planId) return null;
  const steps = allPlanRunResults(run);
  const step =
    steps.find((entry) => entry.id === plan.stepId) ??
    steps.find((entry) => entry.id === plan.ownerStepId);
  if (ownsExecution(run, job, plan, step))
    return { run, step, shouldInitialize: true };
  const [attempt] = await transaction.query(
    `
    SELECT attempt_id
    FROM agent_session_attempts
    WHERE attempt_id = $attempt_id
        AND plan_id = $plan_id
        AND run_id = $run_id
        AND step_id = $step_id
        AND instance_id = $instance_id
    ${shouldLock ? "FOR KEY SHARE" : ""};
  `,
    {
      attempt_id: plan.recordingAttemptId ?? plan.attemptId,
      plan_id: plan.planId,
      run_id: plan.runId,
      step_id: plan.stepId,
      instance_id: plan.recordingInstanceId ?? job.jobId,
    },
  );
  return attempt ? { run, step: undefined, shouldInitialize: false } : null;
}

function ownsExecution(
  run: ReturnType<typeof readPlanRun>,
  job: RunnerJob,
  plan: RunnerPlanBinding,
  step: AgentPlanStepResult | undefined,
): boolean {
  if (!plan.managed) return step?.execution?.attemptId === plan.attemptId;
  return (
    run.runnerJobs?.some(
      (reference) =>
        reference.jobId === job.jobId &&
        reference.stepId === plan.stepId &&
        reference.attemptId === plan.attemptId &&
        reference.recordingAttemptId === plan.recordingAttemptId,
    ) ?? false
  );
}

function cliProgram(job: RunnerJob): CliProgram | undefined {
  const program = job.execution?.program;
  return program?.kind === "cli" ? program : undefined;
}

function attemptConnectionId(
  plan: RunnerPlanBinding,
  job: RunnerJob,
): string | null {
  return (
    plan.recordingConnectionId ?? job.execution?.managed?.connectionId ?? null
  );
}

function attemptHistoryEnd(plan: RunnerPlanBinding, job: RunnerJob): number {
  return (
    (plan.historyBase ?? 0) + (job.historyLength ?? job.historyCursor ?? 0) + 1
  );
}

function attemptParameters(
  job: RunnerJob,
  run: ReturnType<typeof readPlanRun>,
  program: {
    readonly plan: RunnerPlanBinding;
    readonly cli: CliProgram;
    readonly tool: RunnerCliTool;
  },
  state: string,
): SqlParameters {
  const { plan } = program;
  return {
    attempt_id: plan.recordingAttemptId ?? plan.attemptId,
    plan_id: run.planId,
    run_id: run.id,
    step_id: plan.stepId,
    user_id: run.userId,
    connection_id: attemptConnectionId(plan, job),
    agent_id: plan.recordingAgentId ?? null,
    provider: program.cli.linkedProvider ?? RUNNER_TOOL_PROVIDERS[program.tool],
    requested_model: plan.recordingModel ?? program.cli.model ?? null,
    instance_id: plan.recordingInstanceId ?? job.jobId,
    state,
    is_managed: plan.managed === true,
    history_end: attemptHistoryEnd(plan, job),
  };
}

function stepUsageReported(step: AgentPlanStepResult): boolean {
  return Object.values(step.remote?.terminal?.usage ?? {}).some(
    (reading) => typeof reading === "number",
  );
}

/** Records native worker completion independently of plan business acceptance. */
function managedAttemptState(
  job: RunnerJob,
): "running" | "idle" | "failed" | "cancelled" {
  if (job.status === "completed") return "idle";
  if (job.status === "interrupted") return "cancelled";
  if (job.status === "failed" || job.status === "lost") return "failed";
  return "running";
}
