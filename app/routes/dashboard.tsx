import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  useLoaderData,
  useRevalidator,
  useRouteLoaderData,
} from "react-router";

import { DashboardHeader } from "@/app/components/dashboard/dashboard-header";
import { DashboardMyTasks } from "@/app/components/dashboard/dashboard-my-tasks";
import { DashboardPanel } from "@/app/components/dashboard/dashboard-panel";
import { DashboardOutdatedMark } from "@/app/components/dashboard/dashboard-panel-states";
import { DashboardProjectOverview } from "@/app/components/dashboard/dashboard-project-overview";
import {
  DashboardNeedsYou,
  DashboardRunningPlans,
  DashboardRunsFailure,
  isDashboardActivity,
  NO_DASHBOARD_ACTIVITY,
} from "@/app/components/dashboard/dashboard-run-blocks";
import { DashboardScrollArea } from "@/app/components/dashboard/dashboard-scroll-area";
import { DashboardStatusChips } from "@/app/components/dashboard/dashboard-status-chips";
import { useLocalStateRoute } from "@/app/components/common/use-local-state-route";
import {
  isConfirmedLocalStateAudience,
  isLocalStateAudience,
} from "@/app/lib/local-state/local-state-audience";
import {
  loadLocalFirstWithGaps,
  localStateRoute,
} from "@/app/lib/local-state/local-state-loader";
import { readRouteData } from "@/app/lib/local-state/route-data";
import {
  BOARD_STATUS_OPEN,
  boardFilterQuery,
} from "@/definition/BoardPreferences";

import type { DashboardMyTask } from "@/app/components/dashboard/dashboard-my-tasks";
import type { DashboardBlockState } from "@/app/components/dashboard/dashboard-panel-states";
import type { DashboardProjectEntry } from "@/app/components/dashboard/dashboard-project-overview";
import type { DashboardActivity } from "@/app/components/dashboard/dashboard-run-blocks";
import type { DashboardChip } from "@/app/components/dashboard/dashboard-status-chips";
import type { LocalStateRouteKind } from "@/app/components/common/use-local-state-route";
import type { LocalStateAudience } from "@/app/lib/local-state/local-state-audience";
import type { WithLocalState } from "@/app/lib/local-state/local-state-loader";
import type { clientLoader as shellLoader } from "./authenticated";
import type { Route } from "./+types/dashboard";

/** Why the dashboard shows no answer of the server: the first load, or a failed one. */
type DashboardGap = Exclude<DashboardBlockState, "ready">;

/** The dashboard as its endpoint answers it. */
export interface DashboardLoaderData {
  readonly displayName: string;
  readonly hour: number;
  /** Whether the account may create tickets; without the right the action is left out. */
  readonly canCreateTickets: boolean;
  /** Whether the account may see projects; without the right their block is left out. */
  readonly canViewProjects: boolean;
  readonly chips: readonly DashboardChip[];
  readonly myTasks: readonly DashboardMyTask[];
  readonly projectOverview: readonly DashboardProjectEntry[];
  /** The runs that wait for the account or run now, its tickets in review and its unread conversations. */
  readonly activity: DashboardActivity;
  readonly audience: LocalStateAudience;
  /** Set in the browser only, while the dashboard has no answer of the server to show. */
  readonly gap?: DashboardGap;
}

/** What one panel of the dashboard needs besides its rows. */
interface DashboardBlockProps {
  readonly state: DashboardBlockState;
  /** Whether the rows are a kept answer that could not be read again. */
  readonly isOutdated: boolean;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
  readonly className: string;
}

interface DashboardTasksPanelProps extends DashboardBlockProps {
  readonly tasks: readonly DashboardMyTask[];
  readonly canCreateTickets: boolean;
}

interface DashboardProjectsPanelProps extends DashboardBlockProps {
  readonly projects: readonly DashboardProjectEntry[];
}

interface DashboardActivityBlocksProps {
  readonly activity: DashboardActivity;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
}

/** How often the dashboard reads again while it shows runs, in milliseconds. */
const RUN_REFRESH_MILLISECONDS = 30_000;

/** The task list with the account's own open tickets of every type. */
const MY_OPEN_TASKS_ADDRESS = `/aufgaben?${boardFilterQuery({
  scope: "mine",
  status: BOARD_STATUS_OPEN,
  type: "all",
})}`;

function hasDashboardRights(value: object): boolean {
  return (
    "canCreateTickets" in value &&
    typeof value.canCreateTickets === "boolean" &&
    "canViewProjects" in value &&
    typeof value.canViewProjects === "boolean"
  );
}

