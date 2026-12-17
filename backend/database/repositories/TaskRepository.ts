import { AgentOperationKeyRepository } from "./agents/AgentOperationKeyRepository";
import { EligibleAssigneeRepository } from "./task/EligibleAssigneeRepository";
import { UserGroupRepository } from "./UserGroupRepository";
import { MilestoneDependencyRepository } from "./task/MilestoneDependencyRepository";
import { MilestoneInitiativeRepository } from "./task/MilestoneInitiativeRepository";
import { MilestoneRepository } from "./task/MilestoneRepository";
import { TaskLabelRepository } from "./task/TaskLabelRepository";
import { WorkflowStatusRepository } from "./task/WorkflowStatusRepository";
import { WorkItemChecklistRepository } from "./task/WorkItemChecklistRepository";
import { WorkItemCountRepository } from "./task/WorkItemCountRepository";
import { WorkItemHistoryRepository } from "./task/WorkItemHistoryRepository";
import { WorkItemKeyRepository } from "./task/WorkItemKeyRepository";
import { WorkItemLifecycleRepository } from "./task/WorkItemLifecycleRepository";
import { WorkItemLinkRepository } from "./task/WorkItemLinkRepository";
import { WorkItemQueryRepository } from "./task/WorkItemQueryRepository";
import { WorkItemDepartmentRepository } from "./task/WorkItemDepartmentRepository";
import { WorkItemWriteRepository } from "./task/WorkItemWriteRepository";
import { WorkItemProjectMoveRepository } from "./task/WorkItemProjectMoveRepository";

import type {
  Milestone,
  MilestoneReadOptions,
  MilestoneDependency,
  Label,
  WorkItemChecklistItem,
  WorkItemDetail,
  WorkItemHistory,
  WorkItemLink,
  WorkItemVisibility,
  WorkflowStatus,
} from "@/definition/Task";
import type { GroupSummary, UserGroup } from "@/definition/UserGroup";
import type { User } from "@/definition/User";
import type { NewMilestoneDependency } from "./task/MilestoneDependencyRepository";
import type { MilestoneInitiativeLink } from "./task/MilestoneInitiativeRepository";
import type { TaskDatabase } from "./task/TaskDatabase";
import type {
  MilestoneFieldChange,
  MilestoneUpdate,
  NewMilestone,
} from "./task/MilestoneRepository";
import type { NewLabel, LabelUpdate } from "./task/TaskLabelRepository";
import type {
  ChecklistItemUpdate,
  NewChecklistItem,
} from "./task/WorkItemChecklistRepository";
import type {
  ProjectStatusWorkItemCounts,
  ProjectWorkItemCounts,
  WorkItemsOverview,
  WorkItemsOverviewScope,
} from "./task/WorkItemCountRepository";
import type { FindWorkItemsOptions } from "./task/WorkItemFilter";
import type { DescendantCount } from "./task/WorkItemLifecycleRepository";
import type { NewWorkItemHistory } from "./task/WorkItemHistoryRepository";
import type {
  NewWorkItemLink,
  StoredWorkItemLink,
} from "./task/WorkItemLinkRepository";
import type {
  NewWorkItem,
  WorkItemGitHubLink,
  WorkItemUpdate,
} from "./task/WorkItemWriteRepository";
import type {
  ConditionalWorkItemMove,
  WorkItemMove,
} from "./task/WorkItemProjectMoveRepository";

export type { MilestoneInitiativeLink } from "./task/MilestoneInitiativeRepository";
export type { MilestoneUpdate, NewMilestone } from "./task/MilestoneRepository";
export type {
  ProjectStatusWorkItemCounts,
  ProjectWorkItemCounts,
  WorkItemsOverview,
} from "./task/WorkItemCountRepository";
export type { FindWorkItemsOptions } from "./task/WorkItemFilter";
export type { NewWorkItemHistory } from "./task/WorkItemHistoryRepository";
export type {
  NewWorkItem,
  WorkItemGitHubLink,
  WorkItemUpdate,
} from "./task/WorkItemWriteRepository";

/**
 * Establishes the persistence boundary for tasks, statuses, milestones, and audit records.
 * @remarks
 * A facade over one repository per aggregate in `./task/`; it only forwards
 * and holds no persistence logic of its own.
 */
