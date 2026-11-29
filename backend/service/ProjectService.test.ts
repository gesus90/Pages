import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { ServerCache } from "@/backend/cache/ServerCache";

import { ProjectService } from "./ProjectService";
import {
  ACTOR,
  createProjectServiceFixture,
} from "./ProjectServiceTestFixture";

import type { NewProject } from "@/backend/database/repositories/ProjectRepository";
import type { ProjectDeletionEffects } from "./project/ProjectDeletionService";

function projectInput(): NewProject {
  return JSON.parse('{"name":"P"}') as NewProject;
}

function deletionEffects(): ProjectDeletionEffects {
  return JSON.parse("{}") as ProjectDeletionEffects;
}

const doubles = vi.hoisted(() => {
  const make = (names: readonly string[]): Record<string, Mock> =>
    Object.fromEntries(names.map((name) => [name, vi.fn()]));

  return {
    access: make([
      "account",
      "authorizationFacts",
      "canWrite",
      "filterAssignees",
      "findAll",
      "findAssigned",
      "getById",
      "scope",
    ]),
    creation: make(["choices", "create"]),
    goals: make(["create", "delete", "findAll", "update"]),
    management: make([
      "archive",
      "canDelete",
      "deletePermanently",
      "describeDeletion",
      "findArchived",
      "permissions",
      "readArchived",
      "replaceIcon",
      "setDeletionEffects",
      "setDepartments",
      "update",
      "updateDetails",
    ]),
    managementChannel: make(["archive"]),
    templates: make(["create", "findAll", "save"]),
  };
});
const constructed = vi.hoisted(() => ({
  access: vi.fn(),
  creation: vi.fn(),
  goals: vi.fn(),
  management: vi.fn(),
  templates: vi.fn(),
}));

vi.mock("./project/ProjectAccessService", () => ({
  ProjectAccessService: vi.fn(function (...args: unknown[]) {
    constructed.access(...args);
    return doubles.access;
  }),
}));
vi.mock("./project/ProjectCreationService", () => ({
  ProjectCreationService: vi.fn(function (...args: unknown[]) {
    constructed.creation(...args);
    return doubles.creation;
  }),
}));
vi.mock("./project/ProjectGoalService", () => ({
  ProjectGoalService: vi.fn(function (...args: unknown[]) {
    constructed.goals(...args);
    return doubles.goals;
  }),
}));
vi.mock("./project/ProjectManagementService", () => ({
  ProjectManagementService: vi.fn(function (...args: unknown[]) {
    constructed.management(...args);
    return {
      ...doubles.management,
      forChannel: () => doubles.managementChannel,
    };
  }),
}));
vi.mock("./project/ProjectTemplateService", () => ({
  ProjectTemplateService: vi.fn(function (...args: unknown[]) {
    constructed.templates(...args);
    return doubles.templates;
  }),
}));

beforeEach(() => {
  for (const group of Object.values(doubles)) {
    for (const fn of Object.values(group)) fn.mockReset();
  }
  doubles.access.account.mockResolvedValue({ userId: "actor-1" });
  doubles.access.canWrite.mockResolvedValue(true);
  doubles.access.getById.mockResolvedValue({ id: "p1" });
  doubles.access.scope.mockResolvedValue({
    visibility: { departmentIds: null, projectIds: null },
  });
});

describe("ProjectService delegation", () => {
  it("forwards access, creation, template and goal calls", async () => {
    const { service } = createProjectServiceFixture();
    const project = projectInput();
    doubles.access.findAll.mockResolvedValue(["all"]);
    doubles.access.findAssigned.mockResolvedValue(["assigned"]);
    doubles.access.authorizationFacts.mockResolvedValue("facts");
    doubles.access.filterAssignees.mockResolvedValue("filtered");
    doubles.creation.create.mockResolvedValue(true);
    doubles.creation.choices.mockResolvedValue("choices");
    doubles.templates.findAll.mockResolvedValue(["template"]);
    doubles.templates.create.mockResolvedValue(false);
    doubles.goals.findAll.mockResolvedValue(["goal"]);
    doubles.access.canWrite.mockResolvedValue(false);

    await expect(service.findAll(ACTOR)).resolves.toEqual(["all"]);
    await expect(service.findAssigned(ACTOR)).resolves.toEqual(["assigned"]);
    await expect(service.getById(ACTOR, "p1")).resolves.toEqual({ id: "p1" });
    await expect(service.create(ACTOR, project)).resolves.toBe(true);
    await expect(service.departmentChoices(ACTOR)).resolves.toBe("choices");
    await expect(service.workItemVisibility(ACTOR)).resolves.toEqual({
      departmentIds: null,
      projectIds: null,
    });
    await expect(service.authorizationFacts(ACTOR)).resolves.toBe("facts");
    await expect(service.filterAssignees(new Map())).resolves.toBe("filtered");
    await expect(service.findTemplates(ACTOR)).resolves.toEqual(["template"]);
    await service.saveTemplate(ACTOR, "p1");
    await expect(
      service.createFromTemplate(ACTOR, "t1", project),
    ).resolves.toBe(false);
    await expect(service.canWriteProject(ACTOR, "p1")).resolves.toBe(false);
    await expect(service.findGoals(ACTOR, "p1")).resolves.toEqual(["goal"]);
    await service.createGoal(ACTOR, "p1", "Goal");
    await service.updateGoal(ACTOR, "p1", "g1", { isDone: true, title: "G" });
    await service.deleteGoal(ACTOR, "p1", "g1");

    expect(doubles.creation.create).toHaveBeenCalledWith(ACTOR, project, {});
    expect(doubles.templates.create).toHaveBeenCalledWith(
      ACTOR,
      "t1",
      project,
      {},
    );
    expect(doubles.goals.create).toHaveBeenCalledWith(ACTOR, "p1", "Goal");
    expect(doubles.goals.update).toHaveBeenCalledWith(ACTOR, "p1", "g1", {
      isDone: true,
      title: "G",
    });
    expect(doubles.goals.delete).toHaveBeenCalledWith(ACTOR, "p1", "g1");
    expect(doubles.templates.save).toHaveBeenCalledWith(ACTOR, "p1");
  });
});

