import { withReadScope } from "@/backend/database/ReadScope";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { ProjectAccessDeniedError } from "@/backend/error/ProjectErrors";
import {
  isActivePlanRun,
  isPlanWriterWaitActive,
} from "@/definition/AgentPlanRunState";

import { activeStages } from "./AgentPlanActiveRuns";
import { planResumeKind } from "./AgentPlanControl";
import { isPlanHistoryReadFailure } from "./AgentPlanControlAccess";
import { summarizePlanRun } from "./AgentPlanOverview";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type {
  AgentPlanDashboardRunRepository,
  AgentPlanDashboardRunRow,
} from "@/backend/database/repositories/agent/AgentPlanDashboardRunRepository";
import type { AgentPlanRun, AgentPlanSummary } from "@/definition/AgentPlan";
import type { AgentPlanService, PlanDependencies } from "./AgentPlanService";
import type { ReadableRun } from "./diagnosis/AgentPlanRunTeamReader";

/** How many runs each list of the dashboard names at most. */
export const DASHBOARD_RUN_LIMIT = 5;

/** How many days after its start an ended run still asks for its starter. */
export const DASHBOARD_ATTENTION_DAYS = 14;

const DAY_MILLISECONDS = 86_400_000;

/**
 * Why an ended run waits for the person who started it.
 * @remarks
 * The same kinds the plan page continues with "Fortsetzen": a failed step, a
 * lost process, a step that reported a block and an open closeout. A run the
 * person stopped waits for nobody.
 */
export const DASHBOARD_ATTENTION_KINDS = [
  "failed",
  "interrupted",
  "blocked",
  "closeout_open",
] as const;

export type AgentPlanAttentionKind = (typeof DASHBOARD_ATTENTION_KINDS)[number];

/** Step and progress of a run, for a reader who may see everything the run used. */
export interface AgentPlanDashboardRunDetails {
  /** The step that runs now, otherwise the step that failed; `null` without either. */
  readonly stepName: string | null;
  /** Succeeded steps, without Start, End, decisions and skipped steps. */
  readonly completedSteps: number;
  /** Every step of the run, counted like {@link completedSteps}. */
  readonly totalSteps: number;
}

/** A run of a visible plan as the dashboard names it. */
export interface AgentPlanDashboardRun {
  readonly runId: string;
  readonly planId: string;
  readonly planName: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly status: AgentPlanRun["status"];
  readonly startedAt: string;
  /** Whether the reader started the run. */
  readonly isOwn: boolean;
  readonly startedByName: string;
  /** Whether the run waits for a workspace before it starts a step. */
  readonly isWaitingForWorkspace: boolean;
  /** `null` while the reader may not see what the run used. */
  readonly details: AgentPlanDashboardRunDetails | null;
}

/** An ended own run that waits for the reader. */
export interface AgentPlanAttentionRun extends AgentPlanDashboardRun {
  readonly kind: AgentPlanAttentionKind;
}

/** The runs of the dashboard of one person. */
export interface AgentPlanDashboardRuns {
  /** Own runs that ended unfinished and are still the newest run of their plan, newest first. */
  readonly needsAttention: readonly AgentPlanAttentionRun[];
  /** Unfinished runs of visible plans, whoever started them, newest first. */
  readonly running: readonly AgentPlanDashboardRun[];
}

/** What the service is built from. */
export interface AgentPlanDashboardRunParts {
  /** Plan rights and the private snapshot of a run. */
  readonly dependencies: Pick<PlanDependencies, "access" | "runs">;
  /** Reads a run with the rights of the whole team of its plan. */
  readonly plans: Pick<AgentPlanService, "readableRun">;
  readonly rows: Pick<
    AgentPlanDashboardRunRepository,
    "activeOfPlans" | "openEndsOf"
  >;
  /** Clock in milliseconds; absent, the system clock. */
  readonly now?: () => number;
}

/** A run as the dashboard names it, with the view its kind is read from. */
interface DescribedRun {
  readonly entry: AgentPlanDashboardRun;
  readonly readable: ReadableRun;
}

const NO_RUNS: AgentPlanDashboardRuns = { needsAttention: [], running: [] };

function isAttentionKind(kind: string | null): kind is AgentPlanAttentionKind {
  return DASHBOARD_ATTENTION_KINDS.some((entry) => entry === kind);
}

/**
 * Names the runs of visible plans that are unfinished or wait for their starter.
 * @remarks
 * A run is listed only while the person may read its plan, checked on every
 * read through the same rules as the plan page. Status, plan and starter are
 * what every reader of the plan sees. Step and progress need the right to
 * everything the run used; without it they are left out, never guessed.
 * Each list is limited before a single run is read.
 */
export class AgentPlanDashboardRunService {
  private readonly parts: AgentPlanDashboardRunParts;

