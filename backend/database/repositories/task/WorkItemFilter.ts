import { createInClause } from "./InClause";
import { createWorkItemVisibility } from "./WorkItemVisibility";

import type {
  WorkItemPriority,
  WorkItemType,
  WorkItemVisibility,
} from "@/definition/Task";

/** Sort orders supported when querying work items. */
type WorkItemsOrder =
  "board" | "updated_desc" | "due_asc" | "due_nulls_last" | "work_queue";

/** Which work items are returned with respect to their archived state. */
type ArchivedScope = "active" | "archived" | "all";

/** Optional filters for querying work items. */
export interface FindWorkItemsOptions {
  readonly visibility?: WorkItemVisibility;
  readonly projectIds?: readonly string[];
  readonly assigneeId?: string;
  readonly assigneeGroupId?: string;
  /** A person's own tickets: assigned to them or to any group they belong to. */
  readonly assignedToUserId?: string;
  readonly type?: WorkItemType;
  readonly statusId?: string;
  /** Tickets whose workflow status carries this key, in every project's workflow. */
  readonly statusKey?: string;
  readonly priority?: WorkItemPriority;
  readonly milestoneId?: string;
  /** Direct children of this ticket. */
  readonly parentId?: string;
  readonly departmentId?: string;
  /** Tickets that carry at least one of these labels; empty means no label filter. */
  readonly labelIds?: readonly string[];
  readonly search?: string;
  /** Also matches the search text against the description, taking `%` and `_` of the text literally. */
  readonly searchDescription?: boolean;
  readonly archived?: ArchivedScope;
  /**
   * Projects whose archived work items may be returned. It narrows the
   * `archived` and `all` scopes: archived work items of every other project
   * are left out. Without it, archived work items of all projects count.
   */
  readonly archivedProjectIds?: readonly string[];
  readonly openOnly?: boolean;
  readonly hasDueDate?: boolean;
  readonly orderBy?: WorkItemsOrder;
  readonly limit?: number;
}

/** SQL fragments and bound values derived from {@link FindWorkItemsOptions}. */
export interface WorkItemFilter {
  readonly visibility?: WorkItemVisibility;
  /** Empty, or one `WHERE` clause joining all conditions. */
  readonly whereClause: string;
  readonly orderClause: string;
  /** Empty, or the `LIMIT` clause that ends the statement. */
  readonly limitClause: string;
  /** Empty, or the condition that restricts the subtask counters to the same projects. */
  readonly subtaskScope: string;
  readonly parameters: Readonly<Record<string, string | number>>;
}

/** One `WHERE` condition together with the values it binds. */
interface FilterFragment {
  readonly condition: string;
  readonly parameters: Readonly<Record<string, string>>;
}

/** Options that filter by comparing one column with the given value. */
type EqualityOption =
  | "assigneeId"
  | "assigneeGroupId"
  | "type"
  | "statusId"
  | "statusKey"
  | "priority"
  | "milestoneId"
  | "parentId"
  | "departmentId";

interface EqualityFilter {
  readonly option: EqualityOption;
  readonly parameter: string;
  readonly condition: string;
}

/** The order of the Kanban board, which also orders single-item lookups. */
export const BOARD_ORDER_CLAUSE =
  "ORDER BY work_items.sort_order ASC, work_items.created_at DESC, work_items.number ASC, work_items.id ASC";

const CONDITION_SEPARATOR = "\n          AND ";

const ARCHIVED_CONDITIONS: Readonly<Record<ArchivedScope, readonly string[]>> =
  {
    active: ["work_items.archived_at IS NULL"],
    all: [],
    archived: ["work_items.archived_at IS NOT NULL"],
  };

/**
 * Maps every supported sort order to its ORDER BY fragment.
 * @remarks
 * The fragments come from a fixed whitelist so callers can never inject
 * arbitrary SQL through the order option.
 */
