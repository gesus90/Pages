import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { DashboardFolderIcon } from "@/app/components/dashboard/dashboard-icons";
import {
  DashboardLoadFailure,
  DashboardPanelMessage,
} from "@/app/components/dashboard/dashboard-panel-states";
import { cn } from "@/app/lib/cn";

import type { DashboardBlockState } from "@/app/components/dashboard/dashboard-panel-states";

/** A single project row shown in the projects panel. */
export interface DashboardProjectEntry {
  /** Identifier of the project; the row opens the project by it. */
  readonly id: string;
  readonly name: string;
  readonly done: number;
  readonly total: number;
  readonly percentage: number;
}

interface DashboardProjectOverviewProps {
  readonly projects: readonly DashboardProjectEntry[];
  readonly state: DashboardBlockState;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
}

/** Placeholder rows of the first load, as many as the panel lists at most. */
const PLACEHOLDER_ROWS = ["w-2/5", "w-1/2", "w-1/3", "w-5/12"] as const;

function ProjectsPlaceholder(): React.ReactElement {
  const { t } = useTranslation();

  return (
    <ul aria-busy="true" aria-label={t("dashboard.projects.loading")}>
      {PLACEHOLDER_ROWS.map((width) => (
        <li
          key={width}
          className="flex h-16 animate-pulse items-center gap-3 motion-reduce:animate-none"
          aria-hidden="true"
        >
          <span className="size-10 shrink-0 rounded-xl bg-muted" />
          <span className="flex min-w-0 flex-1 flex-col gap-2.5">
            <span className={cn("h-3.5 rounded-full bg-muted", width)} />
            <span className="h-1.5 rounded-full bg-muted" />
          </span>
        </li>
      ))}
    </ul>
  );
}

function ProjectRow({
  project,
}: {
  readonly project: DashboardProjectEntry;
}): React.ReactElement {
  const { t } = useTranslation();

  return (
    <li className="relative before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-border/60 first:before:hidden">
      <Link
        className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-3 outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        prefetch="intent"
        to={`/projekte/${encodeURIComponent(project.id)}`}
      >
        <span className="inline-flex size-10 shrink-0 select-none items-center justify-center rounded-xl bg-muted text-muted-foreground">
          <DashboardFolderIcon className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="truncate text-sm font-medium text-foreground">
              {project.name}
            </span>
            <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {t("dashboard.projects.taskCount", {
                done: project.done,
                total: project.total,
              })}
            </span>
          </span>
          <span
            className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-muted"
            aria-hidden="true"
          >
            <span
              className="block h-full rounded-full bg-primary"
              style={{ width: `${project.percentage}%` }}
            />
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
 * Renders the most recently updated projects, each as a link to the project.
 * @param props - Projects in the order of the route loader and the state of
 * the block.
 * @returns The project list, its placeholder rows, or the empty or failed state.
 */
export function DashboardProjectOverview({
  projects,
  state,
  isRetrying,
  onRetry,
}: DashboardProjectOverviewProps): React.ReactElement {
  const { t } = useTranslation();

  if (state === "loading") {
    return <ProjectsPlaceholder />;
  }

  if (state === "failed") {
    return (
      <DashboardLoadFailure
        isRetrying={isRetrying}
        onRetry={onRetry}
        text={t("dashboard.projects.failed")}
      />
    );
  }

  if (projects.length === 0) {
    return (
      <DashboardPanelMessage
        icon={<DashboardFolderIcon className="size-5" />}
        text={t("dashboard.projects.empty")}
      />
    );
  }

  return (
    <ul>
      {projects.map((project) => (
        <ProjectRow key={project.id} project={project} />
      ))}
    </ul>
  );
}