describe("ProjectService management delegation", () => {
  it("forwards management calls", async () => {
    const { service } = createProjectServiceFixture();
    const effects = deletionEffects();
    const icon = { data: Buffer.alloc(0), mimeType: "image/png" };
    doubles.management.permissions.mockResolvedValue("permissions");
    doubles.management.findArchived.mockResolvedValue(["archived"]);
    doubles.management.readArchived.mockResolvedValue("contents");
    doubles.management.canDelete.mockResolvedValue(true);
    doubles.management.describeDeletion.mockResolvedValue("scope");
    doubles.management.updateDetails.mockResolvedValue("details");

    await expect(service.permissions(ACTOR, "p1")).resolves.toBe("permissions");
    await service.setDepartments(ACTOR, "p1", ["d1"]);
    await expect(service.findArchived(ACTOR)).resolves.toEqual(["archived"]);
    await expect(service.readArchived(ACTOR, "p1")).resolves.toBe("contents");
    await expect(service.canDeleteProjects(ACTOR)).resolves.toBe(true);
    await service.deletePermanently(ACTOR, "p1");
    await expect(service.describeDeletion(ACTOR, "p1")).resolves.toBe("scope");
    service.setDeletionEffects(effects);
    await service.update(ACTOR, "p1", JSON.parse("{}") as never);
    await service.archive(ACTOR, "p1");
    await service.replaceIcon(ACTOR, "p1", icon as never);
    await expect(
      service.updateDetails(ACTOR, "p1", JSON.parse("{}") as never),
    ).resolves.toBe("details");

    expect(doubles.management.setDepartments).toHaveBeenCalledWith(
      ACTOR,
      "p1",
      ["d1"],
    );
    expect(doubles.management.setDeletionEffects).toHaveBeenCalledWith(effects);
    expect(doubles.management.archive).toHaveBeenCalledWith(ACTOR, "p1");
    expect(doubles.management.replaceIcon).toHaveBeenCalled();
  });

  it("reads project management capabilities from the permission service", async () => {
    const { permissions, service } = createProjectServiceFixture();

    await expect(service.canManageProjects(ACTOR)).resolves.toBe(true);
    await expect(service.canCreateProjects(ACTOR)).resolves.toBe(true);
    expect(permissions.hasCapability).toHaveBeenCalledTimes(2);
  });

  it("rebinds the sub-services for a channel and shares the date listener", async () => {
    const { service } = createProjectServiceFixture();
    const listener = vi.fn();
    service.onDatesChanged(listener);

    const channelService = service.forChannel("mcp");

    expect(channelService).toBeInstanceOf(ProjectService);
    expect(channelService).not.toBe(service);
    expect(constructed.goals).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      "mcp",
    );
    await channelService.archive(ACTOR, "p1");
    expect(doubles.management.archive).not.toHaveBeenCalled();
    expect(doubles.managementChannel.archive).toHaveBeenCalledWith(ACTOR, "p1");
  });
});

describe("ProjectService repository reads", () => {
  it("returns icon, members, tags, events and the integration after access checks", async () => {
    const { repository, service } = createProjectServiceFixture();
    repository.findIconByProjectId.mockResolvedValue("icon");
    repository.findMembers.mockResolvedValue(["member"]);
    repository.findTags.mockResolvedValue(["tag"]);
    repository.findEvents.mockResolvedValue(["event"]);
    repository.findIntegration.mockResolvedValue("integration");

    await expect(service.getIcon(ACTOR, "p1")).resolves.toBe("icon");
    await expect(service.findMembers(ACTOR, "p1")).resolves.toEqual(["member"]);
    await expect(service.findTags(ACTOR, "p1")).resolves.toEqual(["tag"]);
    await expect(service.findEvents(ACTOR, "p1")).resolves.toEqual(["event"]);
    await expect(service.findIntegration(ACTOR, "p1")).resolves.toBe(
      "integration",
    );
    expect(doubles.access.getById).toHaveBeenCalledTimes(5);
  });

  it("caches integrations by project ids", async () => {
    const { repository, service } = createProjectServiceFixture(
      null,
      new ServerCache(),
    );
    const integrations = new Map([["p1", { repoUrl: "r" }]]);
    repository.findIntegrationsByProjectIds.mockResolvedValue(integrations);

    await expect(service.findIntegrationsByProjects(["p1"])).resolves.toBe(
      integrations,
    );
    await expect(service.findIntegrationsByProjects(["p1"])).resolves.toBe(
      integrations,
    );
    expect(repository.findIntegrationsByProjectIds).toHaveBeenCalledTimes(1);
  });

  it("reads activity with the visibility and wiki scope of the actor", async () => {
    const { permissions, repository, service } = createProjectServiceFixture();
    permissions.isManagement.mockResolvedValue(true);
    repository.findActivity.mockResolvedValue(["activity"]);

    await expect(service.findActivity(ACTOR, "p1")).resolves.toEqual([
      "activity",
    ]);
    expect(repository.findActivity).toHaveBeenCalledWith(
      "p1",
      { departmentIds: null, projectIds: null },
      expect.objectContaining({ isAdmin: true, userId: "actor-1" }),
    );
  });
});
