import { authenticatedUserContext } from "@/app/lib/auth.server";
import { readLocalStateAudience } from "@/app/lib/local-state/local-state-audience.server";
import { getApplicationServices } from "@/app/lib/services.server";
import { logCaughtError } from "@/backend/logging/Logger";
import {
  BOARD_STATUS_OPEN,
  boardFilterQuery,
} from "@/definition/BoardPreferences";
import { PERMISSION } from "@/definition/Role";

import type { DashboardMyTask } from "@/app/components/dashboard/dashboard-my-tasks";
import type { DashboardProjectEntry } from "@/app/components/dashboard/dashboard-project-overview";
import type {
  DashboardActivity,
  DashboardReviewTicket,
  DashboardRunEntry,
  DashboardRunStatus,
} from "@/app/components/dashboard/dashboard-run-blocks";
import type { DashboardChip } from "@/app/components/dashboard/dashboard-status-chips";
import type { ApplicationServices } from "@/app/lib/services.server";
import type {
  ProjectWorkItemCounts,
  WorkItemsOverview,
} from "@/backend/database/repositories/TaskRepository";
import type {
  AgentPlanAttentionKind,
  AgentPlanDashboardRun,
} from "@/backend/service/agents/AgentPlanDashboardRuns";
import type { BoardFilterSelection } from "@/definition/BoardPreferences";
import type { Project } from "@/definition/Project";
import type { WorkItemDetail, WorkflowStatus } from "@/definition/Task";
import type { User } from "@/definition/User";
import type { DashboardLoaderData } from "./dashboard";
import type { Route } from "./+types/dashboard-server";

/** How many of the account's own open tickets the dashboard lists. */
const MY_TASK_LIMIT = 5;

/** How many of the most recently updated projects the dashboard lists. */
const PROJECT_LIMIT = 4;

/** How many of the account's own tickets in review "Needs you" lists. */
const REVIEW_TICKET_LIMIT = 5;

/** The status keys the overview counts for a chip of their own. */
const STATUS_CHIP_KEYS = {
  inProgress: "in_progress",
  review: "review",
} as const;

/** What the status pill says for each reason an ended run waits for its starter. */
const ATTENTION_STATUS: Readonly<
  Record<AgentPlanAttentionKind, DashboardRunStatus>
> = {
  blocked: "blocked",
  closeout_open: "closeoutOpen",
  failed: "failed",
  interrupted: "interrupted",
};

/** What a chip of the dashboard is built from. */
interface DashboardChipFacts {
  readonly overview: WorkItemsOverview;
  readonly statuses: readonly WorkflowStatus[];
  /** The number of visible projects, or `null` without the right to see projects. */
  readonly projectCount: number | null;
}

function startOfToday(now: number): number {
  const day = new Date(now);

  day.setHours(0, 0, 0, 0);

  return day.getTime();
}

