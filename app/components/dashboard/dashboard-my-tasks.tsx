import { ChevronRight, Inbox } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { DashboardCreateTicketLink } from "@/app/components/dashboard/dashboard-create-ticket-link";
import {
  DashboardLoadFailure,
  DashboardPanelMessage,
} from "@/app/components/dashboard/dashboard-panel-states";
import { cn } from "@/app/lib/cn";

import type { DashboardBlockState } from "@/app/components/dashboard/dashboard-panel-states";

/** A single ticket row shown in the "My tasks" panel. */
export interface DashboardMyTask {
  readonly id: string;
  /** Public key of the ticket; the row opens the ticket by it. */
  readonly key: string;
  readonly title: string;
  readonly projectName: string;
  /** Key of the workflow status, which selects the color of the status dot. */
  readonly statusKey: string;
  readonly statusName: string;
}

interface DashboardMyTasksProps {
  readonly tasks: readonly DashboardMyTask[];
  readonly state: DashboardBlockState;
  /** Whether the empty list offers to create a ticket. */
  readonly canCreateTickets: boolean;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
}

/** Placeholder rows of the first load, as many as the panel lists at most. */
const PLACEHOLDER_ROWS = [
  "w-1/2",
  "w-2/5",
  "w-3/5",
  "w-5/12",
  "w-1/3",
] as const;

const DEFAULT_STATUS_DOT = "bg-muted-foreground/55";

/** Dot color of the statuses the dashboard ranks; every other status is muted. */
const STATUS_DOT_CLASSES: Readonly<Record<string, string>> = {
  in_progress: "bg-primary",
  review: "bg-info",
  todo: DEFAULT_STATUS_DOT,
};

function MyTasksPlaceholder(): React.ReactElement {
  const { t } = useTranslation();

  return (
    <ul aria-busy="true" aria-label={t("dashboard.myTasks.loading")}>
      {PLACEHOLDER_ROWS.map((width) => (
        <li
          key={width}
          className="flex h-15 animate-pulse items-center gap-3 motion-reduce:animate-none"
          aria-hidden="true"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className={cn("h-3.5 rounded-full bg-muted", width)} />
            <span className="h-2.5 w-1/4 rounded-full bg-muted" />
          </span>
          <span className="h-6 w-19 shrink-0 rounded-full bg-muted" />
        </li>
      ))}
    </ul>
  );
}

function MyTaskRow({
  task,
}: {
  readonly task: DashboardMyTask;
}): React.ReactElement {
  return (
    <li className="relative before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-border/60 first:before:hidden">
      <Link
        className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-3 outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        prefetch="intent"
        to={`/aufgaben/${encodeURIComponent(task.key)}`}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">
            {task.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground tabular-nums">
            {task.key} · {task.projectName}
          </span>
        </span>
        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-medium whitespace-nowrap text-foreground">
          <span
            className={cn(
              "size-2 rounded-full",
              STATUS_DOT_CLASSES[task.statusKey] ?? DEFAULT_STATUS_DOT,
            )}
            aria-hidden="true"
          />
          {task.statusName}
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
 * Renders the account's next open tickets, each as a link to the ticket.
 * @param props - Tickets in the order of the route loader, the state of the
 * block and what the empty and the failed state offer.
 * @returns The ticket list, its placeholder rows, or the empty or failed state.
 */
export function DashboardMyTasks({
  tasks,
  state,
  canCreateTickets,
  isRetrying,
  onRetry,
}: DashboardMyTasksProps): React.ReactElement {
  const { t } = useTranslation();

  if (state === "loading") {
    return <MyTasksPlaceholder />;
  }

  if (state === "failed") {
    return (
      <DashboardLoadFailure
        isRetrying={isRetrying}
        onRetry={onRetry}
        text={t("dashboard.myTasks.failed")}
      />
    );
  }

  if (tasks.length === 0) {
    return (
      <DashboardPanelMessage
        icon={<Inbox className="size-5" aria-hidden="true" />}
        text={t("dashboard.myTasks.empty")}
      >
        {canCreateTickets ? (
          <DashboardCreateTicketLink className="inline-flex h-9 select-none items-center gap-2 rounded-lg border border-control-border bg-surface px-3 text-sm font-semibold text-foreground outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring" />
        ) : null}
      </DashboardPanelMessage>
    );
  }

  return (
    <ul>
      {tasks.map((task) => (
        <MyTaskRow key={task.id} task={task} />
      ))}
    </ul>
  );
}
