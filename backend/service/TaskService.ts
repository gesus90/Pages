import { ServerCache } from "@/backend/cache/ServerCache";
import { afterCallCommit } from "@/backend/database/CallTransaction";
import { TaskAssigneeGroupService } from "@/backend/service/task/TaskAssigneeGroupService";
import { TaskAccessGuard } from "@/backend/service/task/TaskAccessGuard";
import { TaskChecklistService } from "@/backend/service/task/TaskChecklistService";
import { TaskDepartmentService } from "@/backend/service/task/TaskDepartmentService";
import { TaskFieldService } from "@/backend/service/task/TaskFieldService";
import { TaskGitHubPublisher } from "@/backend/service/task/TaskGitHubPublisher";
import { TaskHistoryRecorder } from "@/backend/service/task/TaskHistoryRecorder";
import { TaskLabelService } from "@/backend/service/task/TaskLabelService";
import { TaskLifecycleService } from "@/backend/service/task/TaskLifecycleService";
import { TaskLinkService } from "@/backend/service/task/TaskLinkService";
import { TaskMilestoneLinkService } from "@/backend/service/task/TaskMilestoneLinkService";
import { TaskMilestoneService } from "@/backend/service/task/TaskMilestoneService";
import { TaskMoveService } from "@/backend/service/task/TaskMoveService";
import { TaskReadService } from "@/backend/service/task/TaskReadService";
import { TaskWriteService } from "@/backend/service/task/TaskWriteService";
import { WorkItemNumbering } from "@/backend/service/task/WorkItemNumbering";
import { WorkItemReferenceValidator } from "@/backend/service/task/WorkItemReferenceValidator";

import type { TaskDescriptionAssetService } from "./task/TaskDescriptionAssetService";
import type { PermissionService } from "@/backend/auth/PermissionService";
import type {
  FindWorkItemsOptions,
  MilestoneInitiativeLink,
  ProjectStatusWorkItemCounts,
  ProjectWorkItemCounts,
  TaskRepository,
  WorkItemsOverview,
} from "@/backend/database/repositories/TaskRepository";
import type { GitHubSyncService } from "@/backend/service/GitHubSyncService";
import type { ProjectService } from "@/backend/service/ProjectService";
import type { LabelInput } from "@/backend/service/task/TaskLabelService";
import type {
  ParentChange,
  StatusChange,
  TitleChange,
} from "@/backend/service/task/TaskFieldService";
import type {
  AddMilestoneDependencyInput,
  CreateMilestoneInput,
  MilestoneFieldInput,
  MilestoneFieldUpdate,
  UpdateMilestoneInput,
} from "@/backend/service/task/TaskMilestoneService";
import type { MilestoneInitiativeChange } from "@/backend/service/task/TaskMilestoneLinkService";
import type { WorkItemsOverviewScope } from "@/backend/service/task/TaskReadService";
import type {
  CreateWorkItemInput,
  DescriptionChange,
  UpdateWorkItemInput,
} from "@/backend/service/task/TaskWriteService";
import type {
  ChildHandling,
  Milestone,
  MilestoneDependency,
  MilestoneReadOptions,
  Label,
  TaskActionPermissions,
  TicketAssigneeSight,
  TicketAssigneeTarget,
  TicketDepartmentChoices,
  WorkItemChecklistItem,
  WorkItemDescendants,
  WorkItemDetail,
  WorkItemHistory,
  WorkItemLink,
  WorkItemLinkType,
  WorkflowStatus,
} from "@/definition/Task";
import type { GroupSummary } from "@/definition/UserGroup";
import type { TaskMoveSnapshot } from "@/definition/TaskUpdateSnapshot";
import type { TaskLifecycleImpact } from "@/backend/service/task/TaskLifecycleService";
import type { User } from "@/definition/User";

