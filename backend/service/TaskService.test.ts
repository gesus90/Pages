import { describe, expect, it, vi } from "vitest";

import { ServerCache } from "@/backend/cache/ServerCache";

import { TaskService } from "./TaskService";

import type { PermissionService } from "@/backend/auth/PermissionService";
import type { TaskRepository } from "@/backend/database/repositories/TaskRepository";
import type { ProjectService } from "@/backend/service/ProjectService";
import type { User } from "@/definition/User";

type Delegate = ReturnType<typeof vi.fn>;

const doubles = vi.hoisted(() => {
  const groups = new Map<string, Record<string, Delegate>>();

  return {
    of(group: string): Record<string, Delegate> {
      const existing = groups.get(group);
      if (existing) return existing;
      const created = new Proxy<Record<string, Delegate>>(
        {},
        {
          get(target, name: string) {
            target[name] ??= vi.fn(() => `${group}.${name}`);
            return target[name];
          },
        },
      );
      groups.set(group, created);
      return created;
    },
  };
});

vi.mock("@/backend/service/task/TaskAssigneeGroupService", () => ({
  TaskAssigneeGroupService: vi.fn(function () {
    return doubles.of("assigneeGroups");
  }),
}));
vi.mock("@/backend/service/task/TaskAccessGuard", () => ({
  TaskAccessGuard: vi.fn(function () {
    return doubles.of("access");
  }),
}));
vi.mock("@/backend/service/task/TaskChecklistService", () => ({
  TaskChecklistService: vi.fn(function () {
    return doubles.of("checklists");
  }),
}));
vi.mock("@/backend/service/task/TaskDepartmentService", () => ({
  TaskDepartmentService: vi.fn(function () {
    return doubles.of("departments");
  }),
}));
vi.mock("@/backend/service/task/TaskFieldService", () => ({
  TaskFieldService: vi.fn(function () {
    return doubles.of("fields");
  }),
}));
vi.mock("@/backend/service/task/TaskGitHubPublisher", () => ({
  TaskGitHubPublisher: vi.fn(function () {
    return doubles.of("gitHubPublisher");
  }),
}));
vi.mock("@/backend/service/task/TaskHistoryRecorder", () => ({
  TaskHistoryRecorder: vi.fn(function () {
    return doubles.of("history");
  }),
}));
vi.mock("@/backend/service/task/TaskLabelService", () => ({
  TaskLabelService: vi.fn(function () {
    return doubles.of("labels");
  }),
}));
vi.mock("@/backend/service/task/TaskLifecycleService", () => ({
  TaskLifecycleService: vi.fn(function () {
    return doubles.of("lifecycle");
  }),
}));
vi.mock("@/backend/service/task/TaskLinkService", () => ({
  TaskLinkService: vi.fn(function () {
    return doubles.of("links");
  }),
}));
vi.mock("@/backend/service/task/TaskMilestoneLinkService", () => ({
  TaskMilestoneLinkService: vi.fn(function () {
    return doubles.of("milestoneLinks");
  }),
}));
vi.mock("@/backend/service/task/TaskMilestoneService", () => ({
  TaskMilestoneService: vi.fn(function () {
    return doubles.of("milestones");
  }),
}));
vi.mock("@/backend/service/task/TaskMoveService", () => ({
  TaskMoveService: vi.fn(function () {
    return doubles.of("mover");
  }),
}));
vi.mock("@/backend/service/task/TaskReadService", () => ({
  TaskReadService: vi.fn(function () {
    return doubles.of("reader");
  }),
}));
vi.mock("@/backend/service/task/TaskWriteService", () => ({
  TaskWriteService: vi.fn(function () {
    return doubles.of("writer");
  }),
}));
vi.mock("@/backend/service/task/WorkItemNumbering", () => ({
  WorkItemNumbering: vi.fn(function () {
    return doubles.of("numbering");
  }),
}));
vi.mock("@/backend/service/task/WorkItemReferenceValidator", () => ({
  WorkItemReferenceValidator: vi.fn(function () {
    return doubles.of("validator");
  }),
}));

const ACTOR = { id: "actor-1" } as unknown as User;

function createService(): TaskService {
  return new TaskService(
    {} as unknown as TaskRepository,
    {} as unknown as ProjectService,
    {} as unknown as PermissionService,
    ServerCache.disabled(),
  );
}