export class TaskRepository {
  /** Results of saves by operation ID, so a repetition changes nothing twice. */
  public readonly operations: AgentOperationKeyRepository;
  private readonly statuses: WorkflowStatusRepository;
  private readonly milestones: MilestoneRepository;
  private readonly dependencies: MilestoneDependencyRepository;
  private readonly initiatives: MilestoneInitiativeRepository;
  private readonly history: WorkItemHistoryRepository;
  private readonly keys: WorkItemKeyRepository;
  private readonly queries: WorkItemQueryRepository;
  private readonly counts: WorkItemCountRepository;
  private readonly writes: WorkItemWriteRepository;
  private readonly departments: WorkItemDepartmentRepository;
  private readonly projectMoves: WorkItemProjectMoveRepository;
  private readonly lifecycle: WorkItemLifecycleRepository;
  private readonly labels: TaskLabelRepository;
  private readonly checklist: WorkItemChecklistRepository;
  private readonly links: WorkItemLinkRepository;
  private readonly assignees: EligibleAssigneeRepository;
  private readonly groups: UserGroupRepository;

  /**
   * Creates a task repository.
   * @param database - Central database access.
   */
  public constructor(database: TaskDatabase) {
    this.operations = new AgentOperationKeyRepository(database);
    this.statuses = new WorkflowStatusRepository(database);
    this.milestones = new MilestoneRepository(database);
    this.dependencies = new MilestoneDependencyRepository(database);
    this.initiatives = new MilestoneInitiativeRepository(database);
    this.history = new WorkItemHistoryRepository(database);
    this.keys = new WorkItemKeyRepository(database);
    this.queries = new WorkItemQueryRepository(database);
    this.counts = new WorkItemCountRepository(database);
    this.writes = new WorkItemWriteRepository(database);
    this.departments = new WorkItemDepartmentRepository(database);
    this.projectMoves = new WorkItemProjectMoveRepository(database);
    this.lifecycle = new WorkItemLifecycleRepository(database);
    this.labels = new TaskLabelRepository(database);
    this.checklist = new WorkItemChecklistRepository(database);
    this.links = new WorkItemLinkRepository(database);
    this.assignees = new EligibleAssigneeRepository(database);
    this.groups = new UserGroupRepository(database);
  }

  /** Returns all workflow statuses ordered by position. */
  public async findAllStatuses(): Promise<WorkflowStatus[]> {
    return this.statuses.findAll();
  }

  /** Returns a workflow status by its identifier. */
  public async findStatusById(id: string): Promise<WorkflowStatus | null> {
    return this.statuses.findById(id);
  }

  /** Returns all non-archived milestones for the given projects. */
  public async findMilestonesByProjectIds(
    projectIds: readonly string[],
  ): Promise<Milestone[]> {
    return this.milestones.findByProjectIds(projectIds);
  }

  /** Returns a milestone by its identifier. */
  public async findMilestoneById(
    id: string,
    options: MilestoneReadOptions = {},
  ): Promise<Milestone | null> {
    return this.milestones.findById(id, options);
  }

  /** Inserts a milestone for the given project. */
  public async insertMilestone(milestone: NewMilestone): Promise<void> {
    return this.milestones.insert(milestone);
  }

  /** Updates the editable values of a milestone. */
  public async updateMilestone(
    id: string,
    milestone: MilestoneUpdate,
  ): Promise<void> {
    return this.milestones.update(id, milestone);
  }

  /** Replaces one milestone field while it still holds the base value. */
  public async updateMilestoneField(
    id: string,
    change: MilestoneFieldChange,
  ): Promise<boolean> {
    return this.milestones.updateField(id, change);
  }

  /** Soft-deletes a milestone without removing its row. */
  public async archiveMilestone(id: string): Promise<void> {
    return this.milestones.archive(id);
  }

  /** Returns every dependency of the given projects. */
  public async findDependenciesByProjectIds(
    projectIds: readonly string[],
  ): Promise<MilestoneDependency[]> {
    return this.dependencies.findByProjectIds(projectIds);
  }

  /** Persists a directed dependency between two milestones. */
  public async insertDependency(
    dependency: NewMilestoneDependency,
  ): Promise<void> {
    return this.dependencies.insert(dependency);
  }

  /** Removes a single dependency by its identifier. */
  public async deleteDependency(id: string): Promise<void> {
    return this.dependencies.delete(id);
  }

  /** Removes every dependency touching the given milestone. */
  public async deleteDependenciesByMilestone(
    milestoneId: string,
  ): Promise<void> {
    return this.dependencies.deleteByMilestone(milestoneId);
  }

