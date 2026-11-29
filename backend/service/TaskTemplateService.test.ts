import { describe, expect, it, vi, type Mock } from "vitest";

import {
  WorkItemAccessDeniedError,
  WorkItemNotFoundError,
  WorkItemValidationError,
} from "@/backend/error/WorkItemErrors";

import { TaskTemplateService } from "./TaskTemplateService";

import type { PermissionService } from "@/backend/auth/PermissionService";
import type { WorkItemTemplateRepository } from "@/backend/database/repositories/task/WorkItemTemplateRepository";
import type { ProjectService } from "./ProjectService";
import type { TaskService } from "./TaskService";
import type { AccountAccess } from "@/definition/Authorization";
import type { User } from "@/definition/User";
import type {
  TemplateSharing,
  WorkItemTemplate,
} from "@/definition/WorkItemTemplate";

const ACTOR = { id: "u1" } as unknown as User;

function account(overrides: Partial<AccountAccess> = {}): AccountAccess {
  return {
    allDepartments: false,
    allProjects: false,
    departments: ["d1"],
    firstName: "A",
    hasHadDepartment: true,
    isActive: true,
    isAdmin: false,
    lastName: "B",
    managedDepartments: [],
    mode: "role",
    role: null,
    userId: "u1",
    ...overrides,
  };
}

function template(overrides: Partial<WorkItemTemplate> = {}): WorkItemTemplate {
  return {
    checklist: ["step one", "step two"],
    createdAt: "2026-01-01",
    departmentIds: [],
    description: "text",
    id: "t1",
    labelIds: ["l1", "l2"],
    name: "Template",
    ownerId: "u1",
    priority: "medium",
    projectIds: [],
    scope: "private",
    title: "Title",
    type: "task",
    updatedAt: "2026-01-01",
    ...overrides,
  } as unknown as WorkItemTemplate;
}

interface Harness {
  readonly repository: Record<string, Mock>;
  readonly service: TaskTemplateService;
  readonly taskService: Record<string, Mock>;
}

function create(
  options: {
    found?: WorkItemTemplate | null;
    stored?: WorkItemTemplate[];
    write?: boolean;
    accountOverrides?: Partial<AccountAccess>;
    labels?: Map<string, { id: string }[]>;
  } = {},
): Harness {
  const repository = {
    delete: vi.fn().mockResolvedValue(undefined),
    findAll: vi.fn().mockResolvedValue(options.stored ?? []),
    findById: vi.fn().mockResolvedValue(options.found ?? null),
    save: vi.fn().mockResolvedValue(undefined),
  };
  const taskService = {
    addChecklistItem: vi.fn().mockResolvedValue(undefined),
    assignLabel: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue({ id: "new" }),
    findChecklistItems: vi
      .fn()
      .mockResolvedValue([{ title: "one" }, { title: "two" }]),
    findLabelsForWorkItems: vi
      .fn()
      .mockResolvedValue(options.labels ?? new Map([["w1", [{ id: "l1" }]]])),
    getById: vi.fn().mockResolvedValue({
      description: "desc",
      id: "w1",
      priority: "high",
      title: "Ticket",
      type: "bug",
    }),
  };
  const projectService = {
    authorizationFacts: vi.fn().mockResolvedValue({
      account: account(options.accountOverrides),
      departments: [{ id: "d1" }, { id: "d2" }],
    }),
    findAll: vi.fn().mockResolvedValue([{ id: "p1" }]),
  };
  const permissions = {
    hasCapability: vi.fn().mockResolvedValue(options.write ?? true),
  };
  const service = new TaskTemplateService(
    repository as unknown as WorkItemTemplateRepository,
    taskService as unknown as TaskService,
    projectService as unknown as ProjectService,
    permissions as unknown as PermissionService,
  );

  return { repository, service, taskService };
}

interface Details extends TemplateSharing {
  readonly name: string;
}

function details(sharing: Partial<TemplateSharing>, name = " Name "): Details {
  return {
    departmentIds: [],
    name,
    projectIds: [],
    scope: "private",
    ...sharing,
  };
}

describe("TaskTemplateService.findVisible", () => {
  it("returns only visible templates with the management decision", async () => {
    const { service } = create({
      stored: [
        template({ id: "own" }),
        template({ id: "foreign", ownerId: "u2" }),
        template({ id: "shared", ownerId: "u2", scope: "all" }),
      ],
    });

    const views = await service.findVisible(ACTOR);

    expect(views.map((view) => [view.id, view.canManage])).toEqual([
      ["own", true],
      ["shared", false],
    ]);
  });
});

describe("TaskTemplateService.saveFromTicket", () => {
  it("saves the ticket content as a private template", async () => {
    const { repository, service } = create();

    const id = await service.saveFromTicket(ACTOR, "w1", details({}));

    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        checklist: ["one", "two"],
        description: "desc",
        id,
        labelIds: ["l1"],
        name: "Name",
        ownerId: "u1",
        priority: "high",
        scope: "private",
        title: "Ticket",
        type: "bug",
      }),
    );
  });

  it("saves without labels when the ticket has none", async () => {
    const { repository, service } = create({ labels: new Map() });

    await service.saveFromTicket(ACTOR, "w1", details({}));

    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ labelIds: [] }),
    );
  });

  it("deduplicates the shared departments and projects", async () => {
    const first = create();
    await first.service.saveFromTicket(
      ACTOR,
      "w1",
      details({
        departmentIds: ["d1", "d1"],
        projectIds: ["p1"],
        scope: "departments",
      }),
    );
    expect(first.repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ departmentIds: ["d1"], projectIds: [] }),
    );

    const second = create();
    await second.service.saveFromTicket(
      ACTOR,
      "w1",
      details({
        departmentIds: ["d1"],
        projectIds: ["p1", "p1"],
        scope: "projects",
      }),
    );
    expect(second.repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ departmentIds: [], projectIds: ["p1"] }),
    );
  });

  it("refuses an actor without write permission", async () => {
    const { service } = create({ write: false });

    await expect(
      service.saveFromTicket(ACTOR, "w1", details({})),
    ).rejects.toBeInstanceOf(WorkItemAccessDeniedError);
  });
});