function hasDashboardLists(value: object): boolean {
  return (
    "chips" in value &&
    Array.isArray(value.chips) &&
    "myTasks" in value &&
    Array.isArray(value.myTasks) &&
    "projectOverview" in value &&
    Array.isArray(value.projectOverview)
  );
}

/** Whether a value has the shape of {@link DashboardLoaderData}. */
function isDashboardLoaderData(value: unknown): value is DashboardLoaderData {
  return (
    typeof value === "object" &&
    value !== null &&
    "displayName" in value &&
    typeof value.displayName === "string" &&
    "hour" in value &&
    typeof value.hour === "number" &&
    hasDashboardRights(value) &&
    hasDashboardLists(value) &&
    "activity" in value &&
    isDashboardActivity(value.activity) &&
    "audience" in value &&
    isLocalStateAudience(value.audience)
  );
}

/**
 * The dashboard, kept per account and rights.
 * @remarks
 * A kept answer is shown only while the server itself confirmed the account's
 * rights for this document. While the current visibility is unknown, the
 * dashboard shows no kept entry.
 */
const DASHBOARD_STATE: LocalStateRouteKind<DashboardLoaderData> = {
  schemaVersion: 4,
  isPayload: isDashboardLoaderData,
  isCurrent: (page) => isConfirmedLocalStateAudience(page.audience),
  ownerOf: (page) => page.audience.userId,
  isRefused: () => false,
};

/** What the dashboard shows while it has no answer of the server: no entry and no right. */
function dashboardGap(gap: DashboardGap): DashboardLoaderData {
  return {
    activity: NO_DASHBOARD_ACTIVITY,
    audience: { authorizationVersion: "", userId: "" },
    canCreateTickets: false,
    canViewProjects: false,
    chips: [],
    displayName: "",
    gap,
    hour: new Date().getHours(),
    myTasks: [],
    projectOverview: [],
  };
}

/**
 * Opens the dashboard from the account's kept answer at once and asks the endpoint behind it.
 * @remarks
 * The endpoint runs the server loader with its permission checks. Without a
 * kept answer the dashboard opens with its placeholder rows, and a failed
 * reading shows the failed state of its blocks instead of an error page.
 */
export async function clientLoader({
  request,
}: Route.ClientLoaderArgs): Promise<WithLocalState<DashboardLoaderData>> {
  const url = new URL(request.url);
  return loadLocalFirstWithGaps(
    localStateRoute(url),
    DASHBOARD_STATE,
    () =>
      readRouteData({
        endpoint: "/dashboard-api/page",
        signal: request.signal,
        isPayload: isDashboardLoaderData,
      }),
    { failed: dashboardGap("failed"), loading: dashboardGap("loading") },
  );
}

function DashboardTasksPanel({
  tasks,
  canCreateTickets,
  state,
  isOutdated,
  isRetrying,
  onRetry,
  className,
}: DashboardTasksPanelProps): React.ReactElement {
  const { t } = useTranslation();
  const hasRows = state === "ready" && tasks.length > 0;

  return (
    <DashboardPanel
      className={className}
      linkLabel={hasRows ? t("dashboard.myTasks.showAll") : undefined}
      linkTo={MY_OPEN_TASKS_ADDRESS}
      notice={isOutdated ? <DashboardOutdatedMark /> : undefined}
      title={t("dashboard.myTasks.title")}
      titleId="dashboard-my-tasks"
    >
      <DashboardMyTasks
        canCreateTickets={canCreateTickets}
        isRetrying={isRetrying}
        onRetry={onRetry}
        state={state}
        tasks={tasks}
      />
    </DashboardPanel>
  );
}

function DashboardProjectsPanel({
  projects,
  state,
  isOutdated,
  isRetrying,
  onRetry,
  className,
}: DashboardProjectsPanelProps): React.ReactElement {
  const { t } = useTranslation();
  const hasRows = state === "ready" && projects.length > 0;

  return (
    <DashboardPanel
      className={className}
      linkLabel={hasRows ? t("dashboard.projects.allProjects") : undefined}
      linkTo="/projekte"
      notice={isOutdated ? <DashboardOutdatedMark /> : undefined}
      title={t("dashboard.projects.title")}
      titleId="dashboard-projects"
      titleNote={t("dashboard.projects.recentlyUpdated")}
    >
      <DashboardProjectOverview
        isRetrying={isRetrying}
        onRetry={onRetry}
        projects={projects}
        state={state}
      />
    </DashboardPanel>
  );
}

