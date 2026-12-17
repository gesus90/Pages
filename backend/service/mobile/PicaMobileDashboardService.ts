import { logCaughtError } from "@/backend/logging/Logger";
import { AgentError } from "@/backend/error/AgentErrors";
import { ProjectAccessDeniedError } from "@/backend/error/ProjectErrors";
import { PERMISSION } from "@/definition/Role";

import { PicaMobileAvatars } from "./PicaMobileAvatars";
import { toDashboardRun, toPicaMobileRunStatus } from "./PicaMobileRunMapping";
import { readCurrentSessionUser } from "./PicaMobileSessionUser";
import { toIsoTime, truncatePlanText } from "./plans/PicaMobilePlanRows";

import type { AuthService } from "@/backend/auth/AuthService";
import type { PermissionService } from "@/backend/auth/PermissionService";
import type { ProjectWorkItemCounts } from "@/backend/database/repositories/TaskRepository";
import type { ProjectService } from "@/backend/service/ProjectService";
import type { TaskService } from "@/backend/service/TaskService";
import type { AgentPlanActiveRunService } from "@/backend/service/agents/AgentPlanActiveRuns";
import type {
  AgentPlanDashboardRun,
  AgentPlanDashboardRunDetails,
  AgentPlanDashboardRunService,
} from "@/backend/service/agents/AgentPlanDashboardRuns";
import type {
  PicaMobileAvatarReference,
  PicaMobileDashboardProject,
  PicaMobileDashboardReviewTicket,
  PicaMobileDashboardSection,
  PicaMobileDashboardTask,
  PicaMobileDashboardTeamRun,
  PicaMobileProjectProgress,
  PicaMobileProjectStatusCount,
} from "@/definition/PicaMobileDashboard";
import type { Project } from "@/definition/Project";
import type { WorkItemDetail, WorkflowStatus } from "@/definition/Task";
import type { User } from "@/definition/User";
import type {
  PicaMobileAvatarOutcome,
  PicaMobileDashboardOutcome,
  PicaMobileDashboardProvider,
  PicaMobileSessionIdentity,
} from "./PicaMobileDashboardProvider";
import type { PicaMobileAvatarSource } from "./PicaMobileAvatars";

/** The Pages services the dashboard reads from. */
export interface PicaMobileDashboardServices {
  readonly authService: Pick<AuthService, "getAuthenticatedUser">;
  readonly agentPlanActiveRunService: Pick<AgentPlanActiveRunService, "list">;
  readonly agentPlanDashboardRunService: Pick<
    AgentPlanDashboardRunService,
    "read"
  >;
  readonly permissionService: Pick<PermissionService, "allows">;
  readonly projectService: Pick<ProjectService, "findAll" | "findAssigned">;
  readonly taskService: Pick<
    TaskService,
    | "countWorkItemsByProject"
    | "countWorkItemsByProjectAndStatus"
    | "findAll"
    | "findAllStatuses"
  >;
  readonly userService: PicaMobileAvatarSource;
}

const COMPONENT = "PicaMobileDashboardService";

/** The most projects the dashboard lists, the most recently changed first. */
const PROJECT_LIMIT = 100;

/** The most items of a list of tickets or team runs the dashboard names. */
const ITEM_LIMIT = 5;

/** The status key of a ticket somebody works on now. */
const STATUS_KEY_IN_PROGRESS = "in_progress";

/** The status key of a ticket that waits for its review. */
const STATUS_KEY_REVIEW = "review";

function isAccessRefusal(error: unknown): boolean {
  return (
    error instanceof ProjectAccessDeniedError ||
    (error instanceof AgentError && error.code === "plan_access_denied")
  );
}

/** Turns one read into a section: its items, a refusal, or an honest failure. */
async function readSection<Item>(
  read: () => Promise<readonly Item[]>,
): Promise<PicaMobileDashboardSection<Item>> {
  try {
    return { status: "ready", items: await read() };
  } catch (error: unknown) {
    if (isAccessRefusal(error)) {
      return { status: "forbidden" };
    }

    logCaughtError(COMPONENT, error);

    return { status: "error" };
  }
}

/** What the projects of the dashboard are counted and ordered from. */
interface ProjectFacts {
  readonly assignedIds: ReadonlySet<string>;
  readonly counts: ReadonlyMap<string, ProjectWorkItemCounts>;
  readonly statusCounts: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Every status visible to the account in board order. */
  readonly board: readonly WorkflowStatus[];
}

function compareByUpdatedAtDesc(first: Project, second: Project): number {
  return second.updatedAt.localeCompare(first.updatedAt);
}

/** The tickets of the project the way the web dashboard counts them; `null` without a ticket. */
function toProgress(
  counts: ProjectWorkItemCounts | undefined,
): PicaMobileProjectProgress | null {
  if (counts === undefined || counts.total === 0) {
    return null;
  }

  return {
    percent: Math.round((counts.done / counts.total) * 100),
    completed: counts.done,
    total: counts.total,
  };
}