const FORWARDS: ReadonlyArray<
  readonly [string, string, string, readonly unknown[]]
> = [
  ["findAllStatuses", "reader", "findAllStatuses", [ACTOR]],
  ["findMilestones", "milestones", "findMilestones", [ACTOR, ["p"]]],
  ["createMilestone", "milestones", "createMilestone", [ACTOR, {}]],
  ["updateMilestone", "milestones", "updateMilestone", [ACTOR, "m", {}]],
  [
    "updateMilestoneField",
    "milestones",
    "updateMilestoneField",
    [ACTOR, "m", {}],
  ],
  ["archiveMilestone", "milestones", "archiveMilestone", [ACTOR, "m"]],
  ["findMilestoneInitiatives", "milestoneLinks", "findLinks", [ACTOR, ["p"]]],
  [
    "linkInitiativeToMilestone",
    "milestoneLinks",
    "addInitiative",
    [ACTOR, "m", "i"],
  ],
  [
    "unlinkInitiativeFromMilestone",
    "milestoneLinks",
    "removeInitiative",
    [ACTOR, "m", "i"],
  ],
  ["findDependencies", "milestones", "findDependencies", [ACTOR, ["p"]]],
  ["addDependency", "milestones", "addDependency", [ACTOR, {}]],
  ["removeDependency", "milestones", "removeDependency", [ACTOR, "p", "d"]],
  ["findHistoryByProject", "reader", "findHistoryByProject", [ACTOR, "p"]],
  ["findEligibleAssignees", "reader", "findEligibleAssignees", [ACTOR, "p"]],
  ["findAssigneesByProjects", "reader", "findAssigneesByProjects", [["p"]]],
  ["findAssigneeGroups", "assigneeGroups", "findGroups", [ACTOR]],
  [
    "findAssigneeGroupIdsByProject",
    "assigneeGroups",
    "findGroupIdsByProject",
    [ACTOR, {}],
  ],
  ["findMemberGroupIds", "assigneeGroups", "findMemberGroupIds", [ACTOR]],
  ["getById", "reader", "getById", [ACTOR, "id"]],
  ["getByKey", "reader", "getByKey", [ACTOR, "K-1"]],
  ["findSubtasks", "reader", "findSubtasks", [ACTOR, "id"]],
  ["getHistory", "reader", "getHistory", [ACTOR, "id"]],
  ["create", "writer", "create", [ACTOR, {}]],
  ["update", "writer", "update", [ACTOR, "id", {}]],
  ["updateDescription", "writer", "updateDescription", [ACTOR, "id", {}]],
  ["changeParent", "writer", "changeParent", [ACTOR, "id", null]],
  ["updateTitle", "fields", "updateTitle", [ACTOR, "id", {}]],
  ["updateStatus", "fields", "updateStatus", [ACTOR, "id", {}]],
  ["updateParent", "fields", "updateParent", [ACTOR, "id", {}]],
  [
    "updateStatusAndOrder",
    "writer",
    "updateStatusAndOrder",
    [ACTOR, "id", "s", 3],
  ],
  ["describeDescendants", "lifecycle", "describeDescendants", [ACTOR, "id"]],
  ["restore", "lifecycle", "restore", [ACTOR, "id"]],
  ["restoreWithImpact", "lifecycle", "restoreWithImpact", [ACTOR, "id"]],
  [
    "setDepartments",
    "departments",
    "setDepartments",
    [ACTOR, "id", ["d"], ["e"]],
  ],
  ["assigneeSight", "departments", "assigneeSight", [ACTOR, {}]],
  ["departmentChoices", "departments", "choices", [ACTOR]],
  ["canArchive", "access", "canArchive", [ACTOR, "p"]],
  [
    "requireArchivableWorkItem",
    "access",
    "requireArchivableWorkItem",
    [ACTOR, "id"],
  ],
  [
    "requireArchivableMilestone",
    "milestones",
    "requireArchivableMilestone",
    [ACTOR, "id", {}],
  ],
  ["canArchiveAny", "access", "canArchiveAny", [ACTOR, ["p"]]],
  ["moveToProject", "mover", "moveToProject", [ACTOR, "id", "p", {}]],
  ["findLabels", "labels", "findLabels", []],
  ["countLabelUsage", "labels", "countLabelUsage", [ACTOR]],
  [
    "countWorkItemsOverview",
    "reader",
    "countWorkItemsOverview",
    [ACTOR, ["p"], {}],
  ],
  [
    "countWorkItemsByProject",
    "reader",
    "countWorkItemsByProject",
    [ACTOR, ["p"]],
  ],
  [
    "countWorkItemsByProjectAndStatus",
    "reader",
    "countWorkItemsByProjectAndStatus",
    [ACTOR, ["p"]],
  ],
  ["findLabelsForWorkItems", "labels", "findLabelsForWorkItems", [["w"]]],
  ["createLabel", "labels", "createLabel", [ACTOR, {}]],
  ["updateLabel", "labels", "updateLabel", [ACTOR, "l", {}]],
  ["deleteLabel", "labels", "deleteLabel", [ACTOR, "l"]],
  ["assignLabel", "labels", "assignLabel", [ACTOR, "w", "l"]],
  ["unassignLabel", "labels", "unassignLabel", [ACTOR, "w", "l"]],
  ["findChecklistItems", "checklists", "findChecklistItems", [ACTOR, "w"]],
  ["addChecklistItem", "checklists", "addChecklistItem", [ACTOR, "w", "t"]],
  [
    "setChecklistItemDone",
    "checklists",
    "setChecklistItemDone",
    [ACTOR, "c", true, {}],
  ],
  [
    "deleteChecklistItem",
    "checklists",
    "deleteChecklistItem",
    [ACTOR, "c", {}],
  ],
  ["findLinks", "links", "findLinks", [ACTOR, "w"]],
  ["addLink", "links", "addLink", [ACTOR, "w", "K-2", "blocks"]],
  ["removeLink", "links", "removeLink", [ACTOR, "w", "l"]],
];