  /** Returns the milestone and initiative links of the given projects. */
  public async findMilestoneInitiativeLinks(
    projectIds: readonly string[],
  ): Promise<MilestoneInitiativeLink[]> {
    return this.initiatives.findByProjectIds(projectIds);
  }

  /** Links an initiative with a milestone; an existing link stays. */
  public async linkInitiativeToMilestone(
    milestoneId: string,
    initiativeId: string,
  ): Promise<void> {
    return this.initiatives.insert(milestoneId, initiativeId);
  }

  /** Removes the table row linking an initiative with a milestone. */
  public async unlinkInitiativeFromMilestone(
    milestoneId: string,
    initiativeId: string,
  ): Promise<void> {
    return this.initiatives.delete(milestoneId, initiativeId);
  }

  /** Gives a work item a milestone while it has none; tells whether it took it. */
  public async setMilestoneIfEmpty(
    workItemId: string,
    milestoneId: string,
  ): Promise<boolean> {
    return this.initiatives.setMilestoneIfEmpty(workItemId, milestoneId);
  }

  /** Clears the milestone of a work item while it still holds the given one. */
  public async clearMilestone(
    workItemId: string,
    milestoneId: string,
  ): Promise<void> {
    return this.initiatives.clearMilestone(workItemId, milestoneId);
  }

  /** Counts the active descendants of an initiative that carry the milestone. */
  public async countMilestoneDependents(
    initiativeId: string,
    milestoneId: string,
  ): Promise<number> {
    return this.initiatives.countDependents(initiativeId, milestoneId);
  }

