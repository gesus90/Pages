import { ChevronRight, CircleAlert, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { DashboardPanel } from "@/app/components/dashboard/dashboard-panel";
import { Button } from "@/app/components/ui/button";
import { cn } from "@/app/lib/cn";

/** What the status pill of a run row says. */
export type DashboardRunStatus =
  | "running"
  | "waiting"
  | "pausing"
  | "paused"
  | "stopping"
  | "failed"
  | "interrupted"
  | "blocked"
  | "closeoutOpen";

/** Step and progress of a run. */
export interface DashboardRunProgress {
  /** The step that runs now, otherwise the step that failed; `null` without either. */
  readonly stepName: string | null;
  readonly completedSteps: number;
  readonly totalSteps: number;
}

/** A run of an agent plan as a row of the dashboard. */
export interface DashboardRunEntry {
  readonly runId: string;
  readonly planName: string;
  readonly projectName: string;
  readonly status: DashboardRunStatus;
  /** Address of exactly this run. */
  readonly to: string;
  /** Who started the run; `null` for a run of the account itself. */
  readonly startedByName: string | null;
  /** `null` without the right to the details of the run. */
  readonly progress: DashboardRunProgress | null;
}

/**
 * A ticket of the account that stands in review, as a row of the dashboard.
 * @remarks
 * The account is assigned to the ticket, not asked to review it: the row names
 * the ticket and its status, never a review request.
 */
export interface DashboardReviewTicket {
  readonly id: string;
  /** Public key of the ticket; the row opens the ticket by it. */
  readonly key: string;
  readonly title: string;
  readonly projectName: string;
  readonly statusName: string;
}

/** What waits for the account and what runs now, as the dashboard endpoint answers it. */
export interface DashboardActivity {
  /** Whether the runs could be read; `failed` shows a notice instead of empty blocks. */
  readonly state: "ready" | "failed";
  /** Own runs that ended unfinished and wait to be continued. */
  readonly needsYou: readonly DashboardRunEntry[];
  /** Unfinished runs of the plans the account may see. */
  readonly running: readonly DashboardRunEntry[];
  /** Visible, active tickets assigned to the account or its groups that stand in review. */
  readonly reviewTickets: readonly DashboardReviewTicket[];
  /** Conversations with unread messages that are not muted. */
  readonly unreadChats: number;
}

interface DashboardNeedsYouProps {
  readonly runs: readonly DashboardRunEntry[];
  readonly reviewTickets: readonly DashboardReviewTicket[];
  readonly unreadChats: number;
  readonly className?: string;
}

interface DashboardRunningPlansProps {
  readonly runs: readonly DashboardRunEntry[];
  readonly className?: string;
}

interface DashboardRunsFailureProps {
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
}

/** The dashboard without any run, ticket in review or unread conversation, as before its first answer. */
export const NO_DASHBOARD_ACTIVITY: DashboardActivity = {
  needsYou: [],
  reviewTickets: [],
  running: [],
  state: "ready",
  unreadChats: 0,
};

const ROW_CLASSES =
  "relative before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-border/60 first:before:hidden";

const ROW_LINK_CLASSES =
  "-mx-2 flex items-center gap-3 rounded-xl px-2 py-3 outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

const STATUS_LABEL_KEYS: Readonly<Record<DashboardRunStatus, string>> = {
  blocked: "dashboard.runs.status.blocked",
  closeoutOpen: "dashboard.runs.status.closeoutOpen",
  failed: "dashboard.runs.status.failed",
  interrupted: "dashboard.runs.status.interrupted",
  paused: "dashboard.runs.status.paused",
  pausing: "dashboard.runs.status.pausing",
  running: "dashboard.runs.status.running",
  stopping: "dashboard.runs.status.stopping",
  waiting: "dashboard.runs.status.waiting",
};

/** Dot color of the status pill: at work, held up, or ended unfinished. */
const STATUS_DOT_CLASSES: Readonly<Record<DashboardRunStatus, string>> = {
  blocked: "bg-destructive",
  closeoutOpen: "bg-warning",
  failed: "bg-destructive",
  interrupted: "bg-destructive",
  paused: "bg-warning",
  pausing: "bg-warning",
  running: "bg-primary",
  stopping: "bg-warning",
  waiting: "bg-warning",
};

function hasRunTexts(value: object): boolean {
  return (
    "runId" in value &&
    typeof value.runId === "string" &&
    "planName" in value &&
    typeof value.planName === "string" &&
    "projectName" in value &&
    typeof value.projectName === "string" &&
    "to" in value &&
    typeof value.to === "string"
  );
}

function isRunProgress(value: unknown): value is DashboardRunProgress | null {
  if (value === null) {
    return true;
  }

  return (
    typeof value === "object" &&
    "stepName" in value &&
    (value.stepName === null || typeof value.stepName === "string") &&
    "completedSteps" in value &&
    typeof value.completedSteps === "number" &&
    "totalSteps" in value &&
    typeof value.totalSteps === "number"
  );
}

function isDashboardRunEntry(value: unknown): value is DashboardRunEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    hasRunTexts(value) &&
    "status" in value &&
    typeof value.status === "string" &&
    Object.hasOwn(STATUS_LABEL_KEYS, value.status) &&
    "startedByName" in value &&
    (value.startedByName === null || typeof value.startedByName === "string") &&
    "progress" in value &&
    isRunProgress(value.progress)
  );
}