export { generateProjectKey } from "@/backend/service/task/ProjectKey";
export type {
  CreateMilestoneInput,
  UpdateMilestoneInput,
} from "@/backend/service/task/TaskMilestoneService";
export type {
  CreateWorkItemInput,
  DescriptionChange,
  UpdateWorkItemInput,
} from "@/backend/service/task/TaskWriteService";

/** Removes stored attachment files of tickets that were deleted for good. */
export interface AttachmentFileRemover {
  readonly removeFiles: (storageNames: readonly string[]) => Promise<void>;
}

/**
 * Establishes the business-logic boundary for work items and kanban tracking.
 * @remarks
 * A facade over one service per responsibility in `./task/`; it only wires
 * and forwards and holds no business logic of its own.
 */
export class TaskService {
  private readonly reader: TaskReadService;
  private readonly writer: TaskWriteService;
  private readonly fields: TaskFieldService;
  private readonly lifecycle: TaskLifecycleService;
  private readonly departments: TaskDepartmentService;
  private readonly access: TaskAccessGuard;
  private readonly assigneeGroups: TaskAssigneeGroupService;
  private readonly mover: TaskMoveService;
  private readonly labels: TaskLabelService;
  private readonly checklists: TaskChecklistService;
  private readonly links: TaskLinkService;
  private readonly milestones: TaskMilestoneService;
  private readonly milestoneLinks: TaskMilestoneLinkService;
  private readonly gitHubPublisher: TaskGitHubPublisher;
  private attachmentFiles: AttachmentFileRemover | null = null;

  /**
   * Creates a task service.
   * @param taskRepository - Task persistence boundary.
   * @param projectService - Project business-logic boundary deciding access.
   * @param permissionService - Authorization boundary; access decisions
   * currently go through the project service, so it is not consulted here.
   * @param cache - Shared server cache, disabled by default for test isolation.
   */
  public constructor(
    taskRepository: TaskRepository,
    projectService: ProjectService,
    permissionService: PermissionService,
    cache: ServerCache = ServerCache.disabled(),
  ) {
    const access = new TaskAccessGuard(
      taskRepository,
      projectService,
      permissionService,
    );
    const history = new TaskHistoryRecorder(taskRepository);
    const validator = new WorkItemReferenceValidator(taskRepository, access);
    const numbering = new WorkItemNumbering(taskRepository);

    this.gitHubPublisher = new TaskGitHubPublisher(
      taskRepository,
      history,
      cache,
    );
    this.access = access;
    this.assigneeGroups = new TaskAssigneeGroupService(taskRepository, access);
    this.departments = new TaskDepartmentService(
      taskRepository,
      access,
      history,
      cache,
    );
    this.lifecycle = new TaskLifecycleService(
      taskRepository,
      access,
      history,
      cache,
    );
    this.reader = new TaskReadService(taskRepository, access, cache);
    this.milestoneLinks = new TaskMilestoneLinkService(
      taskRepository,
      access,
      history,
      cache,
    );
    this.writer = new TaskWriteService({
      access,
      cache,
      departments: this.departments,
      gitHubPublisher: this.gitHubPublisher,
      history,
      milestoneLinks: this.milestoneLinks,
      numbering,
      taskRepository,
      validator,
    });
    this.fields = new TaskFieldService({
      access,
      cache,
      gitHubPublisher: this.gitHubPublisher,
      history,
      taskRepository,
      validator,
    });
    this.mover = new TaskMoveService({
      access,
      cache,
      history,
      numbering,
      taskRepository,
      validator,
    });
    this.labels = new TaskLabelService(taskRepository, access, history, cache);
    this.checklists = new TaskChecklistService(taskRepository, access);
    this.links = new TaskLinkService(taskRepository, access);
    this.milestones = new TaskMilestoneService(taskRepository, access, cache);
  }

  /**
   * Attaches the GitHub synchronization used for best-effort outbound updates.
   * @param gitHubSync - Synchronization service publishing task changes.
   */
  public setGitHubSync(gitHubSync: GitHubSyncService): void {
    this.gitHubPublisher.attach(gitHubSync);
  }