describe("TaskTemplateService.saveFromTicket validation", () => {
  it("rejects an empty or too long name", async () => {
    const { service } = create();

    await expect(
      service.saveFromTicket(ACTOR, "w1", details({}, "  ")),
    ).rejects.toMatchObject({ code: "templateNameLength" });
    await expect(
      service.saveFromTicket(ACTOR, "w1", details({}, "a".repeat(81))),
    ).rejects.toBeInstanceOf(WorkItemValidationError);
  });

  it("rejects sharing without a target", async () => {
    const { service } = create();

    await expect(
      service.saveFromTicket(ACTOR, "w1", details({ scope: "departments" })),
    ).rejects.toMatchObject({ code: "templateShareTargetMissing" });
    await expect(
      service.saveFromTicket(ACTOR, "w1", details({ scope: "projects" })),
    ).rejects.toMatchObject({ code: "templateShareTargetMissing" });
  });

  it("rejects an unknown department", async () => {
    const { service } = create();

    await expect(
      service.saveFromTicket(
        ACTOR,
        "w1",
        details({ departmentIds: ["x"], scope: "departments" }),
      ),
    ).rejects.toMatchObject({ code: "departmentNotFound" });
  });

  it("refuses sharing the actor may not do", async () => {
    const { service } = create();

    await expect(
      service.saveFromTicket(
        ACTOR,
        "w1",
        details({ departmentIds: ["d2"], scope: "departments" }),
      ),
    ).rejects.toBeInstanceOf(WorkItemAccessDeniedError);
    await expect(
      service.saveFromTicket(
        ACTOR,
        "w1",
        details({ projectIds: ["p9"], scope: "projects" }),
      ),
    ).rejects.toBeInstanceOf(WorkItemAccessDeniedError);
  });

  it("allows sharing with an own department and an open project", async () => {
    const { repository, service } = create();

    await service.saveFromTicket(
      ACTOR,
      "w1",
      details({ departmentIds: ["d1"], scope: "departments" }),
    );
    await service.saveFromTicket(
      ACTOR,
      "w1",
      details({ projectIds: ["p1"], scope: "projects" }),
    );

    expect(repository.save).toHaveBeenCalledTimes(2);
  });
});

describe("TaskTemplateService.update", () => {
  it("saves the renamed template", async () => {
    const { repository, service } = create({ found: template() });

    await service.update(ACTOR, "t1", details({ scope: "all" }, "New"));

    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t1", name: "New", scope: "all" }),
    );
  });

  it("refuses an actor without write permission", async () => {
    const { service } = create({ found: template(), write: false });

    await expect(
      service.update(ACTOR, "t1", details({})),
    ).rejects.toBeInstanceOf(WorkItemAccessDeniedError);
  });

  it("hides a missing or invisible template", async () => {
    const missing = create();
    await expect(
      missing.service.update(ACTOR, "t1", details({})),
    ).rejects.toBeInstanceOf(WorkItemNotFoundError);

    const hidden = create({ found: template({ ownerId: "u2" }) });
    await expect(
      hidden.service.update(ACTOR, "t1", details({})),
    ).rejects.toBeInstanceOf(WorkItemNotFoundError);
  });

  it("refuses a visible template of someone else", async () => {
    const { repository, service } = create({
      found: template({ ownerId: "u2", scope: "all" }),
    });

    await expect(
      service.update(ACTOR, "t1", details({})),
    ).rejects.toBeInstanceOf(WorkItemAccessDeniedError);
    expect(repository.save).not.toHaveBeenCalled();
  });
});

describe("TaskTemplateService.delete", () => {
  it("deletes an own template", async () => {
    const { repository, service } = create({ found: template() });

    await service.delete(ACTOR, "t1");

    expect(repository.delete).toHaveBeenCalledWith("t1");
  });

  it("refuses a template of someone else", async () => {
    const { repository, service } = create({
      found: template({ ownerId: "u2", scope: "all" }),
    });

    await expect(service.delete(ACTOR, "t1")).rejects.toBeInstanceOf(
      WorkItemAccessDeniedError,
    );
    expect(repository.delete).not.toHaveBeenCalled();
  });

  it("hides a missing template", async () => {
    const { service } = create();

    await expect(service.delete(ACTOR, "t1")).rejects.toBeInstanceOf(
      WorkItemNotFoundError,
    );
  });
});

describe("TaskTemplateService.createFromTemplate", () => {
  it("creates the ticket and applies labels and checklist", async () => {
    const { service, taskService } = create({ found: template() });

    const input = { title: "x" };
    const ticket = await service.createFromTemplate(
      ACTOR,
      "t1",
      input as never,
    );

    expect(ticket).toEqual({ id: "new" });
    expect(taskService.assignLabel).toHaveBeenCalledWith(ACTOR, "new", "l1");
    expect(taskService.assignLabel).toHaveBeenCalledWith(ACTOR, "new", "l2");
    expect(taskService.addChecklistItem).toHaveBeenCalledWith(
      ACTOR,
      "new",
      "step two",
    );
  });

  it("creates nothing for an invisible template", async () => {
    const { service, taskService } = create();
    const input = {};

    await expect(
      service.createFromTemplate(ACTOR, "t1", input as never),
    ).rejects.toBeInstanceOf(WorkItemNotFoundError);
    expect(taskService.create).not.toHaveBeenCalled();
  });
});