function isRunList(value: unknown): value is readonly DashboardRunEntry[] {
  return Array.isArray(value) && value.every(isDashboardRunEntry);
}

function isDashboardReviewTicket(
  value: unknown,
): value is DashboardReviewTicket {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "key" in value &&
    typeof value.key === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    "projectName" in value &&
    typeof value.projectName === "string" &&
    "statusName" in value &&
    typeof value.statusName === "string"
  );
}

function isReviewTicketList(
  value: unknown,
): value is readonly DashboardReviewTicket[] {
  return Array.isArray(value) && value.every(isDashboardReviewTicket);
}

/**
 * Whether a value has the shape of {@link DashboardActivity}.
 * @param value - A part of an answer of the dashboard endpoint or of a kept answer.
 */
export function isDashboardActivity(
  value: unknown,
): value is DashboardActivity {
  return (
    typeof value === "object" &&
    value !== null &&
    "state" in value &&
    (value.state === "ready" || value.state === "failed") &&
    "needsYou" in value &&
    isRunList(value.needsYou) &&
    "running" in value &&
    isRunList(value.running) &&
    "reviewTickets" in value &&
    isReviewTicketList(value.reviewTickets) &&
    "unreadChats" in value &&
    typeof value.unreadChats === "number"
  );
}

function RunProgress({
  progress,
}: {
  readonly progress: DashboardRunProgress;
}): React.ReactElement | null {
  const { t } = useTranslation();

  if (progress.totalSteps <= 0) {
    return null;
  }

  const count = t("dashboard.runs.progress", {
    done: progress.completedSteps,
    total: progress.totalSteps,
  });
  const percentage = Math.min(
    100,
    Math.round((progress.completedSteps / progress.totalSteps) * 100),
  );

  const label =
    progress.stepName === null
      ? count
      : `${t("dashboard.runs.step", { name: progress.stepName })} · ${count}`;

  return (
    <>
      <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">
        {label}
      </span>
      <span
        className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-muted"
        aria-hidden="true"
      >
        <span
          className="block h-full rounded-full bg-primary"
          style={{ width: `${percentage}%` }}
        />
      </span>
    </>
  );
}