  /**
   * Attaches the store of ticket attachments, whose files a permanent
   * deletion removes from the disk.
   * @param files - Removes stored files by name.
   */
  public setAttachmentFiles(files: AttachmentFileRemover): void {
    this.attachmentFiles = files;
  }

  /** Applies the shared file policy to create, edit and patch operations. */
  public setDescriptionAssets(service: TaskDescriptionAssetService): void {
    this.writer.setDescriptionAssets(service);
  }

  /** Returns all available workflow statuses. */
  public async findAllStatuses(actor: User): Promise<WorkflowStatus[]> {
    return this.reader.findAllStatuses(actor);
  }

  /** Returns non-archived milestones for projects accessible to the actor. */
  public async findMilestones(
    actor: User,
    projectIds: readonly string[],
  ): Promise<Milestone[]> {
    return this.milestones.findMilestones(actor, projectIds);
  }

  /** Creates a milestone after verifying project access and write permission. */
  public async createMilestone(
    actor: User,
    input: CreateMilestoneInput,
  ): Promise<Milestone> {
    return this.milestones.createMilestone(actor, input);
  }

  /** Updates a milestone after verifying project access and write permission. */
  public async updateMilestone(
    actor: User,
    id: string,
    input: UpdateMilestoneInput,
  ): Promise<Milestone> {
    return this.milestones.updateMilestone(actor, id, input);
  }

  /**
   * Replaces one field of a milestone while it still holds the value the
   * caller read, after verifying project access and write permission.
   */
  public async updateMilestoneField(
    actor: User,
    id: string,
    change: MilestoneFieldInput,
  ): Promise<MilestoneFieldUpdate> {
    return this.milestones.updateMilestoneField(actor, id, change);
  }

  /**
   * Archives a milestone together with its dependencies; its tickets stay.
   * @remarks
   * Needs the milestone right in the project, which is checked again here.
   */
  public async archiveMilestone(actor: User, id: string): Promise<void> {
    return this.milestones.archiveMilestone(actor, id);
  }

  /** Returns the links between milestones and the initiatives the actor sees. */
  public async findMilestoneInitiatives(
    actor: User,
    projectIds: readonly string[],
  ): Promise<MilestoneInitiativeLink[]> {
    return this.milestoneLinks.findLinks(actor, projectIds);
  }

  /** Links an initiative with a milestone of its project. */
  public async linkInitiativeToMilestone(
    actor: User,
    milestoneId: string,
    initiativeId: string,
  ): Promise<MilestoneInitiativeChange> {
    return this.milestoneLinks.addInitiative(actor, milestoneId, initiativeId);
  }

  /** Removes the link while nothing below the initiative uses the milestone. */
  public async unlinkInitiativeFromMilestone(
    actor: User,
    milestoneId: string,
    initiativeId: string,
  ): Promise<MilestoneInitiativeChange> {
    return this.milestoneLinks.removeInitiative(
      actor,
      milestoneId,
      initiativeId,
    );
  }

  /** Returns every dependency of the given projects. */
  public async findDependencies(
    actor: User,
    projectIds: readonly string[],
  ): Promise<MilestoneDependency[]> {
    return this.milestones.findDependencies(actor, projectIds);
  }

  /** Links two milestones of one project with a directed dependency. */
  public async addDependency(
    actor: User,
    input: AddMilestoneDependencyInput,
  ): Promise<MilestoneDependency> {
    return this.milestones.addDependency(actor, input);
  }

  /** Removes a single dependency after verifying write permission. */
  public async removeDependency(
    actor: User,
    projectId: string,
    dependencyId: string,
  ): Promise<void> {
    return this.milestones.removeDependency(actor, projectId, dependencyId);
  }

  /** Returns work item history across all tasks of one project. */
  public async findHistoryByProject(
    actor: User,
    projectId: string,
  ): Promise<WorkItemHistory[]> {
    return this.reader.findHistoryByProject(actor, projectId);
  }

