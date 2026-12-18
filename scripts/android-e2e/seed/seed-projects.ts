import { ProjectRepository } from "../../../backend/database/repositories/ProjectRepository";
import { TaskRepository } from "../../../backend/database/repositories/TaskRepository";
import { GITHUB_SYNC_INTERVAL } from "../../../definition/Project";
import { WORK_ITEM_TYPE } from "../../../definition/Task";

import {
  E2E_ACCOUNTS,
  E2E_DEPARTMENTS,
  E2E_PROJECTS,
  E2E_TICKETS,
} from "./e2e-fixtures";

import type { E2eAccountKey } from "./e2e-fixtures";
import type { SeedContext, SeedCounts } from "./seed-support";

type ProjectKey = keyof typeof E2E_PROJECTS;

const REPOSITORY_NAME = "e2e-example/platform";
const REPOSITORY_URL = `https://github.com/${REPOSITORY_NAME}`;

/** Who belongs to which project, and in which departments the project lives. */
const MEMBERSHIPS: Readonly<
  Record<
    ProjectKey,
    {
      readonly members: readonly {
        readonly account: E2eAccountKey;
        readonly role: "manager" | "member" | "viewer";
      }[];
      readonly departmentIds: readonly string[];
    }
  >
> = {
  platform: {
    members: [
      { account: "admin", role: "manager" },
      { account: "user", role: "member" },
    ],
    departmentIds: [E2E_DEPARTMENTS.development.id],
  },
  sales: {
    members: [
      { account: "admin", role: "manager" },
      { account: "reader", role: "viewer" },
    ],
    departmentIds: [E2E_DEPARTMENTS.sales.id],
  },
  internal: {
    members: [{ account: "admin", role: "manager" }],
    departmentIds: [E2E_DEPARTMENTS.administration.id],
  },
};

function projectKeys(): readonly ProjectKey[] {
  return ["platform", "sales", "internal"];
}

async function seedProject(
  context: SeedContext,
  projects: ProjectRepository,
  key: ProjectKey,
): Promise<void> {
  const project = E2E_PROJECTS[key];
  const placement = MEMBERSHIPS[key];
  await projects.insert({
    id: project.id,
    name: project.name,
    description: project.description,
    ownerId: E2E_ACCOUNTS.admin.id,
    placeholderColor: project.color,
    status: project.status,
    departmentIds: placement.departmentIds,
  });
  for (const member of placement.members)
    await projects.addMember(
      project.id,
      E2E_ACCOUNTS[member.account].id,
      member.role,
      context.clock.afterDays(-20),
    );
}

async function seedTickets(
  context: SeedContext,
  tasks: TaskRepository,
): Promise<number> {
  const numbers = new Map<ProjectKey, number>();
  for (const key of projectKeys()) {
    const count = E2E_TICKETS.filter((ticket) => ticket.project === key).length;
    await tasks.findOrCreateProjectKey(
      E2E_PROJECTS[key].id,
      E2E_PROJECTS[key].key,
    );
    numbers.set(key, await tasks.reserveNumbers(E2E_PROJECTS[key].id, count));
  }
  for (const [index, ticket] of E2E_TICKETS.entries()) {
    const first = numbers.get(ticket.project) ?? 1;
    const sameProjectBefore = E2E_TICKETS.slice(0, index).filter(
      (other) => other.project === ticket.project,
    ).length;
    const number = first + sameProjectBefore;
    await tasks.insert({
      id: ticket.id,
      projectId: E2E_PROJECTS[ticket.project].id,
      departmentIds: [],
      key: `${E2E_PROJECTS[ticket.project].key}-${String(number)}`,
      number,
      type: WORK_ITEM_TYPE.TASK,
      parentId: null,
      title: ticket.title,
      description: ticket.description,
      statusId: ticket.statusId,
      priority: ticket.priority,
      assigneeId:
        ticket.assignee === null ? null : E2E_ACCOUNTS[ticket.assignee].id,
      assigneeGroupId: null,
      createdBy: E2E_ACCOUNTS.admin.id,
      milestoneId: null,
      dueAt:
        ticket.dueInDays === null
          ? null
          : context.clock.afterDays(ticket.dueInDays),
      startAt: null,
      sortOrder: index,
    });
  }
  return E2E_TICKETS.length;
}

/**
 * Links the project of the plans to a repository that does not exist.
 * @remarks
 * Pages offers a workspace, and so runs a plan in it, only for a project with
 * a repository address. The link holds no token and synchronizes only by hand,
 * so no request ever goes to GitHub.
 */
async function seedRepositoryLink(projects: ProjectRepository): Promise<void> {
  await projects.upsertIntegration(E2E_PROJECTS.platform.id, {
    repoUrl: REPOSITORY_URL,
    tokenHash: null,
    tokenEncrypted: null,
    syncIssues: false,
    syncStatus: false,
    syncComments: false,
    syncPullRequests: false,
    syncCommits: false,
    syncDirection: "pull",
    syncIntervalMinutes: GITHUB_SYNC_INTERVAL.MANUAL,
    isConnected: false,
    repoName: REPOSITORY_NAME,
    lastSyncAt: null,
  });
}

/**
 * Writes the three projects with their members and the fixed tickets.
 * @param context - The database and the fixed clock.
 * @returns What was written.
 */
export async function seedProjects(context: SeedContext): Promise<SeedCounts> {
  const projects = new ProjectRepository(context.database);
  for (const key of projectKeys()) await seedProject(context, projects, key);
  await seedRepositoryLink(projects);
  const tickets = await seedTickets(
    context,
    new TaskRepository(context.database),
  );
  return { projects: projectKeys().length, repositoryLinks: 1, tickets };
}