describe("TaskService forwarding", () => {
  it.each(FORWARDS)(
    "forwards %s to %s.%s",
    async (method, group, delegate, args) => {
      const service = createService() as unknown as Record<
        string,
        (...input: unknown[]) => Promise<unknown>
      >;

      await expect(Promise.resolve(service[method]?.(...args))).resolves.toBe(
        `${group}.${delegate}`,
      );
      expect(doubles.of(group)[delegate]).toHaveBeenCalledWith(...args);
    },
  );
});

describe("TaskService composition", () => {
  it("hands the synchronization and the description assets on", () => {
    const service = createService();

    service.setGitHubSync("sync" as never);
    service.setDescriptionAssets("assets" as never);

    expect(doubles.of("gitHubPublisher").attach).toHaveBeenCalledWith("sync");
    expect(doubles.of("writer").setDescriptionAssets).toHaveBeenCalledWith(
      "assets",
    );
  });

  it("defaults the archive handling and the options", async () => {
    const service = createService();

    await service.archive(ACTOR, "id");
    await service.archiveWithImpact(ACTOR, "id");
    await service.findAll(ACTOR);

    expect(doubles.of("lifecycle").archive).toHaveBeenCalledWith(
      ACTOR,
      "id",
      "include",
    );
    expect(doubles.of("lifecycle").archiveWithImpact).toHaveBeenCalledWith(
      ACTOR,
      "id",
      "include",
    );
    expect(doubles.of("reader").findAll).toHaveBeenCalledWith(ACTOR, {});
  });

  it("combines the write and delete hints", async () => {
    doubles.of("access").canWrite.mockResolvedValueOnce(true);
    doubles.of("access").canDelete.mockResolvedValueOnce(false);

    await expect(createService().actionPermissions(ACTOR)).resolves.toEqual({
      canDelete: false,
      canWrite: true,
    });
  });

  it("removes attachment files after a permanent deletion", async () => {
    const service = createService();
    const removeFiles = vi.fn().mockResolvedValue(undefined);
    doubles.of("lifecycle").deletePermanently.mockResolvedValueOnce(["a.bin"]);
    service.setAttachmentFiles({ removeFiles });

    await service.deletePermanently(ACTOR, "id");

    expect(removeFiles).toHaveBeenCalledWith(["a.bin"]);
    expect(doubles.of("lifecycle").deletePermanently).toHaveBeenCalledWith(
      ACTOR,
      "id",
      "include",
    );
  });

  it("deletes permanently without an attachment store", async () => {
    doubles.of("lifecycle").deletePermanently.mockResolvedValueOnce([]);

    await expect(
      createService().deletePermanently(ACTOR, "id", "keep"),
    ).resolves.toBeUndefined();
  });
});