const ORDER_CLAUSES: Readonly<Record<WorkItemsOrder, string>> = {
  board: BOARD_ORDER_CLAUSE,
  due_asc:
    "ORDER BY work_items.due_at ASC NULLS FIRST, work_items.created_at ASC, work_items.number ASC, work_items.id ASC",
  due_nulls_last:
    "ORDER BY work_items.due_at IS NULL ASC, work_items.due_at ASC, work_items.updated_at DESC, work_items.created_at ASC, work_items.number ASC, work_items.id ASC",
  updated_desc:
    "ORDER BY work_items.updated_at DESC, work_items.created_at ASC, work_items.number ASC, work_items.id ASC",
  // What to work on next: started work, then planned work, then every other
  // status; within a rank the earliest due date, then the latest change.
  work_queue:
    "ORDER BY CASE workflow_statuses.key WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END ASC, work_items.due_at IS NULL ASC, work_items.due_at ASC, work_items.updated_at DESC, work_items.created_at ASC, work_items.number ASC, work_items.id ASC",
};

const EQUALITY_FILTERS: readonly EqualityFilter[] = [
  {
    condition: "work_items.assignee_id = $assignee_id",
    option: "assigneeId",
    parameter: "assignee_id",
  },
  {
    condition: "work_items.assignee_group_id = $assignee_group_id",
    option: "assigneeGroupId",
    parameter: "assignee_group_id",
  },
  {
    condition: "work_items.type = $type",
    option: "type",
    parameter: "type",
  },
  {
    condition: "work_items.status_id = $status_id",
    option: "statusId",
    parameter: "status_id",
  },
  {
    condition: "workflow_statuses.key = $status_key",
    option: "statusKey",
    parameter: "status_key",
  },
  {
    condition: "work_items.priority = $priority",
    option: "priority",
    parameter: "priority",
  },
  {
    condition: "work_items.milestone_id = $milestone_id",
    option: "milestoneId",
    parameter: "milestone_id",
  },
  {
    condition: "work_items.parent_id = $parent_id",
    option: "parentId",
    parameter: "parent_id",
  },
  {
    condition: `EXISTS (
        SELECT 1
        FROM work_item_departments AS filter_department
        WHERE filter_department.work_item_id = work_items.id
            AND filter_department.department_id = $department_id
    )`,
    option: "departmentId",
    parameter: "department_id",
  },
];

function createProjectFragments(
  projectIds: readonly string[] | undefined,
): FilterFragment[] {
  if (!projectIds) {
    return [];
  }

  const { parameters, placeholders } = createInClause("project_id", projectIds);

  return [
    { condition: `work_items.project_id IN (${placeholders})`, parameters },
  ];
}

function createEqualityFragments(
  options: FindWorkItemsOptions,
): FilterFragment[] {
  const fragments: FilterFragment[] = [];

  for (const filter of EQUALITY_FILTERS) {
    const value = options[filter.option];

    if (value) {
      fragments.push({
        condition: filter.condition,
        parameters: { [filter.parameter]: value },
      });
    }
  }

  return fragments;
}

/**
 * Narrows archived work items to the projects the caller may see them in.
 *
 * @remarks
 * The `all` scope keeps every active work item and adds the archived ones of
 * the listed projects; the `archived` scope keeps only those. An empty list
 * therefore leaves no archived work item at all.
 */
function createArchivedProjectFragments(
  options: FindWorkItemsOptions,
): FilterFragment[] {
  const { archived, archivedProjectIds } = options;

  if (
    archivedProjectIds === undefined ||
    (archived !== "archived" && archived !== "all")
  ) {
    return [];
  }

  const isAll = archived === "all";

  if (archivedProjectIds.length === 0) {
    return [
      {
        condition: isAll ? "work_items.archived_at IS NULL" : "1 = 0",
        parameters: {},
      },
    ];
  }

  const { parameters, placeholders } = createInClause(
    "archived_project_id",
    archivedProjectIds,
  );
  const isInProjects = `work_items.project_id IN (${placeholders})`;

  return [
    {
      condition: isAll
        ? `(work_items.archived_at IS NULL OR ${isInProjects})`
        : isInProjects,
      parameters,
    },
  ];
}

function createLabelFragments(
  labelIds: readonly string[] | undefined,
): FilterFragment[] {
  if (!labelIds || labelIds.length === 0) {
    return [];
  }

  const { parameters, placeholders } = createInClause("label_id", labelIds);

  return [
    {
      condition: `work_items.id IN (
              SELECT work_item_labels.work_item_id
              FROM work_item_labels
              WHERE work_item_labels.label_id IN (${placeholders})
          )`,
      parameters,
    },
  ];
}