  /** Returns active users eligible for assignment in a project. */
  public async findEligibleAssignees(
    actor: User,
    projectId: string,
  ): Promise<User[]> {
    return this.reader.findEligibleAssignees(actor, projectId);
  }

  /**
   * Returns eligible assignees for several projects with one query.
   * @remarks
   * Callers must only pass project ids the actor may access (loaders pass
   * their already filtered project list).
   */
  public async findAssigneesByProjects(
    projectIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly User[]>> {
    return this.reader.findAssigneesByProjects(projectIds);
  }

  /** Returns the user groups a ticket can be assigned to, with member counts. */
  public async findAssigneeGroups(actor: User): Promise<GroupSummary[]> {
    return this.assigneeGroups.findGroups(actor);
  }

  /**
   * Returns, per project, the ids of the groups with a member who can work in it.
   * @param actor - Signed-in user.
   * @param assigneesByProject - The people with access to each project.
   */
  public async findAssigneeGroupIdsByProject(
    actor: User,
    assigneesByProject: Readonly<Record<string, readonly User[]>>,
  ): Promise<Record<string, string[]>> {
    return this.assigneeGroups.findGroupIdsByProject(actor, assigneesByProject);
  }

  /** Returns the ids of the groups the actor belongs to. */
  public async findMemberGroupIds(actor: User): Promise<string[]> {
    return this.assigneeGroups.findMemberGroupIds(actor);
  }

  /**
   * Returns work items across projects the actor has access to; the
   * non-archived ones unless `archived` asks otherwise, which only reaches
   * the projects the actor may archive in.
   */
  public async findAll(
    actor: User,
    options: FindWorkItemsOptions = {},
  ): Promise<WorkItemDetail[]> {
    return this.reader.findAll(actor, options);
  }

  /** Returns a single work item by its internal identifier. */
  public async getById(actor: User, id: string): Promise<WorkItemDetail> {
    return this.reader.getById(actor, id);
  }

  /** Returns a single work item by its public key (e.g. TICKET-12). */
  public async getByKey(actor: User, key: string): Promise<WorkItemDetail> {
    return this.reader.getByKey(actor, key);
  }

  /** Returns direct subtasks for a parent item. */
  public async findSubtasks(
    actor: User,
    parentId: string,
  ): Promise<WorkItemDetail[]> {
    return this.reader.findSubtasks(actor, parentId);
  }

  /** Returns change history for a work item. */
  public async getHistory(
    actor: User,
    workItemId: string,
  ): Promise<WorkItemHistory[]> {
    return this.reader.getHistory(actor, workItemId);
  }

  /** Creates a new work item after validating hierarchy and project constraints. */
  public async create(
    actor: User,
    input: CreateWorkItemInput,
  ): Promise<WorkItemDetail> {
    return this.writer.create(actor, input);
  }

  /** Updates an existing work item after validating constraints and logging changes. */
  public async update(
    actor: User,
    id: string,
    input: UpdateWorkItemInput,
  ): Promise<WorkItemDetail> {
    return this.writer.update(actor, id, input);
  }

  /** Saves a new description unless someone saved another one since it was opened. */
  public async updateDescription(
    actor: User,
    id: string,
    change: DescriptionChange,
  ): Promise<WorkItemDetail> {
    return this.writer.updateDescription(actor, id, change);
  }

  /** Moves a work item below another parent of the same project, or removes its parent. */
  public async changeParent(
    actor: User,
    id: string,
    parentId: string | null,
  ): Promise<WorkItemDetail> {
    return this.writer.changeParent(actor, id, parentId);
  }

  /** Replaces the title unless someone saved another one since it was read. */
  public async updateTitle(
    actor: User,
    id: string,
    change: TitleChange,
  ): Promise<WorkItemDetail> {
    return this.fields.updateTitle(actor, id, change);
  }

  /** Moves a work item to another status, keeping its sort order and every other field. */
  public async updateStatus(
    actor: User,
    id: string,
    change: StatusChange,
  ): Promise<WorkItemDetail> {
    return this.fields.updateStatus(actor, id, change);
  }

  /** Replaces the parent unless it changed since it was read. */
  public async updateParent(
    actor: User,
    id: string,
    change: ParentChange,
  ): Promise<WorkItemDetail> {
    return this.fields.updateParent(actor, id, change);
  }

  /** Updates status and column sort order via kanban drag & drop. */
  public async updateStatusAndOrder(
    actor: User,
    id: string,
    statusId: string,
    sortOrder: number,
  ): Promise<WorkItemDetail> {
    return this.writer.updateStatusAndOrder(actor, id, statusId, sortOrder);
  }

  /** Tells which visible descendants an archive or a deletion of a work item reaches. */
  public async describeDescendants(
    actor: User,
    id: string,
  ): Promise<WorkItemDescendants> {
    return this.lifecycle.describeDescendants(actor, id);
  }

  /**
   * Archives a work item without physical deletion.
   * @param actor - The person archiving.
   * @param id - Work item identifier.
   * @param handling - Whether the descendants go along (`include`) or the
   * direct children stay without a parent (`keep`).
   * @returns The number of newly archived tickets.
   */
  public async archive(
    actor: User,
    id: string,
    handling: ChildHandling = "include",
  ): Promise<number> {
    return this.lifecycle.archive(actor, id, handling);
  }

  /** Archives and identifies the visible tickets affected by the operation. */
  public async archiveWithImpact(
    actor: User,
    id: string,
    handling: ChildHandling = "include",
  ): Promise<TaskLifecycleImpact> {
    return this.lifecycle.archiveWithImpact(actor, id, handling);
  }

  /** Restores an archived work item and its descendants keeping their workflow status. */
  public async restore(actor: User, id: string): Promise<void> {
    return this.lifecycle.restore(actor, id);
  }

  /** Restores and identifies the visible tickets affected by the operation. */
  public async restoreWithImpact(
    actor: User,
    id: string,
  ): Promise<TaskLifecycleImpact> {
    return this.lifecycle.restoreWithImpact(actor, id);
  }

  /**
   * Permanently deletes a work item with all data tied to it; administrator mode only.
   * @param actor - The person deleting.
   * @param id - Work item identifier.
   * @param handling - Whether the descendants are deleted too (`include`) or
   * the direct children stay without a parent (`keep`).
   */
  public async deletePermanently(
    actor: User,
    id: string,
    handling: ChildHandling = "include",
  ): Promise<void> {
    const storageNames = await this.lifecycle.deletePermanently(
      actor,
      id,
      handling,
    );

    // Inside an announced call the files go only once the deletion committed.
    await afterCallCommit(async () => {
      await this.attachmentFiles?.removeFiles(storageNames);
    });
  }

  /** Replaces the departments of a work item, apart from content edits; empty opens it to the project. */
  public async setDepartments(
    actor: User,
    id: string,
    departmentIds: readonly string[],
    expected?: readonly string[],
  ): Promise<void> {
    return this.departments.setDepartments(actor, id, departmentIds, expected);
  }

  /** Tells whether the person or group can see a ticket with the given departments, and what would fix it. */
  public async assigneeSight(
    actor: User,
    target: TicketAssigneeTarget,
  ): Promise<TicketAssigneeSight> {
    return this.departments.assigneeSight(actor, target);
  }

  /** Returns the departments the actor may select for tickets. */
  public async departmentChoices(
    actor: User,
  ): Promise<TicketDepartmentChoices> {
    return this.departments.choices(actor);
  }

  /** Returns the current ticket mutation hints used to show or hide controls. */
  public async actionPermissions(actor: User): Promise<TaskActionPermissions> {
    const [canWrite, canDelete] = await Promise.all([
      this.access.canWrite(actor),
      this.access.canDelete(actor),
    ]);

    return { canDelete, canWrite };
  }

  /**
   * Tells whether the actor may archive tickets and milestones of a project.
   * @remarks
   * A hint for controls; every archive checks the right again.
   * @param actor - The person asking.
   * @param projectId - Project the tickets or milestones belong to.
   */
  public async canArchive(actor: User, projectId: string): Promise<boolean> {
    return this.access.canArchive(actor, projectId);
  }

  /** Rechecks ticket visibility and the shared archive right without changing the ticket. */
  public async requireArchivableWorkItem(
    actor: User,
    id: string,
  ): Promise<WorkItemDetail> {
    return this.access.requireArchivableWorkItem(actor, id);
  }

  /** Rechecks milestone visibility and the shared archive right without changing the milestone. */
  public async requireArchivableMilestone(
    actor: User,
    id: string,
    options: MilestoneReadOptions = {},
  ): Promise<Milestone> {
    return this.milestones.requireArchivableMilestone(actor, id, options);
  }

  /**
   * Tells whether the actor may archive in at least one of the projects, which
   * is what the filter for archived tickets needs.
   * @remarks
   * A hint for controls; `findAll` limits archived tickets to the projects the
   * actor may archive in on its own.
   * @param actor - The person asking.
   * @param projectIds - Projects to test, usually those the actor can open.
   */
  public async canArchiveAny(
    actor: User,
    projectIds: readonly string[],
  ): Promise<boolean> {
    return this.access.canArchiveAny(actor, projectIds);
  }

  /**
   * Moves a work item with its descendants to another project.
   * @remarks
   * The internal id stays stable while every moved item receives a new
   * project-specific key. Project-bound relations that cannot travel
   * (parent outside the target, milestones, labels, GitHub links, and
   * ineligible assignees) are cleared and recorded in the history.
   * @param actor - User moving the ticket; must hold write permission twice.
   * @param id - Work item starting the moved subtree.
   * @param targetProjectId - Project receiving the ticket.
   * @returns The moved top-level work item with its new key.
   */
  public async moveToProject(
    actor: User,
    id: string,
    targetProjectId: string,
    expected?: TaskMoveSnapshot,
  ): Promise<WorkItemDetail> {
    return this.mover.moveToProject(actor, id, targetProjectId, expected);
  }

  /** Returns the global label catalog ordered by name. */
  public async findLabels(): Promise<Label[]> {
    return this.labels.findLabels();
  }

  /**
   * Returns how many tickets use each label, counting only tickets the actor
   * may see.
   * @param actor - Account whose current ticket scope is enforced.
   */
  public async countLabelUsage(
    actor: User,
  ): Promise<ReadonlyMap<string, number>> {
    return this.labels.countLabelUsage(actor);
  }

  /**
   * Returns dashboard counters for projects within the current account scope.
   * @param actor - Account whose current ticket scope is enforced.
   * @param projectIds - Requested projects, restricted to current actor access.
   * @param scope - Actor id, day boundaries, and the seven-day lower bound.
   */
  public async countWorkItemsOverview(
    actor: User,
    projectIds: readonly string[],
    scope: WorkItemsOverviewScope,
  ): Promise<WorkItemsOverview> {
    return this.reader.countWorkItemsOverview(actor, projectIds, scope);
  }

  /**
   * Returns done/total counters per already access-checked project.
   * @param actor - Account whose current ticket scope is enforced.
   * @param projectIds - Requested projects, restricted to current actor access.
   */
  public async countWorkItemsByProject(
    actor: User,
    projectIds: readonly string[],
  ): Promise<ReadonlyMap<string, ProjectWorkItemCounts>> {
    return this.reader.countWorkItemsByProject(actor, projectIds);
  }

  /**
   * Returns the ticket count per workflow status of each already access-checked project.
   * @param actor - Account whose current ticket scope is enforced.
   * @param projectIds - Requested projects, restricted to current actor access.
   */
  public async countWorkItemsByProjectAndStatus(
    actor: User,
    projectIds: readonly string[],
  ): Promise<ProjectStatusWorkItemCounts> {
    return this.reader.countWorkItemsByProjectAndStatus(actor, projectIds);
  }

  /**
   * Returns the labels of the given work items mapped by work item id.
   * @remarks
   * Callers must only pass work items the actor may access; the labels
   * themselves carry no additional access restrictions. Newly created items
   * carry no labels, so entries cached for a scope stay correct when items
   * are added; assignment changes invalidate the scope explicitly.
   * @param workItemIds - Work items to resolve labels for.
   */
  public async findLabelsForWorkItems(
    workItemIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly Label[]>> {
    return this.labels.findLabelsForWorkItems(workItemIds);
  }

  /** Creates a label in the global catalog. */
  public async createLabel(actor: User, input: LabelInput): Promise<Label> {
    return this.labels.createLabel(actor, input);
  }

  /** Renames or recolors a label; tickets pick it up by id. */
  public async updateLabel(
    actor: User,
    labelId: string,
    input: LabelInput,
  ): Promise<Label> {
    return this.labels.updateLabel(actor, labelId, input);
  }

  /** Deletes a label after removing it from every ticket. */
  public async deleteLabel(actor: User, labelId: string): Promise<void> {
    return this.labels.deleteLabel(actor, labelId);
  }

  /** Assigns a label to a work item and records the change. */
  public async assignLabel(
    actor: User,
    workItemId: string,
    labelId: string,
  ): Promise<void> {
    return this.labels.assignLabel(actor, workItemId, labelId);
  }

  /** Removes a label from a work item and records the change. */
  public async unassignLabel(
    actor: User,
    workItemId: string,
    labelId: string,
  ): Promise<void> {
    return this.labels.unassignLabel(actor, workItemId, labelId);
  }

  /** Returns the acceptance-criteria checklist of a work item, in order. */
  public async findChecklistItems(
    actor: User,
    workItemId: string,
  ): Promise<WorkItemChecklistItem[]> {
    return this.checklists.findChecklistItems(actor, workItemId);
  }

  /** Appends a new checklist item to a work item. */
  public async addChecklistItem(
    actor: User,
    workItemId: string,
    title: string,
  ): Promise<WorkItemChecklistItem> {
    return this.checklists.addChecklistItem(actor, workItemId, title);
  }

  /** Toggles the done state of a checklist item. */
  public async setChecklistItemDone(
    actor: User,
    checklistItemId: string,
    isDone: boolean,
    expected?: { readonly title: string; readonly isDone: boolean },
  ): Promise<WorkItemChecklistItem> {
    return this.checklists.setChecklistItemDone(
      actor,
      checklistItemId,
      isDone,
      expected,
    );
  }

  /** Deletes a checklist item after verifying write access to its ticket. */
  public async deleteChecklistItem(
    actor: User,
    checklistItemId: string,
    expected?: { readonly title: string; readonly isDone: boolean },
  ): Promise<void> {
    return this.checklists.deleteChecklistItem(
      actor,
      checklistItemId,
      expected,
    );
  }

  /** Returns every link involving a work item, from its own point of view. */
  public async findLinks(
    actor: User,
    workItemId: string,
  ): Promise<WorkItemLink[]> {
    return this.links.findLinks(actor, workItemId);
  }

  /** Creates a link from a work item to another ticket identified by key. */
  public async addLink(
    actor: User,
    workItemId: string,
    targetKey: string,
    linkType: WorkItemLinkType,
  ): Promise<WorkItemLink[]> {
    return this.links.addLink(actor, workItemId, targetKey, linkType);
  }

  /** Removes a link that involves the given work item, in either direction. */
  public async removeLink(
    actor: User,
    workItemId: string,
    linkId: string,
  ): Promise<WorkItemLink[]> {
    return this.links.removeLink(actor, workItemId, linkId);
  }
}