  /**
   * Creates the service.
   * @param parts - Plan rights, the team-wide read of a run and the limited run queries.
   */
  public constructor(parts: AgentPlanDashboardRunParts) {
    this.parts = parts;
  }

  /**
   * Reads the runs of the dashboard of a person.
   * @param userId - The reader.
   * @returns Both lists; empty for a person who may read no plan.
   * @throws When Pages cannot read the plans or a run; a refused plan or run is no failure.
   */
  public async read(userId: string): Promise<AgentPlanDashboardRuns> {
    return withReadScope(async () => {
      const plans = await this.visiblePlans(userId);
      if (plans.size === 0) return NO_RUNS;
      const planIds = [...plans.keys()];
      const since = new Date(
        (this.parts.now ?? Date.now)() -
          DASHBOARD_ATTENTION_DAYS * DAY_MILLISECONDS,
      ).toISOString();
      const [active, ended] = await Promise.all([
        this.parts.rows.activeOfPlans(planIds, DASHBOARD_RUN_LIMIT),
        this.parts.rows.openEndsOf(userId, planIds, {
          since,
          limit: DASHBOARD_RUN_LIMIT,
        }),
      ]);
      return {
        needsAttention: await this.attention(userId, ended, plans),
        running: await this.running(userId, active, plans),
      };
    });
  }

  /** The plans the person may read now, by identifier; none for an account without plan access. */
  private async visiblePlans(
    userId: string,
  ): Promise<ReadonlyMap<string, AgentPlanSummary>> {
    try {
      const summaries = await this.parts.dependencies.access.summaries(userId);
      return new Map(summaries.map((summary) => [summary.id, summary]));
    } catch (error: unknown) {
      if (
        isPlanHistoryReadFailure(error) ||
        error instanceof ProjectAccessDeniedError
      )
        return new Map();
      throw error;
    }
  }

  private async running(
    userId: string,
    rows: readonly AgentPlanDashboardRunRow[],
    plans: ReadonlyMap<string, AgentPlanSummary>,
  ): Promise<readonly AgentPlanDashboardRun[]> {
    const running: AgentPlanDashboardRun[] = [];
    for (const row of rows) {
      const described = await this.describe(userId, row, plans);
      // A run that ended between the list and its read is no longer running.
      if (described && isActivePlanRun(described.entry.status))
        running.push(described.entry);
    }
    return running;
  }

  private async attention(
    userId: string,
    rows: readonly AgentPlanDashboardRunRow[],
    plans: ReadonlyMap<string, AgentPlanSummary>,
  ): Promise<readonly AgentPlanAttentionRun[]> {
    const waiting: AgentPlanAttentionRun[] = [];
    for (const row of rows) {
      const described = await this.describe(userId, row, plans);
      if (!described) continue;
      const kind = planResumeKind(described.readable.run);
      if (isAttentionKind(kind)) waiting.push({ ...described.entry, kind });
    }
    return waiting;
  }

  /** The run as the person may read it now; `null` for a run they no longer see. */
  private async describe(
    userId: string,
    row: AgentPlanDashboardRunRow,
    plans: ReadonlyMap<string, AgentPlanSummary>,
  ): Promise<DescribedRun | null> {
    const plan = plans.get(row.planId);
    if (!plan) return null;
    let readable: ReadableRun;
    try {
      readable = await this.parts.plans.readableRun(userId, row.id);
    } catch (error: unknown) {
      // A plan the person lost since the list was read hides its runs at once.
      if (isPlanHistoryReadFailure(error)) return null;
      throw error;
    }
    const { run } = readable;
    return {
      readable,
      entry: {
        runId: run.id,
        planId: plan.id,
        planName: plan.name,
        projectId: plan.projectId,
        projectName: plan.projectName,
        status: run.status,
        startedAt: run.startedAt,
        isOwn: run.userId === userId,
        startedByName: readable.startedBy.displayName,
        isWaitingForWorkspace: isPlanWriterWaitActive(run),
        details: await this.details(readable),
      },
    };
  }

  /** Step and progress of a run whose content the reader may see in full. */
  private async details(
    readable: ReadableRun,
  ): Promise<AgentPlanDashboardRunDetails | null> {
    if (readable.hiddenSources.length > 0) return null;
    try {
      const { plan } = readPlanSnapshot(
        await this.parts.dependencies.runs.snapshot(readable.run.id),
      );
      const summary = summarizePlanRun(readable.run, activeStages(plan));
      return {
        stepName: summary.runningSteps[0] ?? summary.failure?.stepName ?? null,
        completedSteps: summary.completedSteps,
        totalSteps: summary.totalSteps,
      };
    } catch (error: unknown) {
      // A run whose stored basis is damaged keeps its row without step and progress.
      if (
        isPlanHistoryReadFailure(error) ||
        error instanceof AgentPlanRecoveryError
      )
        return null;
      throw error;
    }
  }
}