/** The statuses of the board of one project with the tickets in each. */
function toStatusCounts(
  projectId: string,
  facts: ProjectFacts,
): PicaMobileProjectStatusCount[] {
  const counts = facts.statusCounts.get(projectId);

  return facts.board
    .filter(
      (status) => status.projectId === null || status.projectId === projectId,
    )
    .map((status) => ({
      key: status.key,
      name: status.name,
      count: counts?.get(status.id) ?? 0,
    }));
}

function toDashboardProject(
  project: Project,
  facts: ProjectFacts,
): PicaMobileDashboardProject {
  return {
    id: project.id,
    name: project.name,
    icon: null,
    assigned: facts.assignedIds.has(project.id),
    progress: toProgress(facts.counts.get(project.id)),
    statuses: toStatusCounts(project.id, facts),
  };
}

/**
 * Reads the projects the account may see with the numbers of their tickets.
 * @remarks
 * The projects, their ticket counts and the right to take part in projects
 * are the ones of the web dashboard. A project the account is not a member
 * of is listed as not assigned.
 * @throws {ProjectAccessDeniedError} When the account may not take part in projects.
 */
async function readProjects(
  services: PicaMobileDashboardServices,
  user: User,
): Promise<PicaMobileDashboardProject[]> {
  const { permissionService, projectService, taskService } = services;

  const mayParticipate = await permissionService.allows(
    user,
    PERMISSION.PARTICIPATE_IN_PROJECTS,
  );

  if (!mayParticipate) {
    throw new ProjectAccessDeniedError();
  }

  const [visible, assigned] = await Promise.all([
    projectService.findAll(user),
    projectService.findAssigned(user),
  ]);
  const listed = visible
    .toSorted(compareByUpdatedAtDesc)
    .slice(0, PROJECT_LIMIT);
  const projectIds = listed.map((project) => project.id);
  const [counts, statusCounts, statuses] = await Promise.all([
    taskService.countWorkItemsByProject(user, projectIds),
    taskService.countWorkItemsByProjectAndStatus(user, projectIds),
    taskService.findAllStatuses(user),
  ]);
  const facts: ProjectFacts = {
    assignedIds: new Set(assigned.map((entry) => entry.project.id)),
    counts,
    statusCounts,
    board: statuses.toSorted(
      (first, second) => first.position - second.position,
    ),
  };

  return listed.map((project) => toDashboardProject(project, facts));
}

/** The state of an unfinished run; `undefined` for a state a run in the list never has. */
function toTeamRunStatus(
  run: AgentPlanDashboardRun,
): PicaMobileDashboardTeamRun["status"] | undefined {
  const status = toPicaMobileRunStatus(run.status);

  return status === "running" ||
    status === "pausing" ||
    status === "paused" ||
    status === "stopping"
    ? status
    : undefined;
}

/** Step and progress of a run whose content the account may read in full. */
function toTeamRunProgress(
  details: AgentPlanDashboardRunDetails | null,
): Pick<PicaMobileDashboardTeamRun, "step" | "done" | "total"> {
  if (details === null) {
    return {};
  }

  return {
    ...(details.stepName === null
      ? {}
      : { step: truncatePlanText(details.stepName) }),
    done: details.completedSteps,
    total: details.totalSteps,
  };
}

function toTeamRun(run: AgentPlanDashboardRun): PicaMobileDashboardTeamRun[] {
  const status = toTeamRunStatus(run);

  if (status === undefined) {
    return [];
  }

  return [
    {
      id: run.runId,
      planId: run.planId,
      planName: truncatePlanText(run.planName),
      projectId: run.projectId,
      projectName: truncatePlanText(run.projectName),
      status,
      startedAt: toIsoTime(run.startedAt) ?? run.startedAt,
      isOwn: run.isOwn,
      startedByName: truncatePlanText(run.startedByName),
      waitingForWorkspace: run.isWaitingForWorkspace,
      // The run view opens only a run whose whole content the account may read.
      canOpen: run.details !== null,
      ...toTeamRunProgress(run.details),
    },
  ];
}

/** The project of a ticket as a name; the name is a display text only. */
function toProjectName(item: WorkItemDetail): { project?: string } {
  return item.projectName === ""
    ? {}
    : { project: truncatePlanText(item.projectName) };
}

function toReviewTicket(item: WorkItemDetail): PicaMobileDashboardReviewTicket {
  return {
    id: item.id,
    key: item.key,
    title: truncatePlanText(item.title),
    ...toProjectName(item),
  };
}

function toTask(item: WorkItemDetail): PicaMobileDashboardTask {
  return {
    id: item.id,
    key: item.key,
    title: truncatePlanText(item.title),
    status: truncatePlanText(item.statusName),
    ...(item.statusKey === STATUS_KEY_IN_PROGRESS
      ? { inProgress: true as const }
      : {}),
    ...toProjectName(item),
  };
}