function formatTimestamp(value: number): string {
  const date = new Date(value);
  const pad = (part: number): string => String(part).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Formats an instant as its UTC calendar date for due-date comparisons.
 *
 * @remarks
 * Due dates are stored without time zones while the dashboard compares them
 * against local midnights; the UTC date of that midnight reproduces the
 * previous `Date.parse` comparison semantics in every time zone.
 */
function formatUtcDate(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

function compareByUpdatedAtDesc(first: Project, second: Project): number {
  return second.updatedAt.localeCompare(first.updatedAt);
}

function toDashboardMyTask(item: WorkItemDetail): DashboardMyTask {
  return {
    id: item.id,
    key: item.key,
    projectName: item.projectName,
    statusKey: item.statusKey,
    statusName: item.statusName,
    title: item.title,
  };
}

function toDashboardReviewTicket(item: WorkItemDetail): DashboardReviewTicket {
  return {
    id: item.id,
    key: item.key,
    projectName: item.projectName,
    statusName: item.statusName,
    title: item.title,
  };
}

function toProjectOverviewEntry(
  project: Project,
  countsByProject: ReadonlyMap<string, ProjectWorkItemCounts>,
): DashboardProjectEntry {
  const counts = countsByProject.get(project.id) ?? { done: 0, total: 0 };

  return {
    done: counts.done,
    id: project.id,
    name: project.name,
    percentage:
      counts.total === 0
        ? Math.min(100, Math.max(0, Math.round(project.progress)))
        : Math.round((counts.done / counts.total) * 100),
    total: counts.total,
  };
}

/**
 * The address of the task list that shows exactly the tickets a counter counts.
 * @remarks
 * The counters count tickets of every type, so the type filter is lifted;
 * every other filter is written out with its default.
 */
function taskListAddress(selection: BoardFilterSelection): string {
  return `/aufgaben?${boardFilterQuery({ type: "all", ...selection })}`;
}

/**
 * The chip of one status, or none when its counter and the task list would
 * not mean the same tickets.
 * @remarks
 * The overview counts by status key while the task list filters by one status
 * id. Both agree only while exactly one status carries the key and that
 * status is not a done one.
 */
function statusChips(
  kind: keyof typeof STATUS_CHIP_KEYS,
  facts: DashboardChipFacts,
): DashboardChip[] {
  const matching = facts.statuses.filter(
    (candidate) => candidate.key === STATUS_CHIP_KEYS[kind],
  );
  const status = matching.length === 1 ? matching[0] : undefined;

  if (!status || status.isDone) {
    return [];
  }

  return [
    {
      count: facts.overview[kind],
      kind,
      to: taskListAddress({ status: status.id }),
    },
  ];
}

/** The chips of the dashboard, each with the list of exactly the entries it counts. */
function toDashboardChips(facts: DashboardChipFacts): DashboardChip[] {
  return [
    {
      count: facts.overview.open,
      kind: "open",
      to: taskListAddress({ status: BOARD_STATUS_OPEN }),
    },
    ...statusChips("inProgress", facts),
    ...statusChips("review", facts),
    ...(facts.projectCount === null
      ? []
      : [
          {
            count: facts.projectCount,
            kind: "projects" as const,
            to: "/projekte",
          },
        ]),
  ];
}

/**
 * The address of exactly one run.
 * @remarks
 * The plan page opens and controls a run of the account itself. A run of
 * somebody else is read in the run view, which every reader of the plan may open.
 */
function runAddress(run: AgentPlanDashboardRun): string {
  const runId = encodeURIComponent(run.runId);

  return run.isOwn
    ? `/agents/plans?planId=${encodeURIComponent(run.planId)}&runId=${runId}`
    : `/agents/runs?runId=${runId}`;
}

/** What the status pill of an unfinished run says; a wait for a workspace comes first. */
function activeRunStatus(run: AgentPlanDashboardRun): DashboardRunStatus {
  if (run.isWaitingForWorkspace) {
    return "waiting";
  }

  if (
    run.status === "pausing" ||
    run.status === "paused" ||
    run.status === "stopping"
  ) {
    return run.status;
  }

  return "running";
}

function toDashboardRunEntry(
  run: AgentPlanDashboardRun,
  status: DashboardRunStatus,
): DashboardRunEntry {
  return {
    planName: run.planName,
    progress: run.details,
    projectName: run.projectName,
    runId: run.runId,
    startedByName: run.isOwn ? null : run.startedByName,
    status,
    to: runAddress(run),
  };
}

/**
 * Reads the runs of the dashboard without letting their failure take the page down.
 * @remarks
 * The runs come from another part of Pages than tickets and projects. When
 * they cannot be read, the dashboard still answers and names the failed read,
 * so its blocks show a failure instead of an empty list.
 */
async function readDashboardRuns(
  services: ApplicationServices,
  user: User,
): Promise<Pick<DashboardActivity, "state" | "needsYou" | "running">> {
  try {
    const runs = await services.agentPlanDashboardRunService.read(user.id);

    return {
      needsYou: runs.needsAttention.map((run) =>
        toDashboardRunEntry(run, ATTENTION_STATUS[run.kind]),
      ),
      running: runs.running.map((run) =>
        toDashboardRunEntry(run, activeRunStatus(run)),
      ),
      state: "ready",
    };
  } catch (error: unknown) {
    logCaughtError("dashboard_runs", error, "error");

    return { needsYou: [], running: [], state: "failed" };
  }
}

/**
 * Counts the account's conversations with unread messages.
 * @remarks
 * The count only offers a link to the chat; when it cannot be read the link
 * is left out and the dashboard still answers.
 */
async function readUnreadChats(
  services: ApplicationServices,
  user: User,
): Promise<number> {
  try {
    return await services.conversationReader.unreadConversationCount(user);
  } catch (error: unknown) {
    logCaughtError("dashboard_unread_chats", error, "error");

    return 0;
  }
}

/**
 * Reads the account's own tickets that stand in review, most recently changed first.
 * @remarks
 * Own means assigned to the account or to one of its groups, each ticket once.
 * The status key is matched in every project's workflow, and a done status
 * never counts. The account is the assignee, not a reviewer, so the rows ask
 * it to follow its ticket, never to review it.
 */
async function readReviewTickets(
  services: ApplicationServices,
  user: User,
): Promise<DashboardReviewTicket[]> {
  const items = await services.taskService.findAll(user, {
    archived: "active",
    assignedToUserId: user.id,
    limit: REVIEW_TICKET_LIMIT,
    openOnly: true,
    orderBy: "updated_desc",
    statusKey: STATUS_CHIP_KEYS.review,
  });

  return items.map((item) => toDashboardReviewTicket(item));
}

/**
 * Returns the personalized greeting, the account's next tickets, its projects,
 * the runs and own tickets in review that wait for it, the runs that run now
 * and the counters of the dashboard; the endpoint `/dashboard-api/page`
 * answers with them.
 * @remarks
 * Every list and counter is read through the services with the account's
 * current visibility, so the answer holds nothing the account may not see.
 * @param context - Route context holding the authenticated user.
 * @returns Greeting data and every dashboard section.
 */
export async function loader({
  context,
}: Route.LoaderArgs): Promise<DashboardLoaderData> {
  const user = context.get(authenticatedUserContext);

  if (!user) {
    throw new Error("Authenticated middleware did not provide a user.");
  }

  const now = Date.now();
  const todayStart = startOfToday(now);
  const services = await getApplicationServices();
  const canViewProjects = await services.permissionService.allows(
    user,
    PERMISSION.PARTICIPATE_IN_PROJECTS,
  );
  const projects = await services.projectService.findAll(user);
  const projectIds = projects.map((project) => project.id);

  const overview = await services.taskService.countWorkItemsOverview(
    user,
    projectIds,
    {
      todayDate: formatUtcDate(todayStart),
      userId: user.id,
      weekAgoStart: formatTimestamp(now - 7 * 24 * 60 * 60 * 1000),
      yesterdayDate: formatUtcDate(todayStart - 86_400_000),
    },
  );
  const countsByProject = await services.taskService.countWorkItemsByProject(
    user,
    projectIds,
  );

  // Own tickets only: assigned to me or to one of my groups, each ticket once.
  // The order is applied before the limit, so the five rows are the next ones.
  const myTaskItems = await services.taskService.findAll(user, {
    archived: "active",
    assignedToUserId: user.id,
    limit: MY_TASK_LIMIT,
    openOnly: true,
    orderBy: "work_queue",
  });

  const projectOverview: DashboardProjectEntry[] = canViewProjects
    ? projects
        .slice()
        .sort(compareByUpdatedAtDesc)
        .slice(0, PROJECT_LIMIT)
        .map((project) => toProjectOverviewEntry(project, countsByProject))
    : [];
  const permissions = await services.taskService.actionPermissions(user);
  const [runs, reviewTickets, unreadChats] = await Promise.all([
    readDashboardRuns(services, user),
    readReviewTickets(services, user),
    readUnreadChats(services, user),
  ]);

  return {
    activity: { ...runs, reviewTickets, unreadChats },
    audience: await readLocalStateAudience(services, user),
    canCreateTickets: permissions.canWrite,
    canViewProjects,
    chips: toDashboardChips({
      overview,
      projectCount: canViewProjects ? projects.length : null,
      statuses: await services.taskService.findAllStatuses(user),
    }),
    displayName: user.displayName,
    hour: new Date().getHours(),
    myTasks: myTaskItems.map((item) => toDashboardMyTask(item)),
    projectOverview,
  };
}