/**
 * Reads the dashboard again at a slow pace while it shows runs.
 * @remarks
 * A run changes its status and its step without a live notice, so the rows
 * would otherwise stay as they were when the page opened. A hidden tab asks
 * nothing.
 */
function useRunRefresh(isWanted: boolean): void {
  const { revalidate } = useRevalidator();

  useEffect(() => {
    if (!isWanted) {
      return undefined;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void revalidate();
      }
    }, RUN_REFRESH_MILLISECONDS);

    return () => window.clearInterval(timer);
  }, [isWanted, revalidate]);
}

/**
 * Renders what waits for the account and what runs now, above the counters.
 * @remarks
 * A block without an entry is left out, and both together leave no gap. On a
 * wide screen the two blocks stand side by side; alone, a block takes the
 * full width. Runs that could not be read show one notice instead.
 */
function DashboardActivityBlocks({
  activity,
  isRetrying,
  onRetry,
}: DashboardActivityBlocksProps): React.ReactElement | null {
  const hasNeedsYou =
    activity.needsYou.length > 0 ||
    activity.reviewTickets.length > 0 ||
    activity.unreadChats > 0;
  const hasRunning = activity.running.length > 0;
  const isFailed = activity.state === "failed";

  if (!hasNeedsYou && !hasRunning && !isFailed) {
    return null;
  }

  const isPair = hasNeedsYou && hasRunning;

  return (
    <div className="grid grid-cols-12 items-start gap-5">
      <DashboardNeedsYou
        className={isPair ? "col-span-12 xl:col-span-7" : "col-span-12"}
        reviewTickets={activity.reviewTickets}
        runs={activity.needsYou}
        unreadChats={activity.unreadChats}
      />
      <DashboardRunningPlans
        className={isPair ? "col-span-12 xl:col-span-5" : "col-span-12"}
        runs={activity.running}
      />
      {isFailed ? (
        <div className="col-span-12">
          <DashboardRunsFailure isRetrying={isRetrying} onRetry={onRetry} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Renders the dashboard: greeting and quick actions, what waits for the
 * account and what runs now, the counters, the account's next tickets and the
 * most recently updated projects.
 * @remarks
 * While the dashboard has no answer of the server, the greeting and the right
 * to see projects come from the workspace frame, so the page keeps its layout
 * while the blocks show their placeholder rows or their failed state. Runs and
 * unread conversations are shown from an answer of the server only, never
 * from a kept one: the right to a plan is granted plan by plan and a run
 * changes fast, so a kept row could name a run the account no longer sees.
 * The account's tickets in review are part of the same block and follow the
 * same rule.
 */
export default function DashboardRoute(): React.ReactElement {
  const page = useLocalStateRoute(
    useLoaderData<typeof clientLoader>(),
    DASHBOARD_STATE,
  );
  const shell = useRouteLoaderData<typeof shellLoader>("routes/authenticated");
  const revalidator = useRevalidator();
  const hasAnswer = page.gap === undefined;
  const hasProjects = hasAnswer
    ? page.canViewProjects
    : shell?.canViewProjects === true;
  const state: DashboardBlockState = page.gap ?? "ready";
  const activity =
    page.localState === undefined ? page.activity : NO_DASHBOARD_ACTIVITY;

  useRunRefresh(activity.needsYou.length > 0 || activity.running.length > 0);

  function handleRetry(): void {
    void revalidator.revalidate();
  }

  const block = {
    isOutdated: hasAnswer && page.localState?.state === "offline",
    isRetrying: revalidator.state === "loading",
    onRetry: handleRetry,
    state,
  };

  return (
    <section className="flex h-[calc(100dvh-8.5rem)] min-h-0 flex-col overflow-hidden">
      <DashboardScrollArea>
        <DashboardHeader
          canCreateTickets={page.canCreateTickets}
          displayName={
            hasAnswer ? page.displayName : (shell?.user.displayName ?? "")
          }
          hour={page.hour}
        />
        <DashboardActivityBlocks
          activity={activity}
          isRetrying={block.isRetrying}
          onRetry={handleRetry}
        />
        <DashboardStatusChips chips={page.chips} />
        <div className="grid grid-cols-12 items-start gap-5">
          <DashboardTasksPanel
            {...block}
            canCreateTickets={page.canCreateTickets}
            className={
              hasProjects ? "col-span-12 xl:col-span-7" : "col-span-12"
            }
            tasks={page.myTasks}
          />
          {hasProjects ? (
            <DashboardProjectsPanel
              {...block}
              className="col-span-12 xl:col-span-5"
              projects={page.projectOverview}
            />
          ) : null}
        </div>
      </DashboardScrollArea>
    </section>
  );
}