/** The unfinished runs of the plans the account may read, as the web dashboard lists them. */
async function readTeamRuns(
  services: PicaMobileDashboardServices,
  user: User,
): Promise<PicaMobileDashboardTeamRun[]> {
  const { running } = await services.agentPlanDashboardRunService.read(user.id);

  return running.flatMap(toTeamRun).slice(0, ITEM_LIMIT);
}

/** The own tickets in review, the most recently changed first. */
async function readReviewTickets(
  services: PicaMobileDashboardServices,
  user: User,
): Promise<PicaMobileDashboardReviewTicket[]> {
  const items = await services.taskService.findAll(user, {
    archived: "active",
    assignedToUserId: user.id,
    limit: ITEM_LIMIT,
    openOnly: true,
    orderBy: "updated_desc",
    statusKey: STATUS_KEY_REVIEW,
  });

  return items.map(toReviewTicket);
}

/** The own open tickets in the order of the web dashboard, the next one first. */
async function readTasks(
  services: PicaMobileDashboardServices,
  user: User,
): Promise<PicaMobileDashboardTask[]> {
  const items = await services.taskService.findAll(user, {
    archived: "active",
    assignedToUserId: user.id,
    limit: ITEM_LIMIT,
    openOnly: true,
    orderBy: "work_queue",
  });

  return items.map(toTask);
}

/**
 * Answers the dashboard messages of Pica Mobile from the live Pages data.
 * @remarks
 * Every answer starts from the account the session belongs to right now and
 * reads runs, projects, tickets and the avatar through the services that apply
 * the account's current rights. A section that cannot be read is `error` and one
 * the account may not read `forbidden`; neither stops the other sections, and
 * an avatar that is missing or unusable only leaves `avatar` empty.
 */
export class PagesPicaMobileDashboard implements PicaMobileDashboardProvider {
  private readonly resolveServices: () => Promise<PicaMobileDashboardServices>;
  private readonly avatars = new PicaMobileAvatars();

  /**
   * Creates the provider.
   * @param resolveServices - Resolves the Pages services when a request needs
   * them, so the listener works before the database does.
   */
  public constructor(
    resolveServices: () => Promise<PicaMobileDashboardServices>,
  ) {
    this.resolveServices = resolveServices;
  }

  /** Reads profile, own active runs, projects, team runs and tickets of the account. */
  public async readDashboard(
    session: PicaMobileSessionIdentity,
  ): Promise<PicaMobileDashboardOutcome> {
    const services = await this.resolveServices();
    const user = await this.currentUser(services, session);

    if (user === null) {
      return { kind: "sessionEnded" };
    }

    const [avatar, runs, projects, teamRuns, reviewTickets, tasks] =
      await Promise.all([
        this.readAvatarReference(services, user),
        readSection(async () =>
          (await services.agentPlanActiveRunService.list(user.id)).map(
            toDashboardRun,
          ),
        ),
        readSection(() => readProjects(services, user)),
        readSection(() => readTeamRuns(services, user)),
        readSection(() => readReviewTickets(services, user)),
        readSection(() => readTasks(services, user)),
      ]);

    return {
      kind: "ready",
      dashboard: {
        profile: {
          accountId: user.id,
          displayName: user.displayName,
          avatar,
        },
        runs,
        projects,
        teamRuns,
        reviewTickets,
        tasks,
      },
    };
  }

  /** Reads the current avatar of the account when it still has the given version. */
  public async readAvatar(
    session: PicaMobileSessionIdentity,
    version: string,
  ): Promise<PicaMobileAvatarOutcome> {
    const services = await this.resolveServices();
    const user = await this.currentUser(services, session);

    if (user === null) {
      return { kind: "sessionEnded" };
    }

    const avatar = await this.avatars.current(services.userService, user);

    if (avatar === null || avatar.version !== version) {
      return { kind: "notFound" };
    }

    return {
      kind: "ready",
      avatar: {
        version: avatar.version,
        mimeType: avatar.mimeType,
        data: avatar.data.toString("base64"),
      },
    };
  }

  /** The account of the session as it is now; `null` when the session or the account no longer holds. */
  private async currentUser(
    services: PicaMobileDashboardServices,
    session: PicaMobileSessionIdentity,
  ): Promise<User | null> {
    return readCurrentSessionUser(services.authService, session);
  }

  private async readAvatarReference(
    services: PicaMobileDashboardServices,
    user: User,
  ): Promise<PicaMobileAvatarReference | null> {
    try {
      const avatar = await this.avatars.current(services.userService, user);

      return avatar === null
        ? null
        : { version: avatar.version, mimeType: avatar.mimeType };
    } catch (error: unknown) {
      // The avatar is decoration; the rest of the dashboard must not depend on it.
      logCaughtError(COMPONENT, error);

      return null;
    }
  }
}