function RunRow({
  run,
}: {
  readonly run: DashboardRunEntry;
}): React.ReactElement {
  const { t } = useTranslation();
  const origin =
    run.startedByName === null
      ? run.projectName
      : `${run.projectName} · ${t("dashboard.runs.startedBy", { name: run.startedByName })}`;

  return (
    <li className={ROW_CLASSES}>
      <Link className={ROW_LINK_CLASSES} to={run.to}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">
            {run.planName}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {origin}
          </span>
          {run.progress ? <RunProgress progress={run.progress} /> : null}
        </span>
        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-medium whitespace-nowrap text-foreground">
          <span
            className={cn(
              "size-2 rounded-full",
              STATUS_DOT_CLASSES[run.status],
            )}
            aria-hidden="true"
          />
          {t(STATUS_LABEL_KEYS[run.status])}
        </span>
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}

function ReviewTicketRow({
  ticket,
}: {
  readonly ticket: DashboardReviewTicket;
}): React.ReactElement {
  return (
    <li className={ROW_CLASSES}>
      <Link
        className={ROW_LINK_CLASSES}
        prefetch="intent"
        to={`/aufgaben/${encodeURIComponent(ticket.key)}`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">
            {ticket.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground tabular-nums">
            {ticket.key} · {ticket.projectName}
          </span>
        </span>
        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-medium whitespace-nowrap text-foreground">
          <span className="size-2 rounded-full bg-info" aria-hidden="true" />
          {ticket.statusName}
        </span>
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}

function UnreadChatsRow({
  count,
}: {
  readonly count: number;
}): React.ReactElement {
  const { t } = useTranslation();

  return (
    <li className={ROW_CLASSES}>
      <Link className={ROW_LINK_CLASSES} prefetch="intent" to="/chat">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground tabular-nums">
            {t("dashboard.needsYou.unreadChats", { count })}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {t("dashboard.needsYou.openChat")}
          </span>
        </span>
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}

/**
 * Renders what waits for the account: own runs that ended unfinished, then
 * the account's tickets in review, then the unread conversations.
 * @remarks
 * Every row opens exactly the run, the ticket or the chat it names. A ticket
 * in review is shown with its status only, because the account is its
 * assignee and no reviewer is assigned. Without an entry the block is left out.
 * @param props - The waiting runs, the tickets in review, the number of unread
 * conversations and the grid placement.
 * @returns The block, or `null` when nothing waits.
 */
export function DashboardNeedsYou({
  runs,
  reviewTickets,
  unreadChats,
  className,
}: DashboardNeedsYouProps): React.ReactElement | null {
  const { t } = useTranslation();

  if (runs.length === 0 && reviewTickets.length === 0 && unreadChats <= 0) {
    return null;
  }

  return (
    <DashboardPanel
      className={className}
      title={t("dashboard.needsYou.title")}
      titleId="dashboard-needs-you"
    >
      <ul>
        {runs.map((run) => (
          <RunRow key={run.runId} run={run} />
        ))}
        {reviewTickets.map((ticket) => (
          <ReviewTicketRow key={ticket.id} ticket={ticket} />
        ))}
        {unreadChats > 0 ? <UnreadChatsRow count={unreadChats} /> : null}
      </ul>
    </DashboardPanel>
  );
}

/**
 * Renders the unfinished runs of the plans the account may see, each as a
 * link to exactly that run.
 * @remarks
 * Step and progress appear only where the account may read the details of
 * the run. Without a run the block is left out.
 * @param props - The runs, newest first, and the grid placement.
 * @returns The block, or `null` without a run.
 */
export function DashboardRunningPlans({
  runs,
  className,
}: DashboardRunningPlansProps): React.ReactElement | null {
  const { t } = useTranslation();

  if (runs.length === 0) {
    return null;
  }

  return (
    <DashboardPanel
      className={className}
      linkLabel={t("dashboard.running.allRuns")}
      linkTo="/agents/runs"
      title={t("dashboard.running.title")}
      titleId="dashboard-running-plans"
    >
      <ul>
        {runs.map((run) => (
          <RunRow key={run.runId} run={run} />
        ))}
      </ul>
    </DashboardPanel>
  );
}

/**
 * Renders the notice of runs that could not be read, with the action that reads them again.
 * @remarks
 * A failed reading never looks like "no runs": the blocks are replaced by
 * this notice, while the rest of the dashboard stays as it is.
 * @param props - The retry action and whether it is running.
 * @returns The notice.
 */
export function DashboardRunsFailure({
  isRetrying,
  onRetry,
}: DashboardRunsFailureProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <section
      className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface p-4 shadow-card xl:px-6"
      role="alert"
    >
      <span className="inline-flex size-9 shrink-0 select-none items-center justify-center rounded-full bg-destructive-subtle text-destructive">
        <CircleAlert className="size-5" aria-hidden="true" />
      </span>
      <p className="min-w-0 flex-1 basis-40 text-sm text-muted-foreground">
        {t("dashboard.runs.failed")}
      </p>
      <Button
        className="h-9 min-h-9 gap-2 rounded-lg border-control-border px-3 text-sm xl:text-sm"
        isPending={isRetrying}
        onClick={onRetry}
        variant="outline"
      >
        {isRetrying ? null : (
          <RefreshCw className="size-4" aria-hidden="true" />
        )}
        {t("dashboard.retry")}
      </Button>
    </section>
  );
}