function createAssignedToFragments(
  assignedToUserId: string | undefined,
): FilterFragment[] {
  if (!assignedToUserId) {
    return [];
  }

  return [
    {
      condition: `(work_items.assignee_id = $assigned_to_user_id
              OR work_items.assignee_group_id IN (
                  SELECT user_group_members.group_id
                  FROM user_group_members
                  WHERE user_group_members.user_id = $assigned_to_user_id
              ))`,
      parameters: { assigned_to_user_id: assignedToUserId },
    },
  ];
}

/** Makes the characters that `LIKE` treats as wildcards match themselves. */
function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function createSearchFragments(
  options: FindWorkItemsOptions,
): FilterFragment[] {
  const term = options.search?.trim();

  if (!term) {
    return [];
  }

  if (options.searchDescription === true) {
    return [
      {
        condition: `(LOWER(work_items.title) LIKE $search ESCAPE '\\'
              OR LOWER(work_items.key) LIKE $search ESCAPE '\\'
              OR LOWER(work_items.description) LIKE $search ESCAPE '\\')`,
        parameters: {
          search: `%${escapeLikePattern(term.toLowerCase())}%`,
        },
      },
    ];
  }

  return [
    {
      condition:
        "(LOWER(work_items.title) LIKE $search ESCAPE '\\' OR LOWER(work_items.key) LIKE $search ESCAPE '\\')",
      // PostgreSQL escapes with a backslash unless told otherwise, DuckDB does
      // not. `%` and `_` stay wildcards here, a backslash stays itself in both.
      parameters: {
        search: `%${term.toLowerCase().replaceAll("\\", "\\\\")}%`,
      },
    },
  ];
}

function createFlagFragments(options: FindWorkItemsOptions): FilterFragment[] {
  const fragments: FilterFragment[] = [];

  if (options.openOnly === true) {
    fragments.push({
      condition: "workflow_statuses.is_done = 0",
      parameters: {},
    });
  }

  if (options.hasDueDate === true) {
    fragments.push({
      condition: "work_items.due_at IS NOT NULL",
      parameters: {},
    });
  }

  return fragments;
}

function createSubtaskScope(projectIds: readonly string[] | undefined): string {
  if (!projectIds) {
    return "";
  }

  const { placeholders } = createInClause("project_id", projectIds);

  return `AND child.project_id IN (${placeholders})`;
}

/**
 * Translates the options of a work item query into SQL fragments.
 *
 * @param options - Filters, order, and limit requested by the caller.
 * @returns The fragments and the values they bind, or `null` when an empty
 * project list excludes every work item.
 */
export function buildWorkItemFilter(
  options: FindWorkItemsOptions,
): WorkItemFilter | null {
  if (options.projectIds?.length === 0) {
    return null;
  }

  const fragments = [
    ...(options.visibility
      ? [createWorkItemVisibility(options.visibility)]
      : []),
    ...createProjectFragments(options.projectIds),
    ...createArchivedProjectFragments(options),
    ...createEqualityFragments(options),
    ...createAssignedToFragments(options.assignedToUserId),
    ...createLabelFragments(options.labelIds),
    ...createSearchFragments(options),
    ...createFlagFragments(options),
  ];
  const conditions = [
    ...ARCHIVED_CONDITIONS[options.archived ?? "active"],
    ...fragments.map((fragment) => fragment.condition),
  ];
  const parameters: Record<string, string | number> = {};

  for (const fragment of fragments) {
    Object.assign(parameters, fragment.parameters);
  }

  if (options.limit !== undefined) {
    parameters.limit = options.limit;
  }

  return {
    visibility: options.visibility,
    limitClause: options.limit === undefined ? "" : "LIMIT $limit;",
    orderClause: ORDER_CLAUSES[options.orderBy ?? "board"],
    parameters,
    subtaskScope: createSubtaskScope(options.projectIds),
    whereClause:
      conditions.length > 0
        ? `WHERE ${conditions.join(CONDITION_SEPARATOR)}`
        : "",
  };
}
