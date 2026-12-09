import { isPlanAdministrator } from "./AgentPlanTeam";

import type { AgentPlanRun, AgentPlanView } from "./AgentPlan";

/** The surface a forced release came from; the administration history records it. */
export type ForcedReleaseSource = "ui" | "mcp" | "ai";

/** The longest reason an administrator can give for a forced release. */
export const FORCED_RELEASE_REASON_MAX_LENGTH = 500;

/** The closeout of an attempt as Pages holds it; a pending closeout is `unknown`. */
export type ForcedReleaseCloseout = "confirmed" | "failed" | "unknown";

/** One runner attempt or loop of the held run with the closeout Pages stored for it. */
export interface ForcedReleaseStoredState {
  readonly kind: "runner_job" | "remote_attempt" | "loop";
  readonly stepId: string;
  readonly attemptId: string | null;
  readonly jobId: string | null;
  readonly closeout: ForcedReleaseCloseout;
}

/** The statuses a runner reports for a job; only the last four mean that the job ended. */
export type ForcedReleaseJobStatus =
  | "queued"
  | "accepted"
  | "running"
  | "completed"
  | "failed"
  | "interrupted"
  | "lost";

/** A process or scope seen by the host; `not_checked` when this server is not the host of the job. */
export type ForcedReleaseHostState = "ended" | "alive" | "not_checked";

/** What Pages reads about one job of the run from its runner and its host right now. */
export interface ForcedReleaseRunnerFact {
  readonly stepId: string;
  readonly attemptId: string;
  readonly jobId: string | null;
  /** Whether the runner of the job is connected to Pages now. */
  readonly isReachable: boolean;
  /** The status of the job in the runner journal; `null` while the runner is not reachable or holds no such job. */
  readonly jobStatus: ForcedReleaseJobStatus | null;
  /** The closeout the runner reported; `none` when it reported nothing, `null` while it is not reachable. */
  readonly runnerCloseout: "confirmed" | "failed" | "pending" | "none" | null;
  /** Whether the journal job is the one the run claimed and its facts agree with each other. */
  readonly isStatusClear: boolean;
  readonly process: ForcedReleaseHostState;
  readonly scope: ForcedReleaseHostState;
}

/** The reasons a release is refused; the first group cannot be overridden by anyone. */
export const FORCED_RELEASE_REFUSAL_CODES = [
  "run_active",
  "engine_active",
  "lease_open",
  "owner_open",
  "cleanup_open",
  "api_cleanup_open",
  "command_open",
  "local_writer_alive",
  "job_not_ended",
  "process_alive",
  "scope_alive",
  "job_status_unclear",
  "closeout_unconfirmed",
  "no_reservation",
  "reason_required",
  "unverified_end_confirmation_required",
  "preview_required",
  "preview_changed",
] as const;
export type ForcedReleaseRefusalCode =
  (typeof FORCED_RELEASE_REFUSAL_CODES)[number];

/** One reason with the attempt or step it concerns. */
export interface ForcedReleaseRefusal {
  readonly code: ForcedReleaseRefusalCode;
  readonly stepId?: string;
  readonly attemptId?: string;
  readonly jobId?: string;
  /** The fact that decided, for example the job status the runner reported. */
  readonly detail?: string;
}

/** Everything an administrator needs to decide on one forced release; reading it changes nothing. */
export interface ForcedReleasePreview {
  readonly planId: string;
  readonly planName: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly status: AgentPlanRun["status"];
  readonly acquiredAt: string;
  readonly ageMilliseconds: number;
  /** The reservations of exactly this run that the release would delete. */
  readonly resources: readonly string[];
  readonly storedCloseouts: readonly ForcedReleaseStoredState[];
  readonly runnerFacts: readonly ForcedReleaseRunnerFact[];
  /** Why the regular release refuses; `null` when it would not refuse. */
  readonly regularRefusal: ForcedReleaseRefusal | null;
  /** Limits nobody can override; any entry makes the forced release impossible. */
  readonly blockers: readonly ForcedReleaseRefusal[];
  /** Whether the end of a process could not be checked, which needs an extra confirmation. */
  readonly requiresUnverifiedConfirmation: boolean;
  readonly canForceRelease: boolean;
  /** Binds the confirmation to this requester, this run, its reservations and these facts. */
  readonly previewDigest: string;
}

/** The decision of the requester, read from the input of the operation. */
export interface AgentPlanForcedReleaseRequest {
  readonly operation: "plans.workspace_locks.force_release";
  readonly planId: string;
  readonly runId: string;
}

/** The confirmed second step; the operation identifier makes a repetition replay the first outcome. */
export interface AgentPlanForcedReleaseConfirmation extends AgentPlanForcedReleaseRequest {
  readonly operationId: string;
  readonly reason: string;
  readonly previewDigest: string;
  readonly isUnverifiedEndConfirmed: boolean;
}

/** What the administration history keeps of one forced release. */
export interface ForcedReleaseAuditEntry {
  readonly planId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly resources: readonly string[];
  readonly reason: string;
  readonly isUnverifiedEndConfirmed: boolean;
  readonly storedCloseouts: readonly ForcedReleaseStoredState[];
  readonly runnerFacts: readonly ForcedReleaseRunnerFact[];
}

/** Whether the person may force-release the reservations of an ended run of this plan. */
export function canForceReleasePlanWorkspaceLocks(
  plan: Pick<AgentPlanView, "rights">,
): boolean {
  return isPlanAdministrator(plan);
}