  /** Returns work item history across all tasks of one project, newest last. */
  public async findHistoryByProjectId(
    projectId: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemHistory[]> {
    return this.history.findByProjectId(projectId, visibility);
  }

  /** Returns the prefix key stored for a project or registers a newly generated one. */
  public async findOrCreateProjectKey(
    projectId: string,
    defaultKey: string,
  ): Promise<string> {
    return this.keys.findOrCreateProjectKey(projectId, defaultKey);
  }

  /** Reserves consecutive ticket numbers of a project and returns the first. */
  public async reserveNumbers(
    projectId: string,
    count: number,
  ): Promise<number> {
    return this.keys.reserveNumbers(projectId, count);
  }

  /** Returns non-archived work items matching the given filters. */
  public async findAll(
    options: FindWorkItemsOptions = {},
  ): Promise<WorkItemDetail[]> {
    return this.queries.findAll(options);
  }

  /**
   * Returns dashboard counters for several projects with a single query.
   * @param projectIds - Projects already verified as accessible to the actor.
   * @param scope - Actor id, day boundaries as UTC calendar dates
   * (`YYYY-MM-DD`, matching how the dashboard compares due dates), and a
   * full-precision lower bound for the seven-day delta.
   */
  public async countWorkItemsOverview(
    projectIds: readonly string[],
    scope: WorkItemsOverviewScope,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemsOverview> {
    return this.counts.countOverview(projectIds, scope, visibility);
  }

  /**
   * Returns done/total counters per project with a single query.
   * @param projectIds - Projects already verified as accessible to the actor.
   */
  public async countWorkItemsByProject(
    projectIds: readonly string[],
    visibility?: WorkItemVisibility,
  ): Promise<ReadonlyMap<string, ProjectWorkItemCounts>> {
    return this.counts.countByProject(projectIds, visibility);
  }

  /**
   * Returns the ticket count per workflow status of each project with a single query.
   * @param projectIds - Projects already verified as accessible to the actor.
   */
  public async countWorkItemsByProjectAndStatus(
    projectIds: readonly string[],
    visibility?: WorkItemVisibility,
  ): Promise<ProjectStatusWorkItemCounts> {
    return this.counts.countByProjectAndStatus(projectIds, visibility);
  }

  /** Returns one non-archived work item by identifier. */
  public async findById(
    id: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemDetail | null> {
    return this.queries.findById(id, visibility);
  }

  /** Returns one non-archived work item by its key (e.g. TICKET-12). */
  public async findByKey(
    key: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemDetail | null> {
    return this.queries.findByKey(key, visibility);
  }

  /** Returns the stored relation for server-side preservation after authorizing the child. */
  public async findParentReference(
    id: string,
  ): Promise<{ readonly id: string; readonly key: string | null } | null> {
    return this.queries.findParentReference(id);
  }

  /** Resolves only currently visible ticket keys for historical references. */
  public async findVisibleKeys(
    keys: readonly string[],
    visibility: WorkItemVisibility,
  ): Promise<ReadonlySet<string>> {
    return this.queries.findVisibleKeys(keys, visibility);
  }

  /** Returns all non-archived subtasks belonging to a parent item. */
  public async findSubtasks(
    parentId: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemDetail[]> {
    return this.queries.findSubtasks(parentId, visibility);
  }

  /** Returns non-archived tasks of a project linked to a GitHub issue. */
  public async findLinkedWorkItems(
    projectId: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemDetail[]> {
    return this.queries.findLinkedWorkItems(projectId, visibility);
  }

  /** Returns archived tasks of a project linked to a GitHub issue. */
  public async findArchivedLinkedWorkItems(
    projectId: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemDetail[]> {
    return this.queries.findArchivedLinkedWorkItems(projectId, visibility);
  }

  /** Replaces the GitHub linkage stored on a work item. */
  public async updateGitHubLink(
    id: string,
    link: WorkItemGitHubLink,
  ): Promise<void> {
    return this.writes.updateGitHubLink(id, link);
  }

  /** Sets or clears the synchronization conflict flag on a work item. */
  public async setGitHubConflict(id: string, conflict: boolean): Promise<void> {
    return this.writes.setGitHubConflict(id, conflict);
  }

  /** Inserts a new work item. */
  public async insert(item: NewWorkItem): Promise<void> {
    await this.writes.insert(item);
    await this.departments.insert(item.id, item.departmentIds);
  }

  /** Returns known GitHub links without exposing any ticket details to an actor. */
  public async findKnownGitHubIssueNumbers(
    projectId: string,
  ): Promise<ReadonlySet<number>> {
    return this.queries.findKnownGitHubIssueNumbers(projectId);
  }

  /** Updates fields atomically; returns false when inactive or the description changed meanwhile. */
  public async update(id: string, update: WorkItemUpdate): Promise<boolean> {
    return this.writes.update(id, update);
  }

  /** Updates synchronized content without overwriting redacted local relationships. */
  public async updateFromGitHub(
    id: string,
    update: Pick<WorkItemUpdate, "title" | "description" | "statusId">,
  ): Promise<void> {
    return this.writes.updateFromGitHub(id, update);
  }

  /** Updates the workflow status, ordering, and completion timestamp of a work item. */
  public async updateStatusAndOrder(
    id: string,
    statusId: string,
    sortOrder: number,
    isDone: boolean,
  ): Promise<void> {
    return this.writes.updateStatusAndOrder(id, statusId, sortOrder, isDone);
  }

  /** Returns the text as this database would store it, see `storedTextForm`. */
  public async storedTextForm(text: string): Promise<string> {
    return this.writes.storedTextForm(text);
  }

  /** Replaces a current description atomically; returns false when inactive or changed meanwhile. */
  public async updateDescription(
    id: string,
    description: string,
    baseDescription: string,
  ): Promise<boolean> {
    return this.writes.updateDescription(id, description, baseDescription);
  }

  /** Replaces a title while it still holds the base title. */
  public async updateTitle(
    id: string,
    title: string,
    baseTitle: string,
  ): Promise<boolean> {
    return this.writes.updateTitle(id, title, baseTitle);
  }

  /** Replaces the status, keeping the sort order, while it is still the base status. */
  public async updateStatus(
    id: string,
    status: { readonly id: string; readonly isDone: boolean },
    baseStatusId: string,
  ): Promise<boolean> {
    return this.writes.updateStatus(id, status, baseStatusId);
  }

  /** Replaces the parent while it is still the base parent. */
  public async replaceParent(
    id: string,
    parentId: string | null,
    baseParentId: string | null,
  ): Promise<boolean> {
    return this.writes.replaceParent(id, parentId, baseParentId);
  }

  /** Sets the parent of an active work item, or removes it with `null`. */
  public async updateParent(
    id: string,
    parentId: string | null,
  ): Promise<void> {
    return this.writes.updateParent(id, parentId);
  }

  /** Returns the department ids of a work item, ordered by department name. */
  public async findDepartmentIds(id: string): Promise<string[]> {
    return this.departments.find(id);
  }

  /**
   * Replaces the departments of an active work item; an empty list makes it
   * visible project-wide.
   * @returns `false` when the item is gone or archived, or `expected` is stale.
   */
  public async setDepartments(
    id: string,
    departmentIds: readonly string[],
    expected?: readonly string[],
  ): Promise<boolean> {
    return this.departments.replace(id, departmentIds, expected);
  }

  /** Returns the ids of a work item and its descendants, optionally limited to a visible scope. */
  public async findSubtreeIds(
    rootId: string,
    visibility?: WorkItemVisibility,
  ): Promise<string[]> {
    return this.lifecycle.findSubtreeIds(rootId, visibility);
  }

  /** Counts the descendants of a work item by type and state, optionally within a visible scope. */
  public async countDescendants(
    rootId: string,
    visibility?: WorkItemVisibility,
  ): Promise<DescendantCount[]> {
    return this.lifecycle.countDescendants(rootId, visibility);
  }

  /** Removes the parent of the direct children of a work item and returns their ids. */
  public async detachChildren(
    parentId: string,
    scope: "active" | "all",
  ): Promise<string[]> {
    return this.lifecycle.detachChildren(parentId, scope);
  }

  /** Archives active work items without deleting their rows and returns the changed ids. */
  public async archiveMany(ids: readonly string[]): Promise<string[]> {
    return this.lifecycle.archiveMany(ids);
  }

  /**
   * Restores the given archived work items keeping their workflow status.
   * @returns The ids that were archived and are restored now.
   */
  public async restoreMany(ids: readonly string[]): Promise<string[]> {
    return this.lifecycle.restoreMany(ids);
  }

  /** Lists the attachment files of a work item and its descendants. */
  public async findSubtreeStorageNames(rootId: string): Promise<string[]> {
    return this.lifecycle.findSubtreeStorageNames(rootId);
  }

  /** Permanently removes a work item with its descendants and every dependent row. */
  public async deleteSubtree(rootId: string): Promise<string[]> {
    return this.lifecycle.deleteSubtree(rootId);
  }

  /** Stores or clears the last GitHub synchronization error of a work item. */
  public async setGitHubError(
    id: string,
    message: string | null,
  ): Promise<void> {
    return this.writes.setGitHubError(id, message);
  }

  /**
   * Moves a work item to another project with a new project-specific key.
   * Project-bound relations travel in the `move` mapping while the
   * GitHub linkage is cleared because integrations belong to projects.
   * @param id - Work item kept under its stable internal identifier.
   * @param move - Target project, new key, and cleared project-bound relations.
   */
  public async moveToProject(id: string, move: WorkItemMove): Promise<void> {
    return this.projectMoves.moveToProject(id, move);
  }

  /** Moves a subtree atomically only while all source values remain current. */
  public async moveSubtreeIfCurrent(
    rootId: string,
    moves: readonly ConditionalWorkItemMove[],
  ): Promise<boolean> {
    return this.projectMoves.moveSubtreeIfCurrent(rootId, moves);
  }

  /** Returns the global label catalog ordered by name. */
  public async findLabels(): Promise<Label[]> {
    return this.labels.findAll();
  }

  /** Returns the label with this name, ignoring case. */
  public async findLabelByName(name: string): Promise<Label | null> {
    return this.labels.findByName(name);
  }

  /** Returns a label by its identifier. */
  public async findLabelById(id: string): Promise<Label | null> {
    return this.labels.findById(id);
  }

  /** Returns how many tickets currently use a label. */
  public async countLabelUsage(
    labelId: string,
    visibility?: WorkItemVisibility,
  ): Promise<number> {
    return this.labels.countUsage(labelId, visibility);
  }

  /**
   * Returns how many tickets use each label.
   * @returns Usage counts by label id; labels without tickets are absent.
   */
  public async countLabelUsageByLabel(
    visibility?: WorkItemVisibility,
  ): Promise<ReadonlyMap<string, number>> {
    return this.labels.countUsageByLabel(visibility);
  }

  /** Inserts a label into the global catalog. */
  public async insertLabel(label: NewLabel): Promise<void> {
    return this.labels.insert(label);
  }

  /** Renames or recolors a label; tickets reference it by id. */
  public async updateLabel(id: string, label: LabelUpdate): Promise<void> {
    return this.labels.update(id, label);
  }

  /** Deletes a label and all of its ticket assignments. */
  public async deleteLabel(id: string): Promise<void> {
    return this.labels.delete(id);
  }

  /** Returns the labels of the given work items mapped by work item id. */
  public async findLabelsForWorkItemIds(
    workItemIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly Label[]>> {
    return this.labels.findByWorkItemIds(workItemIds);
  }

  /**
   * Assigns a label to a work item.
   * @returns Whether the label was not assigned before.
   */
  public async assignLabel(
    workItemId: string,
    labelId: string,
  ): Promise<boolean> {
    return this.labels.assign(workItemId, labelId);
  }

  /**
   * Removes a label from a work item.
   * @returns Whether the label was assigned.
   */
  public async unassignLabel(
    workItemId: string,
    labelId: string,
  ): Promise<boolean> {
    return this.labels.unassign(workItemId, labelId);
  }

  /** Returns the checklist items of a work item, in their persisted order. */
  public async findChecklistItemsByWorkItemId(
    workItemId: string,
  ): Promise<WorkItemChecklistItem[]> {
    return this.checklist.findByWorkItemId(workItemId);
  }

  /** Returns a single checklist item by its identifier. */
  public async findChecklistItemById(
    id: string,
  ): Promise<WorkItemChecklistItem | null> {
    return this.checklist.findById(id);
  }

  /** Appends a checklist item after the ticket's existing entries. */
  public async insertChecklistItem(item: NewChecklistItem): Promise<void> {
    return this.checklist.insert(item);
  }

  /** Renames a checklist item, toggles its done state, or both. */
  public async updateChecklistItem(
    id: string,
    update: ChecklistItemUpdate,
  ): Promise<void> {
    return this.checklist.update(id, update);
  }

  /** Changes a checkbox only while its displayed values still match. */
  public async setChecklistItemDoneIfCurrent(
    id: string,
    isDone: boolean,
    expected: ChecklistItemUpdate,
  ): Promise<boolean> {
    return this.checklist.setDoneIfCurrent(id, isDone, expected);
  }

  /** Removes a checklist item only while its displayed values still match. */
  public async deleteChecklistItemIfCurrent(
    id: string,
    expected: ChecklistItemUpdate,
  ): Promise<boolean> {
    return this.checklist.deleteIfCurrent(id, expected);
  }

  /** Deletes a checklist item. */
  public async deleteChecklistItem(id: string): Promise<void> {
    return this.checklist.delete(id);
  }

  /**
   * Returns every link involving a work item, from that item's own point
   * of view (outgoing rows stored on it, plus incoming rows stored on the
   * other side of the relation).
   */
  public async findLinksByWorkItemId(
    workItemId: string,
    visibility?: WorkItemVisibility,
  ): Promise<WorkItemLink[]> {
    return this.links.findByWorkItemId(workItemId, visibility);
  }

  /** Returns a single link by its identifier. */
  public async findLinkById(id: string): Promise<StoredWorkItemLink | null> {
    return this.links.findById(id);
  }

  /** Persists a new link between two work items. */
  public async insertLink(link: NewWorkItemLink): Promise<void> {
    return this.links.insert(link);
  }

  /** Deletes a link by its identifier. */
  public async deleteLink(id: string): Promise<void> {
    return this.links.delete(id);
  }

  /** Records a history event for a work item. */
  public async insertHistory(entry: NewWorkItemHistory): Promise<void> {
    return this.history.insert(entry);
  }

  /** Returns history records for a work item ordered from newest to oldest. */
  public async findHistoryByWorkItemId(
    workItemId: string,
  ): Promise<WorkItemHistory[]> {
    return this.history.findByWorkItemId(workItemId);
  }

  /** Returns all active users who are candidates for assignment; project access is filtered by the service. */
  public async findEligibleAssignees(): Promise<User[]> {
    return this.assignees.findCandidates();
  }

  /**
   * Returns the assignment candidates under each of several projects.
   * @returns The candidates, ordered by display name, grouped by project id.
   */
  public async findEligibleAssigneesByProjectIds(
    projectIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly User[]>> {
    return this.assignees.findByProjectIds(projectIds);
  }

  /** Returns every user group with its member count, ordered by name. */
  public async findAssigneeGroups(): Promise<GroupSummary[]> {
    return this.groups.findSummaries();
  }

  /** Returns every user group with its members, ordered by name. */
  public async findAssigneeGroupsWithMembers(): Promise<UserGroup[]> {
    return this.groups.findAll();
  }

  /** Returns one user group with its member count, or `null` when it does not exist. */
  public async findAssigneeGroupById(id: string): Promise<GroupSummary | null> {
    return this.groups.findSummaryById(id);
  }

  /** Returns the ids of the user groups a user belongs to. */
  public async findGroupIdsByMember(userId: string): Promise<string[]> {
    return this.groups.findIdsByMember(userId);
  }
}
